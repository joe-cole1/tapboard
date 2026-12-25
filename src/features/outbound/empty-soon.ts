import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { ForecastService } from "../forecasting/service.ts";
import type { HealthService } from "../health/service.ts";
import type { TapService } from "../taps/service.ts";
import { hasFillNotice } from "./repository.ts";
import type { OutboundService } from "./service.ts";

export interface EmptySoonDependencies {
  readonly taps: Pick<TapService, "listTaps">;
  readonly health: Pick<HealthService, "getEffectiveConfig" | "staleReadingAgeMs">;
  readonly forecasts: Pick<ForecastService, "getForecast">;
  readonly outbound: Pick<OutboundService, "kegEmptySoon">;
}

/**
 * Says once for each keg that it will probably be empty soon. The estimate changes with time and
 * not only with pours, so this runs in the regular health check, in its transaction.
 */
export function checkEmptySoon(
  database: DatabaseExecutor,
  { taps, health, forecasts, outbound }: EmptySoonDependencies,
  nowMs: number,
): void {
  for (const { id: tapId, activeAssignment, levelPausedAt } of taps.listTaps()) {
    // While a scale is being checked, its weight says nothing about the keg.
    if (activeAssignment === null || levelPausedAt !== null) continue;
    const { fillId } = activeAssignment;
    const { enabled, emptySoonDays } = health.getEffectiveConfig(tapId).effective.low_keg;
    if (!enabled || emptySoonDays === 0 || hasFillNotice(database, fillId, "empty_soon")) continue;
    const { status, daysRemaining, currentVolume } = forecasts.getForecast(fillId);
    // A scale that shows nothing at all is no estimate: a new keg may just not be on it yet.
    if (status === "depleted" || daysRemaining === null || daysRemaining > emptySoonDays) continue;
    if (
      currentVolume.kind !== "available" ||
      health.staleReadingAgeMs(tapId, currentVolume.provenance.measuredAt, nowMs) !== null
    )
      continue;
    outbound.kegEmptySoon(database, {
      tapId,
      fillId,
      daysRemaining,
      thresholdDays: emptySoonDays,
      occurredAt: new Date(nowMs).toISOString(),
    });
  }
}
