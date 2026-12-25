/**
 * A keg that leaks slowly loses less in a day than people pour, so only a night shows it. The
 * average level of an hour early in the night is compared with that of an hour late in it, which
 * leaves out a scale's noise.
 */
import { calendarDay, zonedInstant } from "../../shared/time-zone.ts";

const HOUR_MS = 3_600_000;
/** Nobody pours between these, in minutes after midnight in the household's time zone. */
const NIGHT_FROM = 2 * 60;
const NIGHT_UNTIL = 6 * 60;
const NIGHT_MS = 4 * HOUR_MS;
/** When a night is looked at: the scale has had the time to send its last readings. */
const LOOK_AT = 6 * 60 + 30;
/** A clock change can shorten a night; with less than this in between, noise would count. */
const MIN_ELAPSED_MS = 2 * HOUR_MS;
/** The loss in one night that is a leak: 4 US fluid ounces, about 120 mL. */
export const SLOW_LEAK_ML = 120;
/**
 * The smallest glass that says somebody was at the Tap. A scale that sends a reading every ten
 * minutes shows a leak in steps, and the detector takes those for pours of about 40 mL.
 */
export const NIGHT_GLASS_ML = 90;
/** How far back a night may be to still count. */
const NIGHTS = 10;
/** Two bad nights further apart than this don't belong together. */
const MAX_DAYS_APART = 3;

export interface NightWindow {
  /** The calendar day it ends on, from `calendarDay`. */
  readonly day: number;
  readonly startMs: number;
  readonly endMs: number;
  /** The starts of the two whole hours to compare. The history is kept in UTC hours. */
  readonly earlyMs: number;
  readonly lateMs: number;
}

export interface NightLoss {
  readonly day: number;
  readonly lossMl: number;
}

/** The day of the newest night that is over. */
export function lastNight(nowMs: number, timeZone: string): number {
  const today = calendarDay(new Date(nowMs), timeZone);
  return nowMs >= zonedInstant(today, LOOK_AT, timeZone).getTime() ? today : today - 1;
}

/** The nights that can still count, newest first. */
export function nightWindows(lastDay: number, timeZone: string): readonly NightWindow[] {
  return Array.from({ length: NIGHTS }, (_, index) => {
    const day = lastDay - index;
    const startMs = zonedInstant(day, NIGHT_FROM, timeZone).getTime();
    const endMs = zonedInstant(day, NIGHT_UNTIL, timeZone).getTime();
    return {
      day,
      startMs,
      endMs,
      earlyMs: Math.ceil(startMs / HOUR_MS) * HOUR_MS,
      lateMs: Math.floor(endMs / HOUR_MS) * HOUR_MS - HOUR_MS,
    };
  }).filter(({ earlyMs, lateMs }) => lateMs - earlyMs >= MIN_ELAPSED_MS);
}

/** What was lost in the four hours of a night, from the average levels of its two hours. */
export function nightLoss(
  { day, earlyMs, lateMs }: NightWindow,
  earlyMl: number,
  lateMl: number,
): NightLoss {
  return { day, lossMl: ((earlyMl - lateMl) * NIGHT_MS) / (lateMs - earlyMs) };
}

/**
 * Whether it leaks: the last two nights that count were both bad. After that only a good night
 * ends the warning, so nights that don't count change nothing. `nights` are newest first.
 */
export function isLeakingSlowly(nights: readonly NightLoss[], wasLeaking: boolean): boolean {
  const [last, before] = nights;
  if (last === undefined) return wasLeaking;
  if (last.lossMl < SLOW_LEAK_ML) return false;
  return (
    wasLeaking ||
    (before !== undefined &&
      before.lossMl >= SLOW_LEAK_ML &&
      last.day - before.day <= MAX_DAYS_APART)
  );
}
