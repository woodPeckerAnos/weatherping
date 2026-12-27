import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ENV } from "./env.js";
import { connectWeatherPingServer, ensureWeatherPingServer, startWeatherPingServer } from "./starter.js";
import type { Args, WeatherPingRuntime } from "./starter.js";

interface Cleanup { after(fn: () => unknown): void }
type FetchImpl = typeof fetch;

const realFetch: FetchImpl = globalThis.fetch;

function mockFetch(context: Cleanup, impl: FetchImpl): void {
  globalThis.fetch = impl;
  context.after(() => { globalThis.fetch = realFetch; });
}

/** 关闭默认 open-meteo 拉源的配置，避免 scheduler 首轮 tick 发外网请求导致 daemon.close() 等待。 */
const QUIET_SOURCES_YAML = ["sources:", "  - id: open-meteo", "    enabled: false", ""].join("\n");

async function quietFixture(context: Cleanup) {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-starter-quiet-"));
  const configPath = join(directory, "config.yaml");
  await writeFile(configPath, QUIET_SOURCES_YAML, "utf8");
  const runtimes: WeatherPingRuntime[] = [];
  context.after(async () => {
    await Promise.allSettled(runtimes.map((runtime) => runtime.close()));
    await rm(directory, { recursive: true, force: true });
  });
  return {
    directory,
    configPath,
    track(runtime: WeatherPingRuntime): WeatherPingRuntime {
      runtimes.push(runtime);
      return runtime;
    }
  };
}

function healthBody(): Record<string, unknown> {
  return {
    ok: true,
    uptimeSeconds: 1.5,
    disposed: false,
    ticking: false,
    location: null,
    lastTickAt: null,
    lastTickDurationMs: null,
    sources: [],
    rules: {},
    ruleSummary: { total: 0, enabled: 0, phases: { idle: 0, pending: 0, announced: 0, firing: 0, done: 0, expired: 0 } },
    recentNotifications: []
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function requestUrl(input: Parameters<FetchImpl>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

async function listen(server: Server, port = 0): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("expected TCP address");
  return address.port;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

async function getFreePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

/** 随机端口 + 临时数据目录 + 空 env，测试之间互不影响，也不会读到宿主机的 WEATHERPING_*。 */
async function start(context: Cleanup, args: Partial<Args>): Promise<WeatherPingRuntime> {
  const dataDir = await mkdtemp(join(tmpdir(), "weatherping-starter-"));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const runtime = await startWeatherPingServer({ port: 0, dataDir, env: {}, ...args });
  context.after(() => runtime.close());
  return runtime;
}

function state(runtime: WeatherPingRuntime, token?: string): Promise<Response> {
  return fetch(runtime.stateUrl, token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } });
}

test("explicit token is the single value the daemon enforces and the runtime reports", async (context) => {
  const runtime = await start(context, { token: "explicit" });
  assert.equal(runtime.token, "explicit");
  assert.equal((await state(runtime)).status, 401);
  assert.equal((await state(runtime, "wrong")).status, 401);
  assert.equal((await state(runtime, "explicit")).status, 200);
  const mcp = await fetch(runtime.mcpUrl, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}"
  });
  assert.equal(mcp.status, 401);
});

test("environment token is inherited and an explicit token wins over it", async (context) => {
  const inherited = await start(context, { env: { [ENV.mcpToken]: "from-env" } });
  assert.equal(inherited.token, "from-env");
  assert.equal((await state(inherited)).status, 401);
  assert.equal((await state(inherited, "from-env")).status, 200);

  const explicit = await start(context, { token: "explicit", env: { [ENV.mcpToken]: "from-env" } });
  assert.equal(explicit.token, "explicit");
  assert.equal((await state(explicit, "from-env")).status, 401);
  assert.equal((await state(explicit, "explicit")).status, 200);
});

test("the daemon keeps the caller's environment for source and ingest tokens", async (context) => {
  const runtime = await start(context, {
    token: "explicit",
    env: { [ENV.caiyunToken]: "caiyun-secret", [ENV.homeRainToken]: "rain-secret" }
  });
  const ingest = (token?: string) => fetch(`${runtime.baseUrl}/v1/ingest/home-rain`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` })
    },
    body: JSON.stringify({ is_precipitating: 1 })
  });
  assert.equal((await ingest()).status, 401);
  assert.equal((await ingest("rain-secret")).status, 200);
});

test("ensure reuses a running daemon without owning it and reports the same token", async (context) => {
  const owned = await start(context, { token: "explicit" });
  const port = Number(new URL(owned.mcpUrl).port);
  const reused = await ensureWeatherPingServer({ host: "127.0.0.1", port, token: "explicit", env: {} });
  assert.equal(reused.owned, false);
  assert.equal(reused.token, "explicit");
  assert.equal(reused.mcpUrl, owned.mcpUrl);
  await reused.close();
  assert.equal((await state(owned, "explicit")).status, 200);
});

test("connectWeatherPingServer defaults to configured host/port from args or env", async (context) => {
  const fixture = await quietFixture(context);
  const daemon = fixture.track(await startWeatherPingServer({
    config: fixture.configPath, host: "127.0.0.1", port: 0, dataDir: join(fixture.directory, "data"), env: {}
  }));
  const port = Number(new URL(daemon.mcpUrl).port);
  assert.notEqual(port, 8790);

  const viaArgs = await connectWeatherPingServer({ host: "127.0.0.1", port, env: {} });
  await viaArgs.close();

  const viaEnv = await connectWeatherPingServer({
    env: { [ENV.host]: "127.0.0.1", [ENV.port]: String(port) }
  });
  await viaEnv.close();

  // args.host/port 优先于 env 中的 host/port
  const viaOverride = await connectWeatherPingServer({
    host: "127.0.0.1",
    port,
    env: { [ENV.host]: "127.0.0.1", [ENV.port]: "1" }
  });
  await viaOverride.close();

  // 显式 mcpUrl 优先于 host/port
  const viaMcpUrl = await connectWeatherPingServer({
    mcpUrl: daemon.mcpUrl,
    host: "127.0.0.1",
    port: 1,
    env: {}
  });
  await viaMcpUrl.close();

  // host 为 0.0.0.0（通配监听）时，默认连接地址经 toClientHost 归一化为 127.0.0.1
  const wildcard = fixture.track(await startWeatherPingServer({
    config: fixture.configPath,
    host: "0.0.0.0",
    port: 0,
    token: "wildcard-secret",
    dataDir: join(fixture.directory, "wildcard-data"),
    env: {}
  }));
  const wildcardPort = Number(new URL(wildcard.mcpUrl).port);
  const viaWildcard = await connectWeatherPingServer({
    host: "0.0.0.0", port: wildcardPort, token: "wildcard-secret", env: {}
  });
  await viaWildcard.close();
});

test("connectWeatherPingServer forwards the resolved token to startStdioProxy", async (context) => {
  const fixture = await quietFixture(context);
  const daemon = fixture.track(await startWeatherPingServer({
    config: fixture.configPath,
    port: 0,
    token: "proxy-secret",
    dataDir: join(fixture.directory, "data"),
    env: {}
  }));
  const port = Number(new URL(daemon.mcpUrl).port);

  // 未带 token 时上游 /mcp 返回 401，proxy 握手失败
  await assert.rejects(connectWeatherPingServer({ host: "127.0.0.1", port, env: {} }));

  const viaExplicit = await connectWeatherPingServer({ host: "127.0.0.1", port, token: "proxy-secret", env: {} });
  await viaExplicit.close();

  const viaEnv = await connectWeatherPingServer({
    env: { [ENV.host]: "127.0.0.1", [ENV.port]: String(port), [ENV.mcpToken]: "proxy-secret" }
  });
  await viaEnv.close();
});

test("ensure starts one owned daemon from the resolved YAML/env/override config", async (context) => {
  const fixture = await quietFixture(context);
  const { directory } = fixture;
  const yamlPort = await getFreePort();
  const overridePort = await getFreePort();
  const envPort = await getFreePort();
  assert.equal(new Set([yamlPort, overridePort, envPort]).size, 3);

  const configPath = join(directory, "config.yaml");
  await writeFile(configPath, [
    `server: { host: 127.0.0.1, port: ${yamlPort}, tokenEnv: ENSURE_YAML_TOKEN }`,
    `storage: { dataDir: ${JSON.stringify(join(directory, "data"))} }`,
    QUIET_SOURCES_YAML,
    ""
  ].join("\n"), "utf8");

  const fromYaml = fixture.track(await ensureWeatherPingServer({
    config: configPath,
    env: { ENSURE_YAML_TOKEN: "yaml-secret" }
  }));
  assert.equal(fromYaml.owned, true);
  assert.equal(fromYaml.baseUrl, `http://127.0.0.1:${yamlPort}`);
  assert.equal(fromYaml.mcpUrl, `http://127.0.0.1:${yamlPort}/mcp`);
  assert.equal(fromYaml.healthUrl, `http://127.0.0.1:${yamlPort}/healthz`);
  assert.equal(fromYaml.token, "yaml-secret");
  assert.ok(fromYaml.daemon);
  assert.equal((await state(fromYaml, "yaml-secret")).status, 200);
  assert.equal((await fetch(fromYaml.healthUrl)).status, 200);

  // 显式 args.port 覆盖 YAML 与 env[WEATHERPING_PORT]，但沿用已解析的 tokenEnv
  const fromOverride = fixture.track(await ensureWeatherPingServer({
    config: configPath,
    host: "127.0.0.1",
    port: overridePort,
    env: { [ENV.port]: String(envPort), ENSURE_YAML_TOKEN: "yaml-secret" }
  }));
  assert.equal(fromOverride.owned, true);
  assert.equal(fromOverride.baseUrl, `http://127.0.0.1:${overridePort}`);
  assert.equal(fromOverride.token, "yaml-secret");
  assert.ok(fromOverride.daemon);
  assert.equal((await state(fromOverride, "yaml-secret")).status, 200);

  // env[WEATHERPING_HOST]/env[WEATHERPING_PORT] 在未显式传 host/port 时生效
  const fromEnv = fixture.track(await ensureWeatherPingServer({
    config: configPath,
    dataDir: join(directory, "env-data"),
    env: { [ENV.host]: "127.0.0.1", [ENV.port]: String(envPort), ENSURE_YAML_TOKEN: "yaml-secret" }
  }));
  assert.equal(fromEnv.owned, true);
  assert.equal(fromEnv.baseUrl, `http://127.0.0.1:${envPort}`);
  assert.ok(fromEnv.daemon);
});

test("ensure preserves path prefixes for remote and local mcpUrl probes", async (context) => {
  const requested: string[] = [];
  mockFetch(context, async (input) => {
    requested.push(requestUrl(input));
    return jsonResponse(healthBody());
  });

  const cases = [
    { raw: "https://example.test/prefix/mcp", base: "https://example.test/prefix" },
    { raw: "https://example.test/prefix/mcp/", base: "https://example.test/prefix" },
    { raw: "https://example.test/deep/prefix/mcp/", base: "https://example.test/deep/prefix" },
    { raw: "https://example.test:8443/prefix/mcp", base: "https://example.test:8443/prefix" },
    { raw: "https://example.test/mcp", base: "https://example.test" },
    { raw: "https://example.test/mcp/", base: "https://example.test" }
  ];
  for (const { raw, base } of cases) {
    const runtime = await ensureWeatherPingServer({
      mcpUrl: raw,
      env: { [ENV.mcpToken]: "remote-token" }
    });
    assert.equal(runtime.owned, false);
    assert.equal(runtime.baseUrl, base);
    assert.equal(runtime.mcpUrl, `${base}/mcp`);
    assert.equal(runtime.healthUrl, `${base}/healthz`);
    assert.equal(runtime.notificationsUrl, `${base}/v1/notifications/stream`);
    assert.equal(runtime.stateUrl, `${base}/v1/state`);
    assert.equal(runtime.token, "remote-token");
    assert.ok(requested.includes(`${base}/healthz`), `expected probe of ${base}/healthz, got ${requested.join(", ")}`);
    await runtime.close();
  }

  // env[WEATHERPING_MCP_URL] 走同一远程逻辑
  requested.length = 0;
  const viaEnv = await ensureWeatherPingServer({
    env: { [ENV.mcpUrl]: "https://example.test/env-prefix/mcp" }
  });
  assert.equal(viaEnv.owned, false);
  assert.equal(viaEnv.mcpUrl, "https://example.test/env-prefix/mcp");
  assert.deepEqual(requested, ["https://example.test/env-prefix/healthz"]);

  // 本机回环 URL 带前缀时，探活与返回端点均保留前缀
  requested.length = 0;
  const localPort = await getFreePort();
  const local = await ensureWeatherPingServer({
    mcpUrl: `http://127.0.0.1:${localPort}/prefix/mcp`,
    env: {}
  });
  assert.equal(local.owned, false);
  assert.equal(local.mcpUrl, `http://127.0.0.1:${localPort}/prefix/mcp`);
  assert.equal(local.healthUrl, `http://127.0.0.1:${localPort}/prefix/healthz`);
  assert.equal(local.notificationsUrl, `http://127.0.0.1:${localPort}/prefix/v1/notifications/stream`);
  assert.equal(local.stateUrl, `http://127.0.0.1:${localPort}/prefix/v1/state`);
  assert.deepEqual(requested, [`http://127.0.0.1:${localPort}/prefix/healthz`]);
});

test("ensure rejects an unreachable remote server without starting a local daemon", async (context) => {
  mockFetch(context, async () => jsonResponse({ error: "not found" }, 404));
  await assert.rejects(
    ensureWeatherPingServer({ mcpUrl: "https://example.test/prefix/mcp", env: {} }),
    /External WeatherPing server unreachable at https:\/\/example\.test\/prefix\/healthz/
  );
});

test("ensure does not treat a plain HTTP 200 service as a WeatherPing daemon", async (context) => {
  const dataDir = await mkdtemp(join(tmpdir(), "weatherping-starter-eaddr-"));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  for (const body of ["ok", JSON.stringify({ hello: "world" }), JSON.stringify({ ok: true })]) {
    const requested: string[] = [];
    const fake = createServer((request, response) => {
      requested.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(body);
    });
    const fakePort = await listen(fake);
    try {
      // 假服务占用端口且探活不被认作 daemon 时，ensure 会尝试在本端口启动新 daemon 并报 EADDRINUSE
      await assert.rejects(
        ensureWeatherPingServer({ host: "127.0.0.1", port: fakePort, dataDir, env: {} }),
        /EADDRINUSE/
      );
      assert.deepEqual(requested, ["/healthz"]);
    } finally {
      await closeServer(fake);
    }
  }
});

test("ensure starts a fresh daemon when probe returns non-healthz 200, reuses valid healthz", async (context) => {
  const fixture = await quietFixture(context);
  const dataDir = join(fixture.directory, "data");

  for (const fakeBody of ["ok", { hello: "world" }, { ok: true }]) {
    const port = await getFreePort();
    let probes = 0;
    mockFetch(context, async (input) => {
      probes += 1;
      assert.equal(requestUrl(input), `http://127.0.0.1:${port}/healthz`);
      return typeof fakeBody === "string" ? new Response(fakeBody, { status: 200 }) : jsonResponse(fakeBody);
    });
    const runtime = fixture.track(await ensureWeatherPingServer({
      config: fixture.configPath, host: "127.0.0.1", port, dataDir, env: {}
    }));
    globalThis.fetch = realFetch;
    assert.equal(runtime.owned, true);
    assert.equal(probes, 1);
    assert.equal(new URL(runtime.mcpUrl).port, String(port));
    const health = await (await realFetch(runtime.healthUrl)).json() as { ok?: boolean };
    assert.equal(health.ok, true);
  }

  // 合法 healthz 响应会被识别为已有 daemon
  const port = await getFreePort();
  mockFetch(context, async () => jsonResponse(healthBody()));
  const reused = await ensureWeatherPingServer({ host: "127.0.0.1", port, dataDir, env: {} });
  assert.equal(reused.owned, false);
  assert.equal(reused.mcpUrl, `http://127.0.0.1:${port}/mcp`);
  await reused.close();
});

test("ensure defaults probeTimeoutMs to 1000 and honors explicit probeTimeoutMs", async (context) => {
  let lastSignal: AbortSignal | null | undefined;
  const neverUntilAbort: FetchImpl = (_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    lastSignal = signal ?? null;
    if (!signal) {
      reject(new Error("probe fetch did not receive an AbortSignal"));
      return;
    }
    const onAbort = () => reject(signal.reason ?? new Error("aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  mockFetch(context, neverUntilAbort);

  const startDefault = Date.now();
  await assert.rejects(
    ensureWeatherPingServer({ mcpUrl: "https://example.test/prefix/mcp", env: {} }),
    /External WeatherPing server unreachable/
  );
  const defaultElapsed = Date.now() - startDefault;
  assert.equal(lastSignal?.aborted, true);
  assert.ok(defaultElapsed >= 900, `expected ~1000ms default probe timeout, got ${defaultElapsed}ms`);
  assert.ok(defaultElapsed < 2000, `expected default probe timeout < 2000ms, got ${defaultElapsed}ms`);

  const startCustom = Date.now();
  await assert.rejects(
    ensureWeatherPingServer({ mcpUrl: "https://example.test/prefix/mcp", probeTimeoutMs: 150, env: {} }),
    /External WeatherPing server unreachable/
  );
  const customElapsed = Date.now() - startCustom;
  assert.equal(lastSignal?.aborted, true);
  assert.ok(customElapsed >= 100 && customElapsed < 900, `expected ~150ms custom probe timeout, got ${customElapsed}ms`);
});
