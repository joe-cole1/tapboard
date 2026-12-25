import type { HEALTH_EVIDENCE_KEYS } from "./evidence-contract.ts";
import type { NightLoss } from "./slow-leak.ts";

/**
 * Stable machine identifiers for the health checks in the v2 contract.
 *
 * These values are deliberately not derived from display names.  They are
 * persisted by the health tables and are used by events and targeted updates.
 */
/**
 * Threshold checks on condition metrics other than temperature: each watches one condition
 * metric against a normal and a critical range (`THRESHOLD_HEALTH_CHECKS` in `config.ts` maps
 * each to its metric and defaults). `serving_temperature` is the original threshold check and
 * keeps its own ID, typed columns, reason codes and evidence keys. A new condition metric needs
 * an entry here and in `THRESHOLD_HEALTH_CHECKS`, and no migration.
 */
export const THRESHOLD_HEALTH_CHECK_IDS = ["serving_pressure"] as const;

export type ThresholdHealthCheckId = (typeof THRESHOLD_HEALTH_CHECK_IDS)[number];

export const HEALTH_CHECK_IDS = [
  "low_keg",
  "scale_availability",
  "suspected_leak",
  "serving_temperature",
  "line_cleaning_due",
  "slow_leak",
  ...THRESHOLD_HEALTH_CHECK_IDS,
] as const;

export type HealthCheckId = (typeof HEALTH_CHECK_IDS)[number];

/**
 * What can be wrong with a piece of Equipment. These share a Tap's incidents and events, but have
 * no stored state or settings here: `equipment/` decides, from its own readings and limits.
 */
export const EQUIPMENT_CHECK_IDS = [
  "equipment_weight",
  "equipment_percentage",
  "equipment_temperature",
  "equipment_pressure",
  "equipment_availability",
] as const;

export type EquipmentCheckId = (typeof EQUIPMENT_CHECK_IDS)[number];

/** What an incident is about. */
export type HealthIncidentTarget = { readonly tapId: string } | { readonly equipmentId: string };

export type HealthState = "not_configured" | "healthy" | "degraded" | "active";
export type HealthSeverity = "none" | "info" | "warning" | "critical";

export type HealthDiagnosticCode =
  "ok" | "below_tare" | "negative_volume" | "above_capacity" | "implausible_jump" | null;

export type HealthEpochPhase =
  "waiting_for_measurement" | "ready" | "candidate" | "pouring" | "cooldown" | "warning" | "closed";

export interface LowKegHealthConfig {
  readonly enabled: boolean;
  readonly thresholdPercent: number;
  readonly criticalPercent: number;
  readonly fixedThresholdMl: number;
  readonly settlingMs: number;
  /** Say this many days before the keg is probably empty; 0 never does. */
  readonly emptySoonDays: number;
}

export interface ScaleAvailabilityHealthConfig {
  readonly enabled: boolean;
  readonly degradedAfterMs: number;
  readonly activeAfterMs: number;
}

export interface SuspectedLeakHealthConfig {
  readonly enabled: boolean;
  readonly lossThresholdMl: number;
  readonly windowMs: number;
  readonly pourGraceMs: number;
  readonly settlingMs: number;
  readonly resetMovementMl: number;
  readonly maxSamples: number;
}

export interface ServingTemperatureHealthConfig {
  readonly enabled: boolean;
  readonly normalMinC: number;
  readonly normalMaxC: number;
  readonly criticalMinC: number;
  readonly criticalMaxC: number;
  readonly durationMs: number;
}

export interface LineCleaningDueHealthConfig {
  readonly enabled: boolean;
  readonly intervalDays: number;
  readonly criticalGraceDays: number;
}

export interface SlowLeakHealthConfig {
  readonly enabled: boolean;
}

/** A threshold check's ranges, in its metric's canonical unit. */
export interface ThresholdHealthConfig {
  readonly enabled: boolean;
  readonly normalMin: number;
  readonly normalMax: number;
  readonly criticalMin: number;
  readonly criticalMax: number;
  readonly durationMs: number;
}

export type HealthConfig = {
  readonly low_keg: LowKegHealthConfig;
  readonly scale_availability: ScaleAvailabilityHealthConfig;
  readonly suspected_leak: SuspectedLeakHealthConfig;
  readonly serving_temperature: ServingTemperatureHealthConfig;
  readonly line_cleaning_due: LineCleaningDueHealthConfig;
  readonly slow_leak: SlowLeakHealthConfig;
} & { readonly [K in ThresholdHealthCheckId]: ThresholdHealthConfig };

/** A null value explicitly clears a per-Tap field back to its inherited value. */
export type NullableOverride<T> = {
  readonly [K in keyof T]?: T[K] | null;
};

export type HealthConfigOverride = {
  readonly [K in HealthCheckId]?: NullableOverride<HealthConfig[K]> | null;
};

export type HealthConfigSource = "default" | "override";

export type HealthConfigInheritance = {
  readonly [K in HealthCheckId]: {
    readonly [F in keyof HealthConfig[K]]: HealthConfigSource;
  };
};

export interface EffectiveHealthConfig {
  readonly effective: HealthConfig;
  readonly inheritance: HealthConfigInheritance;
  readonly override: HealthConfigOverride | null;
}

/** The latest reading of one condition metric, in its canonical unit. */
export interface HealthConditionMeasurement {
  readonly measurementId: string;
  readonly measuredAtMs: number;
  readonly receivedAtMs: number;
  readonly value: number;
}

export interface HealthAuthoritativeMeasurement {
  /** A server-generated measurement identity; never copied into evidence. */
  readonly measurementId: string;
  /** Measurement time, not receipt time, drives freshness. */
  readonly measuredAtMs: number;
  readonly receivedAtMs: number;
  /** Canonical Celsius value.  Null means that this sample has no temperature. */
  readonly tempC: number | null;
}

export interface HealthCurrentEpochEvidence {
  readonly epochId: string;
  readonly capacityMl: number | null;
  readonly stabilizedVolumeMl: number | null;
  readonly diagnosticCode?: HealthDiagnosticCode;
  readonly phase: HealthEpochPhase;
  readonly lastMeasuredAtMs: number | null;
}

export interface HealthLeakSample {
  readonly epochId: string;
  readonly atMs: number;
  readonly volumeMl: number;
}

export interface HealthEvaluationTimers {
  readonly lowKegBelowSinceMs: number | null;
  readonly scaleUnavailableSinceMs: number | null;
  readonly temperatureOutsideSinceMs: number | null;
  readonly temperatureLastMeasuredAtMs: number | null;
  /** The evaluated threshold check's own timers; each check keeps its own state row. */
  readonly thresholdOutsideSinceMs: number | null;
  readonly thresholdLastMeasuredAtMs: number | null;
  readonly leakSuppressedUntilMs: number | null;
}

export interface HealthPreviousState {
  readonly state?: HealthState;
  readonly severity?: HealthSeverity;
  readonly evaluatedAtMs?: number | null;
  readonly timers?: Partial<HealthEvaluationTimers>;
  readonly leakSamples?: readonly HealthLeakSample[];
}

/**
 * The evaluator input is an authoritative, already-normalized snapshot.  It
 * intentionally has no source identifier, arbitrary entity payload, secret,
 * or free-form note field.
 */
export interface HealthEvaluationInput {
  readonly nowMs: number;
  /** Display-disabled Taps still evaluate; this flag is retained for context. */
  readonly enabled?: boolean;
  /** Retired Taps skip health evaluation entirely. */
  readonly retired?: boolean;
  readonly tapId?: string;
  /** When the Tap's level source was assigned; null when it has none. */
  readonly authorityChangedAtMs: number | null;
  /** When the Tap's condition source (serving temperature) was assigned; null when it has none. */
  readonly temperatureAuthorityChangedAtMs: number | null;
  readonly latestMeasurement?: HealthAuthoritativeMeasurement | null;
  /** The scale's own latest reading; null means it has none, whatever `latestMeasurement` says. */
  readonly latestScaleMeasurement?: HealthAuthoritativeMeasurement | null;
  /**
   * The latest temperature reading, which may arrive without a keg-level reading.
   */
  readonly latestTemperatureMeasurement?: HealthAuthoritativeMeasurement | null;
  /**
   * The latest reading of each threshold-checked condition metric from the condition source,
   * keyed by metric. A missing metric has no current reading.
   */
  readonly latestConditionMeasurements?: Readonly<Record<string, HealthConditionMeasurement>>;
  readonly currentEpoch?: HealthCurrentEpochEvidence | null;
  readonly latestCompletedPourAtMs?: number | null;
  readonly lineCleanedAtMs?: number | null;
  /** The due date under today's settings; without it, it is counted from the last cleaning. */
  readonly lineCleaningDueAtMs?: number | null;
  /**
   * What the keg lost in each night that counts, newest first; null when the Tap has no scale to
   * tell it.
   */
  readonly nightLosses?: readonly NightLoss[] | null;
  readonly previous?: HealthPreviousState | null;
}

export type HealthReason =
  | "tap_retired"
  | "check_disabled"
  | "no_authority"
  | "no_active_epoch"
  | "missing_measurement"
  | "invalid_measurement"
  | "stale_measurement"
  | "capacity_inconsistent"
  | "detector_waiting"
  | "detector_warning"
  | "detector_activity"
  | "threshold_settling"
  | "below_threshold"
  | "above_threshold"
  | "scale_fresh"
  | "scale_degraded"
  | "scale_unavailable"
  | "temperature_normal"
  | "temperature_invalid"
  | "temperature_stale"
  | "temperature_out_of_range"
  | "temperature_critical"
  | "temperature_continuity_reset"
  | "threshold_normal"
  | "threshold_invalid"
  | "threshold_stale"
  | "threshold_out_of_range"
  | "threshold_critical"
  | "threshold_continuity_reset"
  | "leak_baseline"
  | "leak_window_settling"
  | "leak_threshold"
  | "leak_movement_reset"
  | "leak_epoch_reset"
  | "leak_suppressed"
  | "overnight_waiting"
  | "overnight_steady"
  | "overnight_loss"
  | "line_cleaned_missing"
  | "line_cleaning_current"
  | "line_cleaning_due"
  | "line_cleaning_critical";

/** Explicit, generated evidence values only; no arbitrary payloads are allowed. */
export type HealthEvidenceScalar = string | number | boolean | null;

export type HealthEvidenceKey = (typeof HEALTH_EVIDENCE_KEYS)[number];

export type HealthEvidence = {
  readonly [K in HealthEvidenceKey]?: HealthEvidenceScalar;
};

export interface HealthEvaluation {
  readonly checkId: HealthCheckId;
  readonly state: HealthState;
  readonly severity: HealthSeverity;
  readonly reason: HealthReason;
  readonly evaluatedAtMs: number;
  readonly evidence: HealthEvidence;
  /** A check-local key; it never contains source IDs or raw input payloads. */
  readonly incidentKey: string | null;
  /** What the next evaluation needs of this one. */
  readonly nextTimers: HealthEvaluationTimers;
  readonly nextLeakSamples: readonly HealthLeakSample[];
}

export interface HealthEvaluationSet {
  readonly evaluatedAtMs: number;
  readonly checks: readonly HealthEvaluation[];
}

export type HealthMaintenanceType =
  "line_cleaned" | "sanitized" | "inspection" | "repair" | "other";

export interface HealthMaintenanceRecord {
  readonly id: string;
  readonly tapId: string;
  readonly maintenanceType: HealthMaintenanceType;
  readonly performedAtMs: number;
  readonly cleanedAtMs?: number;
  readonly dueAtMs?: number;
  readonly criticalAtMs?: number;
  readonly resultingDueAtMs?: number | null;
  readonly notes: string | null;
  readonly recordedAtMs: number;
  readonly actorType: "admin" | "operator" | "system";
  readonly actorId: string | null;
}

export interface HealthIncidentTransition {
  readonly id: string;
  readonly incidentId: string;
  readonly transitionKind:
    "opened" | "severity_changed" | "resolved" | "acknowledged" | "cooldown_changed";
  readonly state: HealthState | null;
  readonly severity: HealthSeverity | null;
  readonly reason: HealthReason | null;
  readonly evidence: HealthEvidence;
  readonly occurredAtMs: number;
}
