import { createHash } from 'node:crypto';

/** Incremental SSE parser for line, chunk and CRLF boundaries. */
export class SseParser {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.buffer = '';
    this.event = 'message';
    this.data = [];
  }

  push(text) {
    this.buffer += text;
    const trailingCr = this.buffer.endsWith('\r');
    if (trailingCr) this.buffer = this.buffer.slice(0, -1);
    const lines = this.buffer.split(/\r\n|\n|\r/);
    this.buffer = (lines.pop() ?? '') + (trailingCr ? '\r' : '');
    for (const line of lines) this.line(line);
  }

  end() {
    if (this.buffer) this.line(this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer);
    this.buffer = '';
    this.flush();
  }

  line(line) {
    if (line === '') {
      this.flush();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') this.event = value;
    if (field === 'data') this.data.push(value);
  }

  flush() {
    if (this.data.length > 0) this.onEvent({ event: this.event, data: this.data.join('\n') });
    this.event = 'message';
    this.data = [];
  }
}

export function normalizeNotification(value) {
  if (typeof value !== 'object' || value === null) throw new TypeError('notification must be an object');
  const record = value;
  if (typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at)) ||
      typeof record.ruleId !== 'string' || typeof record.title !== 'string' || typeof record.body !== 'string' ||
      !['met', 'forecast', 'service'].includes(record.level)) {
    throw new TypeError('notification has an invalid shape');
  }
  return record;
}

export function notificationKey(notification) {
  return createHash('sha256').update(JSON.stringify([
    notification.at, notification.ruleId, notification.level, notification.title, notification.body,
  ])).digest('hex');
}
