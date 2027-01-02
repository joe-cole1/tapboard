import { ApplicationError } from "../../shared/errors.ts";
import { EQUIPMENT_METRICS } from "../equipment/types.ts";
import { TELEMETRY_METRICS, type TelemetryMetricDefinition } from "../telemetry/metrics.ts";
import { roundCanonicalNumber } from "../telemetry/normalization.ts";
import { outOfBoundsReason } from "../telemetry/telemetry-validation.ts";
import type { TelemetryAuthorityRole } from "../telemetry/types.ts";
import { canonicalPath, decimalNumber, type MessageFields } from "./message.ts";

export const MAX_MAPPING_ROWS = 32;
export const MAX_MAPPING_FILE_BYTES = 16_384;
const MAX_FACTOR = 1e9;
const MAPPING_FILE_VERSION = 1;

/**
 * What a field can be: every telemetry metric, plus two ways a flow meter reports that only a
 * mapping understands. Both end up as `dispensed_volume`, so `/api/v1/telemetry` doesn't change.
 */
export const MAPPED_METRICS: Readonly<Record<string, TelemetryMetricDefinition>> = {
  ...TELEMETRY_METRICS,
  /** Pulses counted so far; the row's scale is the volume of one pulse. */
  pulses: TELEMETRY_METRICS.dispensed_volume!,
  /** Pulses counted since the previous packet. */
  pulses_delta: TELEMETRY_METRICS.dispensed_volume!,
  /** The bound applies before conversion, so it only rejects garbage. */
  flow_rate: {
    role: "flow",
    canonicalUnit: "ml_min",
    units: {
      l_min: (value) => value * 1000,
      ml_min: (value) => value,
      ml_s: (value) => value * 60,
      us_gal_min: (value) => value * 3785.411784,
      us_fl_oz_s: (value) => value * 29.5735295625 * 60,
    },
    min: 0,
    max: 100_000,
  },
};

/** What a reading belongs to: a Tap by its number, or a piece of Equipment by its name. */
export type BoundMappingTarget =
  { readonly tapNumber: number; readonly line?: true } | { readonly equipment: string };

export type MappingTarget = BoundMappingTarget | { readonly unbound: true };

export type MappingRow = MappingTarget & {
  readonly field: string;
  readonly metric: string;
  readonly unit: string;
  readonly scale: number;
  readonly offset: number;
};

export const targetName = (target: MappingTarget): string =>
  "equipment" in target
    ? target.equipment
    : "unbound" in target
      ? "Unbound"
      : `Tap ${target.tapNumber}${target.line ? " line" : ""}`;

export interface SignalMapping {
  readonly timeField: string | null;
  readonly rows: readonly MappingRow[];
}

/** A mapping as typed, before it is checked. */
export interface MappingDraft {
  readonly timeField: string;
  readonly rows: readonly {
    readonly field: string;
    readonly metric: string;
    readonly unit: string;
    readonly scale: string;
    readonly offset: string;
    /** One of these two is empty. */
    readonly tap: string;
    readonly equipment: string;
  }[];
}

/** What a mapping can point at now. */
export interface MappingTargets {
  readonly tapNumbers: ReadonlySet<number>;
  readonly equipmentNames: ReadonlySet<string>;
}

export interface MappingProblem {
  /** The row, counted from 0; null for the whole mapping. */
  readonly row: number | null;
  readonly setting: "timeField" | "rows" | "field" | "metric" | "scale" | "offset" | "belongsTo";
  readonly message: string;
}

export function mappedRole(metric: string): TelemetryAuthorityRole {
  return MAPPED_METRICS[metric]!.role as TelemetryAuthorityRole;
}

/** A Tap takes one level, one temperature, one pressure and one flow input. */
export function mappedInput(metric: string): string {
  const role = mappedRole(metric);
  return role === "condition" ? metric : role;
}

export type RowResult =
  | { readonly state: "missing" }
  | { readonly state: "not_a_number" }
  | { readonly state: "out_of_bounds"; readonly input: number }
  /** `value` is in the unit Tapboard stores; a flow rate's is in ml a minute. */
  | { readonly state: "ok"; readonly input: number; readonly value: number };

export function evaluateRow(
  row: Pick<MappingRow, "field" | "metric" | "unit" | "scale" | "offset">,
  fields: MessageFields,
): RowResult {
  const field = fields.get(row.field);
  if (field === undefined) return { state: "missing" };
  const input = field.number;
  if (input === null) return { state: "not_a_number" };
  const definition = MAPPED_METRICS[row.metric]!;
  const measured = input * row.scale + row.offset;
  // An empty tank rarely weighs exactly what was taken off for it. Refusing the little that is
  // missing would hide the one warning it is there for.
  const value = "equipment" in row && definition.min === 0 ? Math.max(0, measured) : measured;
  const converted = definition.units[row.unit]!(value);
  if (!Number.isFinite(converted) || outOfBoundsReason(definition, value) !== null)
    return { state: "out_of_bounds", input };
  return { state: "ok", input, value: roundCanonicalNumber(converted) };
}

/** Checks a mapping, wherever it came from. It is complete only when nothing is wrong. */
export function checkMapping(
  draft: MappingDraft,
  { tapNumbers, equipmentNames }: MappingTargets,
): { readonly mapping?: SignalMapping; readonly problems: readonly MappingProblem[] } {
  const problems: MappingProblem[] = [];
  const timeField = draft.timeField.trim() === "" ? null : canonicalPath(draft.timeField);
  if (timeField === null && draft.timeField.trim() !== "")
    problems.push({ row: null, setting: "timeField", message: FIELD_MESSAGE });
  if (draft.rows.length > MAX_MAPPING_ROWS)
    problems.push({
      row: null,
      setting: "rows",
      message: `A mapping can have ${MAX_MAPPING_ROWS} rows at most.`,
    });
  const rows: MappingRow[] = [];
  const taken = new Map<string, string>();
  for (const [index, row] of draft.rows.slice(0, MAX_MAPPING_ROWS).entries()) {
    const problem = (setting: MappingProblem["setting"], message: string) =>
      problems.push({ row: index, setting, message });
    const field = canonicalPath(row.field);
    if (field === null) problem("field", FIELD_MESSAGE);
    const known =
      Object.hasOwn(MAPPED_METRICS, row.metric) &&
      Object.hasOwn(MAPPED_METRICS[row.metric]!.units, row.unit);
    if (!known) problem("metric", "Choose what this field is.");
    const scale = row.scale.trim() === "" ? 1 : decimalNumber(row.scale);
    if (scale === null || scale === 0 || Math.abs(scale) > MAX_FACTOR)
      problem("scale", "Scale must be a number other than 0, up to a billion.");
    const offset = row.offset.trim() === "" ? 0 : decimalNumber(row.offset);
    if (offset === null || Math.abs(offset) > MAX_FACTOR)
      problem("offset", "Offset must be a number, up to a billion.");
    const target = readTarget(row);
    if (typeof target === "string") problem("belongsTo", target);
    else if ("tapNumber" in target && !tapNumbers.has(target.tapNumber))
      problem("belongsTo", `There is no ${targetName(target)}.`);
    else if ("equipment" in target && !equipmentNames.has(target.equipment))
      problem("belongsTo", `There is no Equipment called ${target.equipment}.`);
    else if (known && "equipment" in target && !isEquipmentMetric(row.metric))
      problem("metric", "Equipment takes a weight, a percentage, a temperature or a pressure.");
    else if (
      known &&
      "tapNumber" in target &&
      target.line &&
      mappedRole(row.metric) !== "condition"
    )
      problem("metric", "A line takes a temperature or a pressure reading.");
    else if (known) {
      const name = targetName(target);
      const input = "equipment" in target ? row.metric : mappedInput(row.metric);
      const key = JSON.stringify(
        "tapNumber" in target
          ? ["tap", target.tapNumber, input]
          : "equipment" in target
            ? ["equipment", target.equipment, input]
            : ["unbound", field],
      );
      const first = taken.get(key);
      if (first === undefined) taken.set(key, row.field.trim());
      else
        problem(
          "metric",
          "equipment" in target
            ? `${first} already gives ${name} this reading.`
            : `${first} already gives ${name} its ${input}.`,
        );
    }
    if (typeof target !== "string" && field !== null && known && scale !== null && offset !== null)
      rows.push({ field, metric: row.metric, unit: row.unit, scale, offset, ...target });
  }
  return problems.length > 0 ? { problems } : { mapping: { timeField, rows }, problems };
}

const isEquipmentMetric = (metric: string) =>
  (EQUIPMENT_METRICS as readonly string[]).includes(metric);

/** The one thing a row belongs to, or what is wrong with that. */
function readTarget(row: MappingDraft["rows"][number]): MappingTarget | string {
  const tap = row.tap.trim();
  const equipment = row.equipment.trim();
  if (tap !== "" && equipment !== "") return "Choose a Tap or Equipment, not both.";
  if (equipment !== "") return { equipment };
  if (tap === "unbound") return { unbound: true };
  if (/^line:\d+$/u.test(tap)) return { tapNumber: Number(tap.slice(5)), line: true };
  return /^\d+$/u.test(tap)
    ? { tapNumber: Number(tap) }
    : "Choose the Tap or Equipment it belongs to.";
}

const FIELD_MESSAGE = "Write a field like weight, sensors.keg1.temp or readings[0].value.";

/** A mapping as a file to keep or share. It never holds a key. */
export function mappingFile(mapping: SignalMapping): string {
  return `${JSON.stringify(
    {
      tapboard_mapping: MAPPING_FILE_VERSION,
      ...(mapping.timeField === null ? {} : { time_field: mapping.timeField }),
      rows: mapping.rows.map(({ field, metric, unit, scale, offset, ...target }) => ({
        ...{ field, metric, unit, scale, offset },
        ...("equipment" in target
          ? { equipment: target.equipment }
          : "unbound" in target
            ? { unbound: true }
            : target.line
              ? { line: target.tapNumber }
              : { tap: target.tapNumber }),
      })),
    },
    undefined,
    2,
  )}\n`;
}

const FILE_SETTINGS = ["tapboard_mapping", "time_field", "rows"];
const ROW_SETTINGS = {
  field: "text",
  metric: "text",
  unit: "text",
  scale: "a number",
  offset: "a number",
  tap: "a number",
  line: "a number",
  unbound: "boolean",
  equipment: "text",
} as const;
/** A row leaves out one of the last two: it belongs to a Tap or to Equipment. */
const TARGET_SETTINGS = ["tap", "line", "unbound", "equipment"] as const;
const OPTIONAL_SETTINGS = ["scale", "offset", ...TARGET_SETTINGS];

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Reads an imported mapping into the form, where it is checked and previewed like a typed one.
 * Only the listed settings are allowed: no formulas, conditions or scripts, and never a key.
 */
export function parseMappingFile(text: string): MappingDraft {
  const refuse = (message: string): never => {
    throw new ApplicationError({
      category: "validation",
      code: "signals.mapping_file_invalid",
      clientMessage: message,
    });
  };
  const unknownSetting = (value: object, known: readonly string[], where: string) => {
    const setting = Object.keys(value).find((key) => !known.includes(key));
    if (setting !== undefined)
      refuse(`${where} has a setting Tapboard doesn't know: "${setting.slice(0, 40)}".`);
  };
  if (Buffer.byteLength(text) > MAX_MAPPING_FILE_BYTES) refuse("This mapping is too large.");
  if (/tbk_[A-Za-z0-9_-]/u.test(text))
    refuse("This mapping contains a Tapboard key. Remove it; a mapping never needs one.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    refuse("This isn't valid JSON.");
  }
  const file = plainObject(parsed);
  const version = file?.tapboard_mapping;
  if (file === undefined || typeof version !== "number")
    return refuse("This isn't a Tapboard mapping.");
  if (version !== MAPPING_FILE_VERSION)
    refuse(
      `This mapping is version ${version}, and this Tapboard reads version ${MAPPING_FILE_VERSION}.`,
    );
  unknownSetting(file, FILE_SETTINGS, "The mapping");
  const { time_field: timeField = "", rows } = file;
  if (typeof timeField !== "string") return refuse("The mapping's time_field must be text.");
  if (!Array.isArray(rows)) return refuse("The mapping's rows must be a list.");
  if (rows.length > MAX_MAPPING_ROWS)
    refuse(`A mapping can have ${MAX_MAPPING_ROWS} rows at most.`);
  return {
    timeField,
    rows: rows.map((value: unknown, index) => {
      const where = `Row ${index + 1}`;
      const row = plainObject(value) ?? refuse(`${where} isn't a set of settings.`);
      unknownSetting(row, Object.keys(ROW_SETTINGS), where);
      for (const [setting, kind] of Object.entries(ROW_SETTINGS)) {
        const given = row[setting];
        if (given === undefined && OPTIONAL_SETTINGS.includes(setting)) continue;
        if (typeof given !== (kind === "text" ? "string" : kind === "a number" ? "number" : kind))
          refuse(`${where}: ${setting} must be ${kind}.`);
      }
      if (
        TARGET_SETTINGS.filter((key) => row[key] !== undefined).length !== 1 ||
        row.unbound === false
      )
        refuse(
          row.line === undefined && row.unbound === undefined
            ? `${where} must have either tap or equipment.`
            : `${where} must choose one Tap, line, Equipment or unbound target.`,
        );
      const setting = (name: keyof typeof ROW_SETTINGS) =>
        String((row[name] as string | number | undefined) ?? "");
      return {
        field: setting("field"),
        metric: setting("metric"),
        unit: setting("unit"),
        scale: setting("scale"),
        offset: setting("offset"),
        tap:
          row.unbound === true
            ? "unbound"
            : row.line === undefined
              ? setting("tap")
              : `line:${setting("line")}`,
        equipment: setting("equipment"),
      };
    }),
  };
}
