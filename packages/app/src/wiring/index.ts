import {
  CaiyunSource, FileRuleStore, FileStateStore, HttpIngestSource, HttpPullSource, OpenMeteoSource, WebhookNotifier
} from "@weatherping/adapters";
import type { Clock, Notifier, Rule, WeatherSource } from "@weatherping/core";
import { join } from "node:path";
import { WeatherPingService } from "../service.js";
import type { ServiceConfig } from "../service.js";

export interface StorageConfig { readonly dataDir: string; }
export interface WebhookConfig {
  readonly id: string;
  readonly url: string;
  readonly tokenEnv?: string;
  readonly timeoutMs?: number;
}
export interface NotifyConfig { readonly webhooks: readonly WebhookConfig[]; }
export interface StaticServiceConfig extends ServiceConfig {
  readonly storage: StorageConfig;
  readonly notify: NotifyConfig;
}

class SystemClock implements Clock {
  now(): Date { return new Date(); }
}

export interface WiringOptions {
  readonly config: StaticServiceConfig;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly seedRules: readonly Rule[];
  readonly clock?: Clock;
  readonly fetcher?: typeof fetch;
  readonly logger?: (message: string) => void;
}

export interface WiredService {
  readonly service: WeatherPingService;
  readonly sources: readonly WeatherSource[];
  readonly ingestSources: ReadonlyMap<string, HttpIngestSource>;
  readonly notifiers: readonly Notifier[];
}

/** The only application module allowed to know concrete adapter classes. */
export async function wireWeatherPing(options: WiringOptions): Promise<WiredService> {
  const clock = options.clock ?? new SystemClock();
  const sources: WeatherSource[] = [];
  const ingestSources = new Map<string, HttpIngestSource>();
  for (const config of options.config.sources) {
    const token = config.tokenEnv ? options.env[config.tokenEnv] : undefined;
    let source: WeatherSource;
    switch (config.type) {
      case "caiyun":
        source = new CaiyunSource(config, token ?? "", options.fetcher);
        break;
      case "open-meteo":
        source = new OpenMeteoSource(config, options.fetcher);
        break;
      case "http-pull":
        source = new HttpPullSource(config, { ...(token ? { token } : {}), ...(options.fetcher ? { fetcher: options.fetcher } : {}) });
        break;
      case "http-ingest": {
        const ingest = new HttpIngestSource(config);
        ingestSources.set(config.id, ingest);
        source = ingest;
        break;
      }
      default:
        throw new TypeError(`Unknown source type: ${config.type}`);
    }
    sources.push(source);
  }
  const notifiers = options.config.notify.webhooks.map((webhook) => {
    const token = webhook.tokenEnv ? options.env[webhook.tokenEnv] : undefined;
    return new WebhookNotifier(webhook.id, webhook.url, {
      ...(token ? { token } : {}),
      ...(webhook.timeoutMs !== undefined ? { timeoutMs: webhook.timeoutMs } : {}),
      ...(options.fetcher ? { fetcher: options.fetcher } : {})
    });
  });
  const service = await WeatherPingService.open({
    config: options.config,
    sources,
    notifiers,
    ruleStore: new FileRuleStore(join(options.config.storage.dataDir, "rules.json"), () => clock.now()),
    stateStore: new FileStateStore(join(options.config.storage.dataDir, "state.json"), () => clock.now()),
    clock,
    seedRules: options.seedRules,
    ...(options.logger ? { logger: options.logger } : {})
  });
  return { service, sources, ingestSources, notifiers };
}

