import type { VariableId, WeatherValues } from "./variables.js";

export type SourceKind = "api" | "device";
export type SourceRole = "observation" | "forecast" | "both";
export type Truth = true | false | "unknown";

export interface Alert {
  readonly id: string;
  readonly type: string;
  readonly level: 1 | 2 | 3 | 4;
  readonly title?: string;
  readonly description?: string;
  readonly source?: string;
  readonly start?: Date;
  readonly end?: Date;
}

export interface TimelineSample {
  readonly start: Date;
  readonly end?: Date;
  readonly values: WeatherValues;
}

export interface ObservationMeta {
  readonly lastWetAt?: Date;
  readonly drySince?: Date;
}

export interface SourcePayload {
  readonly contractVersion: 1;
  readonly sourceId: string;
  readonly kind: SourceKind;
  readonly at: Date;
  readonly stepMinutes: number;
  readonly values?: WeatherValues;
  readonly samples?: readonly TimelineSample[];
  readonly alerts?: readonly Alert[];
  readonly observationMeta?: ObservationMeta;
}

export interface SourceConfig {
  readonly id: string;
  readonly enabled: boolean;
  readonly type: string;
  readonly kind: SourceKind;
  readonly role: SourceRole;
  readonly priority: number;
  readonly provides: readonly VariableId[];
  readonly providesAlerts?: boolean;
  readonly staleAfterMinutes: number;
  readonly maxCallsPerDay?: number;
  readonly trustServerClock?: boolean;
  readonly observationSpanMinutes?: number;
  readonly precipitationWetThreshold?: number;
  readonly tokenEnv?: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface MetricClause {
  readonly kind: "metric";
  readonly variable: VariableId;
  readonly op: "lt" | "lte" | "gt" | "gte" | "eq" | "between" | "in";
  readonly value: number | readonly [number, number] | readonly number[];
  readonly agg?: "min" | "max" | "avg" | "integrate";
  readonly source?: string;
}

export interface AlertClause {
  readonly kind: "alert";
  readonly types?: readonly string[];
  readonly minLevel?: 1 | 2 | 3 | 4;
  readonly source?: string;
}

export type Clause = MetricClause | AlertClause;

export interface ActiveHours {
  readonly start: string;
  readonly end: string;
}

export interface BroadcastConfig {
  readonly mode: "recurring" | "once";
  readonly leadMinutes: number;
  readonly confirmTicks: number;
  readonly cooldownMinutes: number;
  readonly activeHours?: ActiveHours;
  readonly expiresAt?: Date;
}

export interface Rule {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly match: "all" | "any";
  readonly clauses: readonly Clause[];
  readonly forMinutes: number;
  readonly horizonMinutes: number;
  readonly triggerMode?: "state" | "edge";
  readonly clearHoldMinutes?: number;
  readonly broadcast: BroadcastConfig;
  readonly message?: string;
}

export interface RuleStats {
  readonly day: string;
  readonly evaluations: number;
  readonly notifications: number;
}

export interface RuleState {
  readonly phase: "idle" | "pending" | "announced" | "firing" | "done" | "expired";
  readonly confirmCount: number;
  readonly pendingStart: Date | null;
  readonly lastMetAt: Date | null;
  readonly lastNotifiedAt: Date | null;
  readonly lastNotifiedStart: Date | null;
  readonly lastNotifiedLevel: "forecast" | "met" | null;
  readonly indeterminateCount: number;
  readonly lastServiceAlertAt: Date | null;
  readonly edgeArmed: boolean;
  readonly hasObservedUnmet: boolean;
  readonly notifiedWindowKeys: readonly string[];
  readonly stats: RuleStats;
}

export interface LocationConfig {
  readonly latitude: number;
  readonly longitude: number;
  readonly timeZone: string;
  readonly name?: string;
}

export interface TimeSlice {
  readonly start: Date;
  readonly end: Date;
  readonly values: Readonly<Partial<Record<VariableId, Readonly<Record<string, number>>>>>;
  readonly alerts: readonly Alert[];
  readonly degraded: boolean;
  readonly missingSources: readonly string[];
}

export interface ResolvedTimeline {
  readonly now: Date;
  readonly slices: readonly TimeSlice[];
  readonly alerts: readonly Alert[];
  readonly degraded: boolean;
  readonly diagnostics: readonly string[];
  readonly localObservation?: LocalObservation;
}

export interface LocalObservation {
  readonly wet: boolean;
  readonly sourceId: string;
  readonly lastWetAt?: Date;
  readonly drySince?: Date;
}

export interface TimelineSource {
  readonly config: SourceConfig;
  readonly payload?: SourcePayload;
  readonly failed?: boolean;
}

export interface QualifyingWindow {
  readonly start: Date;
  readonly end: Date;
  readonly clauses: readonly Clause[];
  readonly aggregateAnchored?: boolean;
}

export type Effect =
  | {
      readonly type: "notify";
      readonly ruleId: string;
      readonly level: "forecast" | "met";
      readonly title: string;
      readonly body: string;
      readonly window: QualifyingWindow;
    }
  | {
      readonly type: "service-alert";
      readonly ruleId: string;
      readonly title: string;
      readonly body: string;
    };

export interface RuleEvaluation {
  readonly state: RuleState;
  readonly effects: readonly Effect[];
  readonly diagnostic: string;
}

export function initialRuleState(day: string): RuleState {
  return {
    phase: "idle",
    confirmCount: 0,
    pendingStart: null,
    lastMetAt: null,
    lastNotifiedAt: null,
    lastNotifiedStart: null,
    lastNotifiedLevel: null,
    indeterminateCount: 0,
    lastServiceAlertAt: null,
    edgeArmed: false,
    hasObservedUnmet: false,
    notifiedWindowKeys: [],
    stats: { day, evaluations: 0, notifications: 0 }
  };
}
