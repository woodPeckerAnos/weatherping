import type { WeatherPingService } from "./service.js";

/** Self-scheduling avoids overlapping fixed-interval callbacks after slow I/O. */
export class WeatherPingScheduler {
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;
  private running = false;

  constructor(private readonly service: WeatherPingService) {}

  start(): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.schedule(0);
  }

  /** Hardware transitions request a debounced immediate tick through the same mutex. */
  wake(delayMilliseconds = 25): void {
    if (this.disposed || !this.running) return;
    this.schedule(delayMilliseconds);
  }

  private schedule(delay: number): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed) return;
      void this.service.tick().catch(() => undefined).finally(() => {
        if (!this.disposed) this.schedule(this.service.nextDelayMilliseconds());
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

