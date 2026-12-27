import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_HOST, DEFAULT_PORT, loadConfig, redactedConfig } from "./config.js";

test("zero config enables open-meteo for observations and forecasts with safe defaults", async () => {
  const config = await loadConfig(undefined, {});
  assert.equal(config.configPath, null);
  assert.equal(config.service.location, undefined);
  assert.equal(config.service.storage.dataDir, join(homedir(), ".weatherping"));
  assert.deepEqual(config.service.scheduler, { pollSeconds: 180, idlePollSeconds: 300 });
  assert.deepEqual(config.server, {
    host: "127.0.0.1", port: 8790, tokenEnv: "WEATHERPING_MCP_TOKEN", ingestRatePerMinute: 60
  });
  assert.equal(DEFAULT_HOST, "127.0.0.1");
  assert.equal(DEFAULT_PORT, 8790);
  assert.equal(config.service.sources.length, 1);
  assert.equal(config.service.sources[0]?.id, "open-meteo");
  assert.equal(config.service.sources[0]?.role, "both");
  assert.equal(config.service.sources[0]?.priority, 10);
  assert.equal(config.service.sources[0]?.staleAfterMinutes, 20);
  assert.equal(config.service.sources[0]?.maxCallsPerDay, 2000);
  assert.deepEqual(config.service.notify.webhooks, []);
});

test("environment discovery installs Caiyun, local rain and a default webhook", async () => {
  const config = await loadConfig(undefined, {
    WEATHERPING_CAIYUN_TOKEN: "caiyun-secret",
    WEATHERPING_HOME_RAIN_TOKEN: "rain-secret",
    WEATHERPING_WEBHOOK_URL: "http://127.0.0.1:9000/hook",
    WEATHERPING_WEBHOOK_TOKEN: "hook-secret",
    WEATHERPING_MCP_TOKEN: "mcp-secret"
  });
  const caiyun = config.service.sources.find((source) => source.id === "caiyun");
  assert.equal(caiyun?.role, "both");
  assert.equal(caiyun?.priority, 5);
  assert.equal(caiyun?.providesAlerts, true);
  assert.equal(caiyun?.maxCallsPerDay, 400);
  const rain = config.service.sources.find((source) => source.id === "home-rain");
  assert.equal(rain?.type, "http-ingest");
  assert.equal(rain?.kind, "device");
  assert.equal(rain?.role, "observation");
  assert.equal(rain?.priority, 1);
  assert.equal(rain?.trustServerClock, true);
  assert.equal(rain?.observationSpanMinutes, 5);
  assert.equal(rain?.precipitationWetThreshold, 0);
  assert.deepEqual(config.service.notify.webhooks, [{
    id: "default", url: "http://127.0.0.1:9000/hook", tokenEnv: "WEATHERPING_WEBHOOK_TOKEN"
  }]);
  const exposed = JSON.stringify(redactedConfig(config));
  assert.ok(!exposed.includes("rain-secret") && !exposed.includes("mcp-secret") && !exposed.includes("hook-secret"));
  assert.ok(exposed.includes("***"));
});

test("environment location is only an initial value and validates complete coordinates", async () => {
  const config = await loadConfig(undefined, {
    WEATHERPING_LATITUDE: "31.2", WEATHERPING_LONGITUDE: "121.5",
    WEATHERPING_TIME_ZONE: "Asia/Shanghai", WEATHERPING_LOCATION_NAME: "家"
  });
  assert.deepEqual(config.service.location, { name: "家", latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" });
  await assert.rejects(loadConfig(undefined, { WEATHERPING_LATITUDE: "31.2" }), /provided together/);
});

test("optional YAML merges source overrides by id and CLI/env overrides take precedence", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-config-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.yaml");
  await writeFile(path, [
    "location: { latitude: 1, longitude: 2, timeZone: UTC }",
    "storage: { dataDir: ./data }",
    "scheduler: { pollSeconds: 12 }",
    "sources:",
    "  - id: home-rain",
    "    provides: [precipitation_rate]",
    "    options: { cumulative: { field: total_mm, target: precipitation_rate } }",
    "notify: { webhooks: [] }",
    "server: { port: 9000, ingestRatePerMinute: 30 }"
  ].join("\n"), "utf8");
  const config = await loadConfig(path, { WEATHERPING_HOME_RAIN_TOKEN: "rain-secret", WEATHERPING_PORT: "9001" }, { dataDir: join(directory, "flag-data"), host: "localhost" });
  const rain = config.service.sources.find((source) => source.id === "home-rain");
  assert.equal(rain?.type, "http-ingest");
  assert.equal(rain?.role, "observation");
  assert.deepEqual(rain?.provides, ["precipitation_rate"]);
  assert.deepEqual(rain?.options, { cumulative: { field: "total_mm", target: "precipitation_rate" } });
  assert.equal(config.service.scheduler.pollSeconds, 12);
  assert.equal(config.service.scheduler.idlePollSeconds, 300);
  assert.equal(config.server.port, 9001);
  assert.equal(config.server.host, "localhost");
  assert.equal(config.service.storage.dataDir, join(directory, "flag-data"));
});

test("config.rules is rejected instead of being silently seeded", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-config-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.yaml");
  await writeFile(path, "rules: []\n", "utf8");
  await assert.rejects(loadConfig(path, {}), /config\.rules has been removed/);
});

test("http-ingest and non-loopback MCP still require explicit tokens", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-config-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.yaml");
  await writeFile(path, "sources:\n  - { id: rain, enabled: true, type: http-ingest, kind: device, role: observation, priority: 1, provides: [is_precipitating], staleAfterMinutes: 5, tokenEnv: RAIN_TOKEN }\n", "utf8");
  await assert.rejects(loadConfig(path, {}), /tokenEnv/);
  await assert.rejects(loadConfig(undefined, {}, { host: "0.0.0.0" }), /requires WEATHERPING_MCP_TOKEN/);
});

test("token resolves once: explicit override beats the environment and unblocks non-loopback hosts", async () => {
  assert.equal((await loadConfig(undefined, { WEATHERPING_MCP_TOKEN: "env-secret" })).server.token, "env-secret");
  const explicit = await loadConfig(undefined, { WEATHERPING_MCP_TOKEN: "env-secret" }, { token: "explicit", host: "0.0.0.0" });
  assert.equal(explicit.server.token, "explicit");
  assert.equal(explicit.server.tokenEnv, "WEATHERPING_MCP_TOKEN");
  assert.ok(!JSON.stringify(redactedConfig(explicit)).includes("explicit"));
});

test("YAML server.tokenEnv renames the variable the token is read from", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-config-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.yaml");
  await writeFile(path, "server: { tokenEnv: E2E_MCP_TOKEN }\n", "utf8");
  assert.equal((await loadConfig(path, { E2E_MCP_TOKEN: "renamed" })).server.token, "renamed");
  assert.equal((await loadConfig(path, { WEATHERPING_MCP_TOKEN: "default" })).server.token, undefined);
  assert.equal((await loadConfig(path, {}, { token: "explicit" })).server.token, "explicit");
});
