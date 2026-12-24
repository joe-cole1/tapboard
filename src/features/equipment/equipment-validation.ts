import { ApplicationError } from "../../shared/errors.ts";
import { requireBoundedNonemptyString } from "../../shared/validation.ts";
import { TELEMETRY_METRICS } from "../telemetry/metrics.ts";
import {
  EQUIPMENT_KINDS,
  type EquipmentKind,
  type EquipmentLimits,
  type EquipmentMetric,
} from "./types.ts";

const MAX_NAME_LENGTH = 60;
const MAX_DURATION_MS = 24 * 60 * 60_000;

function invalid(field: string, clientMessage: string): ApplicationError {
  return new ApplicationError({
    category: "validation",
    code: "equipment.invalid",
    clientMessage,
    details: { field },
  });
}

export function validateEquipment(input: { readonly name: unknown; readonly kind: unknown }): {
  readonly name: string;
  readonly kind: EquipmentKind;
} {
  const kind = EQUIPMENT_KINDS.find((known) => known === input.kind);
  if (kind === undefined) throw invalid("kind", "Choose what kind of Equipment it is.");
  const name = requireBoundedNonemptyString(input.name, "name", { maxLength: MAX_NAME_LENGTH });
  // Sentences and mapping files say "Tap 1" for a Tap, so nothing else may be called that.
  if (/^tap\s*\d+$/iu.test(name)) throw invalid("name", "A name like Tap 1 belongs to a Tap.");
  if (/\p{Cc}/u.test(name)) throw invalid("name", "The name can't have line breaks or tabs.");
  return { name, kind };
}

export function validateLimits(metric: EquipmentMetric, limits: EquipmentLimits): EquipmentLimits {
  const { min = -Infinity, max = Infinity } = TELEMETRY_METRICS[metric]!;
  for (const field of ["low", "high"] as const) {
    const limit = limits[field];
    if (limit !== null && !(limit >= min && limit <= max))
      throw invalid(field, "The limit is a value Tapboard never accepts from a sensor.");
  }
  if (limits.low === null && limits.high === null)
    throw invalid("low", "Enter a low limit, a high limit, or both.");
  if (limits.low !== null && limits.high !== null && limits.low >= limits.high)
    throw invalid("low", "The low limit must be below the high one.");
  const { durationMs } = limits;
  if (!Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > MAX_DURATION_MS)
    throw invalid("durationMs", "The wait must be between 0 minutes and a day.");
  return limits;
}
