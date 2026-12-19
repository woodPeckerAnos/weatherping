import assert from "node:assert/strict";
import test from "node:test";
import { normalizeValues, parseSourcePayload } from "./index.js";
import { NOW } from "./test-helpers.js";

test("flat one-field device JSON is normalized with transport metadata", () => {
  const parsed = parseSourcePayload({ temperature: 11.8, vendor_field: "ignored" }, {
    sourceId: "porch", kind: "device", trustServerClock: true, now: NOW
  });
  assert.deepEqual(parsed.payload.values, { temperature: 11.8 });
  assert.equal(parsed.payload.at, NOW);
  assert.equal(parsed.payload.stepMinutes, 0);
  assert.match(parsed.diagnostics[0] ?? "", /vendor_field/);
});

test("known malformed values reject the complete frame, missing never becomes zero", () => {
  assert.throws(() => parseSourcePayload({ is_precipitating: 2 }, { sourceId: "rain", now: NOW }), /invalid value/);
  assert.throws(() => parseSourcePayload({ humidity: "55" }, { sourceId: "rain", now: NOW }), /invalid value/);
  const normalized = normalizeValues({ temperature: 0 });
  assert.deepEqual(normalized.values, { temperature: 0 });
  assert.equal("humidity" in normalized.values, false);
});

test("full SourcePayload samples and alerts use the same validator", () => {
  const parsed = parseSourcePayload({
    contractVersion: 1,
    sourceId: "cloud",
    kind: "api",
    at: NOW.toISOString(),
    stepMinutes: 30,
    samples: [{ start: NOW.toISOString(), values: { precipitation_probability: 0.4 } }],
    alerts: [{ type: "暴雨", level: 2 }]
  });
  assert.equal(parsed.payload.samples?.[0]?.values.precipitation_probability, 0.4);
  assert.equal(parsed.payload.alerts?.[0]?.level, 2);
});
