import { ApplicationError } from "../../shared/errors.ts";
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

export interface MappingRow {
  readonly field: string;
  readonly metric: string;
  readonly unit: string;
  readonly scale: number;
  readonly offset: number;
  readonly tapNumber: number;
}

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
    readonly tap: string;
  }[];
}

export interface MappingProblem {
  /** The row, counted from 0; null for the whole mapping. */
  readonly row: number | null;
  readonly setting: "timeField" | "rows" | "field" | "metric" | "scale" | "offset" | "tap";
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

export function evaluateRow(row: MappingRow, fields: MessageFields): RowResult {
  const field = fields.get(row.field);
  if (field === undefined) return { state: "missing" };
  const input = field.number;
  if (input === null) return { state: "not_a_number" };
  const definition = MAPPED_METRICS[row.metric]!;
  const value = input * row.scale + row.offset;
  const converted = definition.units[row.unit]!(value);
  if (!Number.isFinite(converted) || outOfBoundsReason(definition, value) !== null)
    return { state: "out_of_bounds", input };
  return { state: "ok", input, value: roundCanonicalNumber(converted) };
}

/** Checks a mapping, wherever it came from. It is complete only when nothing is wrong. */
export function checkMapping(
  draft: MappingDraft,
  tapNumbers: ReadonlySet<number>,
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
    const tapNumber = Number(row.tap);
    if (row.tap.trim() === "" || !tapNumbers.has(tapNumber)) problem("tap", "Choose a Tap.");
    else if (known) {
      const key = `${tapNumber} ${mappedInput(row.metric)}`;
      const first = taken.get(key);
      if (first === undefined) taken.set(key, row.field.trim());
      else
        problem(
          "metric",
          `${first} already gives Tap ${tapNumber} its ${mappedInput(row.metric)}.`,
        );
    }
    if (field !== null && known && scale !== null && offset !== null)
      rows.push({ field, metric: row.metric, unit: row.unit, scale, offset, tapNumber });
  }
  return problems.length > 0 ? { problems } : { mapping: { timeField, rows }, problems };
}

const FIELD_MESSAGE = "Write a field like weight, sensors.keg1.temp or readings[0].value.";

/** A mapping as a file to keep or share. It never holds a key. */
export function mappingFile(mapping: SignalMapping): string {
  return `${JSON.stringify(
    {
      tapboard_mapping: MAPPING_FILE_VERSION,
      ...(mapping.timeField === null ? {} : { time_field: mapping.timeField }),
      rows: mapping.rows.map(({ tapNumber, ...row }) => ({ ...row, tap: tapNumber })),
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
} as const;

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
        if (given === undefined && (setting === "scale" || setting === "offset")) continue;
        if (typeof given !== (kind === "text" ? "string" : "number"))
          refuse(`${where}: ${setting} must be ${kind}.`);
      }
      const setting = (name: keyof typeof ROW_SETTINGS) =>
        String((row[name] as string | number | undefined) ?? "");
      return {
        field: setting("field"),
        metric: setting("metric"),
        unit: setting("unit"),
        scale: setting("scale"),
        offset: setting("offset"),
        tap: setting("tap"),
      };
    }),
  };
}
