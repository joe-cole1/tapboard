import { ML_PER_US_FL_OZ } from "../../../shared/forecasting/forecast.ts";
import { invalidForm } from "./forms.ts";

/** The Units setting on System. Tapboard always stores metric values. */
export type UnitSystem = "us" | "metric";

interface Unit {
  readonly label: string;
  /** Decimals shown in a form; a stored value keeps the ones a form leaves out. */
  readonly decimals: number;
  readonly fromStored: (value: number) => number;
  readonly toStored: (value: number) => number;
}

function scaled(label: string, storedPerUnit: number, decimals: number): Unit {
  return {
    label,
    decimals,
    fromStored: (value) => value / storedPerUnit,
    toStored: (value) => value * storedPerUnit,
  };
}

const HOURS = scaled("hours", 3_600, 4);
const MINUTES = scaled("minutes", 60_000, 3);
const SECONDS = scaled("seconds", 1_000, 3);

/** What a form asks for, by the kind of thing measured. Comments name the stored unit. */
const MEASUREMENTS = {
  /** mL */
  kegVolume: { us: scaled("gal", 128 * ML_PER_US_FL_OZ, 2), metric: scaled("L", 1_000, 3) },
  /** mL */
  pourVolume: { us: scaled("fl oz", ML_PER_US_FL_OZ, 2), metric: scaled("mL", 1, 2) },
  /** g */
  weight: { us: scaled("lb", 453.59237, 2), metric: scaled("kg", 1_000, 3) },
  /** kPa */
  pressure: { us: scaled("psi", 6.894757293168, 2), metric: scaled("kPa", 1, 2) },
  /** mm */
  lineLength: { us: scaled("ft", 304.8, 2), metric: scaled("m", 1_000, 3) },
  /** mm */
  lineDiameter: { us: scaled("in", 25.4, 4), metric: scaled("mm", 1, 2) },
  /** °C */
  temperature: {
    us: {
      label: "°F",
      decimals: 1,
      fromStored: (value) => (value * 9) / 5 + 32,
      toStored: (value) => ((value - 32) * 5) / 9,
    },
    metric: scaled("°C", 1, 2),
  },
  /** °C, for how much warmer or colder it got */
  temperatureChange: { us: scaled("°F", 5 / 9, 2), metric: scaled("°C", 1, 2) },
  /** % */
  percent: { us: scaled("%", 1, 1), metric: scaled("%", 1, 1) },
  /** ms */
  seconds: { us: SECONDS, metric: SECONDS },
  /** ms */
  minutes: { us: MINUTES, metric: MINUTES },
  /** seconds */
  hours: { us: HOURS, metric: HOURS },
} as const satisfies Record<string, Readonly<Record<UnitSystem, Unit>>>;

export type Measurement = keyof typeof MEASUREMENTS;

/** Kinds stored as whole numbers. */
const WHOLE: ReadonlySet<Measurement> = new Set([
  "kegVolume",
  "weight",
  "lineLength",
  "seconds",
  "minutes",
  "hours",
]);

export function unitSystemOf(settings: { readonly unitSystem: string }): UnitSystem {
  return settings.unitSystem === "metric" ? "metric" : "us";
}

/** The unit after a field's label: "gal", "psi", "seconds". */
export function unitLabel(kind: Measurement, system: UnitSystem): string {
  return MEASUREMENTS[kind][system].label;
}

/** A stored value as a form field shows it, without trailing zeros; empty when not set. */
export function measurementInput(
  kind: Measurement,
  stored: number | null | undefined,
  system: UnitSystem,
): string {
  if (stored === null || stored === undefined) return "";
  const unit = MEASUREMENTS[kind][system];
  return String(Number(unit.fromStored(stored).toFixed(unit.decimals)));
}

/** A stored value as text: "5 gal", "1.5 seconds". */
export function measurementText(kind: Measurement, stored: number, system: UnitSystem): string {
  const value = measurementInput(kind, stored, system);
  const label = unitLabel(kind, system);
  return `${value} ${value === "1" ? label.replace(/s$/u, "") : label}`;
}

/**
 * The value to store for a submitted field. A field left as the form showed it keeps `current`
 * exactly, so saving a page never shifts a value by rounding.
 */
export function measurementFromForm(
  kind: Measurement,
  raw: string,
  system: UnitSystem,
  current?: number | null,
): number {
  if (current !== null && current !== undefined && raw === measurementInput(kind, current, system))
    return current;
  const stored = MEASUREMENTS[kind][system].toStored(raw.trim() === "" ? Number.NaN : Number(raw));
  return WHOLE.has(kind) ? Math.round(stored) : stored;
}

/** The units a form comes back in after it was refused: the ones its numbers were typed in. */
export function refusedUnitSystem(
  form: Readonly<Record<string, string>> | undefined,
  current: UnitSystem,
): UnitSystem {
  return form?.units === "us" || form?.units === "metric" ? form.units : current;
}

/**
 * The unit system a form was drawn in, from its hidden `units` field. The setting can change
 * while a form is open, so the form says what its numbers mean.
 */
export function formUnitSystem(form: Readonly<Record<string, string>>): UnitSystem {
  if (form.units === "us" || form.units === "metric") return form.units;
  return invalidForm("Reload the page and try again.", "units");
}
