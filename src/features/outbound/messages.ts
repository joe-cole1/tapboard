import { canonicalizeJson } from "../../infrastructure/canonical-json.ts";
import type { EquipmentKind } from "../equipment/types.ts";
import { serializeEventEnvelope } from "../events/envelope.ts";
import type { EventEnvelope } from "../events/types.ts";
import { ML_PER_US_FL_OZ } from "../../shared/forecasting/forecast.ts";
import type { FieldValue, TemplateValues } from "./template.ts";

export interface TapNames {
  readonly number: number;
  /** Null when the Tap has no name, and while Mystery hides it. */
  readonly name: string | null;
}

export interface BeverageNames {
  readonly name: string;
  readonly style: string | null;
  readonly abv: number | null;
  /** Whether it is a Mystery, also for a destination that is allowed to see its name. */
  readonly mystery: boolean;
}

export interface EquipmentNames {
  readonly name: string;
  readonly kind: EquipmentKind;
}

/** What a message may call the things an event is about. */
export interface MessageNames {
  readonly tap: TapNames | null;
  readonly beverage: BeverageNames | null;
  readonly equipment: EquipmentNames | null;
  /** The keg and beverage IDs would tell which beer a Mystery is, to a receiver that has seen them. */
  readonly hideIds: boolean;
}

/** For something whose names can't be read now: nothing is known, so nothing is told. */
export const NO_NAMES: MessageNames = {
  tap: null,
  beverage: null,
  equipment: null,
  hideIds: true,
};

/** `showMystery` is only for a destination where the operator allowed the real names. */
export type MessageNamesResolver = (
  identifiers: EventEnvelope["identifiers"],
  showMystery: boolean,
) => MessageNames;

export type StateStatus = "ok" | "old" | "waiting" | "empty" | "removed";

/** The current state of a Tap: `tapboard.state` version 1. Every key is always there. */
export interface TapStateMessage {
  readonly type: "tapboard.state";
  readonly version: 1;
  readonly sent_at: string;
  readonly target: "tap";
  readonly id: string;
  readonly status: StateStatus;
  readonly tap: TapNames;
  readonly beverage: BeverageNames | null;
  readonly level: {
    readonly percent: number | null;
    readonly volume_ml: number | null;
    readonly capacity_ml: number | null;
    readonly servings: number | null;
  } | null;
  readonly temperature_c: number | null;
  readonly measured_at: string | null;
  readonly line_cleaned_at: string | null;
  /** Null while this Tap's cleaning reminder is off. */
  readonly line_cleaning_due_at: string | null;
}

export interface EquipmentStateMessage {
  readonly type: "tapboard.state";
  readonly version: 1;
  readonly sent_at: string;
  readonly target: "equipment";
  readonly id: string;
  readonly status: StateStatus;
  readonly equipment: EquipmentNames;
  readonly readings: {
    readonly weight_g: number | null;
    readonly percent: number | null;
    readonly temperature_c: number | null;
    readonly pressure_kpa: number | null;
  } | null;
  readonly measured_at: string | null;
}

export type StateMessage = TapStateMessage | EquipmentStateMessage;

/** The standard envelope, plus what its IDs are called. */
export function formatNamedEvent(envelope: EventEnvelope, names: MessageNames): string {
  const standard = JSON.parse(serializeEventEnvelope(envelope)) as Record<string, unknown>;
  const { hideIds, ...named } = names;
  const hidden = hideIds ? ["fill_id", "keg_id", "beverage_id"] : [];
  return canonicalizeJson({
    ...standard,
    identifiers: Object.fromEntries(
      Object.entries(envelope.identifiers).map(([key, value]) => [
        key,
        hidden.includes(key) ? null : (value as string | null),
      ]),
    ),
    names: named,
  });
}

const rounded = (value: number, digits: number): number => Number(value.toFixed(digits));

/** A value in a unit that is `size` stored units large, or null. */
function converted(value: unknown, size: number, digits: number): FieldValue {
  return typeof value === "number" ? rounded(value / size, digits) : null;
}

const fahrenheit = (celsius: number | null | undefined): FieldValue =>
  typeof celsius === "number" ? rounded((celsius * 9) / 5 + 32, 1) : null;

const ML_PER_US_GAL = 128 * ML_PER_US_FL_OZ;
const G_PER_LB = 453.59237;
const KPA_PER_PSI = 6.894757293168;

function nameValues({ tap, beverage, equipment }: Omit<MessageNames, "hideIds">): TemplateValues {
  return {
    "tap.number": tap?.number ?? null,
    "tap.name": tap?.name ?? null,
    "beverage.name": beverage?.name ?? null,
    "beverage.style": beverage?.style ?? null,
    "beverage.abv": beverage?.abv ?? null,
    "beverage.mystery": beverage?.mystery ?? null,
    "equipment.name": equipment?.name ?? null,
    "equipment.kind": equipment?.kind ?? null,
  };
}

export function eventValues(
  envelope: EventEnvelope,
  names: MessageNames,
  { summary, message }: { readonly summary: string; readonly message: string | null },
): TemplateValues {
  const data = envelope.data as unknown as Readonly<Record<string, FieldValue | undefined>>;
  const { tap_id: tapId, equipment_id: equipmentId } = envelope.identifiers;
  return {
    ...nameValues(names),
    "tap.id": tapId ?? null,
    "equipment.id": equipmentId ?? null,
    "event.message": message,
    "event.summary": summary,
    "event.type": envelope.event_type,
    "event.id": envelope.event_id,
    "event.time": envelope.occurred_at,
    "event.volume_ml": data.volume_ml ?? null,
    "event.volume_l": converted(data.volume_ml, 1_000, 3),
    "event.volume_us_fl_oz": converted(data.volume_ml, ML_PER_US_FL_OZ, 1),
    "event.remaining_percent": data.remaining_percent ?? null,
    "event.threshold_percent": data.threshold_percent ?? null,
    "event.days_remaining": converted(data.days_remaining, 1, 1),
    "event.lost_ml": converted(data.lost_ml, 1, 0),
    "event.reason": data.reason ?? null,
    "event.check": data.check_id ?? null,
    "event.state": data.state ?? null,
    "event.severity": data.severity ?? null,
    "event.connection": data.integration_type ?? null,
    "event.reason_code": data.reason_code ?? null,
  };
}

export function stateValues(state: StateMessage): TemplateValues {
  const common = {
    target: state.target,
    status: state.status,
    sent_at: state.sent_at,
    measured_at: state.measured_at,
  };
  if (state.target === "equipment") {
    const { readings } = state;
    return {
      ...common,
      ...nameValues({ tap: null, beverage: null, equipment: state.equipment }),
      "equipment.id": state.id,
      temperature_c: readings?.temperature_c ?? null,
      temperature_f: fahrenheit(readings?.temperature_c),
      "readings.weight_g": readings?.weight_g ?? null,
      "readings.weight_kg": converted(readings?.weight_g, 1_000, 2),
      "readings.weight_lb": converted(readings?.weight_g, G_PER_LB, 2),
      "readings.percent": readings?.percent ?? null,
      "readings.pressure_kpa": readings?.pressure_kpa ?? null,
      "readings.pressure_psi": converted(readings?.pressure_kpa, KPA_PER_PSI, 1),
    };
  }
  const { level } = state;
  return {
    ...common,
    ...nameValues({ tap: state.tap, beverage: state.beverage, equipment: null }),
    "tap.id": state.id,
    "level.percent": level?.percent ?? null,
    "level.volume_ml": level?.volume_ml ?? null,
    "level.volume_l": converted(level?.volume_ml, 1_000, 2),
    "level.volume_us_gal": converted(level?.volume_ml, ML_PER_US_GAL, 2),
    "level.capacity_ml": level?.capacity_ml ?? null,
    "level.capacity_l": converted(level?.capacity_ml, 1_000, 2),
    "level.capacity_us_gal": converted(level?.capacity_ml, ML_PER_US_GAL, 2),
    "level.servings": level?.servings ?? null,
    temperature_c: state.temperature_c,
    temperature_f: fahrenheit(state.temperature_c),
  };
}
