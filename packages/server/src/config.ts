import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseDate, VARIABLE_IDS } from "@weatherping/core";
import type { Rule, SourceConfig, VariableId } from "@weatherping/core";
import type { StaticServiceConfig } from "@weatherping/app/wiring";
import YAML from "yaml";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly tokenEnv?: string;
  readonly ingestRatePerMinute: number;
}

export interface LoadedConfig {
  readonly service: StaticServiceConfig;
  readonly server: ServerConfig;
  readonly seedRules: readonly Rule[];
  readonly configPath: string;
}

interface FileConfig extends StaticServiceConfig {
  readonly rules?: readonly Rule[];
  readonly server?: Partial<ServerConfig>;
}

function reviveRule(rule: Rule): Rule {
  return {
    ...rule,
    broadcast: {
      ...rule.broadcast,
      ...(rule.broadcast.expiresAt ? { expiresAt: parseDate(rule.broadcast.expiresAt) } : {})
    }
  };
}

function validateSource(source: SourceConfig, env: Readonly<Record<string, string | undefined>>): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(source.id)) throw new TypeError(`Invalid source id: ${source.id}`);
  if (!Array.isArray(source.provides) || source.provides.some((variable) => !VARIABLE_IDS.includes(variable as VariableId))) {
    throw new TypeError(`${source.id}: provides contains an unknown variable`);
  }
  if (source.type === "http-ingest" && (!source.tokenEnv || !env[source.tokenEnv])) {
    throw new Error(`${source.id}: an ingest tokenEnv referencing a non-empty environment variable is required`);
  }
}

export async function loadConfig(path: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<LoadedConfig> {
  const configPath = resolve(path);
  const raw = YAML.parse(await readFile(configPath, "utf8")) as FileConfig;
  if (!raw || !Array.isArray(raw.sources) || !raw.location || !raw.storage || !raw.scheduler || !raw.notify) {
    throw new TypeError("config requires location, sources, storage, scheduler and notify");
  }
  raw.sources.forEach((source) => validateSource(source, env));
  if (new Set(raw.sources.map((source) => source.id)).size !== raw.sources.length) throw new TypeError("source ids must be unique");
  const tokenEnv = raw.server?.tokenEnv;
  if (tokenEnv && !env[tokenEnv]) throw new Error(`MCP token environment variable ${tokenEnv} is empty`);
  const port = raw.server?.port ?? 8787;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError("server.port must be 0..65535");
  return {
    service: {
      location: raw.location,
      sources: raw.sources,
      scheduler: raw.scheduler,
      notify: raw.notify,
      storage: { dataDir: resolve(dirname(configPath), raw.storage.dataDir) }
    },
    server: {
      host: raw.server?.host ?? "127.0.0.1",
      port,
      ...(tokenEnv ? { tokenEnv } : {}),
      ingestRatePerMinute: raw.server?.ingestRatePerMinute ?? 60
    },
    seedRules: (raw.rules ?? []).map(reviveRule),
    configPath
  };
}

function redact(value: unknown, key = ""): unknown {
  if (/token|secret|password|authorization|api[_-]?key/i.test(key)) return "***";
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, redact(child, childKey)]));
  }
  return value;
}

export function redactedConfig(config: LoadedConfig): Record<string, unknown> {
  return redact({
    location: config.service.location,
    sources: config.service.sources,
    scheduler: config.service.scheduler,
    storage: config.service.storage,
    notify: config.service.notify,
    server: config.server
  }) as Record<string, unknown>;
}

