import { addMinutes, dateFromEpoch } from "./time.js";
import type {
  Alert, Clause, MetricClause, QualifyingWindow, ResolvedTimeline, Rule, TimeSlice, Truth
} from "./types.js";
import type { VariableId } from "./variables.js";

export function compare(value: number, clause: Pick<MetricClause, "op" | "value">): boolean {
  const expected = clause.value;
  switch (clause.op) {
    case "lt": return typeof expected === "number" && value < expected;
    case "lte": return typeof expected === "number" && value <= expected;
    case "gt": return typeof expected === "number" && value > expected;
    case "gte": return typeof expected === "number" && value >= expected;
    case "eq": return typeof expected === "number" && value === expected;
    case "between": return Array.isArray(expected) && expected.length === 2 && value >= Number(expected[0]) && value <= Number(expected[1]);
    case "in": return Array.isArray(expected) && expected.includes(value);
  }
}

export function metricAt(slice: TimeSlice, clause: MetricClause): Truth {
  const values = slice.values[clause.variable];
  if (!values) return "unknown";
  const value = clause.source ? values[clause.source] : Object.values(values)[0];
  return value === undefined ? "unknown" : compare(value, clause);
}

/** Type and level are deliberately checked on one Alert, never across the set. */
export function alertMatches(alert: Alert, clause: Extract<Clause, { kind: "alert" }>): boolean {
  return (clause.source === undefined || alert.source === clause.source) &&
    (clause.types === undefined || clause.types.includes(alert.type)) &&
    (clause.minLevel === undefined || alert.level >= clause.minLevel);
}

export function clauseAt(slice: TimeSlice, clause: Clause): Truth {
  if (clause.kind === "metric") return metricAt(slice, clause);
  const relevant = slice.alerts.filter((alert) => clause.source === undefined || alert.source === clause.source);
  if (relevant.length === 0) return "unknown";
  return relevant.some((alert) => alertMatches(alert, clause));
}

export function combineTruth(match: Rule["match"], values: readonly Truth[]): Truth {
  if (match === "any") {
    if (values.includes(true)) return true;
    return values.includes("unknown") ? "unknown" : false;
  }
  if (values.includes(false)) return false;
  return values.includes("unknown") ? "unknown" : true;
}

interface AggregateResult {
  readonly truth: Truth;
  readonly value?: number;
  readonly anchor?: Date;
}

export function evaluateAggregate(clause: MetricClause, timeline: ResolvedTimeline): AggregateResult {
  let value: number | undefined;
  let totalDuration = 0;
  let anchor: Date | undefined;
  let found = false;
  for (const slice of timeline.slices) {
    const duration = Math.max(0, slice.end.getTime() - slice.start.getTime()) / 60_000;
    const raw = clause.source
      ? slice.values[clause.variable]?.[clause.source]
      : Object.values(slice.values[clause.variable] ?? {})[0];
    if (raw === undefined) continue;
    found = true;
    if (clause.agg === "integrate") {
      // Rate (units/hour) × real atom duration (minutes / 60) = accumulated units.
      value = (value ?? 0) + raw * duration / 60;
    } else if (clause.agg === "avg") {
      value = ((value ?? 0) * totalDuration + raw * duration) / Math.max(duration, totalDuration + duration);
      totalDuration += duration;
    } else if (clause.agg === "min") {
      value = value === undefined ? raw : Math.min(value, raw);
    } else {
      value = value === undefined ? raw : Math.max(value, raw);
    }
    if (anchor === undefined && compare(value, clause)) anchor = slice.start;
  }
  if (!found || value === undefined) return { truth: "unknown" };
  return { truth: compare(value, clause), value, ...(anchor ? { anchor } : {}) };
}

export function truthAt(rule: Rule, slice: TimeSlice): Truth {
  return combineTruth(rule.match, rule.clauses.map((clause) => clauseAt(slice, clause)));
}

function usesPrecipitation(rule: Rule): boolean {
  const variables = new Set<VariableId>(["is_precipitating", "precipitation_rate", "precipitation_amount_1h", "snowfall_rate"]);
  return rule.clauses.some((clause) => clause.kind === "metric" && variables.has(clause.variable));
}

function vetoUntil(rule: Rule, timeline: ResolvedTimeline): number {
  const observation = timeline.localObservation;
  if (!observation || !usesPrecipitation(rule)) return Number.NEGATIVE_INFINITY;
  const hold = rule.clearHoldMinutes ?? 0;
  const now = timeline.now.getTime();
  const recentWet = observation.lastWetAt ? addMinutes(observation.lastWetAt, hold).getTime() : Number.NEGATIVE_INFINITY;
  const confirmedDry = observation.drySince ? addMinutes(observation.drySince, hold).getTime() : Number.NEGATIVE_INFINITY;
  const wetHold = observation.wet ? addMinutes(timeline.now, Math.max(1, hold)).getTime() : Number.NEGATIVE_INFINITY;
  return Math.max(recentWet, confirmedDry, wetHold, now);
}

function aggregateWindows(rule: Rule, timeline: ResolvedTimeline): QualifyingWindow[] {
  const results = rule.clauses.map((clause) => clause.kind === "metric" && clause.agg
    ? evaluateAggregate(clause, timeline)
    : { truth: clauseAt(timeline.slices[0] ?? { start: timeline.now, end: timeline.now, values: {}, alerts: timeline.alerts, degraded: false, missingSources: [] }, clause) });
  const truth = combineTruth(rule.match, results.map((result) => result.truth));
  if (truth !== true) return [];
  const anchors = results.flatMap((result) => result.anchor ? [result.anchor] : []);
  const start = anchors.length > 0
    ? dateFromEpoch(Math.min(...anchors.map((date) => date.getTime())))
    : timeline.now;
  const end = timeline.slices.at(-1)?.end ?? timeline.now;
  return [{ start, end, clauses: rule.clauses, aggregateAnchored: true }];
}

/** Find continuous true runs using actual millisecond spans, never sample counts. */
export function findQualifyingWindows(rule: Rule, timeline: ResolvedTimeline): QualifyingWindow[] {
  const blockedUntil = vetoUntil(rule, timeline);
  // A trusted wet contact (or an unexpired dry confirmation hold) vetoes the
  // whole candidate set. This prevents a one-minute optimistic API seam from
  // producing either an immediate alert or a premature clearing forecast.
  if (timeline.now.getTime() < blockedUntil) return [];
  const pointClauses = rule.clauses.filter((clause) => clause.kind === "alert" || !clause.agg);
  if (pointClauses.length === 0) return aggregateWindows(rule, timeline);
  const aggregateResults = new Map<Clause, AggregateResult>();
  for (const clause of rule.clauses) {
    if (clause.kind === "metric" && clause.agg) aggregateResults.set(clause, evaluateAggregate(clause, timeline));
  }
  const windows: QualifyingWindow[] = [];
  let runStart: Date | null = null;
  let duration = 0;

  const closeRun = (end: Date): void => {
    if (runStart && (duration * 60_000 >= rule.forMinutes * 60_000 || rule.forMinutes === 0)) {
      windows.push({ start: runStart, end, clauses: rule.clauses });
    }
    runStart = null;
    duration = 0;
  };

  for (const slice of timeline.slices) {
    const vetoed = slice.start.getTime() < blockedUntil;
    const truth = vetoed ? false : combineTruth(rule.match, rule.clauses.map((clause) => {
      const aggregated = aggregateResults.get(clause);
      return aggregated ? aggregated.truth : clauseAt(slice, clause);
    }));
    if (truth === true) {
      if (!runStart) runStart = slice.start;
      duration += Math.max(0, slice.end.getTime() - slice.start.getTime()) / 60_000;
    } else {
      closeRun(slice.start);
    }
  }
  closeRun(timeline.slices.at(-1)?.end ?? timeline.now);
  return windows;
}

export function assessTimeline(rule: Rule, timeline: ResolvedTimeline): Truth {
  if (findQualifyingWindows(rule, timeline).length > 0) return true;
  const values = timeline.slices.map((slice) => truthAt(rule, slice));
  if (values.includes(false)) return false;
  return values.includes("unknown") ? "unknown" : false;
}
