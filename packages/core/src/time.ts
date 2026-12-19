/** Construct a deterministic timestamp without ever reading the system clock. */
export function dateFromEpoch(epochMilliseconds: number): Date {
  return Reflect.construct(Date, [epochMilliseconds]) as Date;
}

export function parseDate(value: string | number | Date, label = "date"): Date {
  const date = value instanceof Date
    ? dateFromEpoch(value.getTime())
    : Reflect.construct(Date, [value]) as Date;
  if (!Number.isFinite(date.getTime())) throw new TypeError(`${label} is invalid`);
  return date;
}

export function addMinutes(date: Date, minutes: number): Date {
  return dateFromEpoch(date.getTime() + minutes * 60_000);
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  formatterCache.set(timeZone, created);
  return created;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const result: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(date)) {
    if (part.type !== "literal") result[part.type] = Number(part.value);
  }
  const { year, month, day, hour, minute, second } = result;
  if (year === undefined || month === undefined || day === undefined || hour === undefined ||
      minute === undefined || second === undefined) {
    throw new TypeError(`Unable to resolve time zone ${timeZone}`);
  }
  return { year, month, day, hour, minute, second };
}

export function localDay(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function parseClockMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new TypeError(`Invalid HH:mm value: ${value}`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new RangeError(`Invalid HH:mm value: ${value}`);
  return hour * 60 + minute;
}

export function isWithinActiveHours(now: Date, hours: { start: string; end: string } | undefined, timeZone: string): boolean {
  if (!hours) return true;
  const start = parseClockMinutes(hours.start);
  const end = parseClockMinutes(hours.end);
  if (start === end) return true;
  const p = zonedParts(now, timeZone);
  const minute = p.hour * 60 + p.minute;
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

function timeZoneOffset(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(date.getTime() / 1000) * 1000;
}

/** Two passes handle DST offsets without depending on the host's local zone. */
export function zonedTimeToUtc(
  year: number, month: number, day: number, hour: number, minute: number, timeZone: string
): Date {
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  const first = desired - timeZoneOffset(dateFromEpoch(desired), timeZone);
  const second = desired - timeZoneOffset(dateFromEpoch(first), timeZone);
  return dateFromEpoch(second);
}

export function nextActiveStart(
  now: Date,
  hours: { start: string; end: string },
  timeZone: string,
  warmupMilliseconds = 0
): Date {
  const current = zonedParts(now, timeZone);
  const [hourText, minuteText] = hours.start.split(":");
  const startHour = Number(hourText);
  const startMinute = Number(minuteText);
  parseClockMinutes(hours.start);
  for (let offset = 0; offset <= 2; offset += 1) {
    const calendarDay = dateFromEpoch(Date.UTC(current.year, current.month - 1, current.day + offset));
    const start = zonedTimeToUtc(
      calendarDay.getUTCFullYear(), calendarDay.getUTCMonth() + 1, calendarDay.getUTCDate(),
      startHour, startMinute, timeZone
    );
    const wake = dateFromEpoch(start.getTime() - warmupMilliseconds);
    if (wake.getTime() > now.getTime()) return wake;
  }
  throw new RangeError("Unable to find the next active-hours start");
}

export function formatLocal(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${localDay(date, timeZone)} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

