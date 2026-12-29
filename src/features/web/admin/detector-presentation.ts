import type { HealthService } from "../../health/service.ts";
import { ML_PER_US_FL_OZ } from "../../../shared/forecasting/forecast.ts";
import type { ScaleDetection } from "../../telemetry/detector-service.ts";
import {
  canMergePours,
  SLOWEST_SUITABLE_INTERVAL_MS,
} from "../../../shared/telemetry/detector-tuning.ts";
import { pourVolume } from "./presentation.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  measurementText,
  unitLabel,
  type UnitSystem,
} from "./units.ts";
import {
  DETECTOR_CONFIG_FIELDS,
  type DetectorConfigOverride,
} from "../../../shared/telemetry/detector-config.ts";
import {
  HEALTH_CHECK_IDS,
  type EquipmentCheckId,
  type HealthCheckId,
  type HealthConfigOverride,
} from "../../health/types.ts";
import {
  HEALTH_SECTION_PRESENTATION,
  type AdminConfigFieldPresentation,
} from "./health-presentation.ts";

export const DETECTOR_FIELD_PRESENTATION = {
  candidateLossMl: {
    label: "Smallest drop",
    help: "How far the level must fall before Tapboard suspects a pour.",
    measure: "pourVolume",
    group: "start",
  },
  candidateSamples: {
    label: "Readings that agree",
    help: "How many readings must show the drop.",
    unit: "readings",
    group: "start",
  },
  candidateSampleWindowMs: {
    label: "Time for those readings",
    help: "The readings must arrive within this time.",
    measure: "seconds",
    group: "start",
  },
  candidateLookbackMs: {
    label: "Look back",
    help: "How far back Tapboard looks for the start of the drop.",
    measure: "seconds",
    group: "start",
  },
  arbitrationMs: {
    label: "Time to compare Taps",
    help: "How long Tapboard waits to see which Tap is really pouring.",
    measure: "seconds",
    group: "which-tap",
  },
  arbitrationMinimumMl: {
    label: "Smallest drop to count",
    help: "A Tap needs at least this drop to be chosen.",
    measure: "pourVolume",
    group: "which-tap",
  },
  arbitrationDominanceRatio: {
    label: "How much larger the drop must be",
    help: "The chosen Tap's drop must be this many times larger than on any other Tap.",
    unit: "times",
    group: "which-tap",
  },
  meaningfulFlowMl: {
    label: "Smallest movement",
    help: "A smaller change does not keep a pour going.",
    measure: "pourVolume",
    group: "end",
  },
  quietPeriodMs: {
    label: "Quiet time",
    help: "How long the level must hold still before the pour is over. A flow meter that reports slowly gets more time.",
    measure: "seconds",
    group: "end",
  },
  hardTimeoutMs: {
    label: "Longest flow meter pour",
    help: "A flow meter pour that runs longer is recorded, and the next one starts. Scale pours end when the level settles.",
    measure: "seconds",
    group: "end",
  },
  minimumPourMl: {
    label: "Smallest pour",
    help: "A smaller pour is not recorded.",
    measure: "pourVolume",
    group: "end",
  },
  implausibleJumpMl: {
    label: "Too large to be a pour",
    help: "A change this large means the keg was moved or swapped, so no pour is recorded.",
    measure: "pourVolume",
    group: "end",
  },
  jumpStableSamples: {
    label: "Readings after a large change",
    help: "How many readings must agree before Tapboard accepts the new level.",
    unit: "readings",
    group: "steady",
  },
  jumpStableSpanMs: {
    label: "Time after a large change",
    help: "How long those readings must agree.",
    measure: "seconds",
    group: "steady",
  },
  jumpBandMl: {
    label: "Allowed wobble after a large change",
    help: "How far apart those readings may be.",
    measure: "pourVolume",
    group: "steady",
  },
  baselineSamples: {
    label: "Readings for the starting level",
    help: "How many readings set the level a pour is measured from.",
    unit: "readings",
    group: "steady",
  },
  baselineSpanMs: {
    label: "Time for the starting level",
    help: "How long those readings must cover.",
    measure: "seconds",
    group: "steady",
  },
  baselineBandMl: {
    label: "Allowed wobble in the starting level",
    help: "How far apart those readings may be.",
    measure: "pourVolume",
    group: "steady",
  },
  settledSamples: {
    label: "Readings after a pour",
    help: "How many readings show that the level has settled.",
    unit: "readings",
    group: "steady",
  },
  settledSpanMs: {
    label: "Time after a pour",
    help: "How long the level must stay settled.",
    measure: "seconds",
    group: "steady",
  },
  settledBandMl: {
    label: "Allowed wobble after a pour",
    help: "How far apart those readings may be.",
    measure: "pourVolume",
    group: "steady",
  },
  cooldownMs: {
    label: "Wait before the next pour",
    help: "How long after a pour the next one can start.",
    measure: "seconds",
    group: "steady",
  },
  historyMs: {
    label: "Readings kept in mind",
    help: "How long recent readings help Tapboard find the level again.",
    measure: "seconds",
    group: "steady",
  },
} as const satisfies Record<
  (typeof DETECTOR_CONFIG_FIELDS)[number],
  AdminConfigFieldPresentation & { readonly group: string }
>;

export const DETECTOR_GROUPS = [
  { id: "start", title: "When a pour starts", description: "What makes Tapboard suspect a pour." },
  {
    id: "which-tap",
    title: "Which Tap is pouring",
    description: "Used when Taps sit close together, so a pour on one moves the scale of another.",
  },
  {
    id: "end",
    title: "When a pour ends",
    description: "When a pour is over, and whether it is recorded.",
  },
  {
    id: "steady",
    title: "Steady readings",
    description: "How Tapboard decides that the level can be trusted.",
  },
] as const;

/** A rule's value as text: "1 fl oz", "1.5 seconds", "3 readings", "on". */
export function configValueText(
  value: unknown,
  field: AdminConfigFieldPresentation | undefined,
  system: UnitSystem,
): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (field?.measure !== undefined) return measurementText(field.measure, value, system);
  const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  if (field?.unit === undefined) return number;
  return field.unit === "%" ? `${number}%` : `${number} ${field.unit}`;
}

/** A rule's label with the unit its form asks for: "Smallest pour (fl oz)". */
export function configFieldLabel(field: AdminConfigFieldPresentation, system: UnitSystem): string {
  const unit = field.measure === undefined ? field.unit : unitLabel(field.measure, system);
  return unit === undefined ? field.label : `${field.label} (${unit})`;
}

/** A rule's own value as its form shows it; empty when the Tap has none. */
export function configInput(
  value: unknown,
  field: AdminConfigFieldPresentation | undefined,
  system: UnitSystem,
): unknown {
  if (value === null || value === undefined) return null;
  return field?.measure !== undefined && typeof value === "number"
    ? measurementInput(field.measure, value, system)
    : value;
}

function configFromForm(
  raw: string,
  field: AdminConfigFieldPresentation | undefined,
  system: UnitSystem,
  current: unknown,
): number {
  return field?.measure === undefined
    ? Number(raw)
    : measurementFromForm(field.measure, raw, system, typeof current === "number" ? current : null);
}

function interval(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 120_000) {
    const seconds = Number((ms / 1_000).toFixed(ms < 10_000 ? 1 : 0));
    return seconds === 1 ? "second" : `${seconds} seconds`;
  }
  return `${Math.round(ms / 60_000)} minutes`;
}

/** What a Tap's scale can detect, in words: how often it reports, a note, and any warnings. */
export function scaleDetectionPresentation(
  { scale, config, typedFields }: ScaleDetection,
  unitSystem: string,
): { readonly summary: string; readonly warnings: readonly string[] } {
  if (scale === null)
    return {
      summary: "Waiting for enough scale readings on this keg to measure how often it reports.",
      warnings: [],
    };
  const { intervalMs, noiseMl } = scale;
  const every = interval(intervalMs);
  const smallest = pourVolume(config.minimumPourMl, unitSystem);
  const summary = [
    `The scale reports about every ${every}. The smallest pour it can record is ${smallest}.`,
    ...(canMergePours(intervalMs)
      ? [`Pours less than about ${interval(3 * intervalMs)} apart can be recorded as one.`]
      : []),
  ].join(" ");
  const warnings: string[] = [];
  if (intervalMs > SLOWEST_SUITABLE_INTERVAL_MS)
    warnings.push(
      "This scale reports too slowly for dependable pour detection. Set it to report at least once a minute; every 1 or 2 seconds is best.",
    );
  if (
    scale.settled &&
    !typedFields.has("minimumPourMl") &&
    config.minimumPourMl > 4 * ML_PER_US_FL_OZ
  )
    warnings.push(
      "The readings are noisy, so smaller pours are not recorded. Check that the scale is level and that nothing touches the keg.",
    );
  if (
    typedFields.size > 0 &&
    (config.candidateSampleWindowMs < (config.candidateSamples - 1) * intervalMs ||
      config.candidateLookbackMs < 2 * intervalMs ||
      Math.min(config.baselineBandMl, config.settledBandMl) < 3 * noiseMl)
  )
    warnings.push(
      "Values typed under Advanced settings do not suit this scale, so pours may be missed. Clear them to let Tapboard choose.",
    );
  return { summary, warnings };
}

const EQUIPMENT_CHECK_TITLES: Readonly<Record<string, string>> = {
  equipment_weight: "Weight",
  equipment_percentage: "Percentage left",
  equipment_temperature: "Temperature",
  equipment_pressure: "Pressure",
  equipment_availability: "Missing readings",
} satisfies Record<EquipmentCheckId, string>;

export function healthCheckPresentation(checkId: string): {
  readonly title: string;
  readonly description: string;
} {
  const equipmentTitle = EQUIPMENT_CHECK_TITLES[checkId];
  if (equipmentTitle !== undefined) return { title: equipmentTitle, description: "" };
  const presentation = HEALTH_SECTION_PRESENTATION[checkId as HealthCheckId];
  return presentation === undefined
    ? { title: "Health check", description: "" }
    : { title: presentation.title, description: presentation.description };
}

export function humanizeAdminIdentifier(value: unknown, fallback = "Unknown"): string {
  if (typeof value !== "string" || value.length === 0) return fallback;
  const words = value.replaceAll(/[_-]+/gu, " ").trim();
  return words.length === 0 ? fallback : words[0]!.toUpperCase() + words.slice(1);
}

export function detectorOverrideFromForm(
  form: Readonly<Record<string, string>>,
  current: DetectorConfigOverride,
): DetectorConfigOverride {
  const system = formUnitSystem(form);
  return Object.fromEntries(
    DETECTOR_CONFIG_FIELDS.flatMap((field) => {
      const value = form[`detector.${field}`];
      return value === undefined || value === ""
        ? []
        : [
            [
              field,
              configFromForm(value, DETECTOR_FIELD_PRESENTATION[field], system, current[field]),
            ],
          ];
    }),
  );
}

export function healthOverrideFromForm(
  form: Readonly<Record<string, string>>,
  { effective, override: current }: ReturnType<HealthService["getEffectiveConfig"]>,
): HealthConfigOverride | null {
  const system = formUnitSystem(form);
  const override: Record<string, Record<string, boolean | number>> = {};
  for (const checkId of HEALTH_CHECK_IDS) {
    for (const [field, inheritedValue] of Object.entries(effective[checkId])) {
      const raw = form[`health.${checkId}.${field}`];
      if (raw === undefined || raw === "") continue;
      const section = (override[checkId] ??= {});
      section[field] =
        typeof inheritedValue === "boolean"
          ? raw === "true"
          : configFromForm(
              raw,
              HEALTH_SECTION_PRESENTATION[checkId].fields[field],
              system,
              (current?.[checkId] as Readonly<Record<string, unknown>> | undefined)?.[field],
            );
    }
  }
  return Object.keys(override).length === 0 ? null : override;
}
