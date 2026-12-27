import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import test from 'node:test';
import { startWeatherPingServer } from '@weatherping/server';
import { apply } from '../index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

function mockContext() {
  const ctx = {
    effects: [],
    events: [],
    provided: {},
    logs: [],
    logger: {
      error: (message) => ctx.logs.push({ level: 'error', message: String(message) }),
      warn: (message) => ctx.logs.push({ level: 'warn', message: String(message) }),
    },
    effect(fn, label) {
      const cleanup = fn();
      ctx.effects.push({ label, cleanup });
      return cleanup;
    },
    on(name, listener) {
      ctx.events.push({ name, listener });
    },
    provide(name, value) {
      ctx.provided[name] = value;
    },
  };
  return ctx;
}

async function waitForRuntime(ctx, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ctx.provided.weatherpingRuntime) return ctx.provided.weatherpingRuntime;
    if (ctx.logs.some((entry) => entry.level === 'error')) {
      throw new Error(`daemon startup logged error: ${JSON.stringify(ctx.logs)}`);
    }
    await sleep(25);
  }
  throw new Error('weatherpingRuntime was not provided in time');
}

async function makeFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'weatherping-mcp-test-'));
  const configPath = join(dir, 'config.yaml');
  // 禁用外网拉源，测试只验证托管生命周期与参数透传
  await writeFile(configPath, 'sources:\n  - id: open-meteo\n    enabled: false\n', 'utf8');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, configPath };
}

test('registers via ctx.effect, forwards options and awaits daemon.stop() before cleanup resolves', async (t) => {
  const { dir, configPath } = await makeFixture(t);
  const port = await freePort();

  const ctx = mockContext();
  apply(ctx, { host: '127.0.0.1', port, dataDir: join(dir, 'd1'), config: configPath, token: 'runtime-secret' });
  t.after(() => ctx.effects[0]?.cleanup());
  assert.equal(ctx.effects.length, 1, 'daemon lifecycle must be registered synchronously via ctx.effect');
  assert.deepEqual(ctx.events, [], 'must not rely on nonexistent ready/dispose events');

  const facts = await waitForRuntime(ctx);
  assert.equal(facts.owned, true);
  assert.equal(facts.mcpUrl, `http://127.0.0.1:${port}/mcp`);
  assert.equal(facts.notificationsUrl, `http://127.0.0.1:${port}/v1/notifications/stream`);
  assert.deepEqual(facts.headers, { Authorization: 'Bearer runtime-secret' });
  assert.equal('token' in facts, false, 'runtime facts must expose headers, not plaintext token');

  const closing = ctx.effects[0].cleanup();
  assert.ok(closing && typeof closing.then === 'function', 'cleanup must return a Promise for Cordis to await');
  await closing;
  await assert.rejects(fetch(facts.healthUrl));

  // 热重载场景：上一个清理 Promise resolve 后立刻在同一端口重启，不应 EADDRINUSE
  const ctx2 = mockContext();
  apply(ctx2, { host: '127.0.0.1', port, config: configPath });
  const facts2 = await waitForRuntime(ctx2);
  assert.equal(facts2.owned, true);
  assert.equal(facts2.mcpUrl, `http://127.0.0.1:${port}/mcp`);
  assert.deepEqual(facts2.headers, {});
  assert.deepEqual(ctx2.logs, []);
  await ctx2.effects[0].cleanup();
  await assert.rejects(fetch(facts2.healthUrl));
});

test('cleanup invoked before startup settles still closes daemon and never provides service later', async (t) => {
  const { dir, configPath } = await makeFixture(t);
  const port = await freePort();

  const ctx = mockContext();
  apply(ctx, { host: '127.0.0.1', port, dataDir: join(dir, 'early'), config: configPath });
  const closing = ctx.effects[0].cleanup();
  assert.ok(closing && typeof closing.then === 'function');
  await closing;
  await sleep(200);

  assert.equal(ctx.provided.weatherpingRuntime, undefined);
  assert.deepEqual(ctx.logs, []);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/healthz`));
});

test('forwards mcpUrl and reuses an external daemon without owning or closing it', async (t) => {
  const { dir, configPath } = await makeFixture(t);
  const external = await startWeatherPingServer({ port: 0, dataDir: join(dir, 'external'), config: configPath, env: {} });
  try {
    const ctx = mockContext();
    apply(ctx, { mcpUrl: external.mcpUrl });
    const facts = await waitForRuntime(ctx);
    assert.equal(facts.owned, false);
    assert.equal(facts.mcpUrl, external.mcpUrl);

    await ctx.effects[0].cleanup();
    assert.equal((await fetch(external.healthUrl)).status, 200);
  } finally {
    await external.close();
  }
});
