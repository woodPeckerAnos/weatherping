import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ENV } from "./env.js";
import { ensureWeatherPingServer, startWeatherPingServer } from "./starter.js";
import type { Args, WeatherPingRuntime } from "./starter.js";

interface Cleanup { after(fn: () => unknown): void }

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
