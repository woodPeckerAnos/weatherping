import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { apply } from '../index.js';
import { NotificationBridge } from '../lib/bridge.js';
import { notificationKey, SseParser } from '../lib/events.js';
import { desktopCommand } from '../lib/desktop.js';
import { daemonBaseUrl, notificationsUrl, resolveAuthHeaders } from '../lib/config.js';
import { promptSession } from '../lib/session.js';

const record = (ruleId = 'rain', at = '2026-12-21T07:00:00.000Z') => ({
  at, ruleId, level: 'met', title: '雨停提醒', body: '陶溪川雨停啦！', meta: {},
});

test('session prompt preserves DSH 0.3 calls and supplies the DSH 0.4 AbortSignal', async () => {
  const request = {
    requestId: 'weatherping-request', sessionId: 'weather-session', mode: 'queue',
    content: [{ type: 'text', text: 'Weather alert' }],
  };
  const signal = new AbortController().signal;
  const legacy = {
    async prompt(promptRequest) {
      assert.equal(arguments.length, 1);
      return { promptRequest };
    },
  };
  const modern = {
    async prompt(promptRequest, promptSignal) {
      assert.equal(arguments.length, 2);
      promptSignal.throwIfAborted();
      return { promptRequest, promptSignal };
    },
  };

  const legacyResult = await promptSession(legacy, request, signal);
  const modernResult = await promptSession(modern, request, signal);
  assert.equal(legacyResult.promptRequest, request);
  assert.equal(modernResult.promptRequest, request);
  assert.equal(modernResult.promptSignal, signal);
});

test('MCP URL is the shared source of truth for notifier daemon endpoints', () => {
  assert.equal(daemonBaseUrl(undefined), 'http://127.0.0.1:8790');
  assert.equal(daemonBaseUrl('http://localhost:9999/mcp?ignored=true'), 'http://localhost:9999');
  assert.equal(notificationsUrl('http://127.0.0.1:9999/mcp'), 'http://127.0.0.1:9999/v1/notifications/stream');
  assert.equal(notificationsUrl(undefined, 'http://example.invalid/events'), 'http://example.invalid/events');
});

test('SSE parser handles fragmented UTF-8, comments and multi-line data', () => {
  const events = [];
  const parser = new SseParser((event) => events.push(event));
  const text = ': keep-alive\r\n\r\nevent: notification\r\ndata: {"title":"陶溪川",\r\ndata: "ok":true}\r\n\r\n';
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  for (const byte of bytes) parser.push(decoder.decode(Uint8Array.of(byte), { stream: true }));
  parser.push(decoder.decode());
  parser.end();
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'notification');
  assert.deepEqual(JSON.parse(events[0].data), { title: '陶溪川', ok: true });
});

test('first ready is a baseline; reconnect backlog and live duplicates deliver once', async () => {
  const sent = [];
  const bridge = new NotificationBridge({ desktop: false }, {
    sendSession: async (notification) => { sent.push(notification.ruleId); },
    logger: { warn: () => undefined, info: () => undefined },
  });
  bridge.acceptEvent({ event: 'ready', data: JSON.stringify({ recentNotifications: [record('old')] }) });
  await bridge.delivery;
  assert.deepEqual(sent, []);

  bridge.acceptEvent({ event: 'notification', data: JSON.stringify(record('new')) });
  bridge.acceptEvent({ event: 'notification', data: JSON.stringify(record('new')) });
  await bridge.delivery;
  assert.deepEqual(sent, ['new']);

  bridge.acceptEvent({ event: 'ready', data: JSON.stringify({ recentNotifications: [record('new'), record('old')] }) });
  await bridge.delivery;
  assert.deepEqual(sent, ['new']);
  bridge.acceptEvent({ event: 'ready', data: JSON.stringify({ recentNotifications: [record('missed'), record('new')] }) });
  await bridge.delivery;
  assert.deepEqual(sent, ['new', 'missed']);
  assert.equal(notificationKey(record('new')), notificationKey(record('new')));
  await bridge.stop();
});

test('a transient desktop failure retries before marking the event delivered', async () => {
  let calls = 0;
  const warnings = [];
  const bridge = new NotificationBridge({ desktop: true, retryDelayMs: 250 }, {
    platform: 'darwin',
    sendDesktop: async () => {
      calls += 1;
      if (calls === 1) throw new Error('temporary osascript failure');
    },
    logger: { warn: (message) => warnings.push(message), info: () => undefined },
  });
  bridge.accept(record('retry'));
  assert.equal(bridge.pending.size, 1);
  await bridge.delivery;
  assert.equal(calls, 2);
  assert.equal(bridge.pending.size, 0);
  assert.equal(bridge.seen.size, 1);
  assert.match(warnings[0], /attempt 1\/3 failed/);
  assert.equal(bridge.accept(record('retry')), false);
  await bridge.stop();
});

test('exhausted delivery stays eligible instead of entering the delivered set', async () => {
  let calls = 0;
  const bridge = new NotificationBridge({ desktop: true, retryDelayMs: 250 }, {
    platform: 'darwin',
    sendDesktop: async () => { calls += 1; throw new Error('unavailable'); },
    logger: { warn: () => undefined, info: () => undefined },
  });
  bridge.accept(record('failed'));
  await bridge.delivery;
  assert.equal(calls, 3);
  assert.equal(bridge.pending.size, 0);
  assert.equal(bridge.seen.size, 0);
  await bridge.stop();
});

test('desktop commands pass notification text as inert argv on macOS and Windows', () => {
  const message = { title: '雨停 "提醒"', body: '正文；$(不要执行)' };
  const mac = desktopCommand(message, 'darwin');
  assert.equal(mac.command, '/usr/bin/osascript');
  assert.deepEqual(mac.args.slice(-2), [message.title, message.body]);
  assert.ok(!mac.args.join(' ').includes('display notification 雨停'));
  const windows = desktopCommand(message, 'win32');
  assert.equal(windows.command, 'powershell.exe');
  assert.deepEqual(windows.args.slice(-4), ['-Title', message.title, '-Body', message.body]);
  assert.ok(!windows.args.includes('-ExecutionPolicy'));
  assert.match(windows.args.join('\n'), /CreateTextNode/);
  assert.throws(() => desktopCommand(message, 'linux'), /unsupported/);
});

test('mute suppresses desktop delivery without waking an optional session or replaying later', async () => {
  let now = 1000;
  const desktop = [];
  const session = [];
  const bridge = new NotificationBridge({ desktop: true }, {
    platform: 'darwin', now: () => now,
    sendDesktop: async (notification) => { desktop.push(notification.ruleId); },
    sendSession: async (notification) => { session.push(notification.ruleId); },
    logger: { warn: () => undefined, info: () => undefined },
  });
  bridge.muteFor(60);
  bridge.accept(record('muted'));
  await bridge.delivery;
  assert.deepEqual(desktop, []);
  assert.deepEqual(session, ['muted']);
  bridge.accept(record('deduped'));
  await bridge.delivery;
  assert.deepEqual(session, ['muted', 'deduped']);
  assert.equal(bridge.accept(record('muted')), false);
  bridge.unmute();
  bridge.accept(record('audible'));
  await bridge.delivery;
  assert.deepEqual(desktop, ['audible']);
  await bridge.stop();
});

test('resolveAuthHeaders prioritizes explicit headers, then token, then tokenEnv / default env', () => {
  const env = { WEATHERPING_MCP_TOKEN: 'env-token', CUSTOM_WP_TOKEN: 'custom-env-token' };
  assert.deepEqual(
    resolveAuthHeaders({ headers: { Authorization: 'Bearer from-headers' }, token: 'cfg-token', tokenEnv: 'CUSTOM_WP_TOKEN' }, env),
    { authorization: 'Bearer from-headers' },
  );
  assert.deepEqual(
    resolveAuthHeaders({ headers: { authorization: 'Bearer runtime', 'x-tenant': 'wp' }, token: 'cfg-token' }, env),
    { authorization: 'Bearer runtime', 'x-tenant': 'wp' },
  );
  // An explicit empty headers object (e.g. runtime without a token) disables token/env auth fallback.
  assert.deepEqual(resolveAuthHeaders({ headers: {} }, env), {});

  assert.deepEqual(resolveAuthHeaders({ token: 'cfg-token', tokenEnv: 'CUSTOM_WP_TOKEN' }, env), {
    authorization: 'Bearer cfg-token',
  });
  assert.deepEqual(resolveAuthHeaders({ token: '', tokenEnv: 'CUSTOM_WP_TOKEN' }, env), {});
  assert.deepEqual(resolveAuthHeaders({ tokenEnv: 'CUSTOM_WP_TOKEN' }, env), {
    authorization: 'Bearer custom-env-token',
  });
  assert.deepEqual(resolveAuthHeaders({ tokenEnv: 'MISSING_TOKEN_ENV' }, env), {});
  assert.deepEqual(resolveAuthHeaders({}, env), { authorization: 'Bearer env-token' });
  assert.deepEqual(resolveAuthHeaders({}, {}), {});
});

test('bridge SSE connections use resolved headers on connect and reconnect without leaking stale tokens', async () => {
  const calls = [];
  const env = { WEATHERPING_MCP_TOKEN: 'stale-env-token', CUSTOM_WP_TOKEN: 'stale-custom-token' };
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: new Headers(init.headers), raw: init.headers });
    return new Response('event: ready\ndata: {"recentNotifications":[]}\n\n', {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    });
  };

  const explicit = new NotificationBridge({
    endpoint: 'http://daemon.test/v1/notifications/stream',
    headers: { Authorization: 'Bearer explicit-token', 'x-client': 'notifier' },
    token: 'config-secret',
    tokenEnv: 'CUSTOM_WP_TOKEN',
  }, { fetch: fetchImpl, env, desktop: false, logger: { warn: () => undefined, info: () => undefined } });
  await explicit.connect();
  await explicit.connect(); // reconnect uses the same resolved headers
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, 'http://daemon.test/v1/notifications/stream');
    assert.equal(call.headers.get('accept'), 'text/event-stream');
    assert.equal(call.headers.get('authorization'), 'Bearer explicit-token');
    assert.equal(call.headers.get('x-client'), 'notifier');
    assert.ok(!JSON.stringify(call.raw).includes('stale-env-token'));
    assert.ok(!JSON.stringify(call.raw).includes('stale-custom-token'));
    assert.ok(!JSON.stringify(call.raw).includes('config-secret'));
  }

  calls.length = 0;
  const nonBearer = new NotificationBridge({
    endpoint: 'http://daemon.test/v1/notifications/stream',
    headers: { 'x-api-key': 'key-only' },
  }, { fetch: fetchImpl, env, desktop: false, logger: { warn: () => undefined, info: () => undefined } });
  await nonBearer.connect();
  assert.equal(calls[0].headers.get('authorization'), null);
  assert.equal(calls[0].headers.get('x-api-key'), 'key-only');
  assert.equal(calls[0].headers.get('accept'), 'text/event-stream');

  calls.length = 0;
  const legacyToken = new NotificationBridge({ token: 'legacy-cfg' }, { fetch: fetchImpl, env, desktop: false });
  const legacyTokenEnv = new NotificationBridge({ tokenEnv: 'CUSTOM_WP_TOKEN' }, { fetch: fetchImpl, env, desktop: false });
  const legacyDefaultEnv = new NotificationBridge({}, { fetch: fetchImpl, env, desktop: false });
  const legacyNoAuth = new NotificationBridge({}, { fetch: fetchImpl, env: {}, desktop: false });
  await legacyToken.connect();
  await legacyTokenEnv.connect();
  await legacyDefaultEnv.connect();
  await legacyNoAuth.connect();
  assert.deepEqual(calls.map((call) => call.headers.get('authorization')), [
    'Bearer legacy-cfg', 'Bearer stale-custom-token', 'Bearer stale-env-token', null,
  ]);
  assert.ok(calls.every((call) => call.headers.get('accept') === 'text/event-stream'));
});

async function startRecordingSseServer() {
  const requests = [];
  const waiters = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    for (const waiter of waiters.splice(0)) {
      if (requests.length >= waiter.count) waiter.resolve();
      else waiters.push(waiter);
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('event: ready\ndata: {"recentNotifications":[]}\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    requests,
    waitFor: (count) => requests.length >= count
      ? Promise.resolve()
      : new Promise((resolve) => waiters.push({ count, resolve })),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function hostContext() {
  const cleanups = [];
  return {
    ctx: {
      logger: { warn: () => undefined, info: () => undefined, error: () => undefined },
      get: () => undefined,
      provide: () => undefined,
      effect: (fn) => { const cleanup = fn(); cleanups.push(cleanup); return cleanup; },
    },
    dispose: async () => {
      for (const cleanup of cleanups.splice(0)) await cleanup?.();
    },
  };
}

test('notifier apply honors config.headers over config.token and env, and keeps legacy defaults otherwise', async (t) => {
  const server = await startRecordingSseServer();
  const envKeys = ['WEATHERPING_EVENTS_URL', 'WEATHERPING_MCP_TOKEN', 'WEATHERPING_MCP_URL'];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  process.env.WEATHERPING_EVENTS_URL = `${server.baseUrl}/v1/notifications/stream`;
  process.env.WEATHERPING_MCP_TOKEN = 'stale-process-env-token';
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.dispose();
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await server.close();
  });

  const first = hostContext();
  hosts.push(first);
  apply(first.ctx, {
    headers: { Authorization: 'Bearer apply-headers-token' },
    token: 'apply-config-token',
    tokenEnv: 'MISSING_CUSTOM_ENV',
    desktop: false,
    reconnectDelayMs: 60000,
  });
  await server.waitFor(1);
  await first.dispose();

  const second = hostContext();
  hosts.push(second);
  apply(second.ctx, { token: 'apply-only-token', desktop: false, reconnectDelayMs: 60000 });
  await server.waitFor(2);
  await second.dispose();

  const third = hostContext();
  hosts.push(third);
  apply(third.ctx, { desktop: false, reconnectDelayMs: 60000 });
  await server.waitFor(3);
  await third.dispose();

  assert.equal(server.requests.length, 3);
  assert.deepEqual(server.requests.map((req) => req.headers.authorization), [
    'Bearer apply-headers-token', 'Bearer apply-only-token', 'Bearer stale-process-env-token',
  ]);
  assert.ok(server.requests.every((req) => req.url === '/v1/notifications/stream'));
});
