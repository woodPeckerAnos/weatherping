import assert from "node:assert/strict";
import test from "node:test";
import { WeatherPingScheduler } from "./scheduler.js";
import type { WeatherPingService } from "./service.js";

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("a control-plane wake during a running tick survives the next long schedule", async () => {
  let ticks = 0;
  let releaseFirst: (() => void) | undefined;
  const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const fake = {
    tick: async () => {
      ticks += 1;
      if (ticks === 1) await firstBlocked;
    },
    nextDelayMilliseconds: () => 60_000,
    dispose: async () => undefined
  } as unknown as WeatherPingService;
  const scheduler = new WeatherPingScheduler(fake);
  scheduler.start();
  while (ticks !== 1) await sleep(1);
  scheduler.wake(0);
  releaseFirst!();
  while ((ticks as number) !== 2) await sleep(1);
  await scheduler.stop();
  assert.equal(ticks, 2);
});
