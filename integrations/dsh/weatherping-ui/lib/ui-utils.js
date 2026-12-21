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
  currentConditions: '当前', futureConditions: '未来 {minutes} 分钟内', weatherMetric: '天气指标',
  joinOr: ' 或 ', joinAnd: ' 且 ',
  alertCondition: '{types}预警 ≥ {minLevel}', alertConditionAnyLevel: '{types}预警',
  anyAlertType: '任意', between: '介于', in: '属于', listSeparator: '、',
  aggMin: '最低', aggMax: '最高', aggAvg: '平均', aggIntegrate: '累计', sourceAnnotation: '（{source}）',
  precipitating: '正在降水', notPrecipitating: '无降水', day: '白天', night: '夜间',
  weatherCodeUnknown: '代码 {code}',
  waitingLocation: '待设置地点后试算', savedNoTrial: '已保存 · 暂无试算', degraded: '数据降级 · 请检查来源',
  currentMet: '当前命中', currentUnmet: '当前未命中', currentUnknown: '当前数据不足',
  trialResult: '试算：{verdict} · {warnings}', noWarnings: '无视野警告', warningCount: '{count} 条视野警告',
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
  const label = metadata ? (t ? cardText(t, clause.variable) : metadata.label) : String(clause.variable || cardText(t, 'weatherMetric'));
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

function dateParts(date, timeZone, options) {
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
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

export function dryRunCard(payload, t) {
  if (!payload?.ok || !payload.rule || !('trial' in payload) && !('warnings' in payload)) return null;
  const trial = payload.trial;
  const warningCount = payload.warnings?.length || 0;
  const verdict = payload.nextStep ? cardText(t, 'waitingLocation') : !trial ? cardText(t, 'savedNoTrial') :
    trial.degraded ? cardText(t, 'degraded') : trial.assessment === true ? cardText(t, 'currentMet') :
      trial.assessment === false ? cardText(t, 'currentUnmet') : cardText(t, 'currentUnknown');
  const warnings = warningCount ? cardText(t, 'warningCount', { count: warningCount }) : cardText(t, 'noWarnings');
  return {
    id: payload.rule.id,
    name: payload.rule.name,
    condition: naturalCondition(payload.rule, t),
    verdict: cardText(t, 'trialResult', { verdict, warnings }),
  };
}

function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n').trim();
}

/** Fold only the weather drawer’s visible rows from the authoritative log. */
export function projectSessionRows(entries, t) {
  const list = Array.isArray(entries) ? entries : [];
  const calls = new Map();
  for (const entry of list) {
    const event = entry?.event;
    if (entry?.type === 'event' && event?.type === 'tool/call') calls.set(event.data?.callId, event.data?.name);
  }
  const projected = [];
  for (const entry of list) {
    if (entry?.type !== 'event' || !entry.event) continue;
    const event = entry.event;
    const key = `${event.seq}-${event.type}`;
    try {
      if (event.type === 'user/message') {
        // `user/message` data IS the UserMessage; injected context shares the type under another source kind.
        const kind = event.data?.source?.kind;
        if (kind && kind !== 'user') continue;
        const text = messageText(event.data);
        if (text) projected.push({ key, role: 'user', text });
      }
      if (event.type === 'assistant/message') {
        const text = messageText(event.data?.message);
        if (text) projected.push({ key, role: 'assistant', text });
      }
      if (event.type === 'tool/result') {
        const message = event.data?.message;
        const callId = message?.toolCallId || message?.source?.callId;
        const name = calls.get(callId) || '';
        if (!name.endsWith('weatherping_rule_upsert') && !name.endsWith('weatherping_rule_patch')) continue;
        const text = message.content.find((part) => part.type === 'text')?.text;
        const card = dryRunCard(JSON.parse(text || 'null'), t);
        if (card) projected.push({ key, role: 'dryrun', card });
      }
    } catch { /* A malformed event stays out of the compact drawer. */ }
  }
  // Cap raw content first, then fold each user message and every following
  // assistant/tool projection into one chronological flat turn.
  const turns = [];
  for (const row of projected.slice(-100)) {
    if (row.role === 'user' || turns.length === 0) {
      turns.push({ key: row.key, role: 'turn', user: row.role === 'user' ? { key: row.key, text: row.text } : null, items: [] });
    }
    if (row.role !== 'user') turns[turns.length - 1].items.push(row);
  }
  return turns;
}
