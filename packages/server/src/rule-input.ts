import { VARIABLE_IDS } from "@weatherping/core";
import type { MetricClause, Rule, VariableId } from "@weatherping/core";

const METRIC_OPERATORS = ["lt", "lte", "gt", "gte", "eq", "between", "in"] as const;
const AGGREGATIONS = ["min", "max", "avg", "integrate"] as const;
const FORBIDDEN_MERGE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

type PlainObject = Record<string, unknown>;
type MetricOperator = (typeof METRIC_OPERATORS)[number];

export class RuleInputError extends TypeError {
  readonly path?: string;
  readonly suggestion: string;

  constructor(message: string, suggestion: string, path?: string) {
    super(`${message}；建议：${suggestion}`);
    this.name = "RuleInputError";
    this.suggestion = suggestion;
    if (path !== undefined) this.path = path;
  }
}

const CONSTRAINTS = {
  id: "1–80 个字符，仅允许英文字母、数字、下划线和连字符；patch 不可修改 id。",
  name: "必填的非空白字符串；缺省 id 由去除首尾空白后的 name 稳定生成。",
  clauses: "至少一条 kind=metric 或 kind=alert 的条件。",
  metricValue: "lt/lte/gt/gte/eq 使用有限数值；between 使用 [下限, 上限]；in 使用非空有限数值数组。",
  minutes: "forMinutes、horizonMinutes、clearHoldMinutes、leadMinutes、cooldownMinutes 均为 >=0 的有限数值，且 forMinutes<=horizonMinutes。",
  confirmTicks: "正整数；普通规则默认 2，全 alert 且未显式设置时默认 1。",
  activeHours: "可选的 {start,end}，两者均为 HH:mm（00:00–23:59）；start=end 表示全天。",
  expiresAt: "有效 Date；JSON 输入可传可解析的日期字符串，由 normalizeRuleInput/patchRule 转换。"
} as const;

export interface RuleCorrection {
  readonly message: string;
  readonly suggestion: string;
  readonly path?: string;
  readonly validVariables: readonly VariableId[];
  readonly metricOperators: readonly MetricOperator[];
  readonly constraints: typeof CONSTRAINTS;
}

function fail(message: string, suggestion: string, path?: string): never {
  throw new RuleInputError(message, suggestion, path);
}

function isPlainObject(value: unknown): value is PlainObject {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function objectAt(value: unknown, path: string): PlainObject {
  if (!isPlainObject(value)) fail(`${path} 必须是普通对象`, "传入 JSON 对象，不要传 null、数组或 Date", path);
  return value;
}

function defaulted<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

function shortHash(value: string): string {
  let hash = 0x811c9dc5;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function generatedId(name: string): string {
  const slug = name.normalize("NFKD").toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "") || "rule";
  return `${slug}-${shortHash(name)}`;
}

function reviveExpiresAt(value: unknown, path: string): Date {
  if (typeof value !== "string" && !(value instanceof Date)) {
    fail(`${path} 必须是日期字符串或 Date`, "使用 ISO 8601 日期字符串，例如 2027-01-01T00:00:00Z", path);
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    fail(`${path} 不是有效日期`, "检查日期是否存在，并优先使用带时区的 ISO 8601 字符串", path);
  }
  return date;
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => cloneValue(entry)) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (isPlainObject(value)) {
    const result: PlainObject = {};
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_MERGE_KEYS.has(key)) fail(`对象包含不允许的字段 ${key}`, "删除该字段后重试");
      result[key] = cloneValue(entry);
    }
    return result as T;
  }
  return value;
}

function mergeValue(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch)) return cloneValue(patch);
  const result: PlainObject = isPlainObject(base) ? cloneValue(base) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) fail(`patch 包含不允许的字段 ${key}`, "删除该字段后重试", key);
    result[key] = mergeValue(result[key], value);
  }
  return result;
}

/** Normalize the intentionally small MCP input into a complete, validated Rule. */
export function normalizeRuleInput(input: unknown): Rule {
  const source = objectAt(input, "rule");
  if (typeof source.name !== "string" || source.name.trim().length === 0) {
    fail("rule.name 是必填的非空白字符串", "提供 name，例如 遛狗窗口", "name");
  }
  const name = source.name.trim();
  const rawBroadcast = source.broadcast === undefined ? {} : objectAt(source.broadcast, "rule.broadcast");
  const allAlerts = Array.isArray(source.clauses) && source.clauses.length > 0 &&
    source.clauses.every((clause) => isPlainObject(clause) && clause.kind === "alert");
  const candidate: PlainObject = {
    id: defaulted(source.id, generatedId(name)),
    name,
    enabled: defaulted(source.enabled, true),
    match: defaulted(source.match, "all"),
    clauses: cloneValue(source.clauses),
    forMinutes: defaulted(source.forMinutes, 0),
    horizonMinutes: defaulted(source.horizonMinutes, 0),
    triggerMode: defaulted(source.triggerMode, "state"),
    clearHoldMinutes: defaulted(source.clearHoldMinutes, 0),
    broadcast: {
      mode: defaulted(rawBroadcast.mode, "recurring"),
      leadMinutes: defaulted(rawBroadcast.leadMinutes, 0),
      confirmTicks: defaulted(rawBroadcast.confirmTicks, allAlerts ? 1 : 2),
      cooldownMinutes: defaulted(rawBroadcast.cooldownMinutes, 60),
      ...(rawBroadcast.activeHours !== undefined ? { activeHours: cloneValue(rawBroadcast.activeHours) } : {}),
      ...(rawBroadcast.expiresAt !== undefined
        ? { expiresAt: reviveExpiresAt(rawBroadcast.expiresAt, "broadcast.expiresAt") }
        : {})
    }
  };
  if (source.message !== undefined) candidate.message = source.message;
  return validateRule(candidate);
}

/** Deep-merge object patches, replace arrays wholesale, and revalidate the complete result. */
export function patchRule(existing: Rule, patch: unknown): Rule {
  const source = objectAt(patch, "patch");
  const allowed = new Set([
    "id", "name", "enabled", "match", "clauses", "forMinutes", "horizonMinutes",
    "triggerMode", "clearHoldMinutes", "broadcast", "message"
  ]);
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) fail(`patch 包含未知字段 ${key}`, "删除未知字段；规则 id 不可修改，其余字段使用 Rule 的既有命名", key);
  }
  if (Object.hasOwn(source, "id") && source.id !== existing.id) {
    fail(`patch.id 禁止把规则 ID 从 ${existing.id} 改为 ${String(source.id)}`, "省略 id；如需新 ID，请创建新规则", "id");
  }
  const merged = objectAt(mergeValue(existing, source), "patch 结果");
  merged.id = existing.id;
  if (isPlainObject(merged.broadcast) && merged.broadcast.expiresAt !== undefined) {
    merged.broadcast.expiresAt = reviveExpiresAt(merged.broadcast.expiresAt, "broadcast.expiresAt");
  }
  return validateRule(merged);
}

function validateFiniteMinutes(value: unknown, path: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail(`${path} 必须是 >=0 的有限数值，收到 ${String(value)}`, "使用分钟数，例如 0、5 或 0.5", path);
  }
}

function validateSource(value: unknown, path: string): void {
  if (value !== undefined && (typeof value !== "string" || value.trim().length === 0)) {
    fail(`${path} 必须是非空白字符串`, "省略该字段以使用默认数据源，或填写数据源 ID", path);
  }
}

function validateMetricValue(clause: PlainObject, path: string): void {
  const op = clause.op as MetricOperator;
  const value = clause.value;
  const finiteNumber = (entry: unknown): entry is number => typeof entry === "number" && Number.isFinite(entry);
  if (["lt", "lte", "gt", "gte", "eq"].includes(op)) {
    if (!finiteNumber(value)) {
      fail(`${path}.value 在 op=${op} 时必须是有限数值`, `例如 {"op":"${op}","value":20}`, `${path}.value`);
    }
    return;
  }
  if (op === "between") {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(finiteNumber)) {
      fail(`${path}.value 在 op=between 时必须恰好包含两个有限数值`, "使用 [下限, 上限]，例如 [5, 32]", `${path}.value`);
    }
    const bounds = value as readonly number[];
    if ((bounds[0] as number) > (bounds[1] as number)) {
      fail(`${path}.value 的下限不能大于上限`, "将数值按 [较小值, 较大值] 排列", `${path}.value`);
    }
    return;
  }
  if (!Array.isArray(value) || value.length === 0 || !value.every(finiteNumber)) {
    fail(`${path}.value 在 op=in 时必须是非空有限数值数组`, "例如 {\"op\":\"in\",\"value\":[0,1]}", `${path}.value`);
  }
}

function validateClause(value: unknown, index: number): void {
  const path = `clauses[${index}]`;
  const clause = objectAt(value, path);
  if (clause.kind === "metric") {
    if (typeof clause.variable !== "string" || !VARIABLE_IDS.includes(clause.variable as VariableId)) {
      fail(
        `${path}.variable 不是合法 VariableId：${String(clause.variable)}`,
        `改用以下变量之一：${VARIABLE_IDS.join(", ")}`,
        `${path}.variable`
      );
    }
    if (typeof clause.op !== "string" || !METRIC_OPERATORS.includes(clause.op as MetricOperator)) {
      fail(
        `${path}.op 不是合法 metric 运算符：${String(clause.op)}`,
        `改用 ${METRIC_OPERATORS.join(", ")} 之一；区间用 between，集合用 in`,
        `${path}.op`
      );
    }
    validateMetricValue(clause, path);
    if (clause.agg !== undefined &&
        (typeof clause.agg !== "string" || !AGGREGATIONS.includes(clause.agg as (typeof AGGREGATIONS)[number]))) {
      fail(`${path}.agg 不合法：${String(clause.agg)}`, `省略 agg，或改用 ${AGGREGATIONS.join(", ")} 之一`, `${path}.agg`);
    }
    validateSource(clause.source, `${path}.source`);
    return;
  }
  if (clause.kind === "alert") {
    if (clause.types !== undefined &&
        (!Array.isArray(clause.types) || clause.types.length === 0 ||
          clause.types.some((type) => typeof type !== "string" || type.trim().length === 0))) {
      fail(`${path}.types 必须是非空字符串数组`, "省略 types 以匹配所有预警类型；彩云数据源可填写如 [\"暴雨\",\"台风\"]，其他数据源使用其实际类型原文", `${path}.types`);
    }
    if (clause.minLevel !== undefined &&
        (typeof clause.minLevel !== "number" || !Number.isInteger(clause.minLevel) || clause.minLevel < 1 || clause.minLevel > 4)) {
      fail(`${path}.minLevel 必须是 1、2、3、4 之一`, "省略 minLevel 以匹配所有等级，或填写 1–4 的整数", `${path}.minLevel`);
    }
    validateSource(clause.source, `${path}.source`);
    return;
  }
  fail(`${path}.kind 必须是 metric 或 alert，收到 ${String(clause.kind)}`, "数值比较使用 metric；气象预警匹配使用 alert", `${path}.kind`);
}

function validateActiveHours(value: unknown): void {
  if (value === undefined) return;
  const hours = objectAt(value, "broadcast.activeHours");
  for (const key of ["start", "end"] as const) {
    const time = hours[key];
    if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      fail(
        `broadcast.activeHours.${key} 必须是有效 HH:mm，收到 ${String(time)}`,
        "使用 00:00–23:59 的两位小时和分钟，例如 06:30",
        `broadcast.activeHours.${key}`
      );
    }
  }
}

/** Validate a complete Rule; JSON date strings are revived by normalizeRuleInput/patchRule first. */
export function validateRule(input: unknown): Rule {
  const rule = objectAt(input, "rule");
  if (typeof rule.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(rule.id)) {
    fail(`rule.id 不合法：${String(rule.id)}`, CONSTRAINTS.id, "id");
  }
  if (typeof rule.name !== "string" || rule.name.trim().length === 0) {
    fail("rule.name 必须是非空白字符串", CONSTRAINTS.name, "name");
  }
  if (typeof rule.enabled !== "boolean") {
    fail(`rule.enabled 必须是 boolean，收到 ${String(rule.enabled)}`, "使用 true 或 false，不要使用字符串", "enabled");
  }
  if (rule.match !== "all" && rule.match !== "any") {
    fail(`rule.match 必须是 all 或 any，收到 ${String(rule.match)}`, "全部条件同时满足用 all，任一条件满足用 any", "match");
  }
  if (!Array.isArray(rule.clauses) || rule.clauses.length === 0) {
    fail("rule.clauses 必须是至少包含一条条件的数组", CONSTRAINTS.clauses, "clauses");
  }
  rule.clauses.forEach(validateClause);
  validateFiniteMinutes(rule.forMinutes, "forMinutes");
  validateFiniteMinutes(rule.horizonMinutes, "horizonMinutes");
  if ((rule.forMinutes as number) > (rule.horizonMinutes as number)) {
    fail(
      `forMinutes (${String(rule.forMinutes)}) 不能大于 horizonMinutes (${String(rule.horizonMinutes)})`,
      "增大 horizonMinutes 或减小 forMinutes，使持续时间完整落在预测视野内",
      "forMinutes"
    );
  }
  if (rule.triggerMode !== undefined && rule.triggerMode !== "state" && rule.triggerMode !== "edge") {
    fail(`triggerMode 必须是 state 或 edge，收到 ${String(rule.triggerMode)}`, "持续满足即触发用 state；由不满足转为满足用 edge", "triggerMode");
  }
  if (rule.clearHoldMinutes !== undefined) validateFiniteMinutes(rule.clearHoldMinutes, "clearHoldMinutes");
  if (rule.message !== undefined && typeof rule.message !== "string") {
    fail("message 必须是字符串", "省略 message 使用默认文案，或填写含 {{name}}/{{start}}/{{end}}/{{duration}} 的模板", "message");
  }

  const broadcast = objectAt(rule.broadcast, "rule.broadcast");
  if (broadcast.mode !== "recurring" && broadcast.mode !== "once") {
    fail(`broadcast.mode 必须是 recurring 或 once，收到 ${String(broadcast.mode)}`, "重复提醒用 recurring，仅提醒一次用 once", "broadcast.mode");
  }
  validateFiniteMinutes(broadcast.leadMinutes, "broadcast.leadMinutes");
  if (typeof broadcast.confirmTicks !== "number" || !Number.isInteger(broadcast.confirmTicks) || broadcast.confirmTicks < 1) {
    fail(`broadcast.confirmTicks 必须是 >=1 的整数，收到 ${String(broadcast.confirmTicks)}`, CONSTRAINTS.confirmTicks, "broadcast.confirmTicks");
  }
  validateFiniteMinutes(broadcast.cooldownMinutes, "broadcast.cooldownMinutes");
  validateActiveHours(broadcast.activeHours);
  if (broadcast.expiresAt !== undefined &&
      (!(broadcast.expiresAt instanceof Date) || !Number.isFinite(broadcast.expiresAt.getTime()))) {
    fail("broadcast.expiresAt 必须是有效 Date", CONSTRAINTS.expiresAt, "broadcast.expiresAt");
  }
  return rule as unknown as Rule;
}

/** Serializable remediation details suitable for an MCP error response. */
export function correction(error: unknown): RuleCorrection {
  const message = error instanceof Error ? error.message : String(error);
  const suggestion = error instanceof RuleInputError
    ? error.suggestion
    : "按 constraints 修正规则；变量和运算符分别参考 validVariables 与 metricOperators。";
  return {
    message,
    suggestion,
    ...(error instanceof RuleInputError && error.path !== undefined ? { path: error.path } : {}),
    validVariables: VARIABLE_IDS,
    metricOperators: METRIC_OPERATORS,
    constraints: CONSTRAINTS
  };
}

export function ruleWarnings(rule: Rule): string[] {
  const total = rule.forMinutes + rule.broadcast.leadMinutes;
  if (rule.horizonMinutes <= 0 || total < rule.horizonMinutes) return [];
  return [
    `预测视野过短：forMinutes (${rule.forMinutes}) + broadcast.leadMinutes (${rule.broadcast.leadMinutes}) = ${total}，已达到或超过 horizonMinutes (${rule.horizonMinutes})，会导致无法提前预告并直接跳过 announced 阶段；请增大 horizonMinutes，或减小 forMinutes/leadMinutes，使两者之和小于 horizonMinutes。`
  ];
}

const DOG_EXAMPLE = '{"name":"遛狗窗口","clauses":[{"kind":"metric","variable":"precipitation_rate","op":"lte","value":0.2},{"kind":"metric","variable":"wind_speed","op":"lte","value":8},{"kind":"metric","variable":"temperature","op":"between","value":[5,32]}],"forMinutes":20,"horizonMinutes":60,"broadcast":{"leadMinutes":10}}';
const HEAT_EXAMPLE = '{"name":"高温提醒","clauses":[{"kind":"metric","variable":"temperature","op":"gte","value":35}],"forMinutes":30,"horizonMinutes":120,"broadcast":{"leadMinutes":15,"cooldownMinutes":180}}';
const STORM_EXAMPLE = '{"name":"暴雨/台风预警","clauses":[{"kind":"alert","types":["暴雨","台风"],"minLevel":2}],"broadcast":{"mode":"once","cooldownMinutes":0}}';

export const RULE_TOOL_DESCRIPTION = `创建或替换确定性天气规则；局部修改请用 weatherping_rule_patch。极简创建只需 name 和非空 clauses；id 缺省时稳定生成。默认 enabled=true、match=all、triggerMode=state、forMinutes/horizonMinutes/clearHoldMinutes=0；broadcast 默认 recurring、leadMinutes=0、cooldownMinutes=60，metric 规则 confirmTicks=2，全 alert 规则未显式设置时为 1。
变量速查：温度 temperature、apparent_temperature、dew_point；湿度 humidity；降水 precipitation_rate、precipitation_probability（0–1）、precipitation_amount_1h、snowfall_rate、is_precipitating；云/风 cloud_cover、wind_speed、wind_gust、wind_direction；其他 pressure、visibility、uv_index、is_day、weather_code、alert_level；空气质量 aqi_cn、aqi_us、aqi_eu、pm2_5、pm10、o3、no2、so2、co。
metric 运算符：lt/lte/gt/gte/eq 的 value 为数值，between 为 [下限,上限]，in 为非空数值数组；agg 可用 min/max/avg/integrate。alert 可用 types（类型由数据源决定；彩云实际产出中文，例如 暴雨、台风）、minLevel（1–4）、source 过滤。activeHours 使用 HH:mm。
短临建议：优先 precipitation_rate<=0.2，并按场景搭配 wind_speed 与温度；wind_gust 的预报可用性和稳定性较差，慎用。<=0 过于严格，容易受迹量降水影响，非确有需要请用 precipitation_rate<=0.2。horizonMinutes>0 时应让 forMinutes+leadMinutes<horizonMinutes。
三个紧凑 JSON 示例：
遛狗：${DOG_EXAMPLE}
高温：${HEAT_EXAMPLE}
暴雨/台风：${STORM_EXAMPLE}`;
