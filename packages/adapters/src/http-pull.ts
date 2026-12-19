import type { SourceConfig, SourcePayload, SourceRequest, WeatherSource } from "@weatherping/core";
import { HardwareFrameProcessor } from "./hardware.js";
import { fetchJson } from "./http.js";
import type { FetchImplementation } from "./http.js";

export class HttpPullSource implements WeatherSource {
  readonly config: SourceConfig;
  private readonly processor: HardwareFrameProcessor;
  private latest?: SourcePayload;

  constructor(
    config: SourceConfig,
    private readonly options: { readonly token?: string; readonly fetcher?: FetchImplementation } = {}
  ) {
    this.config = config;
    this.processor = new HardwareFrameProcessor(config);
  }

  peek(): SourcePayload | undefined {
    return this.latest;
  }

  async fetch(request: SourceRequest): Promise<SourcePayload> {
    const urlText = this.config.options?.url;
    if (typeof urlText !== "string") throw new TypeError(`${this.config.id}: options.url is required`);
    const timeout = typeof this.config.options?.timeoutMs === "number" ? this.config.options.timeoutMs : 5000;
    const json = await fetchJson(
      this.options.fetcher ?? fetch,
      new URL(urlText),
      timeout,
      this.options.token ? { Authorization: `Bearer ${this.options.token}` } : undefined
    );
    const result = this.processor.process(json, request.now);
    this.latest = result.payload;
    return result.payload;
  }
}
