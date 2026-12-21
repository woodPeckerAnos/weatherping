import assert from 'node:assert/strict';
import test from 'node:test';
import { NotificationBridge } from '../lib/bridge.js';
import { notificationKey, SseParser } from '../lib/events.js';
import { desktopCommand } from '../lib/desktop.js';
import { daemonBaseUrl, notificationsUrl } from '../lib/config.js';

const record = (ruleId = 'rain', at = '2026-12-21T07:00:00.000Z') => ({
  at, ruleId, level: 'met', title: '雨停提醒', body: '陶溪川雨停啦！', meta: {},
});

test('MCP URL is the shared source of truth for notifier daemon endpoints', () => {
  assert.equal(daemonBaseUrl(undefined), 'http://127.0.0.1:8787');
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
