import type { NotificationMessage, Notifier } from "@weatherping/core";

/** Zero-config delivery sink: visible on the console and inspectable in memory. */
export class ConsoleMemoryNotifier implements Notifier {
  readonly id = "console-memory";
  readonly optional = false;
  private readonly ring: NotificationMessage[] = [];

  constructor(private readonly logger: (message: string) => void = console.log) {}

  async send(message: NotificationMessage): Promise<void> {
    this.logger(JSON.stringify({ event: "notification", ...message }));
    this.ring.push(structuredClone(message));
    if (this.ring.length > 50) this.ring.splice(0, this.ring.length - 50);
  }

  recent(): readonly NotificationMessage[] { return this.ring.slice().reverse(); }
}
