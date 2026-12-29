import type {
  AdminForecastProjection,
  CurrentVolumeInput,
  ForecastAnomalyCounts,
  ForecastInput,
  ForecastReason,
  ForecastStatus,
  OnTapPeriod,
} from "./types.ts";

export const DAY_MS = 86_400_000;
export const ML_PER_US_FL_OZ = 29.5735295625;
/** A pour counts half as much for every week on Tap since. */
const HALF_LIFE_MS = 7 * DAY_MS;
const FIRST_ESTIMATE_MS = 7 * DAY_MS;
const FIRST_ESTIMATE_POURS = 3;
const NEW_FOR_MS = 14 * DAY_MS;
type MutableForecastAnomalyCounts = {
  -readonly [Key in keyof ForecastAnomalyCounts]: ForecastAnomalyCounts[Key];
};
/** A pour by how long the keg had been on Tap when it ended. */
interface TimedPour {
  readonly at: number;
  readonly volumeMl: number;
}

function at(value: string | Date | number): number | null {
  const time =
    value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(time) || !Number.isFinite(new Date(time).getTime())) return null;
  if (typeof value === "string" && (value.length === 0 || new Date(time).toISOString() !== value))
    return null;
  return time;
}
function tenths(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The words for an estimate. Rough on purpose, and rougher the further away the end is. */
export function estimateWords(days: number): string {
  const about = (count: number, unit: string): string =>
    `About ${count} ${unit}${count === 1 ? "" : "s"}`;
  const whole = Math.round(days);
  if (whole < 1) return "Under 1 day";
  if (whole <= 14) return about(whole, "day");
  const weeks = Math.round(days / 7);
  if (weeks <= 8) return about(weeks, "week");
  const months = Math.round(days / 30.4);
  return months <= 12 ? about(months, "month") : "Over 1 year";
}

/** The busiest 24 hours on Tap, as the range of pours in it. */
function busiestDay(pours: readonly TimedPour[]) {
  let best = { from: 0, to: 0, volumeMl: 0 };
  let from = 0;
  let volumeMl = 0;
  for (const [index, pour] of pours.entries()) {
    volumeMl += pour.volumeMl;
    while (pour.at - pours[from]!.at >= DAY_MS) volumeMl -= pours[from++]!.volumeMl;
    if (volumeMl > best.volumeMl) best = { from, to: index + 1, volumeMl };
  }
  return best;
}

/**
 * How much is poured in a day on Tap. Recent pours weigh more, and the busiest 24 hours count for
 * at most twice the second-busiest, so one party does not decide it.
 */
function dailyRateMl(pours: readonly TimedPour[], onTapMs: number): number {
  const sorted = [...pours].sort((left, right) => left.at - right.at);
  const party = busiestDay(sorted);
  const second = busiestDay([...sorted.slice(0, party.from), ...sorted.slice(party.to)]);
  const partyShare =
    second.volumeMl === 0 ? 1 : Math.min(1, (2 * second.volumeMl) / party.volumeMl);
  const weighted = sorted.reduce(
    (sum, pour, index) =>
      sum +
      pour.volumeMl *
        (index >= party.from && index < party.to ? partyShare : 1) *
        2 ** ((pour.at - onTapMs) / HALF_LIFE_MS),
    0,
  );
  const weightedDays = (HALF_LIFE_MS / Math.LN2 / DAY_MS) * (1 - 2 ** (-onTapMs / HALF_LIFE_MS));
  return weighted / weightedDays;
}

/** Time on Tap up to an instant. Days in between two Taps don't count. */
function onTapUntil(periods: readonly { from: number; to: number }[], time: number): number {
  return periods.reduce(
    (sum, period) => sum + Math.max(0, Math.min(time, period.to) - period.from),
    0,
  );
}

function parsePeriods(periods: readonly OnTapPeriod[], now: number) {
  const parsed: { from: number; to: number }[] = [];
  for (const period of periods) {
    const from = at(period.from);
    const to = period.to === null ? now : at(period.to);
    if (from === null || to === null) return null;
    // A clock that was set back can end a stay before it began: that is no time at all.
    parsed.push({ from, to: Math.max(from, Math.min(to, now)) });
  }
  return parsed;
}

function emptyAnomalies(): MutableForecastAnomalyCounts {
  return {
    invalidTimestamp: 0,
    futureTimestamp: 0,
    beforeObservationRange: 0,
    fillMismatch: 0,
    invalidVolume: 0,
  };
}
function reasonForCurrent(current: CurrentVolumeInput): ForecastReason {
  if (current.kind === "unavailable") return current.reason ?? "current_volume_unavailable";
  if (current.kind === "stale") return "stale_current_volume";
  if (current.kind === "anomaly") return current.reason;
  return "sufficient_fill_history";
}
function blank(
  input: ForecastInput,
  status: ForecastStatus,
  reason: ForecastReason,
  isNew = false,
): AdminForecastProjection {
  return {
    status,
    reason,
    daysRemaining: null,
    isNew,
    totalVolumeMl: null,
    servingsRemaining: null,
    servingSizeMl: input.servingSizeMl,
    qualifyingPours: 0,
    anomalies: emptyAnomalies(),
    currentVolume: input.currentVolume,
  };
}
function pourReason(anomalies: ForecastAnomalyCounts): ForecastReason {
  if (anomalies.futureTimestamp > 0) return "future_pour_timestamp";
  if (anomalies.invalidTimestamp > 0) return "invalid_pour_timestamp";
  if (anomalies.beforeObservationRange > 0) return "invalid_observation_range";
  return "invalid_pour_observation";
}

/** A pure, Fill-scoped forecast. `now` is injected; no clock or IO is consulted. */
export function forecastFill(input: ForecastInput): AdminForecastProjection {
  if (!Number.isFinite(input.servingSizeMl) || input.servingSizeMl <= 0)
    throw new RangeError("servingSizeMl must be positive");
  const now = at(input.now);
  if (now === null) throw new RangeError("now must be a valid instant");
  if (input.fill.endedAt !== null) return blank(input, "unavailable", "fill_ended");
  // Without a Tap there is nothing to say, and that comes before a missing reading.
  if (input.fill.onTap.length === 0) return blank(input, "unavailable", "no_assignment_history");
  const periods = parsePeriods(input.fill.onTap, now);
  if (periods === null || periods.some((period) => period.from > now))
    return blank(input, "anomaly", "invalid_observation_range");
  const start = Math.min(...periods.map((period) => period.from));
  const onTapMs = onTapUntil(periods, now);
  const anomalies = emptyAnomalies();
  const pours: TimedPour[] = [];
  for (const pour of input.pours) {
    if (!pour.attributed || pour.fillId !== input.fill.id) {
      anomalies.fillMismatch++;
      continue;
    }
    if (!Number.isFinite(pour.volumeMl) || pour.volumeMl <= 0) {
      anomalies.invalidVolume++;
      continue;
    }
    if (pour.completedAt === null) {
      anomalies.invalidTimestamp++;
      continue;
    }
    const completed = at(pour.completedAt);
    if (completed === null) {
      anomalies.invalidTimestamp++;
      continue;
    }
    if (completed > now) {
      anomalies.futureTimestamp++;
      continue;
    }
    if (completed < start) {
      anomalies.beforeObservationRange++;
      continue;
    }
    pours.push({ at: onTapUntil(periods, completed), volumeMl: pour.volumeMl });
  }
  const sufficient = onTapMs >= FIRST_ESTIMATE_MS && pours.length >= FIRST_ESTIMATE_POURS;
  // A keg with a silent scale is as new as any other.
  const isNew =
    !sufficient && onTapMs < NEW_FOR_MS && input.fill.onTap.some((period) => period.to === null);
  if (input.currentVolume.kind === "unavailable")
    return blank(input, "unavailable", reasonForCurrent(input.currentVolume), isNew);
  if (input.currentVolume.kind === "anomaly")
    return blank(input, "anomaly", reasonForCurrent(input.currentVolume), isNew);
  if (!Number.isFinite(input.currentVolume.volumeMl))
    return blank(input, "anomaly", "invalid_current_volume", isNew);
  if (
    input.currentVolume.capacityMl !== null &&
    (!Number.isFinite(input.currentVolume.capacityMl) ||
      input.currentVolume.capacityMl <= 0 ||
      input.currentVolume.volumeMl > input.currentVolume.capacityMl)
  )
    return blank(input, "anomaly", "capacity_inconsistency", isNew);
  const measuredAt = at(input.currentVolume.provenance.measuredAt);
  const volumeAsOf = at(input.currentVolume.provenance.asOf);
  if (
    measuredAt === null ||
    volumeAsOf === null ||
    measuredAt > now ||
    volumeAsOf > now ||
    measuredAt > volumeAsOf
  )
    return blank(input, "anomaly", "invalid_current_volume", isNew);
  const hasPourAnomaly = Object.values(anomalies).some((count) => count > 0);
  const { volumeMl } = input.currentVolume;
  const known = {
    isNew,
    totalVolumeMl: pours.reduce((sum, pour) => sum + pour.volumeMl, 0),
    servingSizeMl: input.servingSizeMl,
    qualifyingPours: pours.length,
    anomalies,
    currentVolume: input.currentVolume,
  };
  if (volumeMl <= 0)
    return {
      ...known,
      status: "depleted",
      reason: "current_volume_depleted",
      isNew: false,
      daysRemaining: 0,
      servingsRemaining: 0,
    };
  const status: ForecastStatus = hasPourAnomaly
    ? "anomaly"
    : input.currentVolume.kind === "stale"
      ? "stale"
      : "available";
  const reason: ForecastReason = hasPourAnomaly
    ? pourReason(anomalies)
    : input.currentVolume.kind === "stale"
      ? "stale_current_volume"
      : sufficient
        ? "sufficient_fill_history"
        : "insufficient_fill_history";
  return {
    ...known,
    status,
    reason,
    daysRemaining: sufficient ? tenths(volumeMl / dailyRateMl(pours, onTapMs)) : null,
    servingsRemaining: Math.floor(volumeMl / input.servingSizeMl),
  };
}
