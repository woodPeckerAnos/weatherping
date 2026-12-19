import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseDate } from "@weatherping/core";
import type { Rule } from "@weatherping/core";
import type { WeatherPingService } from "@weatherping/app";
import { z } from "zod";
import { redactedConfig } from "./config.js";
import type { LoadedConfig } from "./config.js";

function json(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function reviveRule(input: Record<string, unknown>): Rule {
  const rule = input as unknown as Rule;
  return {
    ...rule,
    broadcast: {
      ...rule.broadcast,
      ...(rule.broadcast.expiresAt ? { expiresAt: parseDate(rule.broadcast.expiresAt) } : {})
    }
  };
}

export function createWeatherPingMcpServer(
  service: WeatherPingService,
  config: LoadedConfig,
  readTodayLog: () => Promise<string>
): McpServer {
  const server = new McpServer({ name: "weatherping", version: "1.0.0" });
  server.registerTool("weatherping_status", { description: "Get process, source quota and rule lifecycle status", inputSchema: {} },
    async () => json(service.status()));
  server.registerTool("weatherping_rules_list", { description: "List dynamic rules", inputSchema: {} },
    async () => json(service.listRules()));
  server.registerTool("weatherping_rule_upsert", {
    description: "Create or replace a deterministic rule", inputSchema: { rule: z.record(z.unknown()) }
  }, async ({ rule }) => {
    const revived = reviveRule(rule);
    await service.upsertRule(revived);
    return json({ ok: true, rule: revived });
  });
  server.registerTool("weatherping_rule_delete", {
    description: "Delete a dynamic rule and its state", inputSchema: { ruleId: z.string() }
  }, async ({ ruleId }) => json({ deleted: await service.deleteRule(ruleId) }));
  server.registerTool("weatherping_evaluate", {
    description: "Dry-run rule evaluation without notifications or state commits",
    inputSchema: { ruleId: z.string().optional() }
  }, async ({ ruleId }) => json(await service.evaluate(ruleId)));
  server.registerTool("weatherping_tick", { description: "Run one serialized evaluation tick", inputSchema: {} },
    async () => json(await service.tick()));
  server.registerTool("weatherping_test_notify", {
    description: "Send a test notification", inputSchema: { ruleId: z.string().optional() }
  }, async ({ ruleId }) => {
    await service.testNotify(ruleId);
    return json({ ok: true });
  });

  const resources: { name: string; uri: string; mimeType: string; read: () => Promise<unknown> }[] = [
    { name: "config", uri: "weatherping://config", mimeType: "application/json", read: async () => redactedConfig(config) },
    { name: "rules", uri: "weatherping://rules", mimeType: "application/json", read: async () => service.listRules() },
    { name: "state", uri: "weatherping://state", mimeType: "application/json", read: async () => service.status() },
    { name: "log-today", uri: "weatherping://log/today", mimeType: "text/plain", read: readTodayLog }
  ];
  for (const resource of resources) {
    server.registerResource(resource.name, resource.uri, { mimeType: resource.mimeType }, async (uri) => ({
      contents: [{
        uri: uri.href,
        ...(resource.mimeType === "application/json"
          ? { text: JSON.stringify(await resource.read(), null, 2), mimeType: resource.mimeType }
          : { text: String(await resource.read()), mimeType: resource.mimeType })
      }]
    }));
  }
  return server;
}

