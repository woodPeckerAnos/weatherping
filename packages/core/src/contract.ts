import { parseDate } from "./time.js";
import type { Alert, ObservationMeta, SourceKind, SourcePayload, TimelineSample } from "./types.js";
import { normalizeValues } from "./variables.js";

export interface PayloadParseOptions {
  readonly sourceId?: string;
  readonly kind?: SourceKind;
  readonly now?: Date;
  readonly trustServerClock?: boolean;
  readonly stepMinutes?: number;
  readonly allowEmpty?: boolean;
}

export interface PayloadParseResult {
  readonly payload: SourcePayload;
  readonly diagnostics: readonly string[];
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function optionalDate(value: unknown, label: string): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) {
    throw new TypeError(`${label} must be an ISO timestamp`);
  }
  return parseDate(value, label);
}

function parseAlerts(value: unknown, sourceId: string): Alert[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError("alerts must be an array");
  return value.map((entry, index) => {
    const alert = object(entry, `alerts[${index}]`);
    if (typeof alert.type !== "string" || alert.type.length === 0) throw new TypeError("alert.type is required");
    if (!Number.isInteger(alert.level) || Number(alert.level) < 1 || Number(alert.level) > 4) {
      throw new RangeError("alert.level must be 1..4");
    }
    const start = optionalDate(alert.start, "alert.start");
    const end = optionalDate(alert.end, "alert.end");
    return {
      id: typeof alert.id === "string" ? alert.id : `${sourceId}-${index}-${alert.type}`,
      type: alert.type,
      level: Number(alert.level) as 1 | 2 | 3 | 4,
      ...(typeof alert.title === "string" ? { title: alert.title } : {}),
      ...(typeof alert.description === "string" ? { description: alert.description } : {}),
      source: typeof alert.source === "string" ? alert.source : sourceId,
      ...(start ? { start } : {}),
      ...(end ? { end } : {})
    };
  });
}

function parseMeta(value: unknown): ObservationMeta | undefined {
  if (value === undefined) return undefined;
  const meta = object(value, "observationMeta");
  const lastWetAt = optionalDate(meta.lastWetAt, "observationMeta.lastWetAt");
  const drySince = optionalDate(meta.drySince, "observationMeta.drySince");
  return { ...(lastWetAt ? { lastWetAt } : {}), ...(drySince ? { drySince } : {}) };
}

/**
 * One validator/normalizer for pulled and pushed frames. Flat device JSON is
 * interpreted as `values`; protocol metadata is supplied by the transport.
 */
export function parseSourcePayload(input: unknown, options: PayloadParseOptions = {}): PayloadParseResult {
  const raw = object(input, "SourcePayload");
  if (raw.contractVersion !== undefined && raw.contractVersion !== 1) {
    throw new RangeError("contractVersion must be 1");
  }
  const sourceId = options.sourceId ?? raw.sourceId;
  if (typeof sourceId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(sourceId)) {
    throw new TypeError("sourceId is required and must be URL-safe");
  }
  const kind = options.kind ?? raw.kind ?? "device";
  if (kind !== "api" && kind !== "device") throw new TypeError("kind must be api or device");
  if (options.trustServerClock !== true && raw.at === undefined && options.now === undefined) {
    throw new TypeError("at is required when the source clock is not trusted");
  }
  const at = options.trustServerClock === true
    ? options.now ?? optionalDate(raw.at, "at")
    : optionalDate(raw.at, "at") ?? options.now;
  if (!at) throw new TypeError("at is required");
  const stepMinutes = options.stepMinutes ?? raw.stepMinutes ?? 0;
  if (typeof stepMinutes !== "number" || !Number.isFinite(stepMinutes) || stepMinutes < 0 || stepMinutes > 1440) {
    throw new RangeError("stepMinutes must be between 0 and 1440");
  }

  const protocolKeys = new Set(["contractVersion", "sourceId", "kind", "at", "stepMinutes", "values", "samples", "alerts", "observationMeta"]);
  const flatValues = Object.fromEntries(Object.entries(raw).filter(([key]) => !protocolKeys.has(key)));
  const normalized = normalizeValues(raw.values === undefined ? flatValues : raw.values);
  const diagnostics = normalized.unknownFields.map((field) => `${sourceId}: ignored unknown field ${field}`);

  let samples: TimelineSample[] | undefined;
  if (raw.samples !== undefined) {
    if (!Array.isArray(raw.samples)) throw new TypeError("samples must be an array");
    samples = raw.samples.map((entry, index) => {
      const sample = object(entry, `samples[${index}]`);
      const start = optionalDate(sample.start, `samples[${index}].start`);
      if (!start) throw new TypeError(`samples[${index}].start is required`);
      const end = optionalDate(sample.end, `samples[${index}].end`);
      if (end && end.getTime() <= start.getTime()) throw new RangeError("sample.end must be after start");
      const values = normalizeValues(sample.values);
      diagnostics.push(...values.unknownFields.map((field) => `${sourceId}: ignored sample field ${field}`));
      return { start, ...(end ? { end } : {}), values: values.values };
    });
  }

  const hasValues = Object.keys(normalized.values).length > 0;
  if (options.allowEmpty !== true && !hasValues && (samples === undefined || samples.length === 0) && raw.alerts === undefined) {
    throw new TypeError("payload must contain at least one known value, sample, or alert");
  }
  const alerts = parseAlerts(raw.alerts, sourceId);
  const observationMeta = parseMeta(raw.observationMeta);
  return {
    payload: {
      contractVersion: 1,
      sourceId,
      kind,
      at,
      stepMinutes,
      ...(hasValues ? { values: normalized.values } : {}),
      ...(samples ? { samples } : {}),
      ...(alerts ? { alerts } : {}),
      ...(observationMeta ? { observationMeta } : {})
    },
    diagnostics
  };
}
