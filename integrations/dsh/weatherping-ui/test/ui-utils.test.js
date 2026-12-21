import assert from 'node:assert/strict';
import test from 'node:test';
import en from '../locale/en.json' with { type: 'json' };
import {
  SseParser, STREAM_PATH, VARIABLE_METADATA, callWeatherApi, cardTheme, compactNotification, dryRunCard,
  evaluationCard, formatAlertClause, formatMetricClause, formatTimeWindow, formatVariableValue, namespaceSvg,
  orbTransitionDelay, phaseLabel, projectSessionRows, projectToolResult, resolveOrbState, statusCard,
  sameModelSelection, shouldSubmitEnter, subscribeWeather, trialWindowText,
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

test('Enter submission ignores active IME composition and keyCode 229', () => {
  assert.equal(shouldSubmitEnter({ key: 'Enter', isComposing: false }), true);
  assert.equal(shouldSubmitEnter({ key: 'Enter', isComposing: true }), false);
  assert.equal(shouldSubmitEnter({ key: 'Enter', keyCode: 229 }), false);
  assert.equal(shouldSubmitEnter({ key: ' ', isComposing: false }), false);
});

test('model selection equality includes provider, model and explicit reasoning effort', () => {
  const selected = { provider: 'deepseek', model: 'deepseek-v4-flash', reasoningEffort: 'max' };
  assert.equal(sameModelSelection(selected, { ...selected }), true);
  assert.equal(sameModelSelection(selected, { ...selected, reasoningEffort: 'low' }), false);
  assert.equal(sameModelSelection(selected, { provider: 'deepseek', model: 'deepseek-v4-flash' }), false);
  assert.equal(sameModelSelection(selected, { ...selected, provider: 'other' }), false);
  assert.equal(sameModelSelection(null, selected), false);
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

test('unified dry-run card keeps constraints, first window, guidance and diagnostics visible in the model', () => {
  const fullRule = {
    ...rule, forMinutes: 20, triggerMode: 'edge', clearHoldMinutes: 5, message: '{{name}} {{start}}',
    broadcast: { mode: 'once', leadMinutes: 10, confirmTicks: 2, cooldownMinutes: 30, activeHours: { start: '08:00', end: '20:00' }, expiresAt: '2027-01-01T00:00:00Z' },
  };
  const trial = {
    assessment: true, degraded: true, diagnostics: ['home-rain: fallback'],
    windows: [
      { start: '2026-12-22T01:00:00Z', end: '2026-12-22T01:43:00Z', aggregateAnchored: true },
      { start: '2026-12-22T03:00:00Z', end: '2026-12-22T03:20:00Z' },
    ],
  };
  const card = dryRunCard({ ok: true, rule: fullRule, warnings: ['预测视野不足'], nextStep: '下一步', trial }, undefined, { operation: 'created' });
  assert.equal(card.opTag, '已创建');
  assert.equal(card.theme, 'alert');
  assert.equal(card.hit, true);
  assert.deepEqual(card.constraints.slice(0, 7), [
    '未来 60 分钟', '持续 20 分钟', '08:00–20:00 生效', '仅转折触发',
    '转干确认 5 分钟', '仅提醒一次', '提前 10 分钟预告',
  ]);
  assert.match(card.constraints[7], /^有效至 2027-01-01 08:00$/);
  assert.equal(card.window, '预计 09:00–09:43 达标（持续 43 分钟） · 等 2 个时段 · 按累计窗口');
  assert.deepEqual(card.guidance, ['下一步', '预测视野不足', '数据降级 · 请检查来源']);
  assert.ok(card.details.some((line) => line.includes('id: rain')));
  assert.ok(card.details.some((line) => line.includes('连续确认 2 次')));
  assert.ok(card.details.some((line) => line.includes('冷却 30 分钟')));
  assert.ok(card.details.some((line) => line.includes('message: {{name}} {{start}}')));
  assert.ok(card.details.some((line) => line.includes('home-rain: fallback')));
  assert.ok(card.details.some((line) => line.includes('11:00–11:20')));
});

test('card theme follows hit and alert precedence, then precipitation and clear fallback', () => {
  const rainRule = { clauses: [{ kind: 'metric', variable: 'humidity' }] };
  assert.equal(cardTheme({ rule: rainRule, trial: { assessment: true } }), 'alert');
  assert.equal(cardTheme({ rule: rainRule, phase: 'firing' }), 'alert');
  assert.equal(cardTheme({ rule: { clauses: [{ kind: 'alert' }] } }), 'alert');
  assert.equal(cardTheme({ rule: rainRule }), 'rain');
  assert.equal(cardTheme({ rule: { clauses: [{ kind: 'metric', variable: 'wind_speed', source: 'home-rain' }] } }), 'rain');
  assert.equal(cardTheme({ rule: { clauses: [{ kind: 'metric', variable: 'wind_speed' }] } }), 'clear');
  assert.equal(cardTheme({ rule: rainRule, warnings: ['降级'] }), 'alert');
});

test('rules list projects independent cards with current phase and zero-token toggle state', () => {
  const rules = new Map([['rain', { ...rule, name: '当前规则', status: 'firing', enabled: true }]]);
  const rows = projectToolResult('weatherping_rules_list', [rule], undefined, { rules, timeZone: 'Asia/Shanghai' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, 'card');
  assert.equal(rows[0].card.name, '突雨关窗');
  assert.equal(rows[0].card.status.text, '命中中');
  assert.equal(rows[0].card.status.tone, 'hit');
  assert.equal(rows[0].card.theme, 'alert');
  assert.equal(rows[0].card.canToggle, true);
  assert.equal(rows[0].card.toggleRule.enabled, true);
  const empty = projectToolResult('weatherping_rules_list', []);
  assert.deepEqual(empty.map((row) => [row.role, row.text]), [['feedback', '暂无监测规则']]);
});

test('evaluation cards reverse lookup names and show only concise trial information', () => {
  const trial = {
    ruleId: 'rain', assessment: false, degraded: true, diagnostics: ['caiyun: stale'],
    windows: [{ start: '2026-12-22T01:00:00Z', end: '2026-12-22T01:20:00Z' }],
  };
  const card = evaluationCard(trial, undefined, { rules: new Map([['rain', { ...rule, status: 'pending' }]]) });
  assert.equal(card.name, '突雨关窗');
  assert.equal(card.kind, 'evaluation');
  assert.equal(card.condition, '');
  assert.equal(card.status.text, '当前未命中');
  assert.equal(card.window, '预计 09:00–09:20 达标（持续 20 分钟）');
  assert.deepEqual(card.guidance, ['数据降级 · 请检查来源']);
  assert.match(card.details[0], /caiyun: stale/);
  assert.equal(trialWindowText({ windows: [] }), '');
  assert.deepEqual(projectToolResult('weatherping_evaluate', [])[0].text, '没有可试算的启用规则，或尚未设置地点');
});

test('status projects one clear overview with source quota, phases and folded notifications', () => {
  const card = statusCard({
    disposed: false, ticking: false,
    location: { name: '家', latitude: 31.2, longitude: 121.5, timeZone: 'Asia/Shanghai' },
    lastTickAt: '2026-12-22T01:00:00Z', lastTickDurationMs: 118,
    sources: [
      { sourceId: 'caiyun', online: true, callsToday: 12, maxCallsPerDay: 400, lastError: null },
      { sourceId: 'home-rain', online: false, callsToday: 0, lastError: 'sensor offline' },
    ],
    ruleSummary: { total: 2, enabled: 1, phases: { idle: 1, pending: 0, announced: 0, firing: 1, done: 0, expired: 0 } },
    recentNotifications: [{ at: '2026-12-22T00:58:00Z', title: '突雨关窗', body: '请关窗' }],
  });
  assert.equal(card.theme, 'clear');
  assert.equal(card.condition, '家 · Asia/Shanghai');
  assert.equal(card.status.text, '1/2 源在线');
  assert.match(card.constraints[0], /caiyun.*在线.*12\/400/);
  assert.match(card.constraints[1], /home-rain.*离线/);
  assert.match(card.metaLines[0], /共 2 条规则.*待机 1.*命中中 1/);
  assert.deepEqual(card.guidance, ['home-rain: sensor offline']);
  assert.ok(card.details.some((line) => line.includes('08:58') && line.includes('突雨关窗')));
});

test('toggle, location, delete, tick and test notification stay lightweight feedback', () => {
  const cases = [
    ['weatherping_rule_toggle', { ok: true, rule: { id: 'rain', name: '突雨关窗', enabled: false } }, {}, '突雨关窗已暂停'],
    ['weatherping_set_location', { ok: true, location: { name: '家', timeZone: 'Asia/Shanghai' } }, {}, '地点已设置为 家 · Asia/Shanghai'],
    ['weatherping_rule_delete', { deleted: true }, { arguments: '{"ruleId":"rain"}' }, '规则 rain 已删除'],
    ['weatherping_tick', { durationMs: 118, notified: ['rain'], failedRules: [] }, {}, '评估完成 · 118 ms · 触发 1 条播报'],
    ['weatherping_test_notify', { ok: true }, {}, '测试通知已发送'],
  ];
  for (const [tool, payload, call, expected] of cases) {
    const rows = projectToolResult(tool, payload, undefined, {}, call);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, 'feedback');
    assert.equal(rows[0].text, expected);
    assert.equal(rows[0].tag, tool);
  }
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

test('real DSH live chunks stream text and settle without duplication around tool cards', () => {
  const result = { ok: true, rule, warnings: [], trial: { assessment: false, degraded: false } };
  const user = { type: 'event', event: { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '创建规则' }] } } };
  const live = [
    { type: 'transient', event: { seq: 1.5, type: 'assistant/live-chunk', data: { attemptId: 'a1', turn: 1, step: 0, chunk: { type: 'text-delta', index: 0, text: '**正在' } } } },
    { type: 'transient', event: { seq: 1.6, type: 'assistant/live-chunk', data: { attemptId: 'a1', turn: 1, step: 0, chunk: { type: 'reasoning-delta', index: 1, text: '不显示' } } } },
    { type: 'transient', event: { seq: 1.7, type: 'assistant/live-chunk', data: { attemptId: 'a1', turn: 1, step: 0, chunk: { type: 'text-delta', index: 0, text: '创建**' } } } },
  ];
  const call = { type: 'event', event: { seq: 3, type: 'tool/call', data: { callId: 'c1', name: 'weatherping_rule_upsert', arguments: '{}' } } };
  const toolResult = { type: 'event', event: { seq: 4, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: JSON.stringify(result) }] } } } };
  const streaming = projectSessionRows([user, ...live, call, toolResult]);
  assert.deepEqual(streaming[0].items.map((item) => item.role), ['assistant', 'dryrun']);
  assert.equal(streaming[0].items[0].text, '**正在创建**');
  assert.equal(streaming[0].items[0].live, true);

  const durable = { type: 'event', event: { seq: 2, type: 'assistant/message', data: { turn: 1, step: 0, message: { content: [{ type: 'text', text: '**正在创建**' }] } } } };
  const nextLive = { type: 'transient', event: { seq: 4.5, type: 'assistant/live-chunk', data: { attemptId: 'a2', turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '已完成。' } } } };
  const nextDurable = { type: 'event', event: { seq: 5, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '已完成。' }] } } } };
  const settled = projectSessionRows([user, ...live, durable, call, toolResult, nextLive, nextDurable]);
  assert.deepEqual(settled[0].items.map((item) => item.role), ['assistant', 'dryrun', 'assistant']);
  assert.deepEqual(settled[0].items.filter((item) => item.role === 'assistant').map((item) => item.text), ['**正在创建**', '已完成。']);
  assert.equal(settled[0].items.filter((item) => item.live).length, 0);
});

test('multiple streamed text blocks retain their index boundaries at settlement', () => {
  const rows = projectSessionRows([
    { type: 'transient', event: { seq: 1.5, type: 'assistant/live-chunk', data: { attemptId: 'a1', turn: 1, step: 0, chunk: { type: 'text-delta', index: 0, text: '第一段' } } } },
    { type: 'transient', event: { seq: 1.6, type: 'assistant/live-chunk', data: { attemptId: 'a1', turn: 1, step: 0, chunk: { type: 'text-delta', index: 1, text: '第二段' } } } },
    { type: 'event', event: { seq: 2, type: 'assistant/message', data: { turn: 1, step: 0, message: { content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }] } } } },
  ]);
  assert.equal(rows[0].items.length, 1);
  assert.equal(rows[0].items[0].text, '第一段\n第二段');
});

test('trial and current snapshot time zones prevent Shanghai-only window formatting', () => {
  const window = { start: '2026-07-01T13:00:00Z', end: '2026-07-01T14:00:00Z' };
  assert.equal(trialWindowText({ timeZone: 'America/New_York', windows: [window] }), '预计 09:00–10:00 达标（持续 60 分钟）');
  const trial = { ruleId: 'rain', assessment: false, degraded: false, diagnostics: [], windows: [window] };
  const historical = evaluationCard({ ...trial, timeZone: 'America/New_York' }, undefined, { timeZone: 'Asia/Shanghai' });
  assert.equal(historical.window, '预计 09:00–10:00 达标（持续 60 分钟）');
  const entries = [
    { type: 'event', event: { seq: 1, type: 'tool/call', data: { callId: 'e1', name: 'weatherping_evaluate', arguments: '{}' } } },
    { type: 'event', event: { seq: 2, type: 'tool/result', data: { message: { toolCallId: 'e1', content: [{ type: 'text', text: JSON.stringify([trial]) }] } } } },
  ];
  const rows = projectSessionRows(entries, undefined, { timeZone: 'America/New_York', activeRules: [{ ...rule, status: 'idle' }] });
  assert.equal(rows[0].items[0].card.window, '预计 09:00–10:00 达标（持续 60 分钟）');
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
