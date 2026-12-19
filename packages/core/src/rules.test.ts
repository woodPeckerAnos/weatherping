import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateRule, findQualifyingWindows, initialRuleState, localDay, resolveTimeline
} from "./index.js";
import type { Alert, Rule, RuleState, SourcePayload } from "./types.js";
import { at, LOCATION, NOW, payload, rule, source } from "./test-helpers.js";

const day = localDay(NOW, LOCATION.timeZone);
const initial = (): RuleState => initialRuleState(day);

function futureTimeline(): ReturnType<typeof resolveTimeline> {
  const forecast = payload("api", undefined, [
    { start: NOW, end: at(20), values: { precipitation_rate: 4 } },
    { start: at(20), end: at(60), values: { precipitation_rate: 0 } }
  ]);
  return resolveTimeline([source("api", ["precipitation_rate"], forecast)], { now: NOW, horizonMinutes: 60 });
}

test("current rain never short-circuits a future 40-minute dry forecast", () => {
  const timeline = futureTimeline();
  const futureRule = rule({ forMinutes: 40, horizonMinutes: 60, broadcast: { mode: "recurring", leadMinutes: 10, confirmTicks: 2, cooldownMinutes: 60 } });
  const windows = findQualifyingWindows(futureRule, timeline);
  assert.equal(windows[0]?.start.toISOString(), at(20).toISOString());
  assert.equal(windows[0]?.end.toISOString(), at(60).toISOString());
  const pending = evaluateRule(futureRule, timeline, initial(), { now: NOW, location: LOCATION });
  assert.equal(pending.state.phase, "pending");
  assert.equal(pending.effects.length, 0);
  const announced = evaluateRule(futureRule, timeline, pending.state, { now: NOW, location: LOCATION });
  assert.equal(announced.state.phase, "announced");
  assert.equal(announced.effects[0]?.type, "notify");
  assert.equal(announced.effects[0]?.type === "notify" && announced.effects[0].level, "forecast");
});

test("sliding now emits exactly once across 72 continuous ticks", () => {
  const continuous = rule({
    clauses: [{ kind: "metric", variable: "temperature", op: "gt", value: 0 }],
    horizonMinutes: 0
  });
  let state = initial();
  let notifications = 0;
  for (let tick = 0; tick < 72; tick += 1) {
    const now = at(tick * 5);
    const reading = { ...payload("api", { temperature: 25 }), at: now };
    const timeline = resolveTimeline([source("api", ["temperature"], reading)], { now, horizonMinutes: 0 });
    const result = evaluateRule(continuous, timeline, state, { now, location: LOCATION });
    notifications += result.effects.filter((effect) => effect.type === "notify").length;
    state = result.state;
  }
  assert.equal(notifications, 1);
  assert.equal(state.phase, "firing");
});

test("edge mode remains silent for an always-clear process lifetime", () => {
  const continuous = rule({
    clauses: [{ kind: "metric", variable: "temperature", op: "gt", value: 0 }],
    horizonMinutes: 0,
    triggerMode: "edge"
  });
  let state = initial();
  let notifications = 0;
  for (let tick = 0; tick < 72; tick += 1) {
    const now = at(tick * 5);
    const reading = { ...payload("api", { temperature: 25 }), at: now };
    const timeline = resolveTimeline([source("api", ["temperature"], reading)], { now, horizonMinutes: 0 });
    const result = evaluateRule(continuous, timeline, state, { now, location: LOCATION });
    notifications += result.effects.length;
    state = result.state;
  }
  assert.equal(notifications, 0);
  assert.equal(state.phase, "idle");
});

function alertPayload(alerts: readonly Alert[]): SourcePayload {
  return { ...payload("alerts", undefined), alerts };
}

const alerts: readonly Alert[] = [
  { id: "rain-blue", type: "暴雨", level: 1, source: "alerts" },
  { id: "wind-yellow", type: "大风", level: 2, source: "alerts" },
  { id: "storm-orange", type: "雷暴", level: 3, source: "alerts" }
];

test("alert type and minimum level cannot cross-match different Alert objects", () => {
  const timeline = resolveTimeline([source("alerts", [], alertPayload(alerts))], { now: NOW, horizonMinutes: 0 });
  const crossMatch = rule({ clauses: [{ kind: "alert", types: ["暴雨"], minLevel: 2 }] });
  const result = evaluateRule(crossMatch, timeline, initial(), { now: NOW, location: LOCATION });
  assert.equal(result.effects.length, 0);
  assert.equal(result.state.phase, "idle");
});

test("any ternary logic preserves a true high-priority alert despite missing wind gust", () => {
  const timeline = resolveTimeline([source("alerts", [], alertPayload(alerts))], { now: NOW, horizonMinutes: 0 });
  const anyRule: Rule = rule({
    match: "any",
    clauses: [
      { kind: "metric", variable: "wind_gust", op: "gte", value: 17 },
      { kind: "alert", types: ["雷暴"], minLevel: 3 }
    ]
  });
  const result = evaluateRule(anyRule, timeline, initial(), { now: NOW, location: LOCATION });
  assert.equal(result.effects.length, 1);
  assert.equal(result.state.phase, "firing");
  assert.notEqual(result.diagnostic, "insufficient data; lifecycle phase preserved");
});

test("indeterminate evaluations preserve phase and rate-limit service alerts", () => {
  const unknownRule = rule({ clauses: [{ kind: "metric", variable: "wind_gust", op: "gte", value: 10 }] });
  const timeline = resolveTimeline([source("api", ["temperature"], payload("api", { temperature: 20 }))], { now: NOW, horizonMinutes: 0 });
  const announced: RuleState = { ...initial(), phase: "announced", pendingStart: at(20) };
  const first = evaluateRule(unknownRule, timeline, announced, { now: NOW, location: LOCATION, indeterminateThreshold: 1 });
  assert.equal(first.state.phase, "announced");
  assert.equal(first.effects[0]?.type, "service-alert");
  const second = evaluateRule(unknownRule, timeline, first.state, { now: at(30), location: LOCATION, indeterminateThreshold: 1 });
  assert.equal(second.effects.length, 0);
});

test("once transitions to done and expiresAt transitions to expired", () => {
  const timeline = resolveTimeline([source("api", ["temperature"], payload("api", { temperature: 25 }))], { now: NOW, horizonMinutes: 0 });
  const once = rule({
    clauses: [{ kind: "metric", variable: "temperature", op: "gt", value: 0 }],
    horizonMinutes: 0,
    broadcast: { mode: "once", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 0 }
  });
  const fired = evaluateRule(once, timeline, initial(), { now: NOW, location: LOCATION });
  assert.equal(fired.state.phase, "done");
  assert.equal(evaluateRule(once, timeline, fired.state, { now: at(5), location: LOCATION }).effects.length, 0);

  const expiring = rule({
    clauses: once.clauses,
    broadcast: { ...once.broadcast, expiresAt: at(-1) }
  });
  assert.equal(evaluateRule(expiring, timeline, initial(), { now: NOW, location: LOCATION }).state.phase, "expired");
});

test("a new local day resets daily counters without using UTC day boundaries", () => {
  const previous: RuleState = {
    ...initial(),
    stats: { day: "2026-06-01", evaluations: 9, notifications: 2 }
  };
  const now = new Date("2026-06-01T16:01:00Z"); // 2026-06-02 00:01 in Shanghai
  const reading = { ...payload("api", { temperature: 0 }), at: now };
  const timeline = resolveTimeline([source("api", ["temperature"], reading)], { now, horizonMinutes: 0 });
  const temperatureRule = rule({ clauses: [{ kind: "metric", variable: "temperature", op: "gt", value: 5 }], horizonMinutes: 0 });
  const result = evaluateRule(temperatureRule, timeline, previous, { now, location: LOCATION });
  assert.equal(result.state.stats.day, "2026-06-02");
  assert.equal(result.state.stats.evaluations, 1);
  assert.equal(result.state.stats.notifications, 0);
});

test("an interrupted run is a new round even when its start is within ten minutes", () => {
  const continuous = rule({
    clauses: [{ kind: "metric", variable: "temperature", op: "gt", value: 0 }],
    horizonMinutes: 0,
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 0 }
  });
  const atMinute = (minute: number, temperature: number): ReturnType<typeof resolveTimeline> => {
    const now = at(minute);
    return resolveTimeline([source("api", ["temperature"], { ...payload("api", { temperature }), at: now })], { now, horizonMinutes: 0 });
  };
  const first = evaluateRule(continuous, atMinute(0, 25), initial(), { now: NOW, location: LOCATION });
  assert.equal(first.effects.length, 1);
  const interrupted = evaluateRule(continuous, atMinute(1, -2), first.state, { now: at(1), location: LOCATION });
  assert.equal(interrupted.state.phase, "idle");
  const second = evaluateRule(continuous, atMinute(2, 25), interrupted.state, { now: at(2), location: LOCATION });
  assert.equal(second.effects.length, 1);
  assert.equal(second.state.phase, "firing");
});
