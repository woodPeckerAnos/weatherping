import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { zonedParts } from "@weatherping/core";
import type { WeatherPingService } from "@weatherping/app";
import { z } from "zod";
import { redactedConfig } from "./config.js";
import type { LoadedConfig } from "./config.js";
import { correction, normalizeRuleInput, patchRule, RULE_TOOL_DESCRIPTION, ruleWarnings } from "./rule-input.js";

interface ToolResult {
  readonly [key: string]: unknown;
  readonly content: { type: "text"; text: string }[];
  readonly isError?: boolean;
}

function json(value: unknown, isError = false): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], ...(isError ? { isError } : {}) };
}

function failure(error: unknown): ToolResult {
  return json({ ok: false, error: correction(error) }, true);
}

export interface McpRuntimeHooks {
  /** Recompute the current wait and request an immediate serialized tick. */
  readonly wake: () => void;
}

const clauseSchema = z.record(z.unknown());
const broadcastSchema = z.record(z.unknown());

export function createWeatherPingMcpServer(
  service: WeatherPingService,
  config: LoadedConfig,
  readTodayLog: () => Promise<string>,
  hooks: McpRuntimeHooks = { wake: () => undefined }
): McpServer {
  const server = new McpServer({ name: "weatherping", version: "1.0.0" });
  server.registerTool("weatherping_status", {
    description: "查看地点、数据源健康/配额、规则数量与阶段，以及最近 10 条播报。", inputSchema: {}
  }, async () => json(service.status()));
  server.registerTool("weatherping_rules_list", { description: "列出内存中的全部规则。", inputSchema: {} },
    async () => json(service.listRules()));
  server.registerTool("weatherping_set_location", {
    description: "设置天气规则使用的位置。timeZone 必须是 IANA 时区，例如 Asia/Shanghai；保存后立即唤醒评估。",
    inputSchema: {
      name: z.string().optional(),
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      timeZone: z.string().min(1)
    }
  }, async (input) => {
    try {
      zonedParts(new Date(0), input.timeZone);
      await service.setLocation({
        latitude: input.latitude, longitude: input.longitude, timeZone: input.timeZone,
        ...(input.name !== undefined ? { name: input.name } : {})
      });
      hooks.wake();
      return json({ ok: true, location: service.location() });
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, true);
    }
  });
  server.registerTool("weatherping_rule_upsert", {
    description: RULE_TOOL_DESCRIPTION,
    inputSchema: {
      name: z.string().describe("规则名称；缺省 id 由它稳定生成"),
      clauses: z.array(clauseSchema).min(1).describe("至少一条 metric 或 alert 子句"),
      id: z.string().optional(), enabled: z.boolean().optional(),
      match: z.enum(["all", "any"]).optional(),
      forMinutes: z.number().nonnegative().optional(),
      horizonMinutes: z.number().nonnegative().optional(),
      triggerMode: z.enum(["state", "edge"]).optional(),
      clearHoldMinutes: z.number().nonnegative().optional(),
      message: z.string().optional(), broadcast: broadcastSchema.optional()
    }
  }, async (input) => {
    try {
      const rule = normalizeRuleInput(input);
      await service.upsertRule(rule);
      hooks.wake();
      if (!service.location()) {
        return json({
          ok: true, rule, warnings: ruleWarnings(rule),
          nextStep: "尚未设置地点，请向用户确认位置后调用 weatherping_set_location"
        });
      }
      const [trial] = await service.evaluate(rule.id);
      return json({ ok: true, rule, warnings: ruleWarnings(rule), trial: trial ?? null });
    } catch (error) {
      return failure(error);
    }
  });
  server.registerTool("weatherping_rule_patch", {
    description: "按 id 深合并局部修改，无需重传整条规则。可只改 clauses 阈值或 broadcast.activeHours/leadMinutes/cooldownMinutes 等单字段；数组整体替换，id 不可修改。",
    inputSchema: { id: z.string(), patch: z.record(z.unknown()) }
  }, async ({ id, patch }) => {
    try {
      const existing = service.listRules().find((rule) => rule.id === id);
      if (!existing) throw new RangeError(`规则 ${id} 不存在；请先调用 weatherping_rules_list 获取可用 id`);
      const rule = patchRule(existing, patch);
      await service.upsertRule(rule);
      hooks.wake();
      const [trial] = service.location() && rule.enabled ? await service.evaluate(rule.id) : [undefined];
      return json({ ok: true, rule, warnings: ruleWarnings(rule), trial: trial ?? null });
    } catch (error) {
      return failure(error);
    }
  });
  server.registerTool("weatherping_rule_toggle", {
    description: "一句话暂停或恢复规则。恢复 done/expired 规则时同时把运行状态重置为 idle。",
    inputSchema: { id: z.string(), enabled: z.boolean() }
  }, async ({ id, enabled }) => {
    try {
      const rule = await service.toggleRule(id, enabled);
      hooks.wake();
      return json({ ok: true, rule, state: service.listStates()[id] ?? null });
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, true);
    }
  });
  server.registerTool("weatherping_rule_delete", {
    description: "删除规则及其运行状态。", inputSchema: { ruleId: z.string() }
  }, async ({ ruleId }) => {
    const deleted = await service.deleteRule(ruleId);
    if (deleted) hooks.wake();
    return json({ deleted });
  });
  server.registerTool("weatherping_evaluate", {
    description: "使用当前缓存/数据源试算，不播报、不提交规则状态；未设置地点时返回空数组且不请求外部 API。",
    inputSchema: { ruleId: z.string().optional() }
  }, async ({ ruleId }) => json(await service.evaluate(ruleId)));
  server.registerTool("weatherping_tick", { description: "立即运行一轮串行评估并按规则播报。", inputSchema: {} },
    async () => json(await service.tick()));
  server.registerTool("weatherping_test_notify", {
    description: "发送一条测试通知；零配置时可在 weatherping_status 的 recentNotifications 查看。", inputSchema: { ruleId: z.string().optional() }
  }, async ({ ruleId }) => {
    await service.testNotify(ruleId);
    return json({ ok: true });
  });

  const resources: { name: string; uri: string; mimeType: string; read: () => Promise<unknown> }[] = [
    { name: "config", uri: "weatherping://config", mimeType: "application/json", read: async () => redactedConfig(config, service.location()) },
    { name: "rules", uri: "weatherping://rules", mimeType: "application/json", read: async () => service.listRules() },
    { name: "state", uri: "weatherping://state", mimeType: "application/json", read: async () => service.runtimeSnapshot() },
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
