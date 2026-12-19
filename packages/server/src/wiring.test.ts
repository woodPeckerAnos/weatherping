import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConsoleMemoryNotifier } from "@weatherping/adapters";
import { wireWeatherPing } from "@weatherping/app/wiring";
import { loadConfig } from "./config.js";

test("zero-config wiring installs console/memory delivery and stays network-silent while empty", async (context) => {
  const dataDir = await mkdtemp(join(tmpdir(), "weatherping-wiring-"));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = await loadConfig(undefined, {}, { dataDir });
  let calls = 0;
  const wired = await wireWeatherPing({
    config: config.service,
    env: {},
    fetcher: async () => { calls += 1; throw new Error("unexpected network call"); }
  });
  context.after(() => wired.service.dispose());
  assert.equal(wired.sources[0]?.config.id, "open-meteo");
  assert.equal(wired.sources[0]?.config.role, "both");
  assert.ok(wired.notifiers[0] instanceof ConsoleMemoryNotifier);
  assert.equal((await wired.service.tick()).skipped, true);
  assert.equal(calls, 0);
});
