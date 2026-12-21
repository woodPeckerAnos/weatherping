import type { NotificationMessage, Notifier } from "@weatherping/core";

export class WebhookNotifier implements Notifier {
  readonly id: string;
  readonly optional = true;
  constructor(
    id: string,
    private readonly url: string,
    private readonly options: { readonly token?: string; readonly timeoutMs?: number; readonly fetcher?: typeof fetch } = {}
  ) {
    this.id = id;
  }

  async send(message: NotificationMessage): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await (this.options.fetcher ?? fetch)(this.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {})
          },
          body: JSON.stringify(message),
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 5000)
        });
        if (!response.ok) throw new Error(`webhook returned HTTP ${response.status}`);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("webhook delivery failed");
  }
}
