import { calendarDay, minuteOfDay, zonedInstant } from "../../shared/time-zone.ts";
import type { HealthTransitionedData } from "../events/types.ts";

/** When a destination wants to be left alone, every day, in the household's time zone. */
export interface QuietHours {
  /** Minutes after midnight. `until` may be earlier than `from`: then the night is in between. */
  readonly from: number;
  readonly until: number;
  /** Send real problems all the same. */
  readonly urgent: boolean;
}

export const SUGGESTED_QUIET_HOURS: QuietHours = { from: 22 * 60, until: 8 * 60, urgent: true };

/**
 * What can cost beer when nobody hears about it before the morning. A slow leak was found over
 * two nights, so it can wait for one more breakfast.
 */
export const URGENT_CHECKS = [
  "suspected_leak",
  "scale_availability",
  "serving_temperature",
  "serving_pressure",
  "equipment_weight",
  "equipment_percentage",
  "equipment_temperature",
  "equipment_pressure",
  "equipment_availability",
] as const satisfies readonly HealthTransitionedData["check_id"][];

/** When the quiet hours that `now` is in end, or null when it isn't in any. */
export function quietUntil(quiet: QuietHours | null, now: Date, timeZone: string): Date | null {
  if (quiet === null) return null;
  const minute = minuteOfDay(now, timeZone);
  const overnight = quiet.from > quiet.until;
  const isQuiet = overnight
    ? minute >= quiet.from || minute < quiet.until
    : minute >= quiet.from && minute < quiet.until;
  if (!isQuiet) return null;
  const day = calendarDay(now, timeZone) + (overnight && minute >= quiet.from ? 1 : 0);
  const end = zonedInstant(day, quiet.until, timeZone);
  // A clock change can put the end in the past.
  return end > now ? end : null;
}
