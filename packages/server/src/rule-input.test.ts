import assert from "node:assert/strict";
import test from "node:test";
import type { Rule } from "@weatherping/core";
import {
  RULE_TOOL_DESCRIPTION,
  correction,
  normalizeRuleInput,
  patchRule,
  ruleWarnings,
  validateRule
} from "./rule-input.js";

const dryClause = { kind: "metric", variable: "precipitation_rate", op: "lte", value: 0.2 } as const;

function completeRule(): Rule {
  return normalizeRuleInput({
    id: "dog-window",
    name: "遛狗窗口",
    clauses: [dryClause, { kind: "metric", variable: "wind_speed", op: "lte", value: 8 }],
    forMinutes: 20,
    horizonMinutes: 60,
    broadcast: {
      leadMinutes: 10,
      confirmTicks: 3,
      cooldownMinutes: 90,
      activeHours: { start: "06:30", end: "22:00" }
    }
  });
}

function errorFrom(operation: () => unknown): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }
  throw new Error("预期操作抛出错误，但实际成功了");
}

test("normalizeRuleInput fills defaults and generates a stable short slug plus hash", () => {
  const first = normalizeRuleInput({ name: "  My Dog Window!  ", clauses: [dryClause] });
  const second = normalizeRuleInput({ name: "My Dog Window!", clauses: [dryClause] });
  assert.equal(first.id, second.id);
  assert.match(first.id, /^my-dog-window-[0-9a-f]{8}$/);
  assert.notEqual(first.id, normalizeRuleInput({ name: "Another Window", clauses: [dryClause] }).id);
  assert.equal(first.name, "My Dog Window!");
  assert.equal(first.enabled, true);
  assert.equal(first.match, "all");
  assert.equal(first.triggerMode, "state");
  assert.equal(first.forMinutes, 0);
  assert.equal(first.horizonMinutes, 0);
  assert.equal(first.clearHoldMinutes, 0);
  assert.deepEqual(first.broadcast, {
    mode: "recurring",
    leadMinutes: 0,
    confirmTicks: 2,
    cooldownMinutes: 60
  });

  const chinese = normalizeRuleInput({ name: "遛狗窗口", clauses: [dryClause] });
  assert.match(chinese.id, /^rule-[0-9a-f]{8}$/);
});

test("alert-only rules default confirmTicks to 1 while metric and explicit values stay independent", () => {
  const alerts = normalizeRuleInput({
    name: "暴雨台风",
    clauses: [{ kind: "alert", types: ["暴雨", "台风"], minLevel: 2 }],
    broadcast: { mode: "once", expiresAt: "2027-01-01T00:00:00Z" }
  });
  assert.equal(alerts.broadcast.confirmTicks, 1);
  assert.equal(alerts.broadcast.mode, "once");
  assert.equal(alerts.broadcast.leadMinutes, 0);
  assert.equal(alerts.broadcast.cooldownMinutes, 60);
  assert.ok(alerts.broadcast.expiresAt instanceof Date);
  assert.equal(alerts.broadcast.expiresAt?.toISOString(), "2027-01-01T00:00:00.000Z");

  const metric = normalizeRuleInput({ name: "高温", clauses: [{ kind: "metric", variable: "temperature", op: "gte", value: 35 }] });
  assert.equal(metric.broadcast.confirmTicks, 2);
  const explicit = normalizeRuleInput({
    name: "人工确认",
    clauses: [{ kind: "alert" }],
    broadcast: { confirmTicks: 4, cooldownMinutes: 15 }
  });
  assert.equal(explicit.broadcast.confirmTicks, 4);
  assert.equal(explicit.broadcast.cooldownMinutes, 15);
});

test("patchRule deeply merges objects, preserves broadcast defaults and replaces arrays", () => {
  const original = completeRule();
  const patched = patchRule(original, { broadcast: { activeHours: { start: "07:00" } } });
  assert.equal(patched.id, original.id);
  assert.equal(patched.broadcast.cooldownMinutes, 90);
  assert.equal(patched.broadcast.confirmTicks, 3);
  assert.equal(patched.broadcast.leadMinutes, 10);
  assert.deepEqual(patched.broadcast.activeHours, { start: "07:00", end: "22:00" });
  assert.deepEqual(original.broadcast.activeHours, { start: "06:30", end: "22:00" });

  const alertPatch = patchRule(original, { clauses: [{ kind: "alert", minLevel: 3 }] });
  assert.deepEqual(alertPatch.clauses, [{ kind: "alert", minLevel: 3 }]);
  assert.equal(alertPatch.broadcast.cooldownMinutes, 90);

  const expiring = patchRule(original, { broadcast: { expiresAt: "2027-06-01T00:00:00Z" } });
  assert.ok(expiring.broadcast.expiresAt instanceof Date);
  assert.equal(expiring.broadcast.expiresAt?.toISOString(), "2027-06-01T00:00:00.000Z");
});

test("patchRule forbids id changes and validates the complete merged result", () => {
  const original = completeRule();
  const sameId = patchRule(original, { id: original.id, enabled: false });
  assert.equal(sameId.enabled, false);
  const idError = errorFrom(() => patchRule(original, { id: "replacement" }));
  assert.match(String(idError), /禁止.*ID/);
  assert.match(String(errorFrom(() => patchRule(original, { forMinutes: 61 }))), /不能大于 horizonMinutes/);
  assert.match(String(errorFrom(() => patchRule(original, { broadcast: { cooldownMinutes: -1 } }))), />=0/);
});

test("invalid variables and operators include concrete Chinese correction advice", () => {
  const variableError = errorFrom(() => normalizeRuleInput({
    name: "错误变量",
    clauses: [{ kind: "metric", variable: "rain", op: "lte", value: 0.2 }]
  }));
  assert.match(String(variableError), /不是合法 VariableId/);
  const variableCorrection = correction(variableError);
  assert.equal(variableCorrection.path, "clauses[0].variable");
  assert.ok(variableCorrection.validVariables.includes("precipitation_rate"));
  assert.match(variableCorrection.suggestion, /precipitation_rate/);
  assert.match(variableCorrection.constraints.clauses, /至少一条/);

  const operatorError = errorFrom(() => normalizeRuleInput({
    name: "错误运算符",
    clauses: [{ kind: "metric", variable: "temperature", op: "<=", value: 20 }]
  }));
  assert.match(String(operatorError), /不是合法 metric 运算符/);
  const operatorCorrection = correction(operatorError);
  assert.deepEqual(operatorCorrection.metricOperators, ["lt", "lte", "gt", "gte", "eq", "between", "in"]);
  assert.match(operatorCorrection.suggestion, /between/);
});

test("validateRule checks operator values, activeHours, expiresAt and alert fields", () => {
  const original = completeRule();
  assert.equal(validateRule(original), original);
  assert.match(String(errorFrom(() => patchRule(original, {
    clauses: [{ kind: "metric", variable: "temperature", op: "between", value: [30, 5] }]
  }))), /下限不能大于上限/);
  assert.match(String(errorFrom(() => patchRule(original, {
    clauses: [{ kind: "metric", variable: "weather_code", op: "in", value: [] }]
  }))), /非空有限数值数组/);
  assert.match(String(errorFrom(() => patchRule(original, {
    broadcast: { activeHours: { start: "24:00" } }
  }))), /HH:mm/);
  assert.match(String(errorFrom(() => patchRule(original, {
    broadcast: { expiresAt: "not-a-date" }
  }))), /不是有效日期/);
  assert.match(String(errorFrom(() => patchRule(original, {
    clauses: [{ kind: "alert", minLevel: 5 }]
  }))), /1、2、3、4/);
});

test("ruleWarnings flags insufficient horizon and leaves adequate or non-forecast rules quiet", () => {
  const original = completeRule();
  assert.deepEqual(ruleWarnings(original), []);
  const tight = patchRule(original, { broadcast: { leadMinutes: 40 } });
  assert.equal(ruleWarnings(tight).length, 1);
  assert.match(ruleWarnings(tight)[0] ?? "", /60.*horizonMinutes \(60\).*增大 horizonMinutes/);
  assert.deepEqual(ruleWarnings(patchRule(original, { horizonMinutes: 0, forMinutes: 0 })), []);
});

test("RULE_TOOL_DESCRIPTION contains variable advice and three compact examples", () => {
  assert.match(RULE_TOOL_DESCRIPTION, /precipitation_rate<=0\.2/);
  assert.match(RULE_TOOL_DESCRIPTION, /wind_speed/);
  assert.match(RULE_TOOL_DESCRIPTION, /wind_gust.*慎用/);
  assert.match(RULE_TOOL_DESCRIPTION, /遛狗：\{"name"/);
  assert.match(RULE_TOOL_DESCRIPTION, /高温：\{"name"/);
  assert.match(RULE_TOOL_DESCRIPTION, /暴雨\/台风：\{"name"/);
  assert.match(RULE_TOOL_DESCRIPTION, /types":\["暴雨","台风"\]/);
  assert.doesNotMatch(RULE_TOOL_DESCRIPTION, /rainstorm|typhoon/);
});
