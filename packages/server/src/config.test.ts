import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig, redactedConfig } from "./config.js";

test("config loads seed rules separately and redacts every secret reference", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-config-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.yaml");
  await writeFile(path, `location: { latitude: 1, longitude: 2, timeZone: UTC }\nstorage: { dataDir: ./data }\nscheduler: { pollSeconds: 1, idlePollSeconds: 2 }\nsources:\n  - { id: rain, enabled: true, type: http-ingest, kind: device, role: observation, priority: 1, provides: [is_precipitating], staleAfterMinutes: 5, tokenEnv: RAIN_TOKEN }\nnotify: { webhooks: [] }\nserver: { tokenEnv: MCP_TOKEN }\nrules:\n  - { id: rain, name: Rain, enabled: true, match: all, forMinutes: 0, horizonMinutes: 0, clauses: [{ kind: metric, variable: is_precipitating, op: eq, value: 0 }], broadcast: { mode: once, leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 0, expiresAt: '2027-01-01T00:00:00Z' } }\n`, "utf8");
  const config = await loadConfig(path, { RAIN_TOKEN: "rain-secret", MCP_TOKEN: "mcp-secret" });
  assert.equal(config.service.storage.dataDir, join(directory, "data"));
  assert.ok(config.seedRules[0]?.broadcast.expiresAt instanceof Date);
  const exposed = JSON.stringify(redactedConfig(config));
  assert.ok(!exposed.includes("rain-secret") && !exposed.includes("mcp-secret") && !exposed.includes("RAIN_TOKEN"));
  assert.ok(exposed.includes("***"));
});

test("http-ingest refuses to start without an independent token", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-config-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.yaml");
  await writeFile(path, `location: { latitude: 1, longitude: 2, timeZone: UTC }\nstorage: { dataDir: ./data }\nscheduler: { pollSeconds: 1, idlePollSeconds: 2 }\nsources:\n  - { id: rain, enabled: true, type: http-ingest, kind: device, role: observation, priority: 1, provides: [is_precipitating], staleAfterMinutes: 5, tokenEnv: RAIN_TOKEN }\nnotify: { webhooks: [] }\n`, "utf8");
  await assert.rejects(loadConfig(path, {}), /tokenEnv/);
});

