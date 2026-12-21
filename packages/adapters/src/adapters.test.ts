import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  dateFromEpoch, findQualifyingWindows, initialRuleState, parseDate, resolveTimeline
} from "@weatherping/core";
import type { Rule, SourceConfig, SourcePayload } from "@weatherping/core";
import {
  ConsoleMemoryNotifier, FileStateStore, HttpIngestSource, parseCaiyunResponse, parseOpenMeteoResponses, WebhookNotifier
} from "./index.js";

const NOW = dateFromEpoch(Date.parse("2026-06-01T00:00:00.000Z"));

function deviceConfig(options: SourceConfig["options"] = {}): SourceConfig {
  return {
    id: "home-rain", enabled: true, type: "http-ingest", kind: "device", role: "observation",
    priority: 1, provides: ["is_precipitating", "precipitation_rate", "wind_speed", "temperature"],
    staleAfterMinutes: 15, trustServerClock: true, options
  };
}

async function fixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`../../../fixtures/${name}`, import.meta.url), "utf8")) as unknown;
}

test("minimal one-field ingest is accepted, normalized and cached", async () => {
  const source = new HttpIngestSource(deviceConfig());
  const result = source.ingest({ temperature: 11.8 }, NOW);
  assert.equal(result.payload.contractVersion, 1);
  assert.equal(result.payload.sourceId, "home-rain");
  assert.equal(result.payload.kind, "device");
  assert.equal(result.payload.stepMinutes, 0);
  assert.equal(result.payload.at, NOW);
  assert.deepEqual(result.payload.values, { temperature: 11.8 });
  assert.equal(await source.fetch({ now: NOW, variables: [], horizonMinutes: 0, location: { latitude: 0, longitude: 0, timeZone: "UTC" } }), result.payload);
});

test("cumulative rain differentiates by elapsed time and reset never emits a negative rate", () => {
  const source = new HttpIngestSource(deviceConfig({ cumulative: { field: "cumulative_precipitation_mm", target: "precipitation_rate" } }));
  const first = source.ingest({ cumulative_precipitation_mm: 10 }, NOW);
  assert.equal(first.payload.values?.precipitation_rate, undefined);
  const second = source.ingest({ cumulative_precipitation_mm: 11 }, dateFromEpoch(NOW.getTime() + 30 * 60_000));
  assert.equal(second.payload.values?.precipitation_rate, 2);
  const reset = source.ingest({ cumulative_precipitation_mm: 0.2 }, dateFromEpoch(NOW.getTime() + 60 * 60_000));
  assert.equal(reset.payload.values?.precipitation_rate, undefined);
  assert.match(reset.diagnostics.join(" "), /reset/);
});

test("wet/dry metadata and transition events track partial frames", () => {
  const source = new HttpIngestSource(deviceConfig());
  const transitions: boolean[] = [];
  source.onIngest((result) => { if (result.wetTransition) transitions.push(result.wetTransition.wet); });
  source.ingest({ is_precipitating: 1 }, NOW);
  source.ingest({ temperature: 20 }, dateFromEpoch(NOW.getTime() + 60_000));
  const dry = source.ingest({ is_precipitating: 0 }, dateFromEpoch(NOW.getTime() + 120_000));
  assert.deepEqual(transitions, [true, false]);
  assert.equal(dry.payload.observationMeta?.lastWetAt?.toISOString(), NOW.toISOString());
  assert.equal(dry.payload.observationMeta?.drySince?.toISOString(), "2026-06-01T00:02:00.000Z");
  assert.equal(dry.payload.values?.temperature, 20);
});

test("caiyun fixture normalizes units, minutely samples and joint alerts", async () => {
  const config: SourceConfig = { ...deviceConfig(), id: "caiyun", type: "caiyun", kind: "api", role: "both", providesAlerts: true };
  const payload = parseCaiyunResponse(await fixture("caiyun-weather.json"), config, NOW);
  assert.equal(payload.values?.wind_speed, 2);
  assert.equal(payload.values?.humidity, 58);
  assert.equal(payload.values?.cloud_cover, 25);
  assert.equal(payload.values?.visibility, 7.8);
  assert.equal(payload.values?.pressure, 1005.8347);
  assert.equal(payload.values?.co, 1100);
  assert.equal(payload.values?.precipitation_rate, 3.6);
  assert.equal(payload.samples?.length, 8);
  assert.equal(payload.alerts?.[0]?.type, "暴雨");
  assert.equal(payload.alerts?.[0]?.level, 2);
});

test("caiyun STORM_RAIN maps to the thunderstorm WMO state", async () => {
  const config: SourceConfig = { ...deviceConfig(), id: "caiyun", type: "caiyun", kind: "api", role: "both" };
  const input: any = await fixture("caiyun-weather.json");
  input.result.realtime.skycon = "STORM_RAIN";
  const payload = parseCaiyunResponse(input, config, NOW);
  assert.equal(payload.values?.weather_code, 95);
});

test("open-meteo fixture normalizes weather and air quality without zero-filling", async () => {
  const config: SourceConfig = { ...deviceConfig(), id: "meteo", type: "open-meteo", kind: "api", role: "both" };
  const payload = parseOpenMeteoResponses(await fixture("open-meteo-forecast.json"), await fixture("open-meteo-air-quality.json"), config, NOW);
  assert.equal(payload.values?.precipitation_rate, 3.6);
  assert.equal(payload.values?.visibility, 7.8);
  assert.equal(payload.values?.humidity, 58);
  assert.equal(payload.values?.aqi_eu, 42);
  assert.equal(payload.values?.co, 1100);
  assert.equal(payload.samples?.[0]?.values.precipitation_probability, 0.4);
  assert.equal(payload.values?.dew_point, undefined);
});

test("corrupt state JSON is backed up and rebuilt as empty state", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "weatherping-store-"));
  context.after(async () => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "state.json");
  const store = new FileStateStore(path, () => NOW);
  await store.save({ rain: initialRuleState("2026-06-01") });
  await writeFile(path, "{broken", "utf8");
  assert.deepEqual(await store.load(), {});
  const files = await readdir(directory);
  assert.ok(files.includes(`state.json.corrupt.${NOW.getTime()}`));
  await store.save({});
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {});
});

test("webhook retries exactly once after a failed response", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: calls === 1 ? 503 : 200 });
  };
  const notifier = new WebhookNotifier("test", "https://example.invalid/hook", { fetcher });
  await notifier.send({ level: "met", title: "t", body: "b", ruleId: "r", meta: {} });
  assert.equal(calls, 2);
});

test("console memory notifier retains only the latest 50 messages", async () => {
  const lines: string[] = [];
  const notifier = new ConsoleMemoryNotifier((line) => lines.push(line));
  for (let index = 0; index < 55; index += 1) {
    await notifier.send({ level: "met", title: `title-${index}`, body: "body", ruleId: "r", meta: {} });
  }
  assert.equal(lines.length, 55);
  assert.equal(notifier.recent().length, 50);
  assert.equal(notifier.recent()[0]?.title, "title-54");
  assert.equal(notifier.recent()[49]?.title, "title-5");
});

test("recorded multi-source timeline replays wet veto and five-minute clear-hold", async () => {
  const replay = await fixture("multi-source-replay.json") as {
    frames: { offsetMinutes: number; device: unknown; expectedVeto: boolean }[];
    forecast: { start: string; end: string; values: { precipitation_rate: number } }[];
  };
  const device = new HttpIngestSource(deviceConfig());
  const apiConfig: SourceConfig = {
    ...deviceConfig(), id: "api", type: "fixture", kind: "api", role: "forecast", priority: 10,
    provides: ["precipitation_rate"], staleAfterMinutes: 30
  };
  const apiPayload: SourcePayload = {
    contractVersion: 1, sourceId: "api", kind: "api", at: NOW, stepMinutes: 1,
    samples: replay.forecast.map((sample) => ({ ...sample, start: parseDate(sample.start), end: parseDate(sample.end) }))
  };
  const clearRule: Rule = {
    id: "dry", name: "dry", enabled: true, match: "all", forMinutes: 10, horizonMinutes: 30,
    clearHoldMinutes: 5, clauses: [{ kind: "metric", variable: "precipitation_rate", op: "lte", value: 0 }],
    broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60 }
  };
  for (const frame of replay.frames) {
    const now = dateFromEpoch(NOW.getTime() + frame.offsetMinutes * 60_000);
    const local = device.ingest(frame.device, now).payload;
    const timeline = resolveTimeline([
      { config: device.config, payload: local },
      { config: apiConfig, payload: apiPayload }
    ], { now, horizonMinutes: 30 });
    assert.equal(findQualifyingWindows(clearRule, timeline).length === 0, frame.expectedVeto);
  }
});
