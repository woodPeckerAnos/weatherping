import { addMinutes, dateFromEpoch } from "./time.js";
import type {
  Alert, LocalObservation, ResolvedTimeline, SourceConfig, SourcePayload, TimeSlice, TimelineSource
} from "./types.js";
import type { VariableId } from "./variables.js";

export interface ResolveTimelineOptions {
  readonly now: Date;
  readonly horizonMinutes: number;
  readonly defaultObservationSpanMinutes?: number;
}

interface Interval {
  readonly start: number;
  readonly end: number;
  readonly values: SourcePayload["values"];
}

interface UsableSource {
  readonly config: SourceConfig;
  readonly payload: SourcePayload;
  readonly intervals: readonly Interval[];
}

function isStale(source: TimelineSource, now: Date): boolean {
  return !source.payload || source.failed === true ||
    now.getTime() - source.payload.at.getTime() > source.config.staleAfterMinutes * 60_000;
}

function sourceIntervals(source: TimelineSource, now: Date, horizon: Date, defaultSpan: number): Interval[] {
  const payload = source.payload;
  if (!payload) return [];
  const intervals: Interval[] = [];
  const span = source.config.observationSpanMinutes ?? defaultSpan;
  if (payload.values) {
    const observationEnd = addMinutes(now, span).getTime();
    const end = horizon.getTime() === now.getTime() ? observationEnd : Math.min(horizon.getTime(), observationEnd);
    intervals.push({ start: now.getTime(), end, values: payload.values });
  }
  for (const sample of payload.samples ?? []) {
    const start = sample.start.getTime();
    const end = sample.end?.getTime() ?? addMinutes(sample.start, payload.stepMinutes || span).getTime();
    intervals.push({ start, end, values: sample.values });
  }
  const pointObservation = horizon.getTime() === now.getTime();
  return intervals.filter((interval) => interval.end > interval.start && interval.end > now.getTime() &&
    (interval.start < horizon.getTime() || (pointObservation && interval.start <= now.getTime())));
}

function valueAt(source: UsableSource, variable: VariableId, at: number, now: number): number | undefined {
  for (const interval of source.intervals) {
    // A zero-horizon timeline still reads its instantaneous observation.
    if ((at === now && interval.start <= now && now < interval.end) || (interval.start <= at && at < interval.end)) {
      const value = interval.values?.[variable];
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function payloadDeclares(payload: SourcePayload, variable: VariableId): boolean {
  return payload.values?.[variable] !== undefined || (payload.samples ?? []).some((sample) => sample.values[variable] !== undefined);
}

function activeAlerts(alerts: readonly Alert[], at: number): Alert[] {
  return alerts.filter((alert) => (!alert.start || alert.start.getTime() <= at) && (!alert.end || at < alert.end.getTime()));
}

/**
 * Split every source interval at the union of its boundaries. Each resulting
 * atom therefore has a constant value per variable (zero-order hold), even
 * when a 1-minute rain rate and a 30-minute probability are mixed.
 */
export function resolveTimeline(sources: readonly TimelineSource[], options: ResolveTimelineOptions): ResolvedTimeline {
  const { now } = options;
  const horizon = addMinutes(now, options.horizonMinutes);
  const defaultSpan = options.defaultObservationSpanMinutes ?? 5;
  const sorted = [...sources].filter((source) => source.config.enabled).sort((a, b) => a.config.priority - b.config.priority);
  const diagnostics: string[] = [];
  const usable: UsableSource[] = [];
  const unavailable = new Set<string>();
  const boundaries = new Set<number>([now.getTime(), horizon.getTime()]);

  for (const source of sorted) {
    if (!source.payload) {
      unavailable.add(source.config.id);
      diagnostics.push(`${source.config.id}: no payload`);
      continue;
    }
    if (isStale(source, now)) {
      unavailable.add(source.config.id);
      diagnostics.push(`${source.config.id}: failed or stale`);
      continue;
    }
    const intervals = sourceIntervals(source, now, horizon, defaultSpan);
    usable.push({ config: source.config, payload: source.payload, intervals });
    for (const interval of intervals) {
      boundaries.add(Math.max(now.getTime(), interval.start));
      boundaries.add(Math.min(horizon.getTime(), interval.end));
    }
    for (const alert of source.payload.alerts ?? []) {
      if (alert.start) boundaries.add(Math.max(now.getTime(), alert.start.getTime()));
      if (alert.end) boundaries.add(Math.min(horizon.getTime(), alert.end.getTime()));
    }
  }

  const allVariables = new Set<VariableId>(sorted.flatMap((source) => [...source.config.provides]));
  let degraded = false;
  const missingSources: string[] = [];
  for (const variable of allVariables) {
    const providers = sorted.filter((source) => source.config.provides.includes(variable));
    const primary = providers[0];
    if (!primary || !unavailable.has(primary.config.id)) continue;
    const fallback = usable.find((source) => source.config.provides.includes(variable) && payloadDeclares(source.payload, variable));
    if (fallback) {
      degraded = true;
      missingSources.push(primary.config.id);
      diagnostics.push(`${variable}: degraded from ${primary.config.id} to ${fallback.config.id}`);
    }
  }

  const alerts = usable
    .filter((source) => source.config.providesAlerts === true)
    .flatMap((source) => source.payload.alerts ?? [])
    .filter((alert, index, all) => all.findIndex((candidate) => candidate.id === alert.id) === index);

  const points = [...boundaries]
    .filter((point) => point >= now.getTime() && point <= horizon.getTime())
    .sort((a, b) => a - b);
  const slices: TimeSlice[] = [];
  for (let index = 0; index < points.length - 1 || (options.horizonMinutes === 0 && index === 0); index += 1) {
    const start = points[index] ?? now.getTime();
    const end = options.horizonMinutes === 0 ? now.getTime() : points[index + 1] ?? horizon.getTime();
    if (end < start || (end === start && options.horizonMinutes !== 0)) continue;
    const values: Partial<Record<VariableId, Readonly<Record<string, number>>>> = {};
    const missing = new Set<string>(missingSources);
    for (const variable of allVariables) {
      const bySource: Record<string, number> = {};
      for (const source of usable) {
        if (!source.config.provides.includes(variable)) continue;
        const value = valueAt(source, variable, start, now.getTime());
        if (value !== undefined) bySource[source.config.id] = value;
      }
      if (Object.keys(bySource).length > 0) values[variable] = bySource;
    }
    slices.push({
      start: dateFromEpoch(start),
      end: dateFromEpoch(end),
      values,
      alerts: activeAlerts(alerts, start),
      degraded,
      missingSources: [...missing]
    });
  }

  let localObservation: LocalObservation | undefined;
  const local = usable.find((source) => source.config.kind === "device" &&
    (source.config.provides.includes("is_precipitating") || source.config.provides.includes("precipitation_rate")));
  if (local) {
    const switchValue = valueAt(local, "is_precipitating", now.getTime(), now.getTime());
    const rate = valueAt(local, "precipitation_rate", now.getTime(), now.getTime());
    const threshold = local.config.precipitationWetThreshold ?? 0;
    const wet = switchValue === 1 || (rate !== undefined && rate > threshold);
    const meta = local.payload.observationMeta;
    const lastWetAt = wet ? now : meta?.lastWetAt;
    localObservation = {
      wet,
      sourceId: local.config.id,
      ...(lastWetAt ? { lastWetAt } : {}),
      ...(meta?.drySince ? { drySince: meta.drySince } : {})
    };
  }

  return {
    now,
    slices,
    alerts,
    degraded,
    diagnostics,
    ...(localObservation ? { localObservation } : {})
  };
}
