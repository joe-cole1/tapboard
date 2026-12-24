import type { EventIdentifiers, HealthTransitionedData } from "../events/types.ts";

export type EventSeverity = HealthTransitionedData["severity"];

/** Which events a destination gets, on top of its event switches. `null` means all of them. */
export interface DestinationFilter {
  /** `null` also covers Taps added later; an empty list means none. */
  readonly tapIds: readonly string[] | null;
  readonly equipmentIds: readonly string[] | null;
  readonly minSeverity: "warning" | "critical" | null;
}

export const NO_FILTER: DestinationFilter = {
  tapIds: null,
  equipmentIds: null,
  minSeverity: null,
};
/** For a stored filter that can't be read: it must never turn into "everything". */
export const BLOCKED_FILTER: DestinationFilter = {
  tapIds: [],
  equipmentIds: [],
  minSeverity: "critical",
};

const RANK: Readonly<Record<EventSeverity, number>> = { none: 0, info: 1, warning: 2, critical: 3 };

/**
 * Whether an event goes to a destination. `severities` are a warning's severity now and before, so
 * a receiver that was told about it also learns that it ended; other events have none. An event
 * about neither a Tap nor Equipment, such as a connection's status, always goes.
 */
export function passesFilter(
  filter: DestinationFilter,
  identifiers: EventIdentifiers,
  severities: readonly EventSeverity[] = [],
): boolean {
  const { tap_id: tapId, equipment_id: equipmentId } = identifiers;
  if (typeof tapId === "string" && filter.tapIds?.includes(tapId) === false) return false;
  if (typeof equipmentId === "string" && filter.equipmentIds?.includes(equipmentId) === false)
    return false;
  if (filter.minSeverity === null || severities.length === 0) return true;
  const minimum = RANK[filter.minSeverity];
  return severities.some((severity) => RANK[severity] >= minimum);
}
