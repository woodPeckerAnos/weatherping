import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoutes } from '../index.js';
import {
  DaemonError, callDaemonTool, daemonBaseUrl, officePresetRules, resolveDaemonConfig,
} from '../lib/daemon.js';

const daemon = { mcpUrl: 'http://127.0.0.1:8790/mcp', baseUrl: 'http://127.0.0.1:8790', token: 'secret' };

function route(routes, path, method) {
  const found = routes.find((candidate) => candidate.path === path && candidate.methods.includes(method));
  assert.ok(found, `missing ${method} ${path}`);
  return found;
}

function request(path, method, body) {
  const url = `http://dsh.internal${path}`;
  if (body === undefined) return new Request(url, { method });
  return new Request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function toolResult(value, isError = false) {
  return Response.json({ jsonrpc: '2.0', id: 'one', result: { content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError } : {}) } });
}

test('one environment variable resolves the daemon address and keeps the token on the Host', () => {
  assert.deepEqual(resolveDaemonConfig({}, {}), {
    mcpUrl: 'http://127.0.0.1:8790/mcp', baseUrl: 'http://127.0.0.1:8790', token: '',
  });
  assert.deepEqual(resolveDaemonConfig({}, { WEATHERPING_MCP_URL: 'http://localhost:9999/mcp?x=1', WEATHERPING_MCP_TOKEN: 'env' }), {
    mcpUrl: 'http://localhost:9999/mcp?x=1', baseUrl: 'http://localhost:9999', token: 'env',
  });
  // An explicit empty token disables authentication; an omitted token inherits the environment.
  assert.deepEqual(resolveDaemonConfig({ mcpUrl: 'http://127.0.0.1:60968/mcp', token: '' }, { WEATHERPING_MCP_TOKEN: 'env' }), {
    mcpUrl: 'http://127.0.0.1:60968/mcp', baseUrl: 'http://127.0.0.1:60968', token: '',
  });
  assert.equal(resolveDaemonConfig({ mcpUrl: 'http://127.0.0.1:60968/mcp' }, { WEATHERPING_MCP_TOKEN: 'env' }).token, 'env');
  assert.equal(daemonBaseUrl('http://localhost:9999/mcp?ignored=true#hash'), 'http://localhost:9999');
});

test('explicit MCP calls carry the bearer token and classify tool and transport failures', async () => {
  let seen;
  const payload = await callDaemonTool({
    mcpUrl: daemon.mcpUrl, token: 'secret', name: 'weatherping_rule_toggle', args: { id: 'rain', enabled: false },
    fetcher: async (url, init) => { seen = { url, init }; return toolResult({ ok: true, rule: { id: 'rain' } }); },
  });
  assert.equal(payload.ok, true);
  assert.equal(seen.url, daemon.mcpUrl);
  assert.equal(seen.init.headers.authorization, 'Bearer secret');
  assert.equal(JSON.parse(seen.init.body).params.name, 'weatherping_rule_toggle');

  await assert.rejects(
    callDaemonTool({ mcpUrl: daemon.mcpUrl, name: 'weatherping_rule_toggle', fetcher: async () => toolResult({ ok: false, error: '规则 rain 不存在' }, true) }),
    (error) => error instanceof DaemonError && error.status === 422 && /规则 rain 不存在/.test(error.message),
  );
  await assert.rejects(
    callDaemonTool({ mcpUrl: daemon.mcpUrl, name: 'weatherping_rule_toggle', fetcher: async () => { throw new Error('ECONNREFUSED'); } }),
    (error) => error instanceof DaemonError && /不可达/.test(error.message),
  );
});

test('the stream route relays daemon SSE with the Host token and never exposes it downstream', async () => {
  let seen;
  const routes = createRoutes(daemon, {
    fetch: async (url, init) => {
      seen = { url, init };
      return new Response('event: ready\ndata: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const response = await route(routes, '/api/weatherping/stream', 'GET').fetch(request('/api/weatherping/stream', 'GET'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.equal(await response.text(), 'event: ready\ndata: {}\n\n');
  assert.equal(seen.url, 'http://127.0.0.1:8790/v1/notifications/stream');
  assert.equal(seen.init.headers.authorization, 'Bearer secret');
  assert.equal(JSON.stringify([...response.headers.keys()]).includes('authorization'), false);

  const unreachable = createRoutes(daemon, { fetch: async () => { throw new Error('ECONNREFUSED'); } });
  const failed = await route(unreachable, '/api/weatherping/stream', 'GET').fetch(request('/api/weatherping/stream', 'GET'));
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /不可达/);
});

test('the toggle route validates its body and forwards exactly one rule toggle', async () => {
  const calls = [];
  const routes = createRoutes(daemon, { fetch: async (url, init) => { calls.push(JSON.parse(init.body)); return toolResult({ ok: true, rule: { id: 'rain', enabled: false } }); } });
  const invalid = await route(routes, '/api/weatherping/rule/toggle', 'POST').fetch(request('/api/weatherping/rule/toggle', 'POST', { id: 'rain' }));
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 0);
  const response = await route(routes, '/api/weatherping/rule/toggle', 'POST').fetch(request('/api/weatherping/rule/toggle', 'POST', { id: 'rain', enabled: false }));
  assert.deepEqual(await response.json(), { ok: true, rule: { id: 'rain', enabled: false } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, { name: 'weatherping_rule_toggle', arguments: { id: 'rain', enabled: false } });
});

test('the preset route creates exactly the two office monitors and reports partial progress', async () => {
  const calls = [];
  const routes = createRoutes(daemon, { fetch: async (url, init) => { calls.push(JSON.parse(init.body).params); return toolResult({ ok: true }); } });
  const response = await route(routes, '/api/weatherping/preset', 'POST').fetch(request('/api/weatherping/preset', 'POST', {}));
  assert.deepEqual(await response.json(), { ok: true, created: ['突雨关窗', '大风提醒'] });
  assert.deepEqual(calls.map((call) => call.name), ['weatherping_rule_upsert', 'weatherping_rule_upsert']);
  assert.deepEqual(calls.map((call) => call.arguments), officePresetRules());
  assert.equal(officePresetRules().length, 2);

  const failing = createRoutes(daemon, { fetch: async () => toolResult({ ok: false, error: '地点未设置' }, true) });
  const failed = await route(failing, '/api/weatherping/preset', 'POST').fetch(request('/api/weatherping/preset', 'POST', {}));
  assert.equal(failed.status, 422);
  assert.deepEqual(await failed.json(), { error: '地点未设置', created: [] });
});

test('the mute route drives the notifier service and stays honest when no bridge is installed', async () => {
  const notifier = {
    mutedUntil: 0,
    muteFor: (minutes) => { notifier.mutedUntil = 1000 + minutes * 60_000; return { mutedUntil: notifier.mutedUntil }; },
    unmute: () => { notifier.mutedUntil = 0; return { mutedUntil: 0 }; },
    snapshot: () => ({ mutedUntil: notifier.mutedUntil }),
  };
  const routes = createRoutes(daemon, { getNotifier: () => notifier });
  const current = await route(routes, '/api/weatherping/mute', 'GET').fetch(request('/api/weatherping/mute', 'GET'));
  assert.deepEqual(await current.json(), { ok: true, desktop: true, mutedUntil: 0 });
  const muted = await route(routes, '/api/weatherping/mute', 'POST').fetch(request('/api/weatherping/mute', 'POST', { muted: true, minutes: 60 }));
  assert.deepEqual(await muted.json(), { ok: true, desktop: true, mutedUntil: 3_601_000 });
  const invalid = await route(routes, '/api/weatherping/mute', 'POST').fetch(request('/api/weatherping/mute', 'POST', { muted: true, minutes: 0 }));
  assert.equal(invalid.status, 400);
  const unmuted = await route(routes, '/api/weatherping/mute', 'POST').fetch(request('/api/weatherping/mute', 'POST', { muted: false }));
  assert.deepEqual(await unmuted.json(), { ok: true, desktop: true, mutedUntil: 0 });

  const without = createRoutes(daemon);
  const absent = await route(without, '/api/weatherping/mute', 'GET').fetch(request('/api/weatherping/mute', 'GET'));
  assert.deepEqual(await absent.json(), { ok: true, desktop: false, mutedUntil: null });
  const local = await route(without, '/api/weatherping/mute', 'POST').fetch(request('/api/weatherping/mute', 'POST', { muted: true }));
  assert.deepEqual(await local.json(), { ok: true, desktop: false, mutedUntil: null });
});

test('an unexpected route failure answers with JSON instead of rejecting into the DSH bridge', async () => {
  const routes = createRoutes(daemon, { getNotifier: () => { throw new Error('service unavailable'); } });
  const response = await route(routes, '/api/weatherping/mute', 'GET').fetch(request('/api/weatherping/mute', 'GET'));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'service unavailable' });
});
