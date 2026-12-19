import { assessTimeline, findQualifyingWindows, truthAt } from "./clauses.js";
import { dateFromEpoch, formatLocal, isWithinActiveHours, localDay } from "./time.js";
import type {
  Effect, LocationConfig, QualifyingWindow, ResolvedTimeline, Rule, RuleEvaluation, RuleState
} from "./types.js";
import { initialRuleState } from "./types.js";

export interface EvaluateRuleOptions {
  readonly now: Date;
  readonly location: LocationConfig;
  readonly indeterminateThreshold?: number;
}

const START_TOLERANCE_MS = 10 * 60_000;
const NEAR_NOW_MS = 60_000;

function isNearNow(window: QualifyingWindow, now: Date): boolean {
  return window.start.getTime() <= now.getTime() + NEAR_NOW_MS && window.end.getTime() >= now.getTime();
}

function sameStart(a: Date | null, b: Date): boolean {
  return a !== null && Math.abs(a.getTime() - b.getTime()) <= START_TOLERANCE_MS;
}

function message(rule: Rule, window: QualifyingWindow, level: "forecast" | "met", location: LocationConfig): string {
  const duration = Math.max(0, Math.round((window.end.getTime() - window.start.getTime()) / 60_000));
  const fallback = level === "met"
    ? `${rule.name}已达标，预计持续 ${duration} 分钟。`
    : `${rule.name}将在 ${formatLocal(window.start, location.timeZone)} 达标，预计持续 ${duration} 分钟。`;
  return (rule.message ?? fallback)
    .replaceAll("{{name}}", rule.name)
    .replaceAll("{{start}}", formatLocal(window.start, location.timeZone))
    .replaceAll("{{end}}", formatLocal(window.end, location.timeZone))
    .replaceAll("{{duration}}", String(duration));
}

function notifyEffect(rule: Rule, window: QualifyingWindow, level: "forecast" | "met", location: LocationConfig): Effect {
  return {
    type: "notify",
    ruleId: rule.id,
    level,
    title: level === "met" ? `${rule.name}已达标` : `${rule.name}预告`,
    body: message(rule, window, level, location),
    window
  };
}

function prepareState(state: RuleState, day: string): RuleState {
  const current = state.stats.day === day
    ? state
    : { ...state, stats: { ...initialRuleState(day).stats }, notifiedWindowKeys: state.notifiedWindowKeys.filter((key) => key.startsWith(`${day}:`)) };
  return { ...current, stats: { ...current.stats, evaluations: current.stats.evaluations + 1 } };
}

/**
 * Pure rule lifecycle. Notification effects are committed by the app only
 * after delivery; callers can safely retain the previous state on failure.
 */
export function evaluateRule(
  rule: Rule,
  timeline: ResolvedTimeline,
  previous: RuleState,
  options: EvaluateRuleOptions
): RuleEvaluation {
  const { now, location } = options;
  if (previous.phase === "done" || previous.phase === "expired") {
    return { state: previous, effects: [], diagnostic: `rule is ${previous.phase}` };
  }
  const day = localDay(now, location.timeZone);
  let state = prepareState(previous, day);
  if (rule.broadcast.expiresAt && rule.broadcast.expiresAt.getTime() <= now.getTime()) {
    return { state: { ...state, phase: "expired", confirmCount: 0, pendingStart: null }, effects: [], diagnostic: "rule expired" };
  }

  const windows = findQualifyingWindows(rule, timeline);
  const assessment = assessTimeline(rule, timeline);
  const first = windows[0];
  const observedUnmet = timeline.slices.some((slice) =>
    truthAt(rule, slice) === false && (!first || slice.start.getTime() <= first.start.getTime()));
  if (observedUnmet || assessment === false) {
    state = { ...state, hasObservedUnmet: true, edgeArmed: true };
  }

  if (assessment === "unknown") {
    const indeterminateCount = state.indeterminateCount + 1;
    const threshold = options.indeterminateThreshold ?? 3;
    const canAlert = indeterminateCount >= threshold &&
      (!state.lastServiceAlertAt || now.getTime() - state.lastServiceAlertAt.getTime() >= 60 * 60_000);
    const effects: Effect[] = canAlert ? [{
      type: "service-alert",
      ruleId: rule.id,
      title: `${rule.name}数据不足`,
      body: `规则 ${rule.name} 已连续 ${indeterminateCount} 次无法判定，请检查数据源。`
    }] : [];
    return {
      state: {
        ...state,
        indeterminateCount,
        ...(canAlert ? { lastServiceAlertAt: now } : {})
      },
      effects,
      diagnostic: "insufficient data; lifecycle phase preserved"
    };
  }
  state = { ...state, indeterminateCount: 0 };

  if (!first) {
    return {
      state: {
        ...state,
        phase: "idle",
        confirmCount: 0,
        pendingStart: null,
        lastMetAt: null,
        // An interrupted run is a new event. Window deduplication must not
        // survive that interruption, while lastNotifiedAt still enforces cooldown.
        lastNotifiedStart: null,
        lastNotifiedLevel: null,
        notifiedWindowKeys: []
      },
      effects: [],
      diagnostic: "no qualifying window"
    };
  }

  // Once firing, a continuous run is one event. Sliding `now` forward must
  // never create a fresh notification merely because a cooldown elapsed.
  if (state.phase === "firing" && isNearNow(first, now)) {
    return {
      state: { ...state, lastMetAt: now, confirmCount: 0, pendingStart: null },
      effects: [],
      diagnostic: "continuous firing window retained"
    };
  }

  if (rule.triggerMode === "edge" && !state.edgeArmed && !observedUnmet) {
    return {
      state: { ...state, phase: "idle", confirmCount: 0, pendingStart: null },
      effects: [],
      diagnostic: "edge trigger is waiting for an unmet observation"
    };
  }

  const bothNearNow = state.pendingStart !== null && isNearNow(first, now) &&
    Math.abs(state.pendingStart.getTime() - now.getTime()) <= NEAR_NOW_MS;
  const confirmed = sameStart(state.pendingStart, first.start) || bothNearNow;
  const confirmCount = confirmed ? state.confirmCount + 1 : 1;
  state = {
    ...state,
    confirmCount,
    pendingStart: confirmed ? state.pendingStart : first.start,
    lastMetAt: isNearNow(first, now) ? now : state.lastMetAt
  };
  if (confirmCount < Math.max(1, rule.broadcast.confirmTicks)) {
    return { state: { ...state, phase: "pending" }, effects: [], diagnostic: `confirmation ${confirmCount}/${rule.broadcast.confirmTicks}` };
  }

  const level: "forecast" | "met" = rule.broadcast.leadMinutes === 0 ||
    first.start.getTime() - now.getTime() <= rule.broadcast.leadMinutes * 60_000 ? "met" : "forecast";
  const dayKey = first.aggregateAnchored === true
    ? `${day}:aggregate:${level}`
    : `${day}:${Math.round(first.start.getTime() / 60_000)}:${level}`;
  const duplicate = (level === state.lastNotifiedLevel && sameStart(state.lastNotifiedStart, first.start)) ||
    state.notifiedWindowKeys.includes(dayKey);
  if (duplicate) {
    return {
      state: { ...state, phase: level === "met" ? "firing" : "announced" },
      effects: [],
      diagnostic: "window and level already notified"
    };
  }
  const coolingDown = rule.broadcast.mode === "recurring" && state.lastNotifiedAt !== null &&
    now.getTime() - state.lastNotifiedAt.getTime() < rule.broadcast.cooldownMinutes * 60_000;
  if (coolingDown || !isWithinActiveHours(now, rule.broadcast.activeHours, location.timeZone)) {
    return {
      state: { ...state, phase: "pending" },
      effects: [],
      diagnostic: coolingDown ? "notification cooldown" : "outside active hours"
    };
  }

  const effect = notifyEffect(rule, first, level, location);
  state = {
    ...state,
    phase: rule.broadcast.mode === "once" ? "done" : level === "met" ? "firing" : "announced",
    lastNotifiedAt: now,
    lastNotifiedStart: first.start,
    lastNotifiedLevel: level,
    lastMetAt: isNearNow(first, now) ? now : state.lastMetAt,
    notifiedWindowKeys: [...state.notifiedWindowKeys.slice(-63), dayKey],
    stats: { ...state.stats, notifications: state.stats.notifications + 1 },
    confirmCount: 0,
    pendingStart: null
  };
  return { state, effects: [effect], diagnostic: `${level} notification ready` };
}

export function evaluateRuleDryRun(rule: Rule, timeline: ResolvedTimeline, now: Date, location: LocationConfig): {
  readonly windows: readonly QualifyingWindow[];
  readonly assessment: ReturnType<typeof assessTimeline>;
  readonly timeline: ResolvedTimeline;
} {
  const windows = findQualifyingWindows(rule, timeline);
  return { windows, assessment: assessTimeline(rule, timeline), timeline };
}

export function windowKey(window: QualifyingWindow): string {
  return `${dateFromEpoch(window.start.getTime()).toISOString()}/${dateFromEpoch(window.end.getTime()).toISOString()}`;
}
