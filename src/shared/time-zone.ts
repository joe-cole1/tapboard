/**
 * The household's display time zone. Intl's list has no "UTC" entry (and uses ICU's
 * canonical names, such as Asia/Calcutta), so UTC is allowed by name and listed first.
 */
export const TIME_ZONES: readonly string[] = ["UTC", ...Intl.supportedValuesOf("timeZone")];

const SUPPORTED = new Set(TIME_ZONES);

export function isTimeZone(value: unknown): value is string {
  return typeof value === "string" && SUPPORTED.has(value);
}

export interface ZonedParts {
  readonly year: number;
  /** 1 to 12. */
  readonly month: number;
  readonly day: number;
  /** 1 to 12. */
  readonly hour12: number;
  readonly minute: number;
  readonly dayPeriod: "AM" | "PM";
  /** Intl's short name, such as "UTC", "EST" or "GMT+1". */
  readonly zoneName: string;
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = FORMATTERS.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
      timeZoneName: "short",
    });
    FORMATTERS.set(timeZone, format);
  }
  return format;
}

/** The wall-clock parts of an instant in a zone; the zone must pass `isTimeZone`. */
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  const hour23 = Number(parts.hour) % 24;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour12: hour23 % 12 || 12,
    minute: Number(parts.minute),
    dayPeriod: hour23 < 12 ? "AM" : "PM",
    zoneName: parts.timeZoneName ?? timeZone,
  };
}

/** Noon on a day (YYYY-MM-DD) in the zone, or null when there is no such day. */
export function noonOn(day: string, timeZone: string): Date | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (parts === null) return null;
  const noon = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 12);
  if (new Date(noon).toISOString().slice(0, 10) !== day) return null;
  const at = zonedParts(new Date(noon), timeZone);
  const shown = Date.UTC(
    at.year,
    at.month - 1,
    at.day,
    (at.hour12 % 12) + (at.dayPeriod === "PM" ? 12 : 0),
    at.minute,
  );
  return new Date(2 * noon - shown);
}

const DAY_MS = 86_400_000;

/** A whole-day number for the instant's calendar date in the zone, for day differences. */
export function calendarDay(instant: Date, timeZone: string): number {
  const { year, month, day } = zonedParts(instant, timeZone);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

/** Minutes after midnight on the wall clock in the zone. */
export function minuteOfDay(instant: Date, timeZone: string): number {
  const { hour12, minute, dayPeriod } = zonedParts(instant, timeZone);
  return ((hour12 % 12) + (dayPeriod === "PM" ? 12 : 0)) * 60 + minute;
}

/** Minutes after midnight as a clock shows them, such as "8:00 AM". */
export function clockTime(minute: number): string {
  const hour = Math.floor(minute / 60);
  return `${hour % 12 || 12}:${String(minute % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/**
 * When the wall clock in the zone shows `minute` on a day from `calendarDay`. A time that comes
 * twice, when the clock goes back, is the first one; a time the clock skips is moved past the gap.
 */
export function zonedInstant(day: number, minute: number, timeZone: string): Date {
  const wall = day * DAY_MS + minute * 60_000;
  const offset = (at: number): number => {
    const shown = new Date(at);
    return calendarDay(shown, timeZone) * DAY_MS + minuteOfDay(shown, timeZone) * 60_000 - at;
  };
  // Zones change at most once in this time, so one of the two offsets is the right one.
  const [before, after] = [wall - offset(wall - DAY_MS), wall - offset(wall + DAY_MS)];
  return new Date(
    after + offset(after) === wall && before + offset(before) !== wall ? after : before,
  );
}

/** The instant's calendar date in the zone, as YYYY-MM-DD. */
export function calendarDate(instant: Date, timeZone: string): string {
  const { year, month, day } = zonedParts(instant, timeZone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
