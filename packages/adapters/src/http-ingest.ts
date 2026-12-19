import type { SourceConfig, SourcePayload, SourceRequest, WeatherSource } from "@weatherping/core";
import { HardwareFrameProcessor } from "./hardware.js";

export interface IngestResult {
  readonly payload: SourcePayload;
  readonly wetTransition?: { readonly wet: boolean };
  readonly diagnostics: readonly string[];
}

export class HttpIngestSource implements WeatherSource {
  readonly config: SourceConfig;
  private readonly processor: HardwareFrameProcessor;
  private latest?: SourcePayload;
  private readonly listeners = new Set<(result: IngestResult) => void>();

  constructor(config: SourceConfig) {
    if (config.kind !== "device") throw new TypeError("http-ingest requires kind=device");
    this.config = config;
    this.processor = new HardwareFrameProcessor(config);
  }

  ingest(body: unknown, now: Date): IngestResult {
    const result = this.processor.process(body, now);
    this.latest = result.payload;
    for (const listener of this.listeners) listener(result);
    return result;
  }

  onIngest(listener: (result: IngestResult) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  peek(): SourcePayload | undefined {
    return this.latest;
  }

  async fetch(_request: SourceRequest): Promise<SourcePayload> {
    if (!this.latest) throw new Error(`${this.config.id}: no device frame received`);
    return this.latest;
  }
}

