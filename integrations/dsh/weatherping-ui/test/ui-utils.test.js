import assert from 'node:assert/strict';
import test from 'node:test';
import en from '../locale/en.json' with { type: 'json' };
import {
  SseParser, STREAM_PATH, callWeatherApi, compactNotification, dryRunCard, namespaceSvg,
  orbTransitionDelay, projectSessionRows, resolveOrbState, subscribeWeather,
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
  assert.match(card.condition, /未来 60 分钟内.*降水强度.*0.2/);
  assert.equal(card.verdict, '试算：当前未命中 · 无视野警告');
  assert.equal(dryRunCard({ ok: true, deleted: true }), null);
});

test('dry-run cards use the DSH locale service for conditions and verdicts', () => {
  const translate = (key, params = {}) => en.ui[key].replace(/\{(\w+)\}/g, (match, name) => String(params[name] ?? match));
  const card = dryRunCard({ ok: true, rule, warnings: [], trial: { assessment: false, degraded: false } }, translate);
  assert.match(card.condition, /Within 60 minutes: Precipitation rate/);
  assert.equal(card.verdict, 'Trial: Currently not met · No horizon warnings');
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
