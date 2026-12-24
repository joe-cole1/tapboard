import type { EquipmentCheckId } from "../health/types.ts";

export const EQUIPMENT_KINDS = ["co2_tank", "fridge", "other"] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];

/** What Equipment can be measured for, each with the check that watches its limits. */
export const EQUIPMENT_CHECKS = {
  total_weight: "equipment_weight",
  fill_percentage: "equipment_percentage",
  temperature: "equipment_temperature",
  pressure: "equipment_pressure",
} as const satisfies Readonly<Record<string, EquipmentCheckId>>;
export type EquipmentMetric = keyof typeof EQUIPMENT_CHECKS;
export const EQUIPMENT_METRICS = Object.keys(EQUIPMENT_CHECKS) as readonly EquipmentMetric[];

/** A sensor's place that isn't a Tap: a CO₂ tank on a scale, a keezer's thermometer. */
export interface Equipment {
  readonly id: string;
  readonly name: string;
  readonly kind: EquipmentKind;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Warn below `low` or above `high`, in the metric's stored unit, once it lasted this long. */
export interface EquipmentLimits {
  readonly low: number | null;
  readonly high: number | null;
  readonly durationMs: number;
}

/** The latest value only; Equipment keeps no measurements. */
export interface EquipmentReading {
  readonly metric: EquipmentMetric;
  readonly value: number;
  readonly sourceId: string;
  readonly measuredAtMs: number;
  readonly receivedAt: string;
  /** Since when it has been outside its limits. */
  readonly outsideSinceMs: number | null;
}

export interface EquipmentDetail extends Equipment {
  readonly limits: ReadonlyMap<EquipmentMetric, EquipmentLimits>;
  readonly readings: readonly EquipmentReading[];
  /** Which connection gives each reading. */
  readonly inputs: ReadonlyMap<EquipmentMetric, EquipmentInput>;
  /** What is wrong with it now. */
  readonly problems: readonly EquipmentCheckId[];
}

export interface EquipmentInput {
  readonly connectionId: string;
  readonly connectionName: string;
}
