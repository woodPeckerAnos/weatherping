import type { LocationConfig, Rule, RuleState, SourceConfig, SourcePayload } from "./types.js";
import type { VariableId } from "./variables.js";

export interface Clock {
  now(): Date;
}

export interface SourceRequest {
  readonly now: Date;
  readonly variables: readonly VariableId[];
  readonly horizonMinutes: number;
  readonly location: LocationConfig;
}

export interface WeatherSource {
  readonly config: SourceConfig;
  fetch(request: SourceRequest): Promise<SourcePayload>;
  peek?(): SourcePayload | undefined;
}

export interface NotificationMessage {
  readonly level: "forecast" | "met" | "service";
  readonly title: string;
  readonly body: string;
  readonly ruleId: string;
  readonly meta: Readonly<Record<string, unknown>>;
}

export interface Notifier {
  readonly id: string;
  /** Optional external channels are best-effort and never block local delivery or rule commit. */
  readonly optional?: boolean;
  send(message: NotificationMessage): Promise<void>;
}

export interface RuleStore {
  /** Null means first initialization; an empty array is an intentional empty ruleset. */
  load(): Promise<readonly Rule[] | null>;
  save(rules: readonly Rule[]): Promise<void>;
}

export interface StateStore {
  load(): Promise<Readonly<Record<string, RuleState>>>;
  save(states: Readonly<Record<string, RuleState>>): Promise<void>;
}
