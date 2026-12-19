import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { initialRuleState, localDay, parseDate } from "@weatherping/core";
import type { Rule, RuleState } from "@weatherping/core";

export interface RuntimeLocation {
  readonly name?: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly timeZone: string;
}

export interface RuntimeSnapshot {
  readonly version: 1;
  readonly updatedAt: string;
  readonly location: RuntimeLocation | null;
  readonly rules: Record<string, Rule>;
  readonly ruleStates: Record<string, RuleState>;
}

export interface RuntimeStoreOptions {
  readonly dataDir: string;
  readonly initialLocation?: RuntimeLocation;
  readonly now?: () => Date;
}

const STATE_DATES = ["pendingStart", "lastMetAt", "lastNotifiedAt", "lastNotifiedStart", "lastServiceAlertAt"] as const;

function reviveRule(rule: Rule): Rule {
  return {
    ...rule,
    broadcast: {
      ...rule.broadcast,
      ...(rule.broadcast.expiresAt ? { expiresAt: parseDate(rule.broadcast.expiresAt) } : {})
    }
  };
}

function reviveState(state: RuleState): RuleState {
  const revived = { ...state } as { -readonly [K in keyof RuleState]: RuleState[K] };
  for (const key of STATE_DATES) {
    const value = revived[key];
    if (value !== null) revived[key] = parseDate(value) as never;
  }
  return revived;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reviveSnapshot(input: unknown): RuntimeSnapshot {
  if (!isRecord(input) || input.version !== 1 || typeof input.updatedAt !== "string" ||
      !isRecord(input.rules) || !isRecord(input.ruleStates)) {
    throw new TypeError("snapshot must contain version 1, rules and ruleStates");
  }
  if (input.location !== null && (!isRecord(input.location) ||
      typeof input.location.latitude !== "number" || typeof input.location.longitude !== "number" ||
      typeof input.location.timeZone !== "string")) {
    throw new TypeError("snapshot location is invalid");
  }
  return {
    version: 1,
    updatedAt: input.updatedAt,
    location: input.location as RuntimeLocation | null,
    rules: Object.fromEntries(Object.entries(input.rules).map(([id, rule]) => [id, reviveRule(rule as Rule)])),
    ruleStates: Object.fromEntries(Object.entries(input.ruleStates).map(([id, state]) => [id, reviveState(state as RuleState)]))
  };
}

async function readJson(path: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Process-owned business state. Only open() reads disk; all runtime queries use
 * the in-memory snapshot. Mutations update memory first, then enqueue one atomic
 * temp-file rename. The tiny write queue also prevents concurrent MCP/tick writes
 * from sharing snapshot.json.tmp.
 */
export class RuntimeStore {
  private data: RuntimeSnapshot;
  private writeTail: Promise<void> = Promise.resolve();
  private readonly snapshotPath: string;
  private readonly now: () => Date;

  private constructor(options: RuntimeStoreOptions, snapshot: RuntimeSnapshot) {
    this.data = snapshot;
    this.snapshotPath = join(options.dataDir, "snapshot.json");
    this.now = options.now ?? (() => new Date());
  }

  static async open(options: RuntimeStoreOptions): Promise<RuntimeStore> {
    const now = options.now ?? (() => new Date());
    const empty = (): RuntimeSnapshot => ({
      version: 1, updatedAt: now().toISOString(), location: null, rules: {}, ruleStates: {}
    });
    let snapshot = empty();
    let shouldPersist = false;
    let snapshotCorrupt = false;
    const snapshotPath = join(options.dataDir, "snapshot.json");
    let stored: unknown | undefined;
    try {
      stored = await readJson(snapshotPath);
      if (stored !== undefined) snapshot = reviveSnapshot(stored);
    } catch {
      // A broken primary snapshot must never silently select stale legacy data.
      await rename(snapshotPath, `${snapshotPath}.corrupt.${now().getTime()}`);
      snapshot = empty();
      stored = undefined;
      snapshotCorrupt = true;
    }
    if (stored === undefined && !snapshotCorrupt) {
      // One-way import from M2. Legacy files are deliberately left untouched;
      // snapshot.json becomes authoritative immediately after the first save.
      // A malformed legacy file is equivalent to no legacy data; unlike a
      // corrupt primary snapshot it must not prevent zero-config startup.
      const legacyRules = await readJson(join(options.dataDir, "rules.json")).catch(() => undefined) as Rule[] | null | undefined;
      const legacyStates = await readJson(join(options.dataDir, "state.json")).catch(() => undefined) as Record<string, RuleState> | null | undefined;
      if (legacyRules != null || legacyStates != null) {
        snapshot = {
          ...snapshot,
          rules: Object.fromEntries((legacyRules ?? []).map((rule) => [rule.id, reviveRule(rule)])),
          ruleStates: Object.fromEntries(Object.entries(legacyStates ?? {}).map(([id, state]) => [id, reviveState(state)]))
        };
        shouldPersist = true;
      }
    }
    const store = new RuntimeStore(options, snapshot);
    if (store.data.location === null && options.initialLocation) {
      store.data = { ...store.data, location: options.initialLocation };
      shouldPersist = true;
    }
    if (shouldPersist) await store.persist();
    return store;
  }

  get location(): RuntimeLocation | null { return this.data.location; }
  get rules(): Readonly<Record<string, Rule>> { return this.data.rules; }
  get ruleStates(): Readonly<Record<string, RuleState>> { return this.data.ruleStates; }

  snapshot(): RuntimeSnapshot { return structuredClone(this.data); }

  async setLocation(location: RuntimeLocation): Promise<void> {
    this.data = { ...this.data, location };
    await this.persist();
  }

  async upsertRule(rule: Rule): Promise<void> {
    this.data = { ...this.data, rules: { ...this.data.rules, [rule.id]: rule } };
    await this.persist();
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    if (!this.data.rules[ruleId]) return false;
    const rules = { ...this.data.rules };
    const ruleStates = { ...this.data.ruleStates };
    delete rules[ruleId];
    delete ruleStates[ruleId];
    this.data = { ...this.data, rules, ruleStates };
    await this.persist();
    return true;
  }

  async setRuleEnabled(ruleId: string, enabled: boolean): Promise<Rule> {
    const rule = this.data.rules[ruleId];
    if (!rule) throw new RangeError(`unknown rule: ${ruleId}`);
    const previous = this.data.ruleStates[ruleId];
    const reset = enabled && (previous?.phase === "done" || previous?.phase === "expired");
    const day = localDay(this.now(), this.data.location?.timeZone ?? "UTC");
    this.data = {
      ...this.data,
      rules: { ...this.data.rules, [ruleId]: { ...rule, enabled } },
      ...(reset ? { ruleStates: { ...this.data.ruleStates, [ruleId]: initialRuleState(day) } } : {})
    };
    await this.persist();
    return this.data.rules[ruleId]!;
  }

  async setRuleState(ruleId: string, state: RuleState): Promise<void> {
    this.data = { ...this.data, ruleStates: { ...this.data.ruleStates, [ruleId]: state } };
    await this.persist();
  }

  async saveRuleStates(ruleStates: Readonly<Record<string, RuleState>>): Promise<void> {
    this.data = { ...this.data, ruleStates: { ...ruleStates } };
    await this.persist();
  }

  private persist(): Promise<void> {
    this.data = { ...this.data, updatedAt: this.now().toISOString() };
    const write = this.writeTail.then(async () => {
      await mkdir(dirname(this.snapshotPath), { recursive: true });
      const temporary = `${this.snapshotPath}.tmp`;
      await writeFile(temporary, `${JSON.stringify(this.data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, this.snapshotPath);
    });
    this.writeTail = write.catch(() => undefined);
    return write;
  }
}
