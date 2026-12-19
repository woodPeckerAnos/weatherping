import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAggregate, findQualifyingWindows, resolveTimeline } from "./index.js";
import { at, NOW, payload, rule, source } from "./test-helpers.js";
import type { SourcePayload } from "./types.js";

test("mixed 1m/30m boundaries use zero-order hold and exact time-weighted integration", () => {
  const minute = payload("minute", undefined, [
    { start: NOW, end: at(1), values: { precipitation_rate: 60 } }
  ]);
  const hourly = { ...payload("hourly", undefined, [
    { start: NOW, end: at(60), values: { precipitation_rate: 1 } }
  ]), stepMinutes: 60 };
  const probability = { ...payload("probability", undefined, [
    { start: NOW, end: at(30), values: { precipitation_probability: 0.2 } },
    { start: at(30), end: at(60), values: { precipitation_probability: 0.8 } }
  ]), stepMinutes: 30 };
  const timeline = resolveTimeline([
    source("minute", ["precipitation_rate"], minute, 1),
    source("hourly", ["precipitation_rate"], hourly, 2),
    source("probability", ["precipitation_probability"], probability, 3)
  ], { now: NOW, horizonMinutes: 60 });

  assert.deepEqual(timeline.slices.map((slice) => [slice.start.toISOString(), slice.end.toISOString()]), [
    [NOW.toISOString(), at(1).toISOString()],
    [at(1).toISOString(), at(30).toISOString()],
    [at(30).toISOString(), at(60).toISOString()]
  ]);
  assert.equal(timeline.slices[0]?.values.precipitation_rate?.minute, 60);
  assert.equal(timeline.slices[1]?.values.precipitation_rate?.hourly, 1);
  assert.equal(timeline.slices[1]?.values.precipitation_probability?.probability, 0.2);
  assert.equal(timeline.slices[2]?.values.precipitation_probability?.probability, 0.8);
  const integrated = evaluateAggregate({ kind: "metric", variable: "precipitation_rate", op: "gte", value: 0, agg: "integrate" }, timeline);
  assert.ok(Math.abs((integrated.value ?? 0) - (1 + 59 / 60)) < 1e-12);
});

test("capability complements are not degraded; stale primary fallback is degraded", () => {
  const device = payload("home-device", { is_precipitating: 0, wind_speed: 2.4 });
  const api = payload("api", { is_precipitating: 0, wind_speed: 3, temperature: 22, humidity: 55 });
  const configs = [
    source("home-device", ["is_precipitating", "wind_speed"], device, 1),
    source("api", ["is_precipitating", "wind_speed", "temperature", "humidity"], api, 2)
  ];
  const complementary = resolveTimeline(configs, { now: NOW, horizonMinutes: 0 });
  assert.equal(complementary.degraded, false);
  assert.equal(complementary.slices[0]?.values.temperature?.api, 22);

  const fallback = resolveTimeline([{ ...configs[0]!, failed: true }, configs[1]!], { now: NOW, horizonMinutes: 0 });
  assert.equal(fallback.degraded, true);
  assert.equal(fallback.slices[0]?.values.wind_speed?.api, 3);
});

test("local wet veto and clear-hold block optimistic API clearing until five dry minutes", () => {
  const api = payload("api", undefined, [{ start: at(1), end: at(31), values: { precipitation_rate: 0 } }]);
  const wetDevice = payload("home-device", { is_precipitating: 1, precipitation_rate: 2 });
  const localRule = rule({ clearHoldMinutes: 5, forMinutes: 10 });
  const makeTimeline = (device: SourcePayload) => resolveTimeline([
    source("home-device", ["is_precipitating", "precipitation_rate"], device, 1),
    source("api", ["precipitation_rate"], api, 2)
  ], { now: NOW, horizonMinutes: 30 });

  assert.equal(findQualifyingWindows(localRule, makeTimeline(wetDevice)).length, 0);
  const dryThreeMinutes = {
    ...payload("home-device", { is_precipitating: 0, precipitation_rate: 0 }),
    observationMeta: { lastWetAt: at(-3), drySince: at(-3) }
  };
  assert.equal(findQualifyingWindows(localRule, makeTimeline(dryThreeMinutes)).length, 0);
  const dryFiveMinutes = {
    ...payload("home-device", { is_precipitating: 0, precipitation_rate: 0 }),
    observationMeta: { lastWetAt: at(-5), drySince: at(-5) }
  };
  assert.ok(findQualifyingWindows(localRule, makeTimeline(dryFiveMinutes)).length > 0);
});
