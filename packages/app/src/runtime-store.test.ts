import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { dateFromEpoch, initialRuleState } from "@weatherping/core";
import type { Rule } from "@weatherping/core";
import { RuntimeStore } from "./runtime-store.js";

const NOW = dateFromEpoch(Date.parse("2026-06-01T04:00:00.000Z"));
const LOCATION = { name: "家", latitude: 31.2, longitude: 121.5, timeZone: "Asia/Shanghai" } as const;
const RULE: Rule = {
  id: "warm", name: "高温", enabled: true, match: "all", forMinutes: 0, horizonMinutes: 0,
  clauses: [{ kind: "metric", variable: "temperature", op: "gte", value: 30 }],
  broadcast: { mode: "recurring", leadMinutes: 0, confirmTicks: 1, cooldownMinutes: 60 }
};

async function directory(context: test.TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "weatherping-runtime-"));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("RuntimeStore reads memory and atomically persists every control-plane mutation", async (context) => {
  const dataDir = await directory(context);
  const store = await RuntimeStore.open({ dataDir, now: () => NOW });
  assert.equal(store.location === null, true);
  await store.setLocation(LOCATION);
  await store.upsertRule(RULE);
  const state = { ...initialRuleState("2026-06-01"), phase: "firing" as const, lastMetAt: NOW };
  await store.setRuleState(RULE.id, state);
  assert.equal(store.rules.warm?.name, "高温");
  assert.equal(store.ruleStates.warm?.lastMetAt, NOW);
  const persisted = JSON.parse(await readFile(join(dataDir, "snapshot.json"), "utf8"));
  assert.equal(persisted.version, 1);
  assert.equal(persisted.location.name, "家");
  assert.equal(persisted.ruleStates.warm.lastMetAt, NOW.toISOString());
  assert.ok(!(await readdir(dataDir)).some((name) => name.includes(".tmp")));

  // Runtime reads never re-read a file changed behind the store's back.
  await writeFile(join(dataDir, "snapshot.json"), JSON.stringify({ ...persisted, location: null }), "utf8");
  assert.equal(store.location?.name, "家");
});

test("RuntimeStore restores location, rules and Date-valued state after restart", async (context) => {
  const dataDir = await directory(context);
  const first = await RuntimeStore.open({ dataDir, now: () => NOW });
  await first.setLocation(LOCATION);
  await first.upsertRule({ ...RULE, broadcast: { ...RULE.broadcast, expiresAt: NOW } });
  await first.setRuleState(RULE.id, { ...initialRuleState("2026-06-01"), phase: "done", lastNotifiedAt: NOW });
  const restored = await RuntimeStore.open({ dataDir, now: () => NOW });
  assert.deepEqual(restored.location, LOCATION);
  assert.equal(restored.rules.warm?.broadcast.expiresAt?.toISOString(), NOW.toISOString());
  assert.equal(restored.ruleStates.warm?.lastNotifiedAt?.toISOString(), NOW.toISOString());
});

test("RuntimeStore quarantines a corrupt snapshot and starts cleanly", async (context) => {
  const dataDir = await directory(context);
  await writeFile(join(dataDir, "snapshot.json"), "{broken", "utf8");
  const store = await RuntimeStore.open({ dataDir, now: () => NOW });
  assert.deepEqual(store.location, null);
  assert.deepEqual(store.rules, {});
  assert.deepEqual(store.ruleStates, {});
  assert.ok((await readdir(dataDir)).includes(`snapshot.json.corrupt.${NOW.getTime()}`));
});

test("a valid JSON value with the wrong snapshot shape is also quarantined", async (context) => {
  const dataDir = await directory(context);
  await writeFile(join(dataDir, "snapshot.json"), "null", "utf8");
  const store = await RuntimeStore.open({ dataDir, now: () => NOW });
  assert.equal(store.location === null, true);
  assert.ok((await readdir(dataDir)).includes(`snapshot.json.corrupt.${NOW.getTime()}`));
});

test("RuntimeStore imports legacy rule and state files only once", async (context) => {
  const dataDir = await directory(context);
  await writeFile(join(dataDir, "rules.json"), JSON.stringify([RULE]), "utf8");
  await writeFile(join(dataDir, "state.json"), JSON.stringify({ warm: initialRuleState("2026-06-01") }), "utf8");
  const store = await RuntimeStore.open({ dataDir, now: () => NOW, initialLocation: LOCATION });
  assert.equal(store.rules.warm?.id, "warm");
  assert.equal(store.ruleStates.warm?.phase, "idle");
  const restarted = await RuntimeStore.open({ dataDir, now: () => NOW, initialLocation: { ...LOCATION, name: "ignored" } });
  assert.equal(restarted.location?.name, "家");
});

test("re-enabling a finished rule resets its runtime state", async (context) => {
  const dataDir = await directory(context);
  const store = await RuntimeStore.open({ dataDir, now: () => NOW });
  await store.upsertRule(RULE);
  await store.setRuleState(RULE.id, { ...initialRuleState("2026-06-01"), phase: "done", confirmCount: 2 });
  await store.setRuleEnabled(RULE.id, false);
  await store.setRuleEnabled(RULE.id, true);
  assert.equal(store.ruleStates.warm?.phase, "idle");
  assert.equal(store.ruleStates.warm?.confirmCount, 0);
});
