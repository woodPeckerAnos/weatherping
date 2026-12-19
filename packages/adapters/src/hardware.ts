import { parseSourcePayload } from "@weatherping/core";
import type { ObservationMeta, SourceConfig, SourcePayload } from "@weatherping/core";

export interface HardwareProcessResult {
  readonly payload: SourcePayload;
  readonly wetTransition?: { readonly wet: boolean };
  readonly diagnostics: readonly string[];
}

interface CumulativeMapping {
  readonly field: string;
  readonly target: "precipitation_rate";
}

function mapping(config: SourceConfig): CumulativeMapping | undefined {
  const value = config.options?.cumulative;
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.field === "string" && candidate.target === "precipitation_rate"
    ? { field: candidate.field, target: "precipitation_rate" }
    : undefined;
}

/**
 * Shared hardware ingress pipeline: partial-frame merge, cumulative-counter
 * differentiation and wet/dry metadata. Counter resets establish a new
 * baseline and deliberately emit no rate, so a reboot cannot create rain.
 */
export class HardwareFrameProcessor {
  private previousCumulative?: { at: number; value: number };
  private previousPayload?: SourcePayload;
  private previousWet?: boolean;
  private lastWetAt?: Date;
  private drySince: Date | undefined;

  constructor(private readonly config: SourceConfig) {}

  process(input: unknown, now: Date): HardwareProcessResult {
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new TypeError("ingest body must be an object");
    const frame = structuredClone(input) as Record<string, unknown>;
    const diagnostics: string[] = [];
    const cumulative = mapping(this.config);
    let derivedRate: number | undefined;
    let discardPreviousRate = false;
    if (cumulative) {
      const values = typeof frame.values === "object" && frame.values !== null
        ? frame.values as Record<string, unknown>
        : undefined;
      const raw = frame[cumulative.field] ?? values?.[cumulative.field];
      delete frame[cumulative.field];
      if (values) delete values[cumulative.field];
      if (raw !== undefined) {
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) throw new RangeError(`${cumulative.field} must be a non-negative number`);
        const previous = this.previousCumulative;
        const elapsedHours = previous ? (now.getTime() - previous.at) / 3_600_000 : 0;
        if (previous && raw < previous.value) {
          diagnostics.push(`${this.config.id}: cumulative counter reset; baseline replaced`);
          discardPreviousRate = true;
        } else if (previous && elapsedHours > 0) {
          derivedRate = (raw - previous.value) / elapsedHours;
        } else {
          discardPreviousRate = true;
        }
        this.previousCumulative = { at: now.getTime(), value: raw };
      }
    }
    if (derivedRate !== undefined) {
      if (frame.values !== undefined) {
        (frame.values as Record<string, unknown>)[cumulative?.target ?? "precipitation_rate"] = derivedRate;
      } else {
        frame[cumulative?.target ?? "precipitation_rate"] = derivedRate;
      }
    }

    const parsed = parseSourcePayload(frame, {
      sourceId: this.config.id,
      kind: "device",
      now,
      trustServerClock: this.config.trustServerClock ?? false,
      allowEmpty: true
    });
    diagnostics.push(...parsed.diagnostics);
    const hasPrecipitationReading = parsed.payload.values?.is_precipitating !== undefined ||
      parsed.payload.values?.precipitation_rate !== undefined;
    const mergedValues = { ...this.previousPayload?.values, ...parsed.payload.values };
    if (discardPreviousRate) delete mergedValues.precipitation_rate;
    const wet = mergedValues.is_precipitating === 1 ||
      (mergedValues.precipitation_rate !== undefined && mergedValues.precipitation_rate > (this.config.precipitationWetThreshold ?? 0));
    const transition = this.previousWet !== undefined && this.previousWet !== wet
      ? { wet }
      : this.previousWet === undefined && hasPrecipitationReading ? { wet } : undefined;
    if (hasPrecipitationReading) {
      if (wet) {
        this.lastWetAt = now;
        this.drySince = undefined;
      } else {
        if (this.previousWet !== false || !this.drySince) this.drySince = now;
      }
      this.previousWet = wet;
    }
    const observationMeta: ObservationMeta = {
      ...(this.lastWetAt ? { lastWetAt: this.lastWetAt } : {}),
      ...(this.drySince ? { drySince: this.drySince } : {})
    };
    const payload: SourcePayload = {
      ...parsed.payload,
      values: mergedValues,
      ...(Object.keys(observationMeta).length > 0 ? { observationMeta } : {})
    };
    this.previousPayload = payload;
    return { payload, ...(transition ? { wetTransition: transition } : {}), diagnostics };
  }
}
