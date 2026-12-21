import assert from "node:assert/strict";
import test from "node:test";
import type { Rule, SourceConfig, SourcePayload } from "@weatherping/core";
import { createWeatherUiSnapshot, orbStateFromValues, resolveOrbState } from "./ui-state.js";
import type { UiSourceSnapshot, WeatherUiSnapshot } from "./ui-state.js";

const NOW = new Date("2026-12-21T10:00:00.000Z");
const LOCATION = { name: "办公室", latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" } as const;
const RULE: Rule = {
  id: "rain", name: "关窗提醒", enabled: true, match: "all", forMinutes: 0, horizonMinutes: 0,
  clearHoldMinutes: 5,
  clauses: [{ kind: "metric", variable: "is_precipitating", op: "eq", value: 0 }],
  broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60 }
};

function source(id: string, kind: "api" | "device", values: NonNullable<SourcePayload["values"]>, at = NOW): UiSourceSnapshot {
  const config: SourceConfig = {
    id, enabled: true, type: kind === "device" ? "http-ingest" : "open-meteo", kind,
    role: kind === "device" ? "observation" : "both", priority: kind === "device" ? 1 : 10,
    provides: [], staleAfterMinutes: 20
  };
  return { config, payload: { contractVersion: 1, sourceId: id, kind, at, stepMinutes: 0, values } };
}

function project(sources: UiSourceSnapshot[], rules: Rule[] = [RULE]): WeatherUiSnapshot {
  return createWeatherUiSnapshot({
    location: LOCATION, rules, ruleStates: {}, sources, now: NOW
  });
}

test("orb mapping follows manifest priority for every sky state", () => {
  assert.equal(orbStateFromValues({ weather_code: 95, precipitation_rate: 8 }), "thunderstorm");
  assert.equal(orbStateFromValues({ precipitation_rate: 4 }), "rain-heavy");
  assert.equal(orbStateFromValues({ is_precipitating: 1, weather_code: 71 }), "rain-light");
  assert.equal(orbStateFromValues({ weather_code: 71 }), "snow");
  assert.equal(orbStateFromValues({ wind_speed: 8, cloud_cover: 100 }), "windy");
  assert.equal(orbStateFromValues({ weather_code: 45, cloud_cover: 100 }), "fog-haze");
  assert.equal(orbStateFromValues({ cloud_cover: 40, is_day: 0 }), "cloudy");
  assert.equal(orbStateFromValues({ cloud_cover: 20, is_day: 0 }), "clear-night");
  assert.equal(orbStateFromValues({ cloud_cover: 20, is_day: 1 }), "clear-day");
  assert.equal(orbStateFromValues({ visibility: 1.9 }), "fog-haze");
});

test("home-rain owns dry and wind while the cloud supplies temperature and sky", () => {
  const snapshot = project([
    source("open-meteo", "api", { temperature: 18, precipitation_rate: 7, wind_speed: 2, cloud_cover: 10, is_day: 1 }),
    source("home-rain", "device", { is_precipitating: 0, wind_speed: 9 })
  ]);
  assert.equal(snapshot.condition.orbState, "windy");
  assert.equal(snapshot.condition.tempC, 18);
  assert.equal(snapshot.sourcePrimary, "hardware");
  assert.equal(snapshot.sourceLabel, "本地实时");
  assert.equal(snapshot.timeZone, "Asia/Shanghai");
  assert.deepEqual(snapshot.activeRules, [{ id: "rain", name: "关窗提醒", enabled: true, status: "idle" }]);
});

test("cloud rain is used when no fresh hardware observation exists", () => {
  const snapshot = project([
    source("open-meteo", "api", { temperature: 16, precipitation_rate: 0.5 }),
    source("home-rain", "device", { is_precipitating: 0 }, new Date("2026-12-21T08:00:00.000Z"))
  ]);
  assert.equal(snapshot.condition.orbState, "rain-light");
  assert.equal(snapshot.sourcePrimary, "cloud");
});

test("a local dry observation suppresses contradictory cloud storm and snow codes", () => {
  for (const weatherCode of [95, 96, 99, 71, 73, 75, 77, 85, 86]) {
    const snapshot = project([
      source("open-meteo", "api", { weather_code: weatherCode, precipitation_rate: 5, cloud_cover: 0, is_day: 1 }),
      source("home-rain", "device", { is_precipitating: 0 })
    ]);
    assert.equal(snapshot.condition.orbState, "clear-day");
  }
});

test("clear hold and stale projections remain minimal and JSON serializable", () => {
  const base = source("home-rain", "device", { is_precipitating: 0, temperature: 20 });
  const local: UiSourceSnapshot = {
    ...base,
    payload: { ...base.payload!, observationMeta: { drySince: new Date("2026-12-21T09:58:00.000Z") } }
  };
  const holding = project([local]);
  assert.equal(holding.condition.clearingHold, true);
  assert.equal(holding.condition.label, "转干确认中");
  const empty = project([], []);
  assert.equal(empty.condition.orbState, "standby");
  assert.equal(empty.stale, false);
  assert.equal("updatedAt" in empty, false);
  assert.equal(empty.timeZone, "Asia/Shanghai");
  assert.ok(!JSON.stringify(empty).includes("clauses"));
});

test("resolveOrbState applies standby then SSE/stale guards without changing weather data", () => {
  const clear = project([source("open-meteo", "api", { is_day: 1, cloud_cover: 0 })]);
  assert.equal(resolveOrbState(clear, true), "clear-day");
  assert.equal(resolveOrbState(clear, false), "offline");
  assert.equal(resolveOrbState({ ...clear, stale: true }, true), "offline");
  const standby = { ...clear, configured: false, activeRules: [] };
  assert.equal(resolveOrbState(standby, false), "standby");
});

test("cached data inside a source's freshness window is not reported as stale", () => {
  const tenMinutesOld = new Date(NOW.getTime() - 10 * 60_000);
  const within = project([source("open-meteo", "api", { is_day: 1, cloud_cover: 0 }, tenMinutesOld)]);
  assert.equal(within.stale, false);
  assert.equal(within.condition.orbState, "clear-day");
  assert.equal(within.updatedAt, tenMinutesOld.toISOString());

  const expired = project([source("open-meteo", "api", { is_day: 1, cloud_cover: 0 }, new Date(NOW.getTime() - 21 * 60_000))]);
  assert.equal(expired.stale, true);
  assert.equal(expired.condition.orbState, "offline");
  assert.equal(expired.sourcePrimary, "none");
});
