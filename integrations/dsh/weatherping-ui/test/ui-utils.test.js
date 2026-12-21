import assert from 'node:assert/strict';
import test from 'node:test';
import en from '../locale/en.json' with { type: 'json' };
import {
  SseParser, STREAM_PATH, VARIABLE_METADATA, callWeatherApi, compactNotification, dryRunCard,
  formatAlertClause, formatMetricClause, formatTimeWindow, formatVariableValue, namespaceSvg,
  orbTransitionDelay, phaseLabel, projectSessionRows, resolveOrbState, subscribeWeather,
} from '../lib/ui-utils.js';

const snapshot = {
  configured: true, stale: false, sourcePrimary: 'hardware', sourceLabel: '本地实时',
  condition: { orbState: 'rain-light', label: '小雨', tempC: 18 }, activeRules: [{ id: 'rain', enabled: true }],
};

test('client applies connection priority', () => {
  assert.equal(resolveOrbState(snapshot, true), 'rain-light');
  assert.equal(resolveOrbState(snapshot, false), 'offline');
  assert.equal(resolveOrbState({ ...snapshot, stale: true }, true), 'offline');
  assert.equal(resolveOrbState({ ...snapshot, configured: false }, false), 'standby');
});

test('only non-alert sky transitions use the 30-second debounce', () => {
  assert.equal(orbTransitionDelay('cloudy'), 30_000);
  assert.equal(orbTransitionDelay('clear-night'), 30_000);
  assert.equal(orbTransitionDelay('rain-light'), 0);
  assert.equal(orbTransitionDelay('rain-heavy'), 0);
  assert.equal(orbTransitionDelay('offline'), 0);
});

test('notification pills are one short Unicode-safe line', () => {
  const text = compactNotification({ title: '突雨关窗', body: '办公室窗户还开着，请记得及时关闭窗户' });
  assert.equal(Array.from(text).length, 18);
  assert.ok(!text.includes('\n'));
});

test('inline SVG ids and every reference are namespaced per occurrence', () => {
  const output = namespaceSvg('<svg><defs><clipPath id="wp-a"><circle/></clipPath></defs><g clip-path="url(#wp-a)"/></svg>', 'one');
  assert.match(output, /id="one-wp-a"/);
  assert.match(output, /url\(#one-wp-a\)/);
  assert.ok(!output.includes('url(#wp-a)'));
});

test('browser SSE parser handles fragmented snapshot and notification events', () => {
  const events = [];
  const parser = new SseParser((event) => events.push(event));
  const input = 'event: weather_snapshot\r\ndata: {"configured":false}\r\n\r\nevent: notification\ndata: {"title":"雨"}\n\n';
  for (const character of input) parser.push(character);
  assert.deepEqual(events.map((event) => event.event), ['weather_snapshot', 'notification']);
  assert.equal(JSON.parse(events[1].data).title, '雨');
});

test('control actions post to the same-origin Host route without a daemon token', async () => {
  let request;
  const payload = await callWeatherApi({
    path: '/api/weatherping/rule/toggle', body: { id: 'rain', enabled: false },
    fetcher: async (url, init) => {
      request = { url, init };
      return Response.json({ ok: true, rule: { id: 'rain', enabled: false } });
    },
  });
  assert.equal(payload.ok, true);
  assert.equal(request.url, '/api/weatherping/rule/toggle');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(request.init.body), { id: 'rain', enabled: false });
  await assert.rejects(
    callWeatherApi({ path: '/api/weatherping/rule/toggle', fetcher: async () => Response.json({ error: '规则 rain 不存在' }, { status: 422 }) }),
    /规则 rain 不存在/,
  );
});

const rule = {
  id: 'rain', name: '突雨关窗', enabled: true, match: 'all', horizonMinutes: 60,
  clauses: [{ kind: 'metric', variable: 'precipitation_rate', op: 'gte', value: 0.2 }],
  broadcast: { activeHours: { start: '08:00', end: '20:00' } },
};

test('upsert and patch results project to a three-line confirmation card', () => {
  const card = dryRunCard({ ok: true, rule, warnings: [], trial: { assessment: false, degraded: false } });
  assert.equal(card.name, '突雨关窗');
  assert.equal(card.condition, '降水强度 ≥ 0.2 mm/h');
  assert.equal(card.verdict, '试算：当前未命中 · 无视野警告');
  assert.equal(dryRunCard({ ok: true, deleted: true }), null);
});

test('dry-run cards use the DSH locale service for conditions and verdicts', () => {
  const translate = (key, params = {}) => en.ui[key].replace(/\{(\w+)\}/g, (match, name) => String(params[name] ?? match));
  const card = dryRunCard({ ok: true, rule, warnings: [], trial: { assessment: false, degraded: false } }, translate);
  assert.equal(card.condition, 'Precipitation rate ≥ 0.2 mm/h');
  assert.equal(card.verdict, 'Trial: Currently not met · No horizon warnings');
});

test('29 display metadata entries cover every core variable and alert types without generic fallbacks', () => {
  const samples = {
    temperature: 20, apparent_temperature: 21.2, dew_point: 12, humidity: 65,
    precipitation_rate: 0.2, precipitation_probability: 0.256, precipitation_amount_1h: 3.2,
    snowfall_rate: 1.5, is_precipitating: 1, cloud_cover: 80, wind_speed: 8,
    wind_gust: 13, wind_direction: 180, pressure: 1012, visibility: 12.5, uv_index: 6,
    aqi_cn: 82, aqi_us: 91, aqi_eu: 54, pm2_5: 35.5, pm10: 80,
    o3: 120, no2: 40, so2: 8, co: 900, is_day: 1, weather_code: 61, alert_level: 2,
    alert_type: 'rainstorm',
  };
  assert.deepEqual(Object.keys(VARIABLE_METADATA), Object.keys(samples));
  assert.equal(Object.keys(VARIABLE_METADATA).length, 29);
  for (const [variable, metadata] of Object.entries(VARIABLE_METADATA)) {
    const output = variable === 'alert_type'
      ? formatVariableValue(variable, samples[variable])
      : formatMetricClause({ kind: 'metric', variable, op: 'eq', value: samples[variable] });
    assert.ok(!output.includes('天气指标'), variable);
    assert.ok(!output.includes('undefined'), variable);
    if (variable !== 'alert_type') assert.ok(output.includes(metadata.label), `${variable}: ${output}`);
  }
  assert.equal(formatVariableValue('temperature', 20), '20 °C');
  assert.equal(formatVariableValue('humidity', 65), '65%');
  assert.equal(formatVariableValue('precipitation_probability', 0.256), '26%');
  assert.equal(formatVariableValue('o3', 120), '120 µg/m³');
});

test('enum values, direction, WMO codes and historical alert types use semantic labels', () => {
  assert.equal(formatMetricClause({ variable: 'is_precipitating', op: 'eq', value: 1 }), '降水状态 正在降水');
  assert.equal(formatMetricClause({ variable: 'is_precipitating', op: 'eq', value: 0 }), '降水状态 无降水');
  assert.equal(formatVariableValue('is_day', 1), '白天');
  assert.equal(formatVariableValue('is_day', 0), '夜间');
  assert.equal(formatVariableValue('wind_direction', 0), '0°（北）');
  assert.equal(formatVariableValue('wind_direction', 225), '225°（西南）');
  assert.equal(formatVariableValue('wind_direction', 360), '360°（北）');
  assert.equal(formatVariableValue('weather_code', 95), '雷暴');
  assert.equal(formatVariableValue('weather_code', 42), '代码 42');
  assert.deepEqual([0, 1, 2, 3, 4].map((level) => formatVariableValue('alert_level', level)), ['无预警', '蓝色', '黄色', '橙色', '红色']);
  assert.equal(formatAlertClause({ kind: 'alert', types: ['rainstorm', 'typhoon', '自定义'], minLevel: 2 }), '暴雨、台风、自定义预警 ≥ 黄色');
});

test('operators, aggregation and source annotations produce precise conditions', () => {
  assert.equal(formatMetricClause({ variable: 'temperature', op: 'between', value: [5, 32] }), '气温 介于 5–32 °C');
  assert.equal(formatMetricClause({ variable: 'is_day', op: 'in', value: [0, 1] }), '昼夜 属于 夜间、白天');
  assert.equal(formatMetricClause({ variable: 'precipitation_rate', op: 'gte', value: 0.2, agg: 'integrate', source: 'home-rain' }), '累计降水强度 ≥ 0.2 mm/h（home-rain）');
  assert.equal(formatMetricClause({ variable: 'temperature', op: 'gte', value: 35, agg: 'max' }), '最高气温 ≥ 35 °C');
  assert.equal(formatMetricClause({ variable: 'humidity', op: 'lte', value: 60, agg: 'min' }), '最低相对湿度 ≤ 60%');
  assert.equal(formatMetricClause({ variable: 'wind_speed', op: 'lt', value: 3, agg: 'avg' }), '平均风速 < 3 m/s');
});

test('phase labels and location-time-zone windows cover all six states and cross-day ranges', () => {
  assert.deepEqual(['idle', 'pending', 'announced', 'firing', 'done', 'expired'].map((phase) => phaseLabel(phase)), ['待机', '确认中', '已播报', '命中中', '已完成', '已过期']);
  assert.equal(formatTimeWindow({ start: '2026-12-22T01:00:00Z', end: '2026-12-22T02:30:00Z' }, 'Asia/Shanghai'), '09:00–10:30');
  assert.equal(formatTimeWindow({ start: '2026-12-22T15:30:00Z', end: '2026-12-22T16:30:00Z' }, 'Asia/Shanghai'), '12-22 23:30–12-23 00:30');
  assert.equal(formatTimeWindow({ start: '2026-07-01T13:00:00Z', end: '2026-07-01T14:00:00Z' }, 'America/New_York'), '09:00–10:00');
});

test('weather drawer folds durable messages and pairs tool calls with results', () => {
  const result = { ok: true, rule, warnings: ['预告不足'], trial: { assessment: true, degraded: false } };
  const rows = projectSessionRows([
    { type: 'event', event: { seq: 1, type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '关窗提醒' }] } } },
    { type: 'event', event: { seq: 2, type: 'user/message', data: { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' }, content: [{ type: 'text', text: '<system-reminder>…</system-reminder>' }] } } },
    { type: 'event', event: { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'mcp__weatherping__weatherping_rule_upsert', arguments: '{}' } } },
    { type: 'event', event: { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: JSON.stringify(result) }] } } } },
    { type: 'event', event: { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已创建并完成试算。' }] } } } },
    { type: 'transient', event: { seq: 5, type: 'assistant/live-chunk', data: { chunk: {} } } },
    { type: 'event', event: { seq: 6, type: 'user/message', data: { role: 'user', source: { kind: 'user' } } } },
  ]);
  assert.deepEqual(rows.map((row) => row.role), ['turn']);
  assert.equal(rows[0].user.text, '关窗提醒');
  assert.deepEqual(rows[0].items.map((row) => row.role), ['dryrun', 'assistant']);
  assert.match(rows[0].items[0].card.verdict, /1 条视野警告/);
});

test('session projection keeps assistant text and cards in event order within each turn', () => {
  const result = { ok: true, rule, warnings: [], trial: { assessment: false, degraded: false } };
  const entries = [
    { type: 'event', event: { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '先检查规则。' }] } } } },
    { type: 'event', event: { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一条' }] } } },
    { type: 'event', event: { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '创建前说明' }] } } } },
    { type: 'event', event: { seq: 4, type: 'tool/call', data: { callId: 'c1', name: 'weatherping_rule_upsert' } } },
    { type: 'event', event: { seq: 5, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: JSON.stringify(result) }] } } } },
    { type: 'event', event: { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '创建后补充' }] } } } },
    { type: 'event', event: { seq: 7, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二条' }] } } },
  ];
  const turns = projectSessionRows(entries);
  assert.deepEqual(turns.map((turn) => turn.user?.text ?? null), [null, '第一条', '第二条']);
  assert.deepEqual(turns[1].items.map((item) => item.role), ['assistant', 'dryrun', 'assistant']);
  assert.deepEqual(turns[1].items.filter((item) => item.role === 'assistant').map((item) => item.text), ['创建前说明', '创建后补充']);
});

test('weather subscription uses the Host route, reports disconnect and reconnects', async () => {
  let attempts = 0;
  const requests = [];
  let stop = () => {};
  let resolveRestored;
  const restored = new Promise((resolve) => { resolveRestored = resolve; });
  const connections = [];
  const seen = [];
  stop = subscribeWeather({
    retryDelayMs: 1,
    fetcher: async (url, init) => {
      attempts += 1;
      requests.push({ url, headers: init.headers });
      const state = attempts === 1 ? snapshot : { ...snapshot, condition: { ...snapshot.condition, orbState: 'rain-heavy' } };
      return new Response(`event: ready\ndata: {}\n\nevent: weather_snapshot\ndata: ${JSON.stringify(state)}\n\n`);
    },
    onConnectionChange: (connected) => connections.push(connected),
    onSnapshot: (value) => {
      seen.push(value.condition.orbState);
      if (value.condition.orbState === 'rain-heavy') { resolveRestored(); stop(); }
    },
  });
  await Promise.race([restored, new Promise((_, reject) => setTimeout(() => reject(new Error('reconnect timeout')), 1000))]);
  assert.deepEqual(seen, ['rain-light', 'rain-heavy']);
  assert.ok(connections.includes(false));
  assert.equal(connections.at(-1), true);
  assert.ok(attempts >= 2);
  assert.ok(requests.every((request) => request.url === STREAM_PATH));
  assert.ok(requests.every((request) => request.headers.authorization === undefined));
});
