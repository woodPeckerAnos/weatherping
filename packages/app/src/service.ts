import {
  addMinutes, assessTimeline, evaluateRule, findQualifyingWindows, initialRuleState, isWithinActiveHours,
  localDay, nextActiveStart, resolveTimeline
} from "@weatherping/core";
import type {
  Clock, Effect, LocationConfig, NotificationMessage, Notifier, Rule, RuleState, RuleStore, SourceConfig,
  SourcePayload, SourceRequest, StateStore, TimelineSource, VariableId, WeatherSource
} from "@weatherping/core";

export interface SchedulerConfig {
  readonly pollSeconds: number;
  readonly idlePollSeconds: number;
}

export interface ServiceConfig {
  readonly location: LocationConfig;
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

export interface DryRunResult {
  readonly ruleId: string;
  readonly assessment: ReturnType<typeof assessTimeline>;
  readonly windows: ReturnType<typeof findQualifyingWindows>;
  readonly degraded: boolean;
  readonly diagnostics: readonly string[];
}

export interface ServiceStatus {
  readonly disposed: boolean;
  readonly ticking: boolean;
  readonly lastTickAt: Date | null;
  readonly lastTickDurationMs: number | null;
  readonly sources: readonly SourceHealth[];
  readonly rules: Readonly<Record<string, RuleState>>;
}

export interface ServiceOptions {
  readonly config: ServiceConfig;
  readonly sources: readonly WeatherSource[];
  readonly notifiers: readonly Notifier[];
  readonly ruleStore: RuleStore;
  readonly stateStore: StateStore;
  readonly clock: Clock;
  readonly seedRules: readonly Rule[];
  readonly logger?: (message: string) => void;
}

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
  private rules: Rule[];
  private states: Record<string, RuleState>;
  private readonly health = new Map<string, MutableHealth>();
  private tail: Promise<void> = Promise.resolve();
  private ticking = false;
  private disposed = false;
  private lastTickAt: Date | null = null;
  private lastTickDurationMs: number | null = null;

  private constructor(private readonly options: ServiceOptions, rules: readonly Rule[], states: Readonly<Record<string, RuleState>>) {
    this.rules = [...rules];
    this.states = { ...states };
    const day = localDay(options.clock.now(), options.config.location.timeZone);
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
    const storedRules = await options.ruleStore.load();
    const rules = storedRules === null ? options.seedRules : storedRules;
    rules.forEach(validateRule);
    if (storedRules === null) await options.ruleStore.save(rules);
    const states = await options.stateStore.load();
    return new WeatherPingService(options, rules, states);
  }

  listRules(): readonly Rule[] { return this.rules; }
  listStates(): Readonly<Record<string, RuleState>> { return this.states; }
  isDisposed(): boolean { return this.disposed; }

  async upsertRule(rule: Rule): Promise<void> {
    validateRule(rule);
    const index = this.rules.findIndex((candidate) => candidate.id === rule.id);
    const next = [...this.rules];
    if (index < 0) next.push(rule); else next[index] = rule;
    await this.options.ruleStore.save(next);
    this.rules = next;
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    const next = this.rules.filter((rule) => rule.id !== ruleId);
    if (next.length === this.rules.length) return false;
    await this.options.ruleStore.save(next);
    this.rules = next;
    delete this.states[ruleId];
    await this.options.stateStore.save(this.states);
    return true;
  }

  status(): ServiceStatus {
    return {
      disposed: this.disposed,
      ticking: this.ticking,
      lastTickAt: this.lastTickAt,
      lastTickDurationMs: this.lastTickDurationMs,
      sources: [...this.health.values()].map((health) => ({ ...health })),
      rules: this.states
    };
  }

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
    for (const rule of this.rules.filter((candidate) => candidate.enabled)) {
      horizon = Math.max(horizon, rule.horizonMinutes);
      for (const clause of rule.clauses) {
        if (clause.kind === "metric") variables.add(clause.variable); else alerts = true;
      }
    }
    return { variables, horizon, alerts };
  }

  private async collectSources(dryRun: boolean): Promise<Map<string, TimelineSource>> {
    const now = this.options.clock.now();
    const { variables, horizon, alerts } = this.requirements();
    const request: SourceRequest = { now, variables: [...variables], horizonMinutes: horizon, location: this.options.config.location };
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
      const day = localDay(now, this.options.config.location.timeZone);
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
      const sources = await this.collectSources(false);
      for (const rule of this.rules.filter((candidate) => candidate.enabled)) {
        const previous = this.states[rule.id] ?? initialRuleState(localDay(startedAt, this.options.config.location.timeZone));
        const timeline = resolveTimeline([...sources.values()], { now: startedAt, horizonMinutes: rule.horizonMinutes });
        const evaluation = evaluateRule(rule, timeline, previous, { now: startedAt, location: this.options.config.location });
        try {
          // Send first, then commit exactly this rule. A later rule cannot
          // roll back this durable deduplication marker.
          for (const effect of evaluation.effects) await this.deliver(effect);
          this.states[rule.id] = evaluation.state;
          await this.options.stateStore.save(this.states);
          notified.push(...evaluation.effects.filter((effect) => effect.type === "notify").map((effect) => effect.ruleId));
        } catch (error) {
          this.states[rule.id] = previous;
          failedRules.push(rule.id);
          this.options.logger?.(`${rule.id}: notification/state commit failed: ${errorText(error)}`);
        }
      }
    } finally {
      const ended = this.options.clock.now();
      this.lastTickAt = ended;
      this.lastTickDurationMs = Math.max(0, ended.getTime() - startedAt.getTime());
      this.ticking = false;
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
    await Promise.all(this.options.notifiers.map((notifier) => notifier.send(message)));
  }

  async evaluate(ruleId?: string): Promise<readonly DryRunResult[]> {
    const now = this.options.clock.now();
    const sources = await this.collectSources(true);
    return this.rules.filter((rule) => rule.enabled && (!ruleId || rule.id === ruleId)).map((rule) => {
      const timeline = resolveTimeline([...sources.values()], { now, horizonMinutes: rule.horizonMinutes });
      return {
        ruleId: rule.id,
        assessment: assessTimeline(rule, timeline),
        windows: findQualifyingWindows(rule, timeline),
        degraded: timeline.degraded,
        diagnostics: timeline.diagnostics
      };
    });
  }

  async testNotify(ruleId = "test"): Promise<void> {
    await Promise.all(this.options.notifiers.map((notifier) => notifier.send({
      level: "service", title: "WeatherPing 测试", body: "通知链路工作正常。", ruleId, meta: {}
    })));
  }

  /** Delay until the next poll, high-frequency confirmation, or night preheat. */
  nextDelayMilliseconds(): number {
    const now = this.options.clock.now();
    const enabled = this.rules.filter((rule) => rule.enabled);
    const active = enabled.filter((rule) => isWithinActiveHours(now, rule.broadcast.activeHours, this.options.config.location.timeZone));
    if (enabled.length > 0 && active.length === 0) {
      const wakeTimes = enabled.map((rule) => nextActiveStart(
        now,
        rule.broadcast.activeHours ?? { start: "00:00", end: "00:00" },
        this.options.config.location.timeZone,
        (rule.broadcast.leadMinutes * 60 + rule.broadcast.confirmTicks * this.options.config.scheduler.pollSeconds) * 1000
      ).getTime());
      return Math.max(1000, Math.min(...wakeTimes) - now.getTime());
    }
    const pending = enabled.some((rule) => this.states[rule.id]?.phase === "pending");
    return (pending ? this.options.config.scheduler.pollSeconds : this.options.config.scheduler.idlePollSeconds) * 1000;
  }

  beginDispose(): void { this.disposed = true; }

  async dispose(): Promise<void> {
    this.beginDispose();
    await this.tail;
    await this.options.stateStore.save(this.states);
  }
}
