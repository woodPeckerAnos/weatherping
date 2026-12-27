import { sendDesktopNotification } from './desktop.js';
import { normalizeNotification, notificationKey, SseParser } from './events.js';
import { notificationsUrl, resolveAuthHeaders } from './config.js';

const textOf = (error) => error instanceof Error ? error.message : String(error);

function abortDelay(milliseconds, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Push relay owned by the DSH Host plugin; no weather API calls happen here. */
export class NotificationBridge {
  constructor(config = {}, dependencies = {}) {
    this.endpoint = config.endpoint ?? notificationsUrl();
    this.headers = resolveAuthHeaders(config, dependencies.env ?? process.env);
    this.desktop = config.desktop !== false;
    this.reconnectDelayMs = Math.max(250, Math.min(60_000, Number(config.reconnectDelayMs) || 2000));
    this.retryDelayMs = Math.max(250, Math.min(60_000, Number(config.retryDelayMs) || 5000));
    this.fetch = dependencies.fetch ?? globalThis.fetch;
    this.sendDesktop = dependencies.sendDesktop ?? sendDesktopNotification;
    this.sendSession = dependencies.sendSession;
    this.logger = dependencies.logger ?? console;
    this.platform = dependencies.platform ?? process.platform;
    this.now = dependencies.now ?? Date.now;
    this.mutedUntil = 0;
    this.controller = new AbortController();
    this.seen = new Set();
    this.pending = new Set();
    this.order = [];
    this.initialized = false;
    this.delivery = Promise.resolve();
    this.lastError = undefined;
  }

  start() {
    this.loop ??= this.run();
    return this;
  }

  muteFor(minutes = 60) {
    const duration = Math.max(0, Math.min(24 * 60, Number(minutes) || 0));
    this.mutedUntil = this.now() + duration * 60_000;
    return { mutedUntil: this.mutedUntil };
  }

  unmute() {
    this.mutedUntil = 0;
    return { mutedUntil: 0 };
  }

  accept(value, deliver = true) {
    const notification = normalizeNotification(value);
    const key = notificationKey(notification);
    if (this.seen.has(key) || this.pending.has(key)) return false;
    if (!deliver) {
      this.remember(key);
      return true;
    }
    this.pending.add(key);
    this.delivery = this.delivery.then(() => this.finishDelivery(notification, key)).catch((error) => {
      this.pending.delete(key);
      this.logger.warn(`WeatherPing notification delivery: ${textOf(error)}`);
    });
    return true;
  }

  remember(key) {
    this.seen.add(key);
    this.order.push(key);
    if (this.order.length > 200) this.seen.delete(this.order.shift());
  }

  async finishDelivery(notification, key) {
    try {
      const delivered = await this.deliverWithRetry(notification);
      if (delivered) this.remember(key);
      else if (!this.controller.signal.aborted) {
        this.logger.warn(`WeatherPing notification ${notification.ruleId} remains eligible for reconnect recovery`);
      }
    } finally {
      this.pending.delete(key);
    }
  }

  acceptEvent(event) {
    const payload = JSON.parse(event.data);
    if (event.event === 'ready') {
      const recent = Array.isArray(payload.recentNotifications) ? payload.recentNotifications : [];
      for (const notification of recent.slice().reverse()) this.accept(notification, this.initialized);
      this.initialized = true;
      return;
    }
    if (event.event === 'notification') this.accept(payload, true);
  }

  async deliver(notification) {
    const channels = [];
    if (this.desktop) {
      if (this.mutedUntil <= this.now() && ['darwin', 'win32'].includes(this.platform)) {
        channels.push({ name: 'desktop', promise: this.sendDesktop(notification, { platform: this.platform }) });
      }
    }
    if (this.sendSession) channels.push({ name: 'session', promise: this.sendSession(notification) });
    if (channels.length === 0) return { ok: true, failures: [] };
    const results = await Promise.allSettled(channels.map((channel) => channel.promise));
    const failures = [];
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') failures.push(`${channels[index].name}: ${textOf(result.reason)}`);
    }
    return { ok: results.some((result) => result.status === 'fulfilled'), failures };
  }

  async deliverWithRetry(notification) {
    for (let attempt = 1; attempt <= 3 && !this.controller.signal.aborted; attempt += 1) {
      const result = await this.deliver(notification);
      if (result.ok) {
        if (result.failures.length > 0) this.logger.warn(`WeatherPing partial notification delivery: ${result.failures.join('; ')}`);
        return true;
      }
      this.logger.warn(`WeatherPing notification attempt ${attempt}/3 failed: ${result.failures.join('; ')}`);
      if (attempt < 3) await abortDelay(this.retryDelayMs * attempt, this.controller.signal);
    }
    return false;
  }

  async connect() {
    const connection = new AbortController();
    const abort = () => connection.abort();
    this.controller.signal.addEventListener('abort', abort, { once: true });
    const connectTimeout = setTimeout(() => connection.abort(), 5000);
    try {
      const response = await this.fetch(this.endpoint, {
        headers: { accept: 'text/event-stream', ...this.headers },
        signal: connection.signal,
      });
      clearTimeout(connectTimeout);
      if (!response.ok || !response.body) throw new Error(`event stream returned HTTP ${response.status}`);
      if (this.lastError !== undefined) this.logger.info('WeatherPing notification stream restored');
      this.lastError = undefined;
      const parser = new SseParser((event) => this.acceptEvent(event));
      const decoder = new TextDecoder();
      for await (const chunk of response.body) {
        parser.push(decoder.decode(chunk, { stream: true }));
      }
      parser.end();
    } finally {
      clearTimeout(connectTimeout);
      this.controller.signal.removeEventListener('abort', abort);
    }
  }

  async run() {
    if (this.desktop && !['darwin', 'win32'].includes(this.platform)) {
      this.logger.warn(`WeatherPing desktop notifications are unsupported on ${this.platform}`);
    }
    while (!this.controller.signal.aborted) {
      try {
        await this.connect();
      } catch (error) {
        if (this.controller.signal.aborted) break;
        const message = textOf(error);
        if (message !== this.lastError) this.logger.warn(`WeatherPing notification stream: ${message}`);
        this.lastError = message;
      }
      await abortDelay(this.reconnectDelayMs, this.controller.signal);
    }
  }

  async stop() {
    this.controller.abort();
    await this.loop;
    await this.delivery;
  }
}
