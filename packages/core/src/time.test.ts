import assert from "node:assert/strict";
import test from "node:test";
import { isWithinActiveHours, localDay, nextActiveStart } from "./index.js";

const hours = { start: "22:00", end: "06:00" };

test("activeHours supports crossing midnight in the location time zone", () => {
  assert.equal(isWithinActiveHours(new Date("2026-06-01T15:00:00Z"), hours, "Asia/Shanghai"), true); // 23:00
  assert.equal(isWithinActiveHours(new Date("2026-06-01T21:00:00Z"), hours, "Asia/Shanghai"), true); // 05:00
  assert.equal(isWithinActiveHours(new Date("2026-06-01T04:00:00Z"), hours, "Asia/Shanghai"), false); // 12:00
});

test("daily statistics use the local calendar day and wake before active hours", () => {
  assert.equal(localDay(new Date("2026-06-01T16:00:00Z"), "Asia/Shanghai"), "2026-06-02");
  assert.equal(localDay(new Date("2026-06-01T15:59:59Z"), "Asia/Shanghai"), "2026-06-01");
  const next = nextActiveStart(new Date("2026-06-01T04:00:00Z"), hours, "Asia/Shanghai", 10 * 60_000);
  assert.equal(next.toISOString(), "2026-06-01T13:50:00.000Z");
});

