export const EMPTY_SNAPSHOT = Object.freeze({
  configured: false,
  stale: false,
  sourcePrimary: 'none',
  sourceLabel: '暂无数据',
  condition: { orbState: 'standby', label: '待配置' },
  activeRules: [],
});

export function resolveOrbState(snapshot, sseConnected) {
  if (!snapshot.configured || snapshot.activeRules.length === 0) return 'standby';
  if (!sseConnected || snapshot.stale) return 'offline';
  return snapshot.condition.orbState;
}

export function orbTransitionDelay(target) {
  return ['windy', 'fog-haze', 'cloudy', 'clear-night', 'clear-day'].includes(target) ? 30_000 : 0;
}

export function compactNotification(notification, maximum = 18) {
  const source = `${notification.title || 'WeatherPing'} · ${notification.body || ''}`.replace(/\s+/g, ' ').trim();
  const characters = Array.from(source);
  return characters.length > maximum ? `${characters.slice(0, maximum - 1).join('')}…` : source;
}

export function shouldSubmitEnter(event) {
  return event?.key === 'Enter' && event.isComposing !== true && event.keyCode !== 229;
}

/** Compare complete model selections; an omitted effort differs from an explicit one. */
export function sameModelSelection(left, right) {
  return Boolean(left && right && left.provider === right.provider && left.model === right.model &&
    (left.reasoningEffort ?? null) === (right.reasoningEffort ?? null));
}

/** Every inline instance gets its own SVG paint-server/clip-path namespace. */
export function namespaceSvg(svg, prefix) {
  const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  let result = svg;
  for (const id of ids) {
    const replacement = `${prefix}-${id}`;
    result = result
      .replaceAll(`id="${id}"`, `id="${replacement}"`)
      .replaceAll(`url(#${id})`, `url(#${replacement})`)
      .replaceAll(`href="#${id}"`, `href="#${replacement}"`);
  }
  return result;
}

/** Icon style sets the orb can draw; the orb set stays the default. */
export const ICON_STYLE_KEY = 'weatherping.iconStyle.v1';
export const DEFAULT_ICON_STYLE = 'orb';
export const ICON_STYLES = ['orb', 'glyph'];

/** Only a known style name survives; anything else falls back to the default. */
export function resolveIconStyle(value) {
  return ICON_STYLES.includes(value) ? value : DEFAULT_ICON_STYLE;
}

/** The remembered style choice, or the default when storage is unavailable. */
export function storedIconStyle() {
  try { return resolveIconStyle(localStorage.getItem(ICON_STYLE_KEY)); }
  catch { return DEFAULT_ICON_STYLE; }
}

/** Incremental SSE parser shared by the browser transport tests. */
export class SseParser {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.buffer = '';
    this.event = 'message';
    this.data = [];
  }

  push(text) {
    this.buffer += text;
    // Hold a trailing CR until the next chunk disambiguates CRLF from a
    // standalone CR; otherwise one-byte chunks flush before event data arrive.
    const trailingCr = this.buffer.endsWith('\r');
    if (trailingCr) this.buffer = this.buffer.slice(0, -1);
    const lines = this.buffer.split(/\r\n|\n|\r/);
    this.buffer = (lines.pop() || '') + (trailingCr ? '\r' : '');
    for (const line of lines) this.line(line);
  }

  end() {
    if (this.buffer) this.line(this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer);
    this.buffer = '';
    this.flush();
  }

  line(line) {
    if (!line) { this.flush(); return; }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') this.event = value;
    if (field === 'data') this.data.push(value);
  }

  flush() {
    if (this.data.length) this.onEvent({ event: this.event, data: this.data.join('\n') });
    this.event = 'message';
    this.data = [];
  }
}

function retryDelay(milliseconds, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Same-origin DSH Host route; the page never contacts the daemon or holds its token. */
export const STREAM_PATH = '/api/weatherping/stream';

/** One owned, reconnecting Host stream; no model or MCP polling involved. */
export function subscribeWeather({
  url = STREAM_PATH, onReady, onSnapshot, onNotification, onConnectionChange,
  fetcher = fetch, retryDelayMs = 2000,
}) {
  const controller = new AbortController();
  const run = async () => {
    while (!controller.signal.aborted) {
      try {
        const response = await fetcher(url, {
          headers: { accept: 'text/event-stream' },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
        const parser = new SseParser((event) => {
          let payload;
          try { payload = JSON.parse(event.data); } catch { return; }
          if (event.event === 'ready') {
            onReady?.(payload);
            onConnectionChange?.(true);
          }
          if (event.event === 'weather_snapshot' && payload && typeof payload.configured === 'boolean' &&
              payload.condition && Array.isArray(payload.activeRules)) {
            onSnapshot?.(payload);
            onConnectionChange?.(true);
          }
          if (event.event === 'notification') onNotification?.(payload);
        });
        const decoder = new TextDecoder();
        for await (const chunk of response.body) parser.push(decoder.decode(chunk, { stream: true }));
        parser.push(decoder.decode());
        parser.end();
        throw new Error('SSE closed');
      } catch {
        if (!controller.signal.aborted) onConnectionChange?.(false);
      }
      if (!controller.signal.aborted) await retryDelay(Math.max(0, retryDelayMs), controller.signal);
    }
  };
  void run();
  return () => { controller.abort(); };
}

/** A control action is one explicit same-origin call; ambient state never polls it. */
export async function callWeatherApi({ path, body = {}, fetcher = fetch }) {
  const response = await fetcher(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || `WeatherPing HTTP ${response.status}`);
  return payload;
}

const OPERATOR_LABELS = { lt: '<', lte: '≤', gt: '>', gte: '≥', eq: '=', between: '介于', in: '属于' };

/**
 * The 28 core VariableIds plus alert_type, a display-only entry for alert
 * clauses. alert_type is intentionally not accepted as a metric by the core.
 */
export const VARIABLE_METADATA = Object.freeze({
  temperature: { label: '气温', unit: '°C', format: 'number' },
  apparent_temperature: { label: '体感温度', unit: '°C', format: 'number' },
  dew_point: { label: '露点温度', unit: '°C', format: 'number' },
  humidity: { label: '相对湿度', unit: '%', format: 'number' },
  precipitation_rate: { label: '降水强度', unit: 'mm/h', format: 'number' },
  precipitation_probability: { label: '降水概率', unit: '%', format: 'probability' },
  precipitation_amount_1h: { label: '1小时降水量', unit: 'mm', format: 'number' },
  snowfall_rate: { label: '降雪强度', unit: 'cm/h', format: 'number' },
  is_precipitating: { label: '降水状态', unit: '', format: 'precipitating' },
  cloud_cover: { label: '云量', unit: '%', format: 'number' },
  wind_speed: { label: '风速', unit: 'm/s', format: 'number' },
  wind_gust: { label: '阵风', unit: 'm/s', format: 'number' },
  wind_direction: { label: '风向', unit: '°', format: 'direction' },
  pressure: { label: '气压', unit: 'hPa', format: 'number' },
  visibility: { label: '能见度', unit: 'km', format: 'number' },
  uv_index: { label: '紫外线指数', unit: '', format: 'number' },
  aqi_cn: { label: '中国 AQI', unit: '', format: 'integer' },
  aqi_us: { label: '美国 AQI', unit: '', format: 'integer' },
  aqi_eu: { label: '欧洲 AQI', unit: '', format: 'integer' },
  pm2_5: { label: 'PM2.5', unit: 'µg/m³', format: 'number' },
  pm10: { label: 'PM10', unit: 'µg/m³', format: 'number' },
  o3: { label: '臭氧 (O₃)', unit: 'µg/m³', format: 'number' },
  no2: { label: '二氧化氮 (NO₂)', unit: 'µg/m³', format: 'number' },
  so2: { label: '二氧化硫 (SO₂)', unit: 'µg/m³', format: 'number' },
  co: { label: '一氧化碳 (CO)', unit: 'µg/m³', format: 'number' },
  is_day: { label: '昼夜', unit: '', format: 'dayNight' },
  weather_code: { label: '天气代码', unit: '', format: 'weatherCode' },
  alert_level: { label: '预警级别', unit: '', format: 'alertLevel' },
  alert_type: { label: '预警类型', unit: '', format: 'alertType' },
});

const WMO_LABELS = {
  0: '晴', 1: '大部晴朗', 2: '局部多云', 3: '阴', 45: '雾', 48: '冻雾',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '小阵雨', 81: '阵雨', 82: '强阵雨', 85: '小阵雪', 86: '大阵雪',
  95: '雷暴', 96: '雷暴伴小冰雹', 99: '雷暴伴冰雹',
};
const DIRECTION_LABELS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const DIRECTION_KEYS = ['directionNorth', 'directionNortheast', 'directionEast', 'directionSoutheast', 'directionSouth', 'directionSouthwest', 'directionWest', 'directionNorthwest'];
const ALERT_LEVEL_KEYS = ['alertLevel0', 'alertLevel1', 'alertLevel2', 'alertLevel3', 'alertLevel4'];
const ALERT_LEVEL_LABELS = ['无预警', '蓝色', '黄色', '橙色', '红色'];
const ALERT_TYPE_LABELS = { rainstorm: '暴雨', typhoon: '台风' };
const ALERT_TYPE_KEYS = { rainstorm: 'alertTypeRainstorm', typhoon: 'alertTypeTyphoon' };
const PHASE_KEYS = { idle: 'phaseIdle', pending: 'phasePending', announced: 'phaseAnnounced', firing: 'phaseFiring', done: 'phaseDone', expired: 'phaseExpired' };
const PHASE_ZH = { idle: '待机', pending: '确认中', announced: '已播报', firing: '命中中', done: '已完成', expired: '已过期' };
const CARD_ZH = {
  currentConditions: '当前', futureConditions: '未来 {minutes} 分钟内',
  joinOr: ' 或 ', joinAnd: ' 且 ',
  alertCondition: '{types}预警 ≥ {minLevel}', alertConditionAnyLevel: '{types}预警',
  anyAlertType: '任意', between: '介于', in: '属于', listSeparator: '、',
  aggMin: '最低', aggMax: '最高', aggAvg: '平均', aggIntegrate: '累计', sourceAnnotation: '（{source}）',
  precipitating: '正在降水', notPrecipitating: '无降水', day: '白天', night: '夜间',
  weatherCodeUnknown: '代码 {code}',
  waitingLocation: '待设置地点后试算', savedNoTrial: '已保存 · 暂无试算', degraded: '数据降级 · 请检查来源',
  currentMet: '当前命中', currentUnmet: '当前未命中', currentUnknown: '当前数据不足',
  trialResult: '试算：{verdict} · {warnings}', noWarnings: '无视野警告', warningCount: '{count} 条视野警告',
  created: '已创建', updated: '已更新', paused: '已暂停',
  horizonMinutes: '未来 {minutes} 分钟', forMinutes: '持续 {minutes} 分钟',
  activeHours: '{start}–{end} 生效', edgeTrigger: '仅转折触发',
  clearHoldMinutes: '转干确认 {minutes} 分钟', once: '仅提醒一次',
  leadMinutes: '提前 {minutes} 分钟预告', expiresAt: '有效至 {time}',
  expectedWindow: '预计 {window} 达标（持续 {minutes} 分钟）',
  moreWindows: '等 {count} 个时段', aggregateAnchored: '按累计窗口',
  detailsSummary: '更多参数（冷却 {minutes} 分钟 · 连续 {count} 次确认）',
  detailId: 'id: {id}', detailConfirmTicks: '连续确认 {count} 次',
  detailCooldown: '冷却 {minutes} 分钟', detailMessage: 'message: {message}',
  diagnosticLine: 'diagnostics: {text}', remainingWindow: '时段: {window}',
  emptyRules: '暂无监测规则', emptyEvaluation: '没有可试算的启用规则，或尚未设置地点',
  systemOverview: '系统状态概览', sourcesOnline: '{online}/{total} 源在线',
  sourceOnline: '在线', sourceOffline: '离线', sourceUnknown: '状态未知',
  sourceCalls: '今日 {calls} 次', sourceQuota: '配额 {calls}/{max}',
  rulesSummary: '共 {total} 条规则 · 启用 {enabled} 条',
  statusDetails: '最近通知与运行详情', coordinates: 'coordinates: {latitude}, {longitude}',
  lastTick: '最近评估 {time} · {duration} ms', noLocation: '尚未设置地点',
  evaluating: '评估中', stopped: '已停止', running: '运行中',
  feedbackEnabled: '{name}已启用', feedbackPaused: '{name}已暂停',
  feedbackLocation: '地点已设置为 {name} · {timeZone}',
  feedbackDeleted: '规则 {ruleId} 已删除', feedbackDeleteMissing: '规则不存在或已删除',
  feedbackTick: '评估完成 · {duration} ms · 触发 {count} 条播报',
  feedbackTickFailed: ' · {count} 条失败', feedbackTickSkipped: '无需评估：地点未设置或规则均已暂停',
  feedbackTestNotify: '测试通知已发送', toolFailed: '工具调用失败',
};

function cardText(t, key, params = {}) {
  if (t) return t(key, params);
  const template = CARD_ZH[key] || key;
  return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
}

function localized(t, key, fallback) {
  return t ? cardText(t, key) : fallback;
}

function numberText(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  const rounded = Number.isInteger(value) ? value : Number(value.toFixed(2));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function withUnit(text, unit) {
  if (!unit) return text;
  return unit === '%' || unit === '°' ? `${text}${unit}` : `${text} ${unit}`;
}

function scalarValue(variable, value, t) {
  const metadata = VARIABLE_METADATA[variable];
  if (!metadata) return { text: String(value), unit: '' };
  if (metadata.format === 'alertType') {
    const key = ALERT_TYPE_KEYS[value];
    return { text: key ? localized(t, key, ALERT_TYPE_LABELS[value]) : String(value), unit: '' };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return { text: String(value), unit: metadata.unit };
  if (metadata.format === 'probability') return { text: String(Math.round(value * 100)), unit: '%' };
  if (metadata.format === 'precipitating' && (value === 0 || value === 1)) {
    return { text: localized(t, value === 1 ? 'precipitating' : 'notPrecipitating', CARD_ZH[value === 1 ? 'precipitating' : 'notPrecipitating']), unit: '' };
  }
  if (metadata.format === 'dayNight' && (value === 0 || value === 1)) {
    return { text: localized(t, value === 1 ? 'day' : 'night', CARD_ZH[value === 1 ? 'day' : 'night']), unit: '' };
  }
  if (metadata.format === 'direction') {
    const index = Math.floor((((value % 360) + 360) % 360 + 22.5) / 45) % 8;
    const direction = localized(t, DIRECTION_KEYS[index], DIRECTION_LABELS[index]);
    return { text: `${withUnit(numberText(value), metadata.unit)}（${direction}）`, unit: '' };
  }
  if (metadata.format === 'weatherCode') {
    const code = Math.round(value);
    const text = Object.hasOwn(WMO_LABELS, code)
      ? localized(t, `weatherCode${code}`, WMO_LABELS[code])
      : cardText(t, 'weatherCodeUnknown', { code: numberText(value) });
    return { text, unit: '' };
  }
  if (metadata.format === 'alertLevel' && Number.isInteger(value) && value >= 0 && value <= 4) {
    return { text: localized(t, ALERT_LEVEL_KEYS[value], ALERT_LEVEL_LABELS[value]), unit: '' };
  }
  return { text: numberText(metadata.format === 'integer' ? Math.round(value) : value), unit: metadata.unit };
}

export function formatVariableValue(variable, value, t) {
  const scalar = scalarValue(variable, value, t);
  return withUnit(scalar.text, scalar.unit);
}

export function formatAlertLevel(value, t) {
  return formatVariableValue('alert_level', value, t);
}

export function phaseLabel(phase, t) {
  return PHASE_KEYS[phase] ? localized(t, PHASE_KEYS[phase], PHASE_ZH[phase]) : String(phase || '');
}

export function formatMetricClause(clause, t) {
  const metadata = VARIABLE_METADATA[clause.variable];
  const label = metadata ? (t ? cardText(t, clause.variable) : metadata.label) : String(clause.variable || '—');
  const aggregation = { min: 'aggMin', max: 'aggMax', avg: 'aggAvg', integrate: 'aggIntegrate' }[clause.agg];
  const prefix = aggregation ? cardText(t, aggregation) : '';
  const source = clause.source ? cardText(t, 'sourceAnnotation', { source: clause.source }) : '';
  const operator = clause.op === 'between' || clause.op === 'in' ? cardText(t, clause.op) : OPERATOR_LABELS[clause.op] || clause.op;
  if (clause.variable === 'is_precipitating' && clause.op === 'eq' && (clause.value === 0 || clause.value === 1)) {
    return `${prefix}${label} ${formatVariableValue(clause.variable, clause.value, t)}${source}`;
  }
  if ((clause.op === 'between' || clause.op === 'in') && Array.isArray(clause.value)) {
    const values = clause.value.map((value) => scalarValue(clause.variable, value, t));
    const separator = clause.op === 'between' ? '–' : cardText(t, 'listSeparator');
    const unit = values[0]?.unit || metadata?.unit || '';
    return `${prefix}${label} ${operator} ${withUnit(values.map((value) => value.text).join(separator), unit)}${source}`;
  }
  return `${prefix}${label} ${operator} ${formatVariableValue(clause.variable, clause.value, t)}${source}`;
}

export function formatAlertClause(clause, t) {
  const types = clause.types?.length
    ? clause.types.map((type) => formatVariableValue('alert_type', type, t)).join(cardText(t, 'listSeparator'))
    : cardText(t, 'anyAlertType');
  const text = clause.minLevel === undefined
    ? cardText(t, 'alertConditionAnyLevel', { types })
    : cardText(t, 'alertCondition', { types, minLevel: formatAlertLevel(clause.minLevel, t) });
  return `${text}${clause.source ? cardText(t, 'sourceAnnotation', { source: clause.source }) : ''}`;
}

export function naturalCondition(rule, t) {
  const clauses = (rule.clauses || []).map((clause) => {
    return clause.kind === 'alert' ? formatAlertClause(clause, t) : formatMetricClause(clause, t);
  });
  return clauses.join(rule.match === 'any' ? cardText(t, 'joinOr') : cardText(t, 'joinAnd'));
}

const FORMATTER_CACHE = new Map();

function dateParts(date, timeZone, options) {
  const key = `${timeZone}:${JSON.stringify(options)}`;
  let formatter = FORMATTER_CACHE.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
    if (FORMATTER_CACHE.size >= 64) FORMATTER_CACHE.clear();
    FORMATTER_CACHE.set(key, formatter);
  }
  return Object.fromEntries(formatter.formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function safeDateParts(date, timeZone, options) {
  try { return dateParts(date, timeZone || 'Asia/Shanghai', options); }
  catch { return dateParts(date, 'Asia/Shanghai', options); }
}

function validDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** Same-day HH:mm–HH:mm; cross-day windows carry an unambiguous MM-DD on both ends. */
export function formatTimeWindow(window, timeZone = 'Asia/Shanghai') {
  const start = validDate(window?.start);
  const end = validDate(window?.end);
  if (!start || !end) return '—';
  const timeOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const dayOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };
  const startTime = safeDateParts(start, timeZone, timeOptions);
  const endTime = safeDateParts(end, timeZone, timeOptions);
  const startDay = safeDateParts(start, timeZone, dayOptions);
  const endDay = safeDateParts(end, timeZone, dayOptions);
  const startClock = `${startTime.hour}:${startTime.minute}`;
  const endClock = `${endTime.hour}:${endTime.minute}`;
  const sameDay = startDay.year === endDay.year && startDay.month === endDay.month && startDay.day === endDay.day;
  if (sameDay) return `${startClock}–${endClock}`;
  return `${startDay.month}-${startDay.day} ${startClock}–${endDay.month}-${endDay.day} ${endClock}`;
}

export function formatLocalDateTime(value, timeZone = 'Asia/Shanghai') {
  const date = validDate(value);
  if (!date) return String(value || '—');
  const parts = safeDateParts(date, timeZone, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

const RAIN_VARIABLES = new Set([
  'precipitation_rate', 'precipitation_probability', 'precipitation_amount_1h',
  'snowfall_rate', 'is_precipitating', 'humidity',
]);

export function cardTheme({ rule, trial, phase, warnings } = {}) {
  if (trial?.assessment === true || phase === 'firing' || warnings?.length ||
      rule?.clauses?.some((clause) => clause.kind === 'alert')) return 'alert';
  if (rule?.clauses?.some((clause) => RAIN_VARIABLES.has(clause.variable) || /rain/i.test(clause.source || ''))) return 'rain';
  return 'clear';
}

export function ruleConstraints(rule, t, timeZone = 'Asia/Shanghai') {
  const broadcast = rule.broadcast || {};
  const constraints = [];
  if (rule.horizonMinutes > 0) constraints.push(cardText(t, 'horizonMinutes', { minutes: rule.horizonMinutes }));
  if (rule.forMinutes > 0) constraints.push(cardText(t, 'forMinutes', { minutes: rule.forMinutes }));
  if (broadcast.activeHours) constraints.push(cardText(t, 'activeHours', broadcast.activeHours));
  if (rule.triggerMode === 'edge') constraints.push(cardText(t, 'edgeTrigger'));
  if (rule.clearHoldMinutes > 0) constraints.push(cardText(t, 'clearHoldMinutes', { minutes: rule.clearHoldMinutes }));
  if (broadcast.mode === 'once') constraints.push(cardText(t, 'once'));
  if (broadcast.leadMinutes > 0) constraints.push(cardText(t, 'leadMinutes', { minutes: broadcast.leadMinutes }));
  if (broadcast.expiresAt) constraints.push(cardText(t, 'expiresAt', { time: formatLocalDateTime(broadcast.expiresAt, timeZone) }));
  return constraints;
}

export function trialWindowText(trial, t, timeZone = 'Asia/Shanghai') {
  const windows = trial?.windows;
  if (!Array.isArray(windows) || windows.length === 0) return '';
  const first = windows[0];
  const zone = trial?.timeZone || timeZone;
  const start = validDate(first.start);
  const end = validDate(first.end);
  const minutes = start && end ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000)) : 0;
  const parts = [cardText(t, 'expectedWindow', { window: formatTimeWindow(first, zone), minutes })];
  if (windows.length > 1) parts.push(cardText(t, 'moreWindows', { count: windows.length }));
  if (first.aggregateAnchored === true || trial.aggregateAnchored === true) parts.push(cardText(t, 'aggregateAnchored'));
  return parts.join(' · ');
}

function ruleStatus(rule, trial, phase, nextStep, t) {
  if (rule?.enabled === false) return { text: cardText(t, 'paused'), tone: 'paused' };
  if (trial?.assessment === true) return { text: cardText(t, 'currentMet'), tone: 'hit' };
  if (trial?.assessment === false) return { text: cardText(t, 'currentUnmet'), tone: 'idle' };
  if (trial && trial.assessment !== undefined) return { text: cardText(t, 'currentUnknown'), tone: 'info' };
  if (phase) return { text: phaseLabel(phase, t), tone: phase === 'firing' ? 'hit' : phase === 'announced' ? 'info' : phase === 'expired' ? 'paused' : 'idle' };
  if (nextStep) return { text: cardText(t, 'waitingLocation'), tone: 'info' };
  if (!trial) return { text: cardText(t, 'savedNoTrial'), tone: 'info' };
  return { text: cardText(t, 'currentUnknown'), tone: 'info' };
}

function detailLines(rule, trial, t, timeZone) {
  const broadcast = rule.broadcast || {};
  const details = [
    cardText(t, 'detailId', { id: rule.id }),
    cardText(t, 'detailConfirmTicks', { count: broadcast.confirmTicks ?? 0 }),
    cardText(t, 'detailCooldown', { minutes: broadcast.cooldownMinutes ?? 0 }),
  ];
  if (rule.message !== undefined) details.push(cardText(t, 'detailMessage', { message: rule.message }));
  for (const diagnostic of trial?.diagnostics || []) details.push(cardText(t, 'diagnosticLine', { text: diagnostic }));
  for (const window of trial?.windows?.slice(1) || []) details.push(cardText(t, 'remainingWindow', { window: formatTimeWindow(window, timeZone) }));
  return details;
}

export function dryRunCard(payload, t, options = {}) {
  if (!payload?.ok || !payload.rule || !('trial' in payload) && !('warnings' in payload)) return null;
  if (typeof options === 'string') options = { operation: options };
  const trial = payload.trial || null;
  const rule = payload.rule;
  const phase = options.phase || payload.state?.phase || '';
  const timeZone = trial?.timeZone || options.timeZone || 'Asia/Shanghai';
  const warningCount = payload.warnings?.length || 0;
  const verdictText = payload.nextStep ? cardText(t, 'waitingLocation') : !trial ? cardText(t, 'savedNoTrial') :
    trial.degraded ? cardText(t, 'degraded') : trial.assessment === true ? cardText(t, 'currentMet') :
      trial.assessment === false ? cardText(t, 'currentUnmet') : cardText(t, 'currentUnknown');
  const warningsText = warningCount ? cardText(t, 'warningCount', { count: warningCount }) : cardText(t, 'noWarnings');
  const guidance = [payload.nextStep, ...(payload.warnings || []), trial?.degraded ? cardText(t, 'degraded') : ''].filter(Boolean);
  return {
    kind: 'rule', id: rule.id, name: rule.name,
    opTag: options.operation ? cardText(t, options.operation === 'created' ? 'created' : 'updated') : '',
    theme: cardTheme({ rule, trial, phase, warnings: payload.warnings }),
    hit: trial?.assessment === true || phase === 'firing',
    status: ruleStatus(rule, trial, phase, payload.nextStep, t), phase,
    condition: naturalCondition(rule, t),
    constraints: ruleConstraints(rule, t, timeZone), metaLines: [],
    window: trialWindowText(trial, t, timeZone), guidance,
    detailsSummary: cardText(t, 'detailsSummary', { minutes: rule.broadcast?.cooldownMinutes ?? 0, count: rule.broadcast?.confirmTicks ?? 0 }),
    details: detailLines(rule, trial, t, timeZone),
    canToggle: options.canToggle === true,
    toggleRule: options.canToggle === true ? { id: rule.id, name: rule.name, enabled: rule.enabled, status: phase || 'idle' } : null,
    verdict: cardText(t, 'trialResult', { verdict: verdictText, warnings: warningsText }),
  };
}

export function evaluationCard(trial, t, context = {}) {
  if (!trial?.ruleId) return null;
  const reference = context.rules?.get(trial.ruleId);
  const rule = reference || { id: trial.ruleId, name: trial.ruleId, enabled: true, clauses: [] };
  const phase = reference?.status || reference?.phase || '';
  const timeZone = trial.timeZone || context.timeZone || 'Asia/Shanghai';
  const guidance = trial.degraded ? [cardText(t, 'degraded')] : [];
  const details = (trial.diagnostics || []).map((text) => cardText(t, 'diagnosticLine', { text }));
  for (const window of trial.windows?.slice(1) || []) details.push(cardText(t, 'remainingWindow', { window: formatTimeWindow(window, timeZone) }));
  return {
    kind: 'evaluation', id: trial.ruleId, name: rule.name || trial.ruleId,
    theme: cardTheme({ rule, trial, phase }), hit: trial.assessment === true || phase === 'firing',
    status: ruleStatus(rule, trial, phase, '', t), phase,
    condition: '', constraints: [], metaLines: [], window: trialWindowText(trial, t, timeZone),
    guidance, detailsSummary: cardText(t, 'statusDetails'), details,
    canToggle: false, toggleRule: null,
  };
}

export function statusCard(payload, t) {
  if (!payload || typeof payload !== 'object' || !payload.ruleSummary) return null;
  const location = payload.location;
  const timeZone = location?.timeZone || 'Asia/Shanghai';
  const sources = payload.sources || [];
  const online = sources.filter((source) => source.online === true).length;
  const sourceLines = sources.map((source) => {
    const state = source.online === true ? cardText(t, 'sourceOnline') : source.online === false ? cardText(t, 'sourceOffline') : cardText(t, 'sourceUnknown');
    const quota = source.maxCallsPerDay === undefined
      ? cardText(t, 'sourceCalls', { calls: source.callsToday ?? 0 })
      : cardText(t, 'sourceQuota', { calls: source.callsToday ?? 0, max: source.maxCallsPerDay });
    return `● ${source.sourceId} · ${state} · ${quota}`;
  });
  const phaseSummary = Object.entries(payload.ruleSummary.phases || {}).filter(([, count]) => count > 0)
    .map(([phase, count]) => `${phaseLabel(phase, t)} ${count}`).join(' · ');
  const details = [];
  if (location) details.push(cardText(t, 'coordinates', { latitude: location.latitude, longitude: location.longitude }));
  if (payload.lastTickAt) details.push(cardText(t, 'lastTick', { time: formatLocalDateTime(payload.lastTickAt, timeZone), duration: payload.lastTickDurationMs ?? 0 }));
  for (const notification of payload.recentNotifications || []) {
    details.push(`${formatLocalDateTime(notification.at, timeZone)} · ${notification.title || 'WeatherPing'} · ${notification.body || ''}`);
  }
  return {
    kind: 'status', id: 'weatherping-status', name: cardText(t, 'systemOverview'),
    theme: 'clear', hit: false,
    status: payload.ticking ? { text: cardText(t, 'evaluating'), tone: 'info' } :
      payload.disposed ? { text: cardText(t, 'stopped'), tone: 'paused' } :
        { text: cardText(t, 'sourcesOnline', { online, total: sources.length }), tone: online === sources.length ? 'idle' : 'info' },
    condition: location ? `${location.name || cardText(t, 'coordinates', { latitude: location.latitude, longitude: location.longitude })} · ${timeZone}` : cardText(t, 'noLocation'),
    constraints: sourceLines,
    metaLines: [[cardText(t, 'rulesSummary', { total: payload.ruleSummary.total || 0, enabled: payload.ruleSummary.enabled || 0 }), phaseSummary].filter(Boolean).join(' · ')],
    window: '', guidance: sources.filter((source) => source.lastError).map((source) => `${source.sourceId}: ${source.lastError}`),
    detailsSummary: cardText(t, 'statusDetails'), details, canToggle: false, toggleRule: null,
  };
}

function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n').trim();
}

const WEATHER_TOOLS = [
  'weatherping_rule_upsert', 'weatherping_rule_patch', 'weatherping_rules_list',
  'weatherping_evaluate', 'weatherping_status', 'weatherping_rule_toggle',
  'weatherping_set_location', 'weatherping_rule_delete', 'weatherping_tick', 'weatherping_test_notify',
];

function weatherToolName(name) {
  return WEATHER_TOOLS.find((tool) => String(name || '').endsWith(tool)) || '';
}

function parsedArguments(call) {
  if (typeof call?.arguments === 'object' && call.arguments !== null) return call.arguments;
  try { return JSON.parse(call?.arguments || '{}'); } catch { return {}; }
}

const TOOL_RESULT_CACHE = new WeakMap();

function readToolResult(entry, calls) {
  if (typeof entry === 'object' && entry !== null && TOOL_RESULT_CACHE.has(entry)) return TOOL_RESULT_CACHE.get(entry);
  const event = entry?.event;
  if (entry?.type !== 'event' || event?.type !== 'tool/result') return null;
  const message = event.data?.message;
  const call = calls.get(message?.toolCallId || message?.source?.callId);
  const tool = weatherToolName(call?.name);
  if (!tool) return null;
  const text = Array.isArray(message?.content) ? message.content.find((part) => part?.type === 'text')?.text : '';
  let result = null;
  try { result = { tool, call, payload: JSON.parse(text || 'null') }; } catch { /* malformed tool rows stay hidden */ }
  if (typeof entry === 'object' && entry !== null) TOOL_RESULT_CACHE.set(entry, result);
  return result;
}

function feedback(tool, text, tone = 'ok') {
  return [{ role: 'feedback', text, tag: tool, tone }];
}

/** Project every WeatherPing MCP result into cards or a lightweight feedback row. */
export function projectToolResult(tool, payload, t, context = {}, call = {}) {
  const rules = context.rules || new Map();
  const timeZone = context.timeZone || 'Asia/Shanghai';
  if (payload?.ok === false) {
    const error = typeof payload.error === 'string' ? payload.error : payload.error?.message;
    return feedback(tool, error || cardText(t, 'toolFailed'), 'error');
  }
  if (tool === 'weatherping_rule_upsert' || tool === 'weatherping_rule_patch') {
    const current = rules.get(payload?.rule?.id);
    const rule = payload?.rule ? { ...payload.rule, enabled: current?.enabled ?? payload.rule.enabled } : null;
    const card = rule ? dryRunCard({ ...payload, rule }, t, {
      operation: tool === 'weatherping_rule_upsert' ? 'created' : 'updated',
      phase: current?.status || payload.state?.phase, timeZone,
    }) : null;
    return card ? [{ role: 'dryrun', card }] : [];
  }
  if (tool === 'weatherping_rules_list') {
    if (!Array.isArray(payload) || payload.length === 0) return feedback(tool, cardText(t, 'emptyRules'), 'info');
    return payload.map((item) => {
      const current = rules.get(item.id);
      const rule = { ...item, enabled: current?.enabled ?? item.enabled };
      const card = dryRunCard({ ok: true, rule, warnings: [], trial: null }, t, {
        phase: current?.status || 'idle', timeZone, canToggle: true,
      });
      return { role: 'card', card };
    }).filter((row) => row.card);
  }
  if (tool === 'weatherping_evaluate') {
    if (!Array.isArray(payload) || payload.length === 0) return feedback(tool, cardText(t, 'emptyEvaluation'), 'info');
    return payload.map((trial) => ({ role: 'card', card: evaluationCard(trial, t, { rules, timeZone }) })).filter((row) => row.card);
  }
  if (tool === 'weatherping_status') {
    const card = statusCard(payload, t);
    return card ? [{ role: 'card', card }] : [];
  }
  if (tool === 'weatherping_rule_toggle') {
    return feedback(tool, cardText(t, payload.rule?.enabled ? 'feedbackEnabled' : 'feedbackPaused', { name: payload.rule?.name || payload.rule?.id || '—' }));
  }
  if (tool === 'weatherping_set_location') {
    const location = payload.location || {};
    return feedback(tool, cardText(t, 'feedbackLocation', { name: location.name || `${location.latitude}, ${location.longitude}`, timeZone: location.timeZone || timeZone }));
  }
  if (tool === 'weatherping_rule_delete') {
    const ruleId = payload?.ruleId || parsedArguments(call).ruleId || '—';
    return feedback(tool, payload?.deleted ? cardText(t, 'feedbackDeleted', { ruleId }) : cardText(t, 'feedbackDeleteMissing'), payload?.deleted ? 'ok' : 'info');
  }
  if (tool === 'weatherping_tick') {
    if (payload?.skipped) return feedback(tool, cardText(t, 'feedbackTickSkipped'), 'info');
    const text = cardText(t, 'feedbackTick', { duration: payload?.durationMs ?? 0, count: payload?.notified?.length || 0 }) +
      (payload?.failedRules?.length ? cardText(t, 'feedbackTickFailed', { count: payload.failedRules.length }) : '');
    return feedback(tool, text, payload?.failedRules?.length ? 'error' : 'ok');
  }
  if (tool === 'weatherping_test_notify') return feedback(tool, cardText(t, 'feedbackTestNotify'));
  return [];
}

/** Fold only the weather drawer’s visible rows from the authoritative log. */
export function projectSessionRows(entries, t, snapshot = EMPTY_SNAPSHOT) {
  const list = Array.isArray(entries) ? entries : [];
  const calls = new Map();
  for (const entry of list) {
    const event = entry?.event;
    if (entry?.type === 'event' && event?.type === 'tool/call') calls.set(event.data?.callId, event.data);
  }
  const context = { timeZone: snapshot?.timeZone || 'Asia/Shanghai', rules: new Map() };
  // Recover rule names and the location time zone from the durable session itself;
  // the ambient snapshot then supplies the newest enabled state and phase.
  for (const entry of list) {
    const result = readToolResult(entry, calls);
    if (!result) continue;
    const { tool, payload } = result;
    if (payload?.rule) context.rules.set(payload.rule.id, { ...context.rules.get(payload.rule.id), ...payload.rule, status: payload.state?.phase || context.rules.get(payload.rule.id)?.status });
    if (tool === 'weatherping_rules_list' && Array.isArray(payload)) {
      for (const rule of payload) context.rules.set(rule.id, { ...context.rules.get(rule.id), ...rule });
    }
    if (tool === 'weatherping_status') {
      for (const [id, state] of Object.entries(payload?.rules || {})) {
        context.rules.set(id, { ...context.rules.get(id), id, status: state?.phase || context.rules.get(id)?.status });
      }
    }
  }
  for (const rule of snapshot?.activeRules || []) context.rules.set(rule.id, { ...context.rules.get(rule.id), ...rule });
  // Replay location changes in event order; trial.timeZone takes precedence for
  // dry-run windows, while this zone covers older results and expiresAt.
  context.timeZone = snapshot?.timeZone || 'Asia/Shanghai';
  const projected = [];
  const liveAttempts = new Map();
  for (const entry of list) {
    if (!entry?.event) continue;
    const event = entry.event;
    const key = `${event.seq}-${event.type}`;
    try {
      if (entry.type === 'transient' && event.type === 'assistant/live-chunk') {
        const data = event.data;
        if (data?.chunk?.type !== 'text-delta' || typeof data.chunk.text !== 'string') continue;
        const attemptKey = `${data.turn}:${data.step}`;
        let attempt = liveAttempts.get(attemptKey);
        if (!attempt || attempt.attemptId !== data.attemptId) {
          if (attempt) projected.splice(projected.indexOf(attempt.row), 1);
          attempt = { attemptId: data.attemptId, blocks: new Map(), row: { key: `live-${data.attemptId}`, role: 'assistant', text: '', live: true } };
          liveAttempts.set(attemptKey, attempt);
          projected.push(attempt.row);
        }
        const index = data.chunk.index ?? 0;
        attempt.blocks.set(index, (attempt.blocks.get(index) || '') + data.chunk.text);
        attempt.row.text = [...attempt.blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, text]) => text).join('\n').trim();
        continue;
      }
      if (entry.type !== 'event') continue;
      if (event.type === 'user/message') {
        // `user/message` data IS the UserMessage; injected context shares the type under another source kind.
        const kind = event.data?.source?.kind;
        if (kind && kind !== 'user') continue;
        const text = messageText(event.data);
        if (text) projected.push({ key, role: 'user', text });
      }
      if (event.type === 'assistant/message') {
        const text = messageText(event.data?.message);
        const attemptKey = `${event.data?.turn}:${event.data?.step}`;
        const live = liveAttempts.get(attemptKey);
        if (live) {
          const index = projected.indexOf(live.row);
          if (text) projected[index] = { key, role: 'assistant', text };
          else projected.splice(index, 1);
          liveAttempts.delete(attemptKey);
        } else if (text) projected.push({ key, role: 'assistant', text });
      }
      if (event.type === 'tool/result') {
        const result = readToolResult(entry, calls);
        if (!result) continue;
        const location = result.tool === 'weatherping_status' || result.tool === 'weatherping_set_location' ? result.payload?.location : null;
        if (location?.timeZone) context.timeZone = location.timeZone;
        const items = projectToolResult(result.tool, result.payload, t, context, result.call);
        items.forEach((item, index) => projected.push({ ...item, key: `${key}-${index}` }));
      }
    } catch { /* A malformed event stays out of the compact drawer. */ }
  }
  // Cap raw content first, then fold each user message and every following
  // assistant/tool projection into one chronological flat turn.
  const turns = [];
  for (const row of projected.filter((row) => row.role !== 'assistant' || row.text).slice(-100)) {
    if (row.role === 'user' || turns.length === 0) {
      turns.push({ key: row.key, role: 'turn', user: row.role === 'user' ? { key: row.key, text: row.text } : null, items: [] });
    }
    if (row.role !== 'user') turns[turns.length - 1].items.push(row);
  }
  return turns;
}
