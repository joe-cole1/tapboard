import type { ConnectionReading } from "../../connectors/types.ts";
import { pourVolume, temperature, volume } from "./presentation.ts";
import { measurementText, type UnitSystem } from "./units.ts";

export const CONNECTIONS_PATH = "/admin/connections";

export function connectionPath(id: string): string {
  return `${CONNECTIONS_PATH}/${encodeURIComponent(id)}`;
}

export const READING_LABELS: Readonly<Record<string, string>> = {
  total_weight: "Weight with keg",
  remaining_volume: "Left in the keg",
  fill_percentage: "Left in the keg",
  temperature: "Temperature",
  pressure: "Pressure",
  dispensed_volume: "Poured since the meter was reset",
};

export const ROLE_LABELS = {
  level: "level",
  condition: "temperature and pressure",
  flow: "flow",
};

/** A stored value in the operator's units. `pulses` and `flow_rate` exist only in a mapping. */
export function readingValue(
  { metric, value }: Pick<ConnectionReading, "metric" | "value">,
  unitSystem: UnitSystem,
): string {
  switch (metric) {
    case "total_weight":
      return measurementText("weight", Math.round(value), unitSystem);
    case "remaining_volume":
    case "dispensed_volume":
    case "pulses":
      return volume(value, unitSystem);
    case "flow_rate":
      return `${pourVolume(value, unitSystem)} a minute`;
    case "temperature":
      return temperature(value, unitSystem);
    case "pressure":
      return measurementText("pressure", value, unitSystem);
    default:
      return `${Math.round(value)}%`;
  }
}
