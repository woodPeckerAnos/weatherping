import type { Rule, SourceConfig, SourcePayload, TimelineSource } from "./types.js";
import type { VariableId } from "./variables.js";
import { dateFromEpoch } from "./time.js";

export const NOW = dateFromEpoch(Date.parse("2026-06-01T00:00:00.000Z"));
export const LOCATION = { latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" } as const;

export function at(minutes: number): Date {
  return dateFromEpoch(NOW.getTime() + minutes * 60_000);
}

export function payload(sourceId: string, values: SourcePayload["values"], samples: SourcePayload["samples"] = []): SourcePayload {
  return {
    contractVersion: 1,
    sourceId,
    kind: sourceId.includes("device") ? "device" : "api",
    at: NOW,
    stepMinutes: 1,
    ...(values ? { values } : {}),
    samples
  };
}

export function source(
  sourceId: string,
  provides: readonly VariableId[],
  data: SourcePayload | undefined,
  priority = 10,
  failed = false
): TimelineSource {
  const config: SourceConfig = {
    id: sourceId,
    enabled: true,
    type: "test",
    kind: sourceId.includes("device") ? "device" : "api",
    role: sourceId.includes("device") ? "observation" : "forecast",
    priority,
    provides,
    ...(sourceId === "alerts" ? { providesAlerts: true } : {}),
    staleAfterMinutes: 15
  };
  return { config, ...(data ? { payload: data } : {}), ...(failed ? { failed } : {}) };
}

export function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: "dry-window",
    name: "遛狗窗口",
    enabled: true,
    match: "all",
    clauses: [{ kind: "metric", variable: "precipitation_rate", op: "lte", value: 0 }],
    forMinutes: 0,
    horizonMinutes: 30,
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60 },
    ...overrides
  };
}
