import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { VARIABLE_IDS, zonedParts } from "@weatherping/core";
import type { LocationConfig, SourceConfig, VariableId } from "@weatherping/core";
import type { StaticServiceConfig, StorageConfig, WebhookConfig } from "@weatherping/app/wiring";
import YAML from "yaml";
import { ENV } from "./env.js";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  /** 存放 token 的环境变量名；YAML `server.tokenEnv` 可改，默认 ENV.mcpToken */
  readonly tokenEnv?: string;
  /** 实际生效的 Bearer Token（显式覆盖 > env[tokenEnv]）；daemon 校验与客户端请求头共用这一个值 */
  readonly token?: string;
  readonly ingestRatePerMinute: number;
  readonly DEFAULT_HOST: string;
  readonly DEFAULT_PORT: number;
}

export interface LoadedConfig {
  readonly service: StaticServiceConfig;
  readonly server: ServerConfig;
  readonly configPath: string | null;
}

export interface ConfigOverrides {
  readonly dataDir?: string;
  readonly host?: string;
  readonly port?: number;
  /** 显式 token；优先于 env[server.tokenEnv] */
  readonly token?: string;
}

type SourceOverride = Partial<SourceConfig> & Pick<SourceConfig, "id">;
/** YAML 只允许改这四项；token 本身只能来自显式参数或环境变量，不落文件。 */
type FileServerConfig = Partial<Pick<ServerConfig, "host" | "port" | "tokenEnv" | "ingestRatePerMinute">>;
interface FileConfig {
  readonly location?: LocationConfig;
  readonly storage?: Partial<StorageConfig>;
  readonly scheduler?: Partial<StaticServiceConfig["scheduler"]>;
  readonly sources?: readonly SourceOverride[];
  readonly notify?: { readonly webhooks?: readonly WebhookConfig[] };
  readonly server?: FileServerConfig;
  readonly rules?: unknown;
}

const OPEN_METEO_PROVIDES = [
  "temperature", "apparent_temperature", "humidity", "precipitation_rate",
  "precipitation_probability", "precipitation_amount_1h", "snowfall_rate",
  "cloud_cover", "wind_speed", "wind_gust", "wind_direction", "pressure", "visibility",
  "uv_index", "weather_code", "is_day", "aqi_eu", "aqi_us", "pm2_5", "pm10", "o3", "no2", "so2", "co"
] as const;

// 纯静态内建默认值（只改这一处，全仓同步）
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 8790; // 或统一用 README 的 8787

function automaticSources(env: Readonly<Record<string, string | undefined>>): SourceConfig[] {
  const sources: SourceConfig[] = [{
    id: "open-meteo", enabled: true, type: "open-meteo", kind: "api", role: "both", priority: 10,
    provides: OPEN_METEO_PROVIDES, staleAfterMinutes: 20, maxCallsPerDay: 2000
  }];
  if (env[ENV.caiyunToken]) {
    sources.push({
      id: "caiyun", enabled: true, type: "caiyun", kind: "api", role: "both", priority: 5,
      provides: ["temperature", "humidity", "precipitation_rate", "precipitation_probability", "wind_speed", "pressure", "visibility", "pm2_5", "pm10", "aqi_cn", "aqi_us"],
      providesAlerts: true, staleAfterMinutes: 15, maxCallsPerDay: 400, tokenEnv: ENV.caiyunToken
    });
  }
  if (env[ENV.homeRainToken]) {
    sources.push({
      id: "home-rain", enabled: true, type: "http-ingest", kind: "device", role: "observation", priority: 1,
      provides: ["is_precipitating", "precipitation_rate", "wind_speed"],
      staleAfterMinutes: 15, tokenEnv: ENV.homeRainToken,
      trustServerClock: true, observationSpanMinutes: 5, precipitationWetThreshold: 0
    });
  }
  return sources;
}

function automaticWebhooks(env: Readonly<Record<string, string | undefined>>): WebhookConfig[] {
  const url = env[ENV.webhookUrl];
  if (!url) return [];
  return [{
    id: "default", url,
    ...(env[ENV.webhookToken] ? { tokenEnv: ENV.webhookToken } : {})
  }];
}

function validateLocation(location: LocationConfig): void {
  if (!Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90 ||
      !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) {
    throw new RangeError("location latitude/longitude is out of range");
  }
  zonedParts(new Date(0), location.timeZone);
}

function validateSource(source: SourceConfig, env: Readonly<Record<string, string | undefined>>): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(source.id)) throw new TypeError(`Invalid source id: ${source.id}`);
  if (!Array.isArray(source.provides) || source.provides.some((variable) => !VARIABLE_IDS.includes(variable as VariableId))) {
    throw new TypeError(`${source.id}: provides contains an unknown variable`);
  }
  if (!source.type || !source.kind || !source.role || !Number.isFinite(source.priority) ||
      !Number.isFinite(source.staleAfterMinutes) || source.staleAfterMinutes <= 0) {
    throw new TypeError(`${source.id}: source type/kind/role/priority/staleAfterMinutes are required`);
  }
  if (source.type === "http-ingest" && (!source.tokenEnv || !env[source.tokenEnv])) {
    throw new Error(`${source.id}: an ingest tokenEnv referencing a non-empty environment variable is required`);
  }
}

function mergeSources(automatic: readonly SourceConfig[], overrides: readonly SourceOverride[] | undefined): SourceConfig[] {
  const merged = new Map(automatic.map((source) => [source.id, source]));
  if (overrides && new Set(overrides.map((source) => source.id)).size !== overrides.length) {
    throw new TypeError("source ids must be unique");
  }
  for (const override of overrides ?? []) {
    const base = merged.get(override.id);
    merged.set(override.id, { ...base, ...override } as SourceConfig);
  }
  return [...merged.values()];
}

function validPort(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new RangeError("server.port must be 0..65535");
  return value;
}

/** Zero config is the normal path. YAML, env and flags only override defaults. */
export async function loadConfig(
  path?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides: ConfigOverrides = {}
): Promise<LoadedConfig> {
  const configPath = path ? resolve(path) : null;
  const parsed = (configPath ? YAML.parse(await readFile(configPath, "utf8")) : {}) as unknown;
  if (parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))) {
    throw new TypeError("config must be a YAML object");
  }
  const raw = parsed as FileConfig | null;
  if (raw?.rules !== undefined) throw new TypeError("config.rules has been removed; use weatherping_rule_upsert instead");
  const file = raw ?? {};
  const locationEnvironment = [
    env[ENV.latitude], env[ENV.longitude], env[ENV.timeZone]
  ];
  if (locationEnvironment.some((value) => value !== undefined && value !== "") &&
      locationEnvironment.some((value) => value === undefined || value === "")) {
    throw new TypeError(`${ENV.latitude}, ${ENV.longitude} and ${ENV.timeZone} must be provided together`);
  }
  const environmentLocationName = env[ENV.locationName];
  const environmentLocation: LocationConfig | undefined = locationEnvironment.every((value) => value) ? {
    latitude: Number(env[ENV.latitude]), longitude: Number(env[ENV.longitude]),
    timeZone: env[ENV.timeZone]!,
    ...(environmentLocationName ? { name: environmentLocationName } : {})
  } : undefined;
  const location = environmentLocation ?? file.location;
  if (location) validateLocation(location);
  const sources = mergeSources(automaticSources(env), file.sources);
  sources.forEach((source) => validateSource(source, env));
  const scheduler = {
    pollSeconds: file.scheduler?.pollSeconds ?? 180,
    idlePollSeconds: file.scheduler?.idlePollSeconds ?? 300
  };
  if (scheduler.pollSeconds <= 0 || scheduler.idlePollSeconds <= 0) throw new RangeError("scheduler intervals must be positive");
  const host = overrides.host ?? env[ENV.host] ?? file.server?.host ?? DEFAULT_HOST;
  const environmentPort = env[ENV.port] === undefined ? undefined : Number(env[ENV.port]);
  const port = validPort(overrides.port ?? environmentPort ?? file.server?.port ?? DEFAULT_PORT);
  // Token 的唯一解析点：显式覆盖 > 环境变量。之后 daemon 校验、runtime.token、客户端请求头都取这一个值。
  const tokenEnv = file.server?.tokenEnv ?? ENV.mcpToken;
  const token = overrides.token ?? (tokenEnv ? env[tokenEnv] : undefined);
  if (!token && !["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error(`a non-loopback server.host requires ${tokenEnv || "server.tokenEnv"}`);
  }
  const baseDirectory = configPath ? dirname(configPath) : process.cwd();
  const environmentDataDir = env[ENV.dataDir];
  const configuredDataDir = overrides.dataDir !== undefined
    ? { value: overrides.dataDir, base: process.cwd() }
    : environmentDataDir !== undefined
      ? { value: environmentDataDir, base: process.cwd() }
      : file.storage?.dataDir !== undefined
        ? { value: file.storage.dataDir, base: baseDirectory }
        : undefined;
  const dataDir = configuredDataDir
    ? resolve(configuredDataDir.base, configuredDataDir.value)
    : join(homedir(), ".weatherping");
  const ingestRatePerMinute = file.server?.ingestRatePerMinute ?? 60;
  if (!Number.isInteger(ingestRatePerMinute) || ingestRatePerMinute <= 0) {
    throw new RangeError("server.ingestRatePerMinute must be a positive integer");
  }
  return {
    service: {
      ...(location ? { location } : {}),
      sources,
      scheduler,
      notify: { webhooks: file.notify?.webhooks ?? automaticWebhooks(env) },
      storage: { dataDir }
    },
    server: {
      host, port, ...(tokenEnv ? { tokenEnv } : {}), ...(token ? { token } : {}), ingestRatePerMinute,
      DEFAULT_HOST, DEFAULT_PORT,
    },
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

export function redactedConfig(config: LoadedConfig, location: LocationConfig | null = config.service.location ?? null): Record<string, unknown> {
  return redact({
    location,
    sources: config.service.sources,
    scheduler: config.service.scheduler,
    storage: config.service.storage,
    notify: config.service.notify,
    server: config.server
  }) as Record<string, unknown>;
}
