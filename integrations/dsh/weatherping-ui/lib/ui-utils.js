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

const VARIABLE_LABELS = {
  temperature: '温度', apparent_temperature: '体感温度', humidity: '湿度',
  precipitation_rate: '降水强度', precipitation_probability: '降水概率', precipitation_amount_1h: '1 小时降水量',
  snowfall_rate: '降雪强度', is_precipitating: '降水', cloud_cover: '云量', wind_speed: '风速',
  wind_gust: '阵风', visibility: '能见度', pressure: '气压', uv_index: '紫外线', alert_level: '预警级别',
};
const OPERATOR_LABELS = { lt: '<', lte: '≤', gt: '>', gte: '≥', eq: '=', between: '介于', in: '属于' };
const CARD_ZH = {
  currentConditions: '当前', futureConditions: '未来 {minutes} 分钟内', weatherMetric: '天气指标',
  joinOr: ' 或 ', joinAnd: ' 且 ',
  alertCondition: '{types}预警 ≥ {minLevel} 级', between: '介于', in: '属于',
  waitingLocation: '待设置地点后试算', savedNoTrial: '已保存 · 暂无试算', degraded: '数据降级 · 请检查来源',
  currentMet: '当前命中', currentUnmet: '当前未命中', currentUnknown: '当前数据不足',
  trialResult: '试算：{verdict} · {warnings}', noWarnings: '无视野警告', warningCount: '{count} 条视野警告',
  temperature: '温度', apparent_temperature: '体感温度', humidity: '湿度', precipitation_rate: '降水强度',
  precipitation_probability: '降水概率', precipitation_amount_1h: '1 小时降水量', snowfall_rate: '降雪强度',
  is_precipitating: '降水', cloud_cover: '云量', wind_speed: '风速', wind_gust: '阵风', visibility: '能见度',
  pressure: '气压', uv_index: '紫外线', alert_level: '预警级别',
};

function cardText(t, key, params = {}) {
  if (t) return t(key, params);
  const template = CARD_ZH[key] || key;
  return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
}

export function naturalCondition(rule, t) {
  const clauses = (rule.clauses || []).map((clause) => {
    if (clause.kind === 'alert') return cardText(t, 'alertCondition', { types: clause.types?.join('/') || cardText(t, 'weatherMetric'), minLevel: clause.minLevel || 1 });
    const variable = cardText(t, clause.variable in CARD_ZH || VARIABLE_LABELS[clause.variable] ? clause.variable : 'weatherMetric');
    const value = Array.isArray(clause.value) ? clause.value.join('–') : clause.value;
    const operator = clause.op === 'between' || clause.op === 'in' ? cardText(t, clause.op) : OPERATOR_LABELS[clause.op] || clause.op;
    return `${variable} ${operator} ${value}`;
  });
  const horizon = rule.horizonMinutes > 0 ? cardText(t, 'futureConditions', { minutes: rule.horizonMinutes }) : cardText(t, 'currentConditions');
  const hours = rule.broadcast?.activeHours ? ` · ${rule.broadcast.activeHours.start}–${rule.broadcast.activeHours.end}` : '';
  return `${horizon}${clauses.join(rule.match === 'any' ? cardText(t, 'joinOr') : cardText(t, 'joinAnd'))}${hours}`;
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
