import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseDate } from "@weatherping/core";
import type { Rule, RuleState, RuleStore, StateStore } from "@weatherping/core";

export class JsonFileStore<T> {
  constructor(private readonly filePath: string, private readonly now: () => Date = () => new Date()) {}

  async load(): Promise<T | null> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      await rename(this.filePath, `${this.filePath}.corrupt.${this.now().getTime()}`);
      return null;
    }
  }

  async save(value: T): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp.${process.pid}`;
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, this.filePath);
  }
}

function reviveRule(rule: Rule): Rule {
  return {
    ...rule,
    broadcast: {
      ...rule.broadcast,
      ...(rule.broadcast.expiresAt ? { expiresAt: parseDate(rule.broadcast.expiresAt) } : {})
    }
  };
}

const STATE_DATES = ["pendingStart", "lastMetAt", "lastNotifiedAt", "lastNotifiedStart", "lastServiceAlertAt"] as const;

function reviveState(state: RuleState): RuleState {
  const revived = { ...state } as { -readonly [K in keyof RuleState]: RuleState[K] };
  for (const key of STATE_DATES) {
    const value = revived[key];
    if (value !== null) revived[key] = parseDate(value) as never;
  }
  return revived;
}

export class FileRuleStore implements RuleStore {
  private readonly file: JsonFileStore<Rule[]>;
  constructor(path: string, now?: () => Date) { this.file = new JsonFileStore(path, now); }
  async load(): Promise<readonly Rule[] | null> {
    const rules = await this.file.load();
    return rules?.map(reviveRule) ?? null;
  }
  async save(rules: readonly Rule[]): Promise<void> { await this.file.save([...rules]); }
}

export class FileStateStore implements StateStore {
  private readonly file: JsonFileStore<Record<string, RuleState>>;
  constructor(path: string, now?: () => Date) { this.file = new JsonFileStore(path, now); }
  async load(): Promise<Readonly<Record<string, RuleState>>> {
    const states = await this.file.load() ?? {};
    return Object.fromEntries(Object.entries(states).map(([id, state]) => [id, reviveState(state)]));
  }
  async save(states: Readonly<Record<string, RuleState>>): Promise<void> {
    await this.file.save(Object.fromEntries(Object.entries(states)));
  }
}

