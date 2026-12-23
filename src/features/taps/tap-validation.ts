import {
  requireUuid,
  validationError,
  rejectUnknownKeys,
  requireIntegerInRange,
  requirePlainObject,
} from "../../shared/validation.ts";
import type {
  AdminTapPageState,
  AssignTapInput,
  CreateTapInput,
  DeleteTapInput,
  MoveTapInput,
  RetireTapInput,
  UpdateTapInput,
  TapAssignmentMysteryConfig,
} from "./types.ts";

const MAX_TAP_NUMBER = 1_000_000;
const MAX_NAME_LENGTH = 120;
const MAX_GAS_TYPE_LENGTH = 64;
const MAX_NOTES_LENGTH = 2048;
const MAX_REASON_LENGTH = 255;

export function validateTapId(value: unknown, field = "id"): string {
  return requireUuid(value, field);
}

export function validateFillId(value: unknown, field = "fillId"): string {
  return requireUuid(value, field);
}

function normalizeOptionalText(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw validationError(field, "must be a string or null");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > maxLength) {
    throw validationError(field, `must not exceed ${maxLength} characters`);
  }
  return trimmed;
}

/** Preserve user input character-for-character for destructive visible-label checks. */
function normalizeExactConfirmation(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw validationError(field, "must be a string or null");
  }
  if (value.length > maxLength) {
    throw validationError(field, `must not exceed ${maxLength} characters`);
  }
  return value;
}

function normalizeBoolean(value: unknown, field: string, defaultValue = true): boolean {
  if (value === undefined) {
    return defaultValue;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (value === 1 || value === "true" || value === "1") {
    return true;
  }
  if (value === 0 || value === "false" || value === "0") {
    return false;
  }
  throw validationError(field, "must be a boolean");
}

function normalizeOptionalNumber(
  value: unknown,
  field: string,
  min: number,
  exclusiveMin = false,
): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw validationError(field, "must be a valid number or null");
  }
  if (exclusiveMin ? value <= min : value < min) {
    throw validationError(
      field,
      exclusiveMin ? `must be greater than ${min}` : `must be at least ${min}`,
    );
  }
  return value;
}

function normalizeOptionalInteger(value: unknown, field: string, min: number): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw validationError(field, "must be a valid integer or null");
  }
  if (value < min) {
    throw validationError(field, `must be at least ${min}`);
  }
  return value;
}

export function validateCreateTapInput(input: unknown): CreateTapInput {
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(
    object,
    [
      "id",
      "tapNumber",
      "name",
      "enabled",
      "gasType",
      "servingPressureKpa",
      "lineLengthMm",
      "lineDiameterMm",
      "notes",
    ],
    "body",
  );

  const id = object.id !== undefined ? validateTapId(object.id, "id") : undefined;
  const tapNumber = requireIntegerInRange(object.tapNumber, "tapNumber", 1, MAX_TAP_NUMBER);
  const name = normalizeOptionalText(object.name, "name", MAX_NAME_LENGTH);
  const enabled = normalizeBoolean(object.enabled, "enabled", true);
  const gasType = normalizeOptionalText(object.gasType, "gasType", MAX_GAS_TYPE_LENGTH);
  const servingPressureKpa = normalizeOptionalNumber(
    object.servingPressureKpa,
    "servingPressureKpa",
    0,
  );
  const lineLengthMm = normalizeOptionalInteger(object.lineLengthMm, "lineLengthMm", 0);
  const lineDiameterMm = normalizeOptionalNumber(object.lineDiameterMm, "lineDiameterMm", 0, true);
  const notes = normalizeOptionalText(object.notes, "notes", MAX_NOTES_LENGTH);

  return {
    ...(id !== undefined ? { id } : {}),
    tapNumber,
    name,
    enabled,
    gasType,
    servingPressureKpa,
    lineLengthMm,
    lineDiameterMm,
    notes,
  };
}

export function validateUpdateTapInput(input: unknown): UpdateTapInput {
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(
    object,
    [
      "tapNumber",
      "name",
      "enabled",
      "gasType",
      "servingPressureKpa",
      "lineLengthMm",
      "lineDiameterMm",
      "notes",
      "acknowledgeTelemetryEndpointImpact",
    ],
    "body",
  );

  const tapNumber =
    object.tapNumber !== undefined
      ? requireIntegerInRange(object.tapNumber, "tapNumber", 1, MAX_TAP_NUMBER)
      : undefined;
  const name =
    object.name !== undefined
      ? normalizeOptionalText(object.name, "name", MAX_NAME_LENGTH)
      : undefined;
  const enabled =
    object.enabled !== undefined ? normalizeBoolean(object.enabled, "enabled") : undefined;
  const gasType =
    object.gasType !== undefined
      ? normalizeOptionalText(object.gasType, "gasType", MAX_GAS_TYPE_LENGTH)
      : undefined;
  const servingPressureKpa =
    object.servingPressureKpa !== undefined
      ? normalizeOptionalNumber(object.servingPressureKpa, "servingPressureKpa", 0)
      : undefined;
  const lineLengthMm =
    object.lineLengthMm !== undefined
      ? normalizeOptionalInteger(object.lineLengthMm, "lineLengthMm", 0)
      : undefined;
  const lineDiameterMm =
    object.lineDiameterMm !== undefined
      ? normalizeOptionalNumber(object.lineDiameterMm, "lineDiameterMm", 0, true)
      : undefined;
  const notes =
    object.notes !== undefined
      ? normalizeOptionalText(object.notes, "notes", MAX_NOTES_LENGTH)
      : undefined;
  const acknowledgeTelemetryEndpointImpact =
    object.acknowledgeTelemetryEndpointImpact !== undefined
      ? normalizeBoolean(
          object.acknowledgeTelemetryEndpointImpact,
          "acknowledgeTelemetryEndpointImpact",
          false,
        )
      : undefined;

  return {
    ...(tapNumber !== undefined ? { tapNumber } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(gasType !== undefined ? { gasType } : {}),
    ...(servingPressureKpa !== undefined ? { servingPressureKpa } : {}),
    ...(lineLengthMm !== undefined ? { lineLengthMm } : {}),
    ...(lineDiameterMm !== undefined ? { lineDiameterMm } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(acknowledgeTelemetryEndpointImpact !== undefined
      ? { acknowledgeTelemetryEndpointImpact }
      : {}),
  };
}

export function validateAssignTapInput(input: unknown): AssignTapInput {
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(object, ["fillId", "mystery"], "body");
  const fillId = validateFillId(object.fillId, "fillId");
  if (object.mystery !== undefined && typeof object.mystery !== "boolean")
    throw validationError("mystery", "must be a boolean");
  return { fillId, mystery: object.mystery === true };
}

export function validateFillMysteryInput(input: unknown): { readonly mystery: boolean } {
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(object, ["mystery"], "body");
  if (typeof object.mystery !== "boolean") throw validationError("mystery", "must be a boolean");
  return { mystery: object.mystery };
}

export function validateMoveTapInput(input: unknown): MoveTapInput {
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(object, ["targetTapId"], "body");
  const targetTapId = validateTapId(object.targetTapId, "targetTapId");
  return { targetTapId };
}

export function validateRetireTapInput(input: unknown): RetireTapInput {
  if (input === undefined || input === null) {
    return { reason: null };
  }
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(object, ["reason"], "body");
  const reason = normalizeOptionalText(object.reason, "reason", MAX_REASON_LENGTH);
  return { reason };
}

export function validateDeleteTapInput(input: unknown): DeleteTapInput {
  if (input === undefined || input === null) {
    return { reason: null };
  }
  const object = requirePlainObject(input, "body");
  rejectUnknownKeys(object, ["reason", "confirmation"], "body");
  const reason = normalizeOptionalText(object.reason, "reason", MAX_REASON_LENGTH);
  const confirmation = normalizeExactConfirmation(object.confirmation, "confirmation", 255);
  return { reason, confirmation };
}

const ADMIN_TAP_PAGE_SIZE = 25;
const ADMIN_TAP_PAGE_MAX = 10_000;

function normalizePage(value: unknown): number {
  if (value === undefined || value === null || value === "") return 1;
  if (typeof value !== "number" && typeof value !== "string") {
    throw validationError("page", "must be a positive integer");
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || !Number.isFinite(parsed) || parsed < 1) {
    throw validationError("page", "must be a positive integer");
  }
  return Math.min(ADMIN_TAP_PAGE_MAX, parsed);
}

/** Normalize the bounded Tap list query before it reaches SQL. */
export function validateAdminTapPageQuery(input: unknown = {}): {
  readonly q: string;
  readonly state: AdminTapPageState;
  readonly page: number;
} {
  const object =
    input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const q = (typeof object.q === "string" ? object.q.trim() : "").slice(0, 80);
  const rawState = typeof object.state === "string" ? object.state.trim().toLowerCase() : "all";
  const state = rawState as AdminTapPageState;
  if (!["all", "assigned", "unassigned", "disabled", "retired"].includes(state)) {
    throw validationError("state", "must be all, assigned, unassigned, disabled, or retired");
  }
  return { q, state, page: normalizePage(object.page) };
}

export function adminTapPageSize(): number {
  return ADMIN_TAP_PAGE_SIZE;
}

export function validateUpdateTapAssignmentMysteryInput(
  input: unknown,
): TapAssignmentMysteryConfig {
  const object = requirePlainObject(input, "body");
  const fields = [
    "enabled",
    "revealBeverageType",
    "revealStyle",
    "revealAbv",
    "revealIbu",
    "revealOg",
    "revealFg",
    "revealSrm",
    "revealDescription",
    "revealRecipe",
    "revealSensory",
    "revealHistory",
  ] as const;
  rejectUnknownKeys(object, [...fields], "body");
  const value = (field: (typeof fields)[number]): boolean => {
    if (typeof object[field] !== "boolean") throw validationError(field, "must be a boolean");
    return object[field];
  };
  return {
    enabled: value("enabled"),
    revealBeverageType: value("revealBeverageType"),
    revealStyle: value("revealStyle"),
    revealAbv: value("revealAbv"),
    revealIbu: value("revealIbu"),
    revealOg: value("revealOg"),
    revealFg: value("revealFg"),
    revealSrm: value("revealSrm"),
    revealDescription: value("revealDescription"),
    revealRecipe: value("revealRecipe"),
    revealSensory: value("revealSensory"),
    revealHistory: value("revealHistory"),
  };
}
