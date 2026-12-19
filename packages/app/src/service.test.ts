import assert from "node:assert/strict";
import test from "node:test";
import { dateFromEpoch, initialRuleState } from "@weatherping/core";
import type {
  Clock, NotificationMessage, Notifier, Rule, RuleState, RuleStore, SourceConfig, SourcePayload,
  SourceRequest, StateStore, WeatherSource
} from "@weatherping/core";
import { WeatherPingService } from "./service.js";

const NOW = dateFromEpoch(Date.parse("2026-06-01T04:00:00.000Z"));
const LOCATION = { latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" } as const;

class FakeClock implements Clock {
  constructor(private current: Date) {}
  now(): Date { return this.current; }
  advance(minutes: number): void { this.current = dateFromEpoch(this.current.getTime() + minutes * 60_000); }
}

class MemoryRules implements RuleStore {
  constructor(private rules: readonly Rule[] | null = null) {}
  async load(): Promise<readonly Rule[] | null> { return this.rules; }
  async save(rules: readonly Rule[]): Promise<void> { this.rules = structuredClone(rules); }
}

class MemoryStates implements StateStore {
  private states: Readonly<Record<string, RuleState>> = {};
  saves = 0;
  async load(): Promise<Readonly<Record<string, RuleState>>> { return this.states; }
  async save(states: Readonly<Record<string, RuleState>>): Promise<void> {
    this.states = structuredClone(states);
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
  rules?: readonly Rule[];
  ruleStore?: MemoryRules;
  stateStore?: MemoryStates;
}) {
  const clock = options.clock ?? new FakeClock(NOW);
  const stateStore = options.stateStore ?? new MemoryStates();
  const notifier = options.notifier ?? new FakeNotifier();
  const service = await WeatherPingService.open({
    config: { location: LOCATION, sources: options.sources.map((source) => source.config), scheduler: { pollSeconds: 30, idlePollSeconds: 300 } },
    sources: options.sources,
    notifiers: [notifier],
    ruleStore: options.ruleStore ?? new MemoryRules(),
    stateStore,
    clock,
    seedRules: options.rules ?? [testRule()]
  });
  return { service, clock, stateStore, notifier };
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
  const { service, stateStore } = await fixture({ sources: [source], notifier, rules });
  const firstTick = await service.tick();
  assert.deepEqual(firstTick.notified, ["first"]);
  assert.deepEqual(firstTick.failedRules, ["second"]);
  assert.equal(service.listStates().first?.phase, "firing");
  assert.equal(service.listStates().second?.phase, "idle");
  assert.equal(service.listStates().second?.lastNotifiedAt, null);
  assert.equal(stateStore.saves, 1);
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

test("an intentionally empty stored ruleset is not reseeded from static config", async () => {
  const source = new FakeSource(sourceConfig("api", 1));
  const { service } = await fixture({ sources: [source], ruleStore: new MemoryRules([]) });
  assert.deepEqual(service.listRules(), []);
});

test("dispose waits for the queued tick and persists final state", async () => {
  const source = new FakeSource(sourceConfig("api", 1), undefined, 5);
  const { service, stateStore } = await fixture({ sources: [source] });
  const ticking = service.tick();
  await service.dispose();
  await ticking;
  assert.equal(service.isDisposed(), true);
  assert.equal(service.listStates().warm?.phase, "firing");
  assert.ok(stateStore.saves >= 2);
  assert.equal((await service.tick()).skipped, true);
});

