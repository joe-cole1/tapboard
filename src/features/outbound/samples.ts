import type { EventEnvelope } from "../events/types.ts";
import type { MessageNames, StateMessage } from "./messages.ts";

/*
 * Made-up messages for the preview and for Test connection. They say nothing about the taproom,
 * and nobody has a Tap 99.
 */
const sampleId = (value: number): string => `00000000-0000-4000-8000-00000000000${value}`;
const AT = "2026-01-01T18:00:00.000Z";
const TAP = { number: 99, name: "Sample tap" };
const BEVERAGE = { name: "Sample Pale Ale", style: "American Pale Ale", abv: 5.4, mystery: false };
const MYSTERY_TAP = {
  tap: { number: 99, name: null },
  beverage: { name: "Mystery Tap", style: null, abv: null, mystery: true },
};
/** The same Mystery Tap for a destination that is allowed to see its names. */
const SHOWN_MYSTERY_TAP = { tap: TAP, beverage: { ...BEVERAGE, mystery: true } };
const EQUIPMENT = { name: "Sample CO2 tank", kind: "co2_tank" } as const;
const identifiers = {
  tap_id: sampleId(1),
  fill_id: sampleId(2),
  keg_id: sampleId(3),
  beverage_id: sampleId(4),
};
const tapNames: MessageNames = { tap: TAP, beverage: BEVERAGE, equipment: null, hideIds: false };

const event = (
  event_type: EventEnvelope["event_type"],
  data: EventEnvelope["data"],
  about: EventEnvelope["identifiers"] = identifiers,
): EventEnvelope => ({
  schema_version: 1,
  event_id: sampleId(0),
  event_type,
  occurred_at: AT,
  identifiers: about,
  data,
});

const tapState: StateMessage = {
  type: "tapboard.state",
  version: 1,
  sent_at: AT,
  target: "tap",
  id: sampleId(1),
  status: "ok",
  tap: TAP,
  beverage: BEVERAGE,
  level: { percent: 62.1, volume_ml: 11_800, capacity_ml: 19_000, servings: 33 },
  temperature_c: 4.2,
  measured_at: AT,
  line_cleaned_at: "2026-09-01T16:00:00.000Z",
  line_cleaning_due_at: "2026-09-15T16:00:00.000Z",
};

export const SAMPLES = {
  pour: { envelope: event("pour.completed", { volume_ml: 473 }), names: tapNames },
  assigned: {
    envelope: event("fill.assigned", { assignment_id: sampleId(5) }),
    names: tapNames,
  },
  ended: { envelope: event("fill.ended", { reason: "kicked" }), names: tapNames },
  low: {
    envelope: event("keg.low", {
      remaining_percent: 18.9,
      threshold_percent: 20,
      severity: "warning",
    }),
    names: tapNames,
  },
  emptySoon: {
    envelope: event("keg.empty_soon", { days_remaining: 2.8, threshold_days: 3 }),
    names: tapNames,
  },
  slowLeak: {
    envelope: event("health.transitioned", {
      check_id: "slow_leak",
      state: "active",
      severity: "warning",
      previous_state: "healthy",
      lost_ml: 150,
    }),
    names: tapNames,
  },
  health: {
    envelope: event(
      "health.transitioned",
      {
        check_id: "equipment_weight",
        state: "active",
        severity: "warning",
        previous_state: "healthy",
      },
      { equipment_id: sampleId(6) },
    ),
    names: { tap: null, beverage: null, equipment: EQUIPMENT, hideIds: false },
  },
  connection: {
    envelope: event(
      "integration.status_changed",
      { integration_type: "webhook", state: "degraded", reason_code: "webhook_timeout" },
      {},
    ),
    names: { tap: null, beverage: null, equipment: null, hideIds: false },
  },
  mysteryPour: {
    envelope: event("pour.completed", { volume_ml: 473 }),
    names: {
      tap: MYSTERY_TAP.tap,
      beverage: MYSTERY_TAP.beverage,
      equipment: null,
      hideIds: true,
    },
  },
  tap: { state: tapState },
  mystery: {
    state: {
      ...tapState,
      ...MYSTERY_TAP,
    },
  },
  empty: {
    state: {
      ...tapState,
      status: "empty",
      beverage: null,
      level: { percent: null, volume_ml: null, capacity_ml: null, servings: null },
      temperature_c: null,
      measured_at: null,
    },
  },
  old: { state: { ...tapState, status: "old", temperature_c: null } },
  equipment: {
    state: {
      type: "tapboard.state",
      version: 1,
      sent_at: AT,
      target: "equipment",
      id: sampleId(6),
      status: "ok",
      equipment: EQUIPMENT,
      readings: { weight_g: 9_100, percent: 71, temperature_c: null, pressure_kpa: 82.7 },
      measured_at: AT,
    },
  },
} as const satisfies Readonly<
  Record<
    string,
    | { readonly envelope: EventEnvelope; readonly names: MessageNames }
    | { readonly state: StateMessage }
  >
>;

export type SampleName = keyof typeof SAMPLES;
export type Sample = (typeof SAMPLES)[SampleName];

/** A sample as a destination would get it, which for a Mystery Tap is its own choice. */
export function sampleFor(name: SampleName, showMystery: boolean): Sample {
  if (showMystery && name === "mystery")
    return { state: { ...SAMPLES.mystery.state, ...SHOWN_MYSTERY_TAP } };
  if (showMystery && name === "mysteryPour")
    return {
      ...SAMPLES.mysteryPour,
      names: { ...SHOWN_MYSTERY_TAP, equipment: null, hideIds: false },
    };
  return SAMPLES[name];
}
