import type { CanonicalReading, ReadingQuantity } from "../../shared/telemetry/reading.ts";
import { roundCanonicalNumber } from "./normalization.ts";
import type { NormalizedTelemetryReading } from "./types.ts";

const QUANTITIES = {
  total_weight: ["mass", "g"],
  remaining_volume: ["remaining_volume", "ml"],
  fill_percentage: ["fill_ratio", "ratio"],
  dispensed_volume: ["dispensed_volume", "ml"],
  flow_rate: ["flow_rate", "ml_s"],
  temperature: ["temperature", "c"],
  pressure: ["pressure", "kpa"],
} as const satisfies Record<string, readonly [ReadingQuantity, CanonicalReading["unit"]]>;

type Metric = keyof typeof QUANTITIES;
type ReadingContext = Omit<CanonicalReading, "quantity" | "unit" | "value">;

/** The connector contract describes the quantities that detector diagnostics understand. */
export function hasCanonicalQuantity(metric: string): metric is Metric {
  return Object.hasOwn(QUANTITIES, metric);
}

/** Translate the stored telemetry units at the boundary. Percent stays percent on the v1 wire. */
export function canonicalReading(
  metric: string,
  value: number,
  context: ReadingContext,
): CanonicalReading {
  const [quantity, unit] = QUANTITIES[metric as Metric];
  return {
    ...context,
    quantity,
    unit,
    value: quantity === "fill_ratio" ? value / 100 : value,
  };
}

/** Adapt the internal contract back to the existing receipt and storage projection. */
export function storedReading(reading: CanonicalReading): NormalizedTelemetryReading {
  const metric = Object.keys(QUANTITIES).find(
    (key) => QUANTITIES[key as Metric][0] === reading.quantity,
  )!;
  return {
    metric,
    value:
      reading.quantity === "fill_ratio" ? roundCanonicalNumber(reading.value * 100) : reading.value,
  };
}
