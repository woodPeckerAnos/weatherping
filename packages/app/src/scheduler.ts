import type { WeatherPingService } from "./service.js";

/** Self-scheduling avoids overlapping fixed-interval callbacks after slow I/O. */
export class WeatherPingScheduler {
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;
  private running = false;
  private executing = false;
  private wakeRequested = false;

  constructor(private readonly service: WeatherPingService) {}

  start(): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.schedule(0);
  }

  /** Hardware transitions request a debounced immediate tick through the same mutex. */
  wake(delayMilliseconds = 25): void {
    if (this.disposed || !this.running) return;
    // A long-poll timer is installed after every tick. Remember wakeups that
    // arrive mid-tick so that this rescheduling cannot erase the immediate run.
    if (this.executing) {
      this.wakeRequested = true;
      return;
    }
    this.schedule(delayMilliseconds);
  }

  private schedule(delay: number): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed || this.executing) return;
      this.executing = true;
      void this.service.tick().catch(() => undefined).finally(() => {
        this.executing = false;
        if (this.disposed) return;
        if (this.wakeRequested) {
          this.wakeRequested = false;
          this.schedule(0);
        } else {
          this.schedule(this.service.nextDelayMilliseconds());
        }
      });
    }, Math.max(0, delay));
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.service.dispose();
  }
}
