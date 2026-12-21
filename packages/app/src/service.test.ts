import assert from "node:assert/strict";
import test from "node:test";
import { dateFromEpoch, initialRuleState } from "@weatherping/core";
import type {
  Clock, NotificationMessage, Notifier, Rule, RuleState, SourceConfig, SourcePayload,
  SourceRequest, WeatherSource
} from "@weatherping/core";
import type { RuntimeLocation, RuntimeSnapshot } from "./runtime-store.js";
import { WeatherPingService } from "./service.js";

const NOW = dateFromEpoch(Date.parse("2026-06-01T04:00:00.000Z"));
const LOCATION = { latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" } as const;

class FakeClock implements Clock {
  constructor(private current: Date) {}
  now(): Date { return this.current; }
  advance(minutes: number): void { this.current = dateFromEpoch(this.current.getTime() + minutes * 60_000); }
}

class MemoryRuntime {
  location: RuntimeLocation | null = LOCATION;
  rules: Record<string, Rule>;
  ruleStates: Record<string, RuleState> = {};
  saves = 0;

  constructor(rules: readonly Rule[]) {
    this.rules = Object.fromEntries(rules.map((rule) => [rule.id, structuredClone(rule)]));
  }
  snapshot(): RuntimeSnapshot {
    return structuredClone({ version: 1, updatedAt: NOW.toISOString(), location: this.location, rules: this.rules, ruleStates: this.ruleStates });
  }
  async setLocation(location: RuntimeLocation): Promise<void> { this.location = location; this.saves += 1; }
  async upsertRule(rule: Rule): Promise<void> { this.rules[rule.id] = structuredClone(rule); this.saves += 1; }
  async deleteRule(ruleId: string): Promise<boolean> {
    if (!this.rules[ruleId]) return false;
    delete this.rules[ruleId];
    delete this.ruleStates[ruleId];
    this.saves += 1;
    return true;
  }
  async setRuleEnabled(ruleId: string, enabled: boolean): Promise<Rule> {
    const rule = this.rules[ruleId];
    if (!rule) throw new RangeError("unknown rule");
    this.rules[ruleId] = { ...rule, enabled };
    if (enabled && (this.ruleStates[ruleId]?.phase === "done" || this.ruleStates[ruleId]?.phase === "expired")) {
      this.ruleStates[ruleId] = initialRuleState("2026-06-01");
    }
    this.saves += 1;
    return this.rules[ruleId];
  }
  async setRuleState(ruleId: string, state: RuleState): Promise<void> {
    this.ruleStates[ruleId] = structuredClone(state);
    this.saves += 1;
  }
  async saveRuleStates(states: Readonly<Record<string, RuleState>>): Promise<void> {
    this.ruleStates = structuredClone(states);
    this.saves += 1;
  }
}

class FakeSource implements WeatherSource {
  calls = 0;
  private latest: SourcePayload | undefined;
  constructor(readonly config: SourceConfig, initial?: SourcePayload, private readonly delayMs = 0) {
    this.latest = initial;
  }
  peek(): SourcePayload | undefined { return this.latest; }
  async fetch(request: SourceRequest): Promise<SourcePayload> {
    this.calls += 1;
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    this.latest = {
      contractVersion: 1, sourceId: this.config.id, kind: this.config.kind, at: request.now, stepMinutes: 60,
      values: { temperature: 25 },
      samples: [{ start: request.now, end: dateFromEpoch(request.now.getTime() + 120 * 60_000), values: { temperature: 25 } }]
    };
    return this.latest;
  }
}

class FakeNotifier implements Notifier {
  readonly id = "fake";
  readonly messages: NotificationMessage[] = [];
  constructor(private readonly failingRules = new Set<string>()) {}
  async send(message: NotificationMessage): Promise<void> {
    this.messages.push(message);
    if (this.failingRules.has(message.ruleId)) throw new Error("simulated webhook failure");
  }
}

function sourceConfig(id: string, priority: number, overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id, enabled: true, type: "fake", kind: "api", role: "both", priority,
    provides: ["temperature"], staleAfterMinutes: 15, ...overrides
  };
}

function testRule(id = "warm", overrides: Partial<Rule> = {}): Rule {
  return {
    id, name: id, enabled: true, match: "all", forMinutes: 0, horizonMinutes: 0,
    clauses: [{ kind: "metric", variable: "temperature", op: "gt", value: 0 }],
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60 },
    ...overrides
  };
}

async function fixture(options: {
  clock?: FakeClock;
  sources: WeatherSource[];
  notifier?: FakeNotifier;
  notifiers?: readonly Notifier[];
  rules?: readonly Rule[];
  location?: RuntimeLocation | null;
}) {
  const clock = options.clock ?? new FakeClock(NOW);
  const runtimeStore = new MemoryRuntime(options.rules ?? [testRule()]);
  if (options.location !== undefined) runtimeStore.location = options.location;
  const notifier = options.notifier ?? new FakeNotifier();
  const service = await WeatherPingService.open({
    config: { sources: options.sources.map((source) => source.config), scheduler: { pollSeconds: 30, idlePollSeconds: 300 } },
    sources: options.sources,
    notifiers: options.notifiers ?? [notifier],
    runtimeStore,
    clock
  });
  return { service, clock, runtimeStore, notifier };
}

test("concurrent ticks are serialized and never duplicate a notification", async () => {
  const source = new FakeSource(sourceConfig("api", 1), undefined, 10);
  const { service, notifier } = await fixture({ sources: [source] });
  const [first, second] = await Promise.all([service.tick(), service.tick()]);
  assert.deepEqual(first.notified, ["warm"]);
  assert.deepEqual(second.notified, []);
  assert.equal(notifier.messages.length, 1);
  assert.equal(source.calls, 1);
  assert.equal(service.status().ticking, false);
});

test("per-rule send-then-save isolates a failing second webhook until retry", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const notifier = new FakeNotifier(new Set(["second"]));
  const rules = [testRule("first"), testRule("second")];
  const { service, runtimeStore } = await fixture({ sources: [source], notifier, rules });
  const firstTick = await service.tick();
  assert.deepEqual(firstTick.notified, ["first"]);
  assert.deepEqual(firstTick.failedRules, ["second"]);
  assert.equal(service.listStates().first?.phase, "firing");
  assert.equal(service.listStates().second?.phase ?? "idle", "idle");
  assert.equal(service.listStates().second?.lastNotifiedAt ?? null, null);
  assert.equal(runtimeStore.saves, 1);
  await service.tick();
  assert.equal(notifier.messages.filter((message) => message.ruleId === "first").length, 1);
  assert.equal(notifier.messages.filter((message) => message.ruleId === "second").length, 2);
});

test("fresh local observations satisfy zero-horizon rules without a cloud call", async () => {
  const localPayload: SourcePayload = {
    contractVersion: 1, sourceId: "local", kind: "device", at: NOW, stepMinutes: 0, values: { temperature: 24 }
  };
  const local = new FakeSource(sourceConfig("local", 1, { kind: "device", role: "observation" }), localPayload);
  const cloud = new FakeSource(sourceConfig("cloud", 2));
  const { service } = await fixture({ sources: [local, cloud] });
  await service.tick();
  assert.equal(local.calls, 0);
  assert.equal(cloud.calls, 0);
});

test("source daily quota triggers explicit fallback on a stale primary", async () => {
  const primary = new FakeSource(sourceConfig("primary", 1, { maxCallsPerDay: 1, staleAfterMinutes: 0 }));
  const fallback = new FakeSource(sourceConfig("fallback", 2));
  const { service, clock } = await fixture({ sources: [primary, fallback] });
  await service.tick();
  clock.advance(1);
  await service.tick();
  assert.equal(primary.calls, 1);
  assert.equal(fallback.calls, 1);
  assert.equal(service.status().sources.find((source) => source.sourceId === "primary")?.lastError, "daily call quota exhausted");
  assert.equal(service.status().sources.find((source) => source.sourceId === "fallback")?.online, true);
});

test("night sleep wakes before cross-midnight activeHours with confirmation preheat", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const rule = testRule("night", {
    broadcast: { mode: "recurring", leadMinutes: 5, confirmTicks: 1, cooldownMinutes: 60, activeHours: { start: "22:00", end: "06:00" } }
  });
  const { service } = await fixture({ sources: [source], rules: [rule] });
  // 12:00 Shanghai -> 22:00 start, minus 5m lead and 30s confirmation.
  assert.equal(service.nextDelayMilliseconds(), (10 * 3600 - 5 * 60 - 30) * 1000);
});

test("a sleeping schedule still wakes when the cached source expires", async () => {
  const payload: SourcePayload = {
    contractVersion: 1, sourceId: "api", kind: "api", at: NOW, stepMinutes: 60, values: { temperature: 25 }
  };
  const source = new FakeSource(sourceConfig("api", 1), payload);
  const rule = testRule("night", {
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60, activeHours: { start: "22:00", end: "06:00" } }
  });
  const { service } = await fixture({ sources: [source], rules: [rule] });
  assert.equal(service.nextDelayMilliseconds(), 900_025);
});

test("a sleeping schedule also wakes when the UI clear-hold expires", async () => {
  const payload: SourcePayload = {
    contractVersion: 1, sourceId: "home-rain", kind: "device", at: NOW, stepMinutes: 0,
    values: { is_precipitating: 0 }, observationMeta: { drySince: NOW }
  };
  const source = new FakeSource(sourceConfig("home-rain", 1, { kind: "device", role: "observation" }), payload);
  const rule = testRule("dry", {
    clearHoldMinutes: 0.75,
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60, activeHours: { start: "22:00", end: "06:00" } }
  });
  const { service } = await fixture({ sources: [source], rules: [rule] });
  assert.equal(service.nextDelayMilliseconds(), 45_025);
});

test("an intentionally empty runtime ruleset stays empty", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const { service } = await fixture({ sources: [source], rules: [] });
  assert.deepEqual(service.listRules(), []);
});

test("dispose waits for the queued tick and persists final state", async () => {
  const source = new FakeSource(sourceConfig("api", 1), undefined, 5);
  const { service, runtimeStore } = await fixture({ sources: [source] });
  const ticking = service.tick();
  await service.dispose();
  await ticking;
  assert.equal(service.isDisposed(), true);
  assert.equal(service.listStates().warm?.phase, "firing");
  assert.ok(runtimeStore.saves >= 2);
  assert.equal((await service.tick()).skipped, true);
});

test("idle standby performs no source request without a location or enabled rule", async () => {
  const noLocationSource = new FakeSource(sourceConfig("no-location", 1));
  const noLocation = await fixture({ sources: [noLocationSource], location: null });
  assert.equal((await noLocation.service.tick()).skipped, true);
  assert.equal(noLocationSource.calls, 0);
  assert.deepEqual(await noLocation.service.evaluate(), []);

  const noRuleSource = new FakeSource(sourceConfig("no-rules", 1));
  const noRules = await fixture({ sources: [noRuleSource], rules: [] });
  assert.equal((await noRules.service.tick()).skipped, true);
  assert.equal(noRuleSource.calls, 0);

  const disabledSource = new FakeSource(sourceConfig("disabled", 1));
  const disabled = await fixture({ sources: [disabledSource], rules: [testRule("off", { enabled: false })] });
  assert.equal((await disabled.service.tick()).skipped, true);
  assert.equal(disabledSource.calls, 0);
});

test("notification subscribers receive committed records and can unsubscribe safely", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const { service } = await fixture({ sources: [source] });
  const received: string[] = [];
  const unsubscribe = service.onNotification((notification) => { received.push(notification.ruleId); });
  service.onNotification(() => { throw new Error("listener failure must be isolated"); });
  await service.testNotify("first");
  unsubscribe();
  await service.testNotify("second");
  assert.deepEqual(received, ["first"]);
  assert.deepEqual(service.status().recentNotifications.map((notification) => notification.ruleId), ["second", "first"]);
});

test("optional external delivery cannot veto local events or rule state", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const local = new FakeNotifier();
  const external: Notifier = {
    id: "optional-webhook", optional: true,
    send: async () => { throw new Error("external unavailable"); }
  };
  const { service, runtimeStore } = await fixture({ sources: [source], notifiers: [local, external] });
  const received: string[] = [];
  service.onNotification((notification) => { received.push(notification.ruleId); });
  const result = await service.tick();
  assert.deepEqual(result.notified, ["warm"]);
  assert.deepEqual(result.failedRules, []);
  assert.deepEqual(received, ["warm"]);
  assert.equal(local.messages.length, 1);
  assert.equal(service.listStates().warm?.phase, "firing");
  assert.ok(runtimeStore.saves >= 1);
});

test("relay history retains 50 records while status remains capped at 10", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const { service } = await fixture({ sources: [source] });
  for (let index = 0; index < 55; index += 1) await service.testNotify(`test-${index}`);
  assert.equal(service.notificationHistory().length, 50);
  assert.equal(service.notificationHistory()[0]?.ruleId, "test-54");
  assert.equal(service.notificationHistory()[49]?.ruleId, "test-5");
  assert.equal(service.status().recentNotifications.length, 10);
});
