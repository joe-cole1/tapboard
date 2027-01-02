import { ApplicationError } from "../../../shared/errors.ts";
import type { PublicHeaderView } from "../../dashboard/types.ts";
import type { StatusBadge } from "./presentation.ts";
import type { ConnectionReading, ConnectionSummary } from "../../connectors/types.ts";
import { pourVolume, temperature, volume } from "./presentation.ts";
import { measurementText, type UnitSystem } from "./units.ts";

export const CONNECTIONS_PATH = "/admin/connections";

export function connectionPath(id: string): string {
  return `${CONNECTIONS_PATH}/${encodeURIComponent(id)}`;
}

export const connectionNotFound = (): ApplicationError =>
  new ApplicationError({
    category: "not_found",
    code: "connections.not_found",
    clientMessage: "Connection not found.",
  });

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

/** What a mapped field gives, as in "Tap 1 weight" or "CO₂ tank weight". */
export const SIGNAL_NOUNS: Readonly<Record<string, string>> = {
  total_weight: "weight",
  remaining_volume: "volume left",
  fill_percentage: "percentage left",
  temperature: "temperature",
  pressure: "pressure",
  dispensed_volume: "volume poured",
  pulses: "pulse count",
  pulses_delta: "pulse count per packet",
  flow_rate: "flow rate",
};

/** How a Tap's choices for a job are counted. */
export const ORDINALS = ["first", "second", "third"] as const;

/** "level", or "level (second choice)", with whether a Tap that has other choices uses it now. */
export const jobLabel = ({
  role,
  choice,
  inUse,
}: ConnectionSummary["taps"][number]["roles"][number]): string => {
  const notes = [
    ...(choice > 1 ? [`${ORDINALS[choice - 1]!} choice`] : []),
    ...(choice > 1 && inUse ? ["in use"] : inUse ? [] : ["waiting"]),
  ];
  return `${ROLE_LABELS[role]}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`;
};

/** "Scale 1", or "Scale 1, then Scale 2" for a job with more than one choice. */
export const choiceList = (names: readonly string[]): string => names.join(", then ");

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

/** How the connections do as a whole. One that fails doesn't make the others "disconnected". */
export function connectionsBadge(
  connectivity: PublicHeaderView["connectivity"],
  connections: readonly { readonly status: { readonly word: string } }[],
): StatusBadge {
  if (connections.length === 0) return { label: "Nothing connected yet", tone: "muted" };
  if (connectivity === "healthy") return { label: "Connected", tone: "healthy" };
  if (
    connectivity === "disconnected" &&
    !connections.some(({ status }) => status.word === "working")
  )
    return { label: "Disconnected", tone: "critical" };
  return { label: "Partly connected", tone: "degraded" };
}
