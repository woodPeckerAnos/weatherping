import {
  addMinutes, assessTimeline, evaluateRule, findQualifyingWindows, initialRuleState, isWithinActiveHours,
  localDay, nextActiveStart, resolveTimeline
} from "@weatherping/core";
import type {
  Clock, Effect, NotificationMessage, Notifier, Rule, RuleState, SourceConfig,
  SourcePayload, SourceRequest, TimelineSource, VariableId, WeatherSource
} from "@weatherping/core";
import type { RuntimeLocation, RuntimeSnapshot, RuntimeStore } from "./runtime-store.js";
import { createWeatherUiSnapshot } from "./ui-state.js";
import type { WeatherUiSnapshot } from "./ui-state.js";

export interface SchedulerConfig {
  readonly pollSeconds: number;
  readonly idlePollSeconds: number;
}

export interface ServiceConfig {
  readonly sources: readonly SourceConfig[];
  readonly scheduler: SchedulerConfig;
}

export interface SourceHealth {
  readonly sourceId: string;
  readonly online: boolean | null;
  readonly callsToday: number;
  readonly quotaDay: string;
  readonly maxCallsPerDay?: number;
  readonly lastSuccessAt: Date | null;
  readonly lastError: string | null;
}

interface MutableHealth {
  sourceId: string;
  online: boolean | null;
  callsToday: number;
  quotaDay: string;
  maxCallsPerDay?: number;
  lastSuccessAt: Date | null;
  lastError: string | null;
}

export interface TickReport {
  readonly startedAt: Date;
  readonly durationMs: number;
  readonly notified: readonly string[];
  readonly failedRules: readonly string[];
  readonly skipped?: boolean;
}

export interface NotificationRecord extends NotificationMessage {
  readonly at: Date;
}

export interface DryRunResult {
  readonly ruleId: string;
  /** Location zone at evaluation time; historical cards must not inherit a later location's zone. */
  readonly timeZone: string;
  readonly assessment: ReturnType<typeof assessTimeline>;
  readonly windows: ReturnType<typeof findQualifyingWindows>;
  readonly degraded: boolean;
  readonly diagnostics: readonly string[];
}

export interface ServiceStatus {
  readonly disposed: boolean;
  readonly ticking: boolean;
  readonly location: RuntimeLocation | null;
  readonly lastTickAt: Date | null;
  readonly lastTickDurationMs: number | null;
  readonly sources: readonly SourceHealth[];
  /** Kept for API compatibility; keys are rule ids and values are live states. */
  readonly rules: Readonly<Record<string, RuleState>>;
  readonly ruleSummary: {
    readonly total: number;
    readonly enabled: number;
    readonly phases: Readonly<Record<RuleState["phase"], number>>;
  };
  readonly recentNotifications: readonly NotificationRecord[];
}

export interface ServiceOptions {
  readonly config: ServiceConfig;
  readonly sources: readonly WeatherSource[];
  readonly notifiers: readonly Notifier[];
  readonly runtimeStore: ServiceRuntimeStore;
  readonly clock: Clock;
  readonly logger?: (message: string) => void;
}

/** Structural port keeps service tests in memory; production uses RuntimeStore. */
export type ServiceRuntimeStore = Pick<RuntimeStore,
  "location" | "rules" | "ruleStates" | "snapshot" | "setLocation" | "upsertRule" |
  "deleteRule" | "setRuleEnabled" | "setRuleState" | "saveRuleStates">;

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

function fresh(config: SourceConfig, payload: SourcePayload, now: Date): boolean {
  return now.getTime() - payload.at.getTime() <= config.staleAfterMinutes * 60_000;
}

function declares(payload: SourcePayload, variable: VariableId): boolean {
  return payload.values?.[variable] !== undefined || payload.samples?.some((sample) => sample.values[variable] !== undefined) === true;
}

function coversForecast(payload: SourcePayload, now: Date, horizonMinutes: number): boolean {
  if (horizonMinutes === 0) return true;
  const target = addMinutes(now, horizonMinutes).getTime();
  return payload.samples?.some((sample) => (sample.end ?? addMinutes(sample.start, payload.stepMinutes)).getTime() >= target) === true;
}

function validateRule(rule: Rule): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(rule.id)) throw new TypeError("rule id must be URL-safe");
  if (rule.clauses.length === 0) throw new TypeError("rule requires at least one clause");
  if (rule.forMinutes < 0 || rule.horizonMinutes < 0 || rule.forMinutes > rule.horizonMinutes) {
    throw new RangeError("forMinutes must be >=0 and <= horizonMinutes");
  }
  if (!Number.isInteger(rule.broadcast.confirmTicks) || rule.broadcast.confirmTicks < 1) {
    throw new RangeError("confirmTicks must be a positive integer");
  }
}

export class WeatherPingService {
  private readonly health = new Map<string, MutableHealth>();
  private readonly notifications: NotificationRecord[] = [];
  private readonly notificationListeners = new Set<(notification: NotificationRecord) => void>();
  private readonly uiListeners = new Set<(snapshot: WeatherUiSnapshot) => void>();
  private lastUiJson: string | undefined;
  private tail: Promise<void> = Promise.resolve();
  private ticking = false;
  private disposed = false;
  private lastTickAt: Date | null = null;
  private lastTickDurationMs: number | null = null;

  private constructor(private readonly options: ServiceOptions) {
    const day = localDay(options.clock.now(), options.runtimeStore.location?.timeZone ?? "UTC");
    for (const source of options.sources) {
      this.health.set(source.config.id, {
        sourceId: source.config.id,
        online: null,
        callsToday: 0,
        quotaDay: day,
        ...(source.config.maxCallsPerDay !== undefined ? { maxCallsPerDay: source.config.maxCallsPerDay } : {}),
        lastSuccessAt: null,
        lastError: null
      });
    }
  }

  static async open(options: ServiceOptions): Promise<WeatherPingService> {
    Object.values(options.runtimeStore.rules).forEach(validateRule);
    return new WeatherPingService(options);
  }

  listRules(): readonly Rule[] { return Object.values(this.options.runtimeStore.rules); }
  listStates(): Readonly<Record<string, RuleState>> { return this.options.runtimeStore.ruleStates; }
  location(): RuntimeLocation | null { return this.options.runtimeStore.location; }
  runtimeSnapshot(): RuntimeSnapshot { return this.options.runtimeStore.snapshot(); }
  isDisposed(): boolean { return this.disposed; }

  uiSnapshot(): WeatherUiSnapshot {
    return createWeatherUiSnapshot({
      location: this.location(),
      rules: this.listRules(),
      ruleStates: this.options.runtimeStore.ruleStates,
      sources: this.options.sources.map((source) => {
        const payload = source.peek?.();
        return { config: source.config, ...(payload ? { payload } : {}) };
      }),
      now: this.options.clock.now()
    });
  }

  onUiChange(listener: (snapshot: WeatherUiSnapshot) => void): () => void {
    this.uiListeners.add(listener);
    return () => { this.uiListeners.delete(listener); };
  }

  private emitUiChange(): void {
    const snapshot = this.uiSnapshot();
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.lastUiJson) return;
    this.lastUiJson = serialized;
    for (const listener of this.uiListeners) {
      try { listener(snapshot); }
      catch (error) { this.options.logger?.(`UI snapshot listener: ${errorText(error)}`); }
    }
  }

  /** Device ingest bypasses fetch(); keep its health and ambient UI in sync. */
  recordSourcePayload(payload: SourcePayload): void {
    const health = this.health.get(payload.sourceId);
    if (health) {
      health.online = true;
      health.lastSuccessAt = payload.at;
      health.lastError = null;
    }
    this.emitUiChange();
  }

  /** Process-local push feed for desktop/DSH relays; listeners cannot break delivery. */
  onNotification(listener: (notification: NotificationRecord) => void): () => void {
    this.notificationListeners.add(listener);
    return () => { this.notificationListeners.delete(listener); };
  }

  async setLocation(location: RuntimeLocation): Promise<void> {
    await this.options.runtimeStore.setLocation(location);
    this.emitUiChange();
  }

  async upsertRule(rule: Rule): Promise<void> {
    validateRule(rule);
    await this.options.runtimeStore.upsertRule(rule);
    this.emitUiChange();
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    const deleted = await this.options.runtimeStore.deleteRule(ruleId);
    if (deleted) this.emitUiChange();
    return deleted;
  }

  async toggleRule(ruleId: string, enabled: boolean): Promise<Rule> {
    const rule = await this.options.runtimeStore.setRuleEnabled(ruleId, enabled);
    this.emitUiChange();
    return rule;
  }

  status(): ServiceStatus {
    const phases: Record<RuleState["phase"], number> = {
      idle: 0, pending: 0, announced: 0, firing: 0, done: 0, expired: 0
    };
    const rules = this.listRules();
    for (const rule of rules) phases[this.options.runtimeStore.ruleStates[rule.id]?.phase ?? "idle"] += 1;
    return {
      disposed: this.disposed,
      ticking: this.ticking,
      location: this.location(),
      lastTickAt: this.lastTickAt,
      lastTickDurationMs: this.lastTickDurationMs,
      sources: [...this.health.values()].map((health) => ({ ...health })),
      rules: this.options.runtimeStore.ruleStates,
      ruleSummary: { total: rules.length, enabled: rules.filter((rule) => rule.enabled).length, phases },
      recentNotifications: this.notificationHistory().slice(0, 10)
    };
  }

  /** Complete volatile relay backlog, newest first; status intentionally shows only 10. */
  notificationHistory(): readonly NotificationRecord[] { return this.notifications.slice().reverse(); }

  /** Promise chaining is the single-flight mutex: timer, ingest and MCP share it. */
  tick(): Promise<TickReport> {
    if (this.disposed) {
      return Promise.resolve({ startedAt: this.options.clock.now(), durationMs: 0, notified: [], failedRules: [], skipped: true });
    }
    const run = this.tail.then(() => this.performTick());
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private requirements(): { variables: Set<VariableId>; horizon: number; alerts: boolean } {
    const variables = new Set<VariableId>();
    let horizon = 0;
    let alerts = false;
    for (const rule of this.listRules().filter((candidate) => candidate.enabled)) {
      horizon = Math.max(horizon, rule.horizonMinutes);
      for (const clause of rule.clauses) {
        if (clause.kind === "metric") variables.add(clause.variable); else alerts = true;
      }
    }
    return { variables, horizon, alerts };
  }

  private async collectSources(dryRun: boolean): Promise<Map<string, TimelineSource>> {
    const now = this.options.clock.now();
    const location = this.options.runtimeStore.location;
    if (!location) return new Map();
    const { variables, horizon, alerts } = this.requirements();
    const request: SourceRequest = { now, variables: [...variables], horizonMinutes: horizon, location };
    const results = new Map<string, TimelineSource>();
    const satisfied = new Set<VariableId>();
    let alertsSatisfied = false;
    const sorted = [...this.options.sources].filter((source) => source.config.enabled).sort((a, b) => a.config.priority - b.config.priority);

    for (const source of sorted) {
      const config = source.config;
      const needed = config.provides.filter((variable) => variables.has(variable) && !satisfied.has(variable));
      const needsAlerts = alerts && config.providesAlerts === true && !alertsSatisfied;
      const cached = source.peek?.();
      if (cached && fresh(config, cached, now)) {
        results.set(config.id, { config, payload: cached });
        for (const variable of needed) {
          if (declares(cached, variable) && (horizon === 0 || (config.role !== "observation" && coversForecast(cached, now, horizon)))) {
            satisfied.add(variable);
          }
        }
        if (needsAlerts) alertsSatisfied = true;
        continue;
      }
      if (needed.length === 0 && !needsAlerts) continue;
      const health = this.health.get(config.id);
      const day = localDay(now, location.timeZone);
      if (health && health.quotaDay !== day) {
        health.quotaDay = day;
        health.callsToday = 0;
      }
      if (config.maxCallsPerDay !== undefined && health && health.callsToday >= config.maxCallsPerDay) {
        health.online = false;
        health.lastError = "daily call quota exhausted";
        results.set(config.id, { config, ...(cached ? { payload: cached } : {}), failed: true });
        continue;
      }
      try {
        const payload = await source.fetch(request);
        if (health && !dryRun) {
          health.callsToday += 1;
          health.online = true;
          health.lastSuccessAt = now;
          health.lastError = null;
        }
        results.set(config.id, { config, payload });
        for (const variable of needed) {
          if (declares(payload, variable) && (horizon === 0 || (config.role !== "observation" && coversForecast(payload, now, horizon)))) {
            satisfied.add(variable);
          }
        }
        if (needsAlerts) alertsSatisfied = true;
      } catch (error) {
        if (health && !dryRun) {
          health.callsToday += 1;
          health.online = false;
          health.lastError = errorText(error);
        }
        results.set(config.id, { config, ...(cached ? { payload: cached } : {}), failed: true });
        this.options.logger?.(`${config.id}: ${errorText(error)}`);
      }
    }
    return results;
  }

  private async performTick(): Promise<TickReport> {
    const startedAt = this.options.clock.now();
    this.ticking = true;
    const notified: string[] = [];
    const failedRules: string[] = [];
    try {
      const location = this.options.runtimeStore.location;
      const enabledRules = this.listRules().filter((candidate) => candidate.enabled);
      // Idle standby happens before source selection: no location or no enabled
      // rule means zero network traffic, including dry-run side effects.
      if (!location || enabledRules.length === 0) {
        return { startedAt, durationMs: 0, notified, failedRules, skipped: true };
      }
      const sources = await this.collectSources(false);
      for (const rule of enabledRules) {
        const previous = this.options.runtimeStore.ruleStates[rule.id] ?? initialRuleState(localDay(startedAt, location.timeZone));
        const timeline = resolveTimeline([...sources.values()], { now: startedAt, horizonMinutes: rule.horizonMinutes });
        const evaluation = evaluateRule(rule, timeline, previous, { now: startedAt, location });
        try {
          // Send first, then commit exactly this rule. A later rule cannot
          // roll back this durable deduplication marker.
          for (const effect of evaluation.effects) await this.deliver(effect);
          if (JSON.stringify(evaluation.state) !== JSON.stringify(previous)) {
            await this.options.runtimeStore.setRuleState(rule.id, evaluation.state);
          }
          notified.push(...evaluation.effects.filter((effect) => effect.type === "notify").map((effect) => effect.ruleId));
        } catch (error) {
          failedRules.push(rule.id);
          this.options.logger?.(`${rule.id}: notification/state commit failed: ${errorText(error)}`);
        }
      }
    } finally {
      const ended = this.options.clock.now();
      this.lastTickAt = ended;
      this.lastTickDurationMs = Math.max(0, ended.getTime() - startedAt.getTime());
      this.ticking = false;
      this.emitUiChange();
    }
    return { startedAt, durationMs: this.lastTickDurationMs ?? 0, notified, failedRules };
  }

  private async deliver(effect: Effect): Promise<void> {
    if (this.options.notifiers.length === 0) throw new Error("no notifier configured");
    const message: NotificationMessage = effect.type === "notify" ? {
      level: effect.level,
      title: effect.title,
      body: effect.body,
      ruleId: effect.ruleId,
      meta: { window: effect.window }
    } : {
      level: "service",
      title: effect.title,
      body: effect.body,
      ruleId: effect.ruleId,
      meta: {}
    };
    await this.dispatch(message);
  }

  private async dispatch(message: NotificationMessage): Promise<void> {
    // Local/required channels commit first. Optional webhooks cannot veto an
    // already delivered desktop event or force the whole rule to notify again.
    const required = this.options.notifiers.filter((notifier) => notifier.optional !== true);
    const optional = this.options.notifiers.filter((notifier) => notifier.optional === true);
    await Promise.all(required.map((notifier) => notifier.send(message)));
    this.recordNotification(message);
    const results = await Promise.allSettled(optional.map((notifier) => notifier.send(message)));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        this.options.logger?.(`${optional[index]?.id ?? "webhook"}: ${errorText(result.reason)}`);
      }
    }
  }

  async evaluate(ruleId?: string): Promise<readonly DryRunResult[]> {
    const now = this.options.clock.now();
    const location = this.options.runtimeStore.location;
    const rules = this.listRules().filter((rule) => rule.enabled && (!ruleId || rule.id === ruleId));
    if (!location || rules.length === 0) return [];
    const sources = await this.collectSources(true);
    return rules.map((rule) => {
      const timeline = resolveTimeline([...sources.values()], { now, horizonMinutes: rule.horizonMinutes });
      return {
        ruleId: rule.id,
        timeZone: location.timeZone,
        assessment: assessTimeline(rule, timeline),
        windows: findQualifyingWindows(rule, timeline),
        degraded: timeline.degraded,
        diagnostics: timeline.diagnostics
      };
    });
  }

  async testNotify(ruleId = "test"): Promise<void> {
    const message: NotificationMessage = {
      level: "service", title: "WeatherPing 测试", body: "通知链路工作正常。", ruleId, meta: {}
    };
    await this.dispatch(message);
  }

  private recordNotification(message: NotificationMessage): void {
    // This volatile log is intentionally separate from the durable rule snapshot.
    // It powers diagnostics without replaying old notifications after restart.
    const record = { ...message, at: this.options.clock.now() };
    this.notifications.push(record);
    if (this.notifications.length > 50) this.notifications.splice(0, this.notifications.length - 50);
    for (const listener of this.notificationListeners) {
      try { listener(record); }
      catch (error) { this.options.logger?.(`notification listener: ${errorText(error)}`); }
    }
  }

  /** Delay until the next poll, high-frequency confirmation, or night preheat. */
  nextDelayMilliseconds(): number {
    const now = this.options.clock.now();
    const enabled = this.listRules().filter((rule) => rule.enabled);
    const location = this.options.runtimeStore.location;
    if (!location || enabled.length === 0) return this.options.config.scheduler.idlePollSeconds * 1000;
    const ui = this.uiSnapshot();
    // Wake exactly when the freshest cached source expires, so the UI leaves
    // its stale state as soon as the daemon refreshes instead of at the next
    // idle poll.
    const expiries = this.options.sources.flatMap((source) => {
      const payload = source.peek?.();
      return payload ? [payload.at.getTime() + source.config.staleAfterMinutes * 60_000] : [];
    }).filter((expiry) => expiry > now.getTime());
    const staleBoundary = expiries.length > 0
      ? Math.max(1000, Math.min(...expiries) - now.getTime() + 25)
      : Number.POSITIVE_INFINITY;
    const holdEnds = ui.condition.clearingHold ? this.options.sources.flatMap((source) => {
      const drySince = source.config.id === "home-rain" ? source.peek?.()?.observationMeta?.drySince : undefined;
      return drySince ? enabled.flatMap((rule) => (rule.clearHoldMinutes ?? 0) > 0
        ? [drySince.getTime() + rule.clearHoldMinutes! * 60_000] : []) : [];
    }).filter((end) => end > now.getTime()) : [];
    const holdBoundary = holdEnds.length > 0
      ? Math.max(1000, Math.min(...holdEnds) - now.getTime() + 25)
      : Number.POSITIVE_INFINITY;
    const active = enabled.filter((rule) => isWithinActiveHours(now, rule.broadcast.activeHours, location.timeZone));
    if (enabled.length > 0 && active.length === 0) {
      const wakeTimes = enabled.map((rule) => nextActiveStart(
        now,
        rule.broadcast.activeHours ?? { start: "00:00", end: "00:00" },
        location.timeZone,
        (rule.broadcast.leadMinutes * 60 + rule.broadcast.confirmTicks * this.options.config.scheduler.pollSeconds) * 1000
      ).getTime());
      return Math.min(staleBoundary, holdBoundary, Math.max(1000, Math.min(...wakeTimes) - now.getTime()));
    }
    const pending = enabled.some((rule) => this.options.runtimeStore.ruleStates[rule.id]?.phase === "pending");
    return Math.min(staleBoundary, holdBoundary, (pending ? this.options.config.scheduler.pollSeconds : this.options.config.scheduler.idlePollSeconds) * 1000);
  }

  beginDispose(): void { this.disposed = true; }

  async dispose(): Promise<void> {
    this.beginDispose();
    await this.tail;
    await this.options.runtimeStore.saveRuleStates(this.options.runtimeStore.ruleStates);
  }
}
