import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { dateFromEpoch } from "@weatherping/core";
import type { Clock, NotificationMessage, Notifier, SourceConfig, SourceRequest, WeatherSource } from "@weatherping/core";
import { RuntimeStore, WeatherPingService } from "@weatherping/app";
import { loadConfig } from "./config.js";
import { createWeatherPingMcpServer } from "./mcp.js";

const NOW = dateFromEpoch(Date.parse("2026-06-01T04:00:00.000Z"));
const CLOCK: Clock = { now: () => NOW };

class Source implements WeatherSource {
  calls = 0;
  readonly config: SourceConfig = {
    id: "fake", enabled: true, type: "fake", kind: "api", role: "both", priority: 1,
    provides: ["temperature", "precipitation_rate", "wind_speed"], staleAfterMinutes: 20
  };
  async fetch(request: SourceRequest) {
    this.calls += 1;
    return {
      contractVersion: 1 as const, sourceId: "fake", kind: "api" as const, at: request.now, stepMinutes: 60,
      values: { temperature: 26, precipitation_rate: 0.1, wind_speed: 3 },
      samples: [{ start: request.now, end: dateFromEpoch(request.now.getTime() + 120 * 60_000), values: { temperature: 26, precipitation_rate: 0.1, wind_speed: 3 } }]
    };
  }
}

class Sink implements Notifier {
  readonly id = "sink";
  readonly messages: NotificationMessage[] = [];
  async send(message: NotificationMessage): Promise<void> { this.messages.push(message); }
}

function toolJson(result: unknown): any {
  const content = (result as { content: { type: string; text?: string }[] }).content;
  return JSON.parse(content.find((part) => part.type === "text")?.text ?? "null");
}

function resourceJson(result: unknown): any {
  const content = (result as { contents: { text?: string }[] }).contents[0];
  return JSON.parse(content?.text ?? "null");
}

test("MCP supports natural-language location, minimal upsert, patch, toggle and durable state", async (context) => {
  const dataDir = await mkdtemp(join(tmpdir(), "weatherping-mcp-"));
  const store = await RuntimeStore.open({ dataDir, now: () => NOW });
  const source = new Source();
  const sink = new Sink();
  const loaded = await loadConfig(undefined, {}, { dataDir });
  const config = { ...loaded, service: { ...loaded.service, sources: [source.config] } };
  const service = await WeatherPingService.open({ config: config.service, sources: [source], notifiers: [sink], runtimeStore: store, clock: CLOCK });
  let wakes = 0;
  const server = createWeatherPingMcpServer(service, config, async () => "today-log", { wake: () => { wakes += 1; } });
  const client = new Client({ name: "mcp-unit", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  context.after(async () => {
    await Promise.allSettled([client.close(), server.close()]);
    await service.dispose();
    await rm(dataDir, { recursive: true, force: true });
  });

  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
    "weatherping_evaluate", "weatherping_rule_delete", "weatherping_rule_patch", "weatherping_rule_toggle",
    "weatherping_rule_upsert", "weatherping_rules_list", "weatherping_set_location", "weatherping_status",
    "weatherping_test_notify", "weatherping_tick"
  ].sort());
  const minimal = { name: "遛狗窗口", clauses: [{ kind: "metric", variable: "temperature", op: "gte", value: 20 }] };
  const withoutLocation = toolJson(await client.callTool({ name: "weatherping_rule_upsert", arguments: minimal }));
  assert.equal(withoutLocation.ok, true);
  assert.match(withoutLocation.nextStep, /尚未设置地点.*weatherping_set_location/);
  assert.equal(source.calls, 0);
  const id = withoutLocation.rule.id as string;

  const invalid = await client.callTool({
    name: "weatherping_rule_upsert",
    arguments: { name: "错误", clauses: [{ kind: "metric", variable: "rain", op: "<=", value: 0 }] }
  });
  assert.equal(invalid.isError, true);
  assert.ok(toolJson(invalid).error.validVariables.includes("precipitation_rate"));

  const location = toolJson(await client.callTool({
    name: "weatherping_set_location",
    arguments: { name: "家", latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" }
  }));
  assert.equal(location.location.name, "家");
  const withTrial = toolJson(await client.callTool({ name: "weatherping_rule_upsert", arguments: minimal }));
  assert.equal(withTrial.trial.assessment, true);
  assert.equal(withTrial.trial.timeZone, "Asia/Shanghai");
  assert.equal(withTrial.rule.broadcast.confirmTicks, 2);
  assert.equal(source.calls, 1);

  const patched = toolJson(await client.callTool({
    name: "weatherping_rule_patch",
    arguments: { id, patch: { clauses: [{ kind: "metric", variable: "temperature", op: "gte", value: 25 }], broadcast: { activeHours: { start: "06:00", end: "22:00" } } } }
  }));
  assert.equal(patched.rule.clauses[0].value, 25);
  assert.equal(patched.rule.broadcast.cooldownMinutes, 60);
  assert.equal(patched.rule.broadcast.activeHours.end, "22:00");
  assert.equal((await client.callTool({ name: "weatherping_rule_toggle", arguments: { id, enabled: false } })).isError, undefined);
  const resumed = toolJson(await client.callTool({ name: "weatherping_rule_toggle", arguments: { id, enabled: true } }));
  assert.equal(resumed.rule.enabled, true);
  assert.ok(wakes >= 5);

  assert.deepEqual(toolJson(await client.callTool({ name: "weatherping_tick", arguments: {} })).notified, []);
  assert.deepEqual(toolJson(await client.callTool({ name: "weatherping_tick", arguments: {} })).notified, [id]);
  assert.equal(sink.messages.length, 1);
  const status = toolJson(await client.callTool({ name: "weatherping_status", arguments: {} }));
  assert.equal(status.location.name, "家");
  assert.equal(status.ruleSummary.total, 1);
  assert.equal(status.ruleSummary.phases.firing, 1);
  assert.equal(status.recentNotifications.length, 1);

  const snapshot = resourceJson(await client.readResource({ uri: "weatherping://state" }));
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.location.latitude, 31.2);
  assert.equal(snapshot.rules[id].clauses[0].value, 25);
  assert.equal(snapshot.ruleStates[id].phase, "firing");
  const runtimeConfig = resourceJson(await client.readResource({ uri: "weatherping://config" }));
  assert.equal(runtimeConfig.location.name, "家");
  const log = await client.readResource({ uri: "weatherping://log/today" });
  assert.equal(log.contents[0] && "text" in log.contents[0] ? log.contents[0].text : "", "today-log");

  await store.setRuleState(id, { ...store.ruleStates[id]!, phase: "done", confirmCount: 2 });
  await client.callTool({ name: "weatherping_rule_toggle", arguments: { id, enabled: false } });
  const reenabled = toolJson(await client.callTool({ name: "weatherping_rule_toggle", arguments: { id, enabled: true } }));
  assert.equal(reenabled.state.phase, "idle");
  assert.equal(reenabled.state.confirmCount, 0);
});
