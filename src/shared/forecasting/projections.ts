import type { AdminForecastProjection, PublicForecastProjection } from "./types.ts";

/** Deliberately whitelists the public forecast contract and excludes telemetry provenance. */
export function toPublicForecastProjection(
  forecast: AdminForecastProjection,
): PublicForecastProjection {
  return {
    status: forecast.status,
    reason: forecast.reason,
    daysRemaining: forecast.daysRemaining,
    isNew: forecast.isNew,
    servingsRemaining: forecast.servingsRemaining,
    servingSizeMl: forecast.servingSizeMl,
  };
}
