import { EQUIPMENT_METRICS, type EquipmentMetric } from "../equipment/types.ts";

/**
 * On every sensor that shows live state in Home Assistant. It keeps Tapboard from reading its own
 * values back as a sensor's.
 */
export const LIVE_STATE_MARKER = "tapboard_state";

/** One value of a `tapboard.state` message, as a sensor in Home Assistant. */
export interface StateSensor {
  readonly key: string;
  readonly label: string;
  /** Where the value is: a part that is null for something that was removed, or the message itself. */
  readonly within: "level" | "beverage" | "readings" | null;
  readonly field: string;
  /** Absent for text. */
  readonly number?: {
    readonly unit: string;
    readonly deviceClass?: string;
    readonly divideBy: number;
  };
}

const PERCENT = { unit: "%", divideBy: 1 };
const CELSIUS = { unit: "°C", deviceClass: "temperature", divideBy: 1 };

export const TAP_SENSORS: readonly StateSensor[] = [
  { key: "level", label: "level", within: "level", field: "percent", number: PERCENT },
  {
    key: "volume",
    label: "volume left",
    within: "level",
    field: "volume_ml",
    number: { unit: "L", deviceClass: "volume_storage", divideBy: 1_000 },
  },
  {
    key: "temperature",
    label: "temperature",
    within: null,
    field: "temperature_c",
    number: CELSIUS,
  },
  { key: "beverage", label: "beverage", within: "beverage", field: "name" },
];

export const EQUIPMENT_SENSORS: Readonly<Record<EquipmentMetric, StateSensor>> = {
  total_weight: {
    key: "weight",
    label: "weight",
    within: "readings",
    field: "weight_g",
    number: { unit: "kg", deviceClass: "weight", divideBy: 1_000 },
  },
  fill_percentage: {
    key: "level",
    label: "level",
    within: "readings",
    field: "percent",
    number: PERCENT,
  },
  temperature: {
    key: "temperature",
    label: "temperature",
    within: "readings",
    field: "temperature_c",
    number: CELSIUS,
  },
  pressure: {
    key: "pressure",
    label: "pressure",
    within: "readings",
    field: "pressure_kpa",
    number: { unit: "kPa", deviceClass: "pressure", divideBy: 1 },
  },
};

/** The readings a piece of Equipment has, or has a sensor for. */
export const shownMetrics = ({
  inputs,
  readings,
}: {
  readonly inputs: ReadonlyMap<EquipmentMetric, unknown>;
  readonly readings: readonly { readonly metric: EquipmentMetric }[];
}): readonly EquipmentMetric[] =>
  EQUIPMENT_METRICS.filter(
    (metric) => inputs.has(metric) || readings.some((reading) => reading.metric === metric),
  );

/** Jinja for a sensor's value in the message `data`, and what must hold for there to be one. */
export function sensorTemplate(
  { within, field, number }: StateSensor,
  data: string,
): { readonly state: string; readonly available: string } {
  const value =
    within === null ? `${data}.get('${field}')` : `(${data}.${within} or {}).get('${field}')`;
  if (number === undefined)
    return { state: `(${value} or '')[:255]`, available: `${value} is string` };
  const { divideBy } = number;
  return {
    state: divideBy === 1 ? value : `((${value} or 0) / ${divideBy}) | round(2)`,
    available: `${value} is number`,
  };
}
