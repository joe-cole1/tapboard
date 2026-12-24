import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";

export const TELEMETRY_NORMALIZATION_VERSION = 1;

/** The level metrics: the only values `primary_kind` columns accept. */
export type TelemetryPrimaryKind = "total_weight" | "remaining_volume" | "fill_percentage";

/**
 * One validated machine-facing v1 sample addressed to a Tap. Both wire forms (`measurement`
 * plus optional `temperature`, or `readings`) become a `NormalizedTelemetrySample` in
 * `validateExternal*TelemetryPayload`, which the route (or simulation runner) calls once.
 */
export interface TelemetryIngestItem {
  readonly tapNumber: number;
  readonly sample: NormalizedTelemetrySample;
}

// --- Database Rows ---

export interface TelemetrySourceRow {
  readonly id: string;
  readonly name: string;
  readonly current_machine_key_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly disabled_at: string | null;
}

export interface TelemetrySourceWithKeyRow {
  readonly id: string;
  readonly name: string;
  readonly current_machine_key_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly disabled_at: string | null;
  readonly current_machine_key_public_id: string;
  readonly current_machine_key_label: string;
  readonly current_machine_key_created_at: string;
  readonly current_machine_key_revoked_at: string | null;
}

/**
 * The roles a Tap assigns to sources: `level` (keg level, and pours unless the Tap has a flow
 * source), `condition` (temperature and other condition metrics) and `flow` (a flow meter's
 * dispensed-volume counter, which then supplies the Tap's pours). `recorded` metrics need no
 * role of their own.
 */
export const TELEMETRY_AUTHORITY_ROLES = ["level", "condition", "flow"] as const;
export type TelemetryAuthorityRole = (typeof TELEMETRY_AUTHORITY_ROLES)[number];

export interface TapTelemetryAuthorityRow {
  readonly tap_id: string;
  readonly role: TelemetryAuthorityRole;
  readonly source_id: string;
  readonly changed_at: string;
}

export interface TapTelemetryInputRow {
  readonly tap_id: string;
  readonly role: TelemetryAuthorityRole;
  readonly source_id: string;
}

export interface TelemetrySettingsRow {
  readonly id: number;
  readonly max_batch_size: number;
  readonly max_future_skew_seconds: number;
  readonly reconnect_horizon_seconds: number;
  readonly raw_retention_seconds: number;
  readonly receipt_retention_seconds: number;
  readonly rate_limit_samples_per_minute: number;
  readonly rate_limit_burst_samples: number;
  readonly updated_at: string;
}

export interface TelemetryIngestReceiptRow {
  readonly id: string;
  readonly source_id: string;
  readonly tap_id: string;
  readonly identity_kind: "client_sample_id" | "fallback";
  readonly client_sample_id: string | null;
  readonly measured_at_epoch_ms: number;
  readonly payload_digest: string;
  readonly normalization_version: number;
  readonly outcome: "accepted" | "rejected";
  readonly outcome_code: string;
  readonly accepted_measurement_id: string | null;
  readonly measured_at: string;
  readonly received_at: string;
  readonly processed_at: string;
}

export interface TelemetryMeasurementRow {
  readonly id: string;
  readonly source_id: string;
  readonly tap_id: string;
  readonly measured_at: string;
  readonly measured_at_epoch_ms: number;
  readonly received_at: string;
  readonly normalization_version: number;
  /** The level metric, or null for a sample with no level reading. */
  readonly primary_kind: string | null;
  readonly total_mass_g: number | null;
  readonly remaining_volume_ml: number | null;
  readonly fill_percentage: number | null;
  readonly temperature_c: number | null;
  readonly captured_assignment_id: string | null;
  readonly captured_fill_id: string | null;
  readonly created_at: string;
}

export interface TelemetrySourceTapStatusRow {
  readonly source_id: string;
  readonly tap_id: string;
  readonly latest_measurement_id: string | null;
  readonly latest_measured_at: string;
  readonly latest_measured_at_epoch_ms: number;
  readonly latest_received_at: string;
  readonly normalization_version: number;
  readonly primary_kind: string;
  readonly total_mass_g: number | null;
  readonly remaining_volume_ml: number | null;
  readonly fill_percentage: number | null;
  readonly temperature_c: number | null;
  readonly captured_assignment_id: string | null;
  readonly captured_fill_id: string | null;
  readonly updated_at: string;
}

// --- Domain Models ---

export interface TelemetrySource {
  readonly id: string;
  readonly name: string;
  readonly currentMachineKeyId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly disabledAt: string | null;
}

export interface TelemetrySourceWithKeyDetails {
  readonly id: string;
  readonly name: string;
  readonly currentMachineKeyId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly disabledAt: string | null;
  readonly currentMachineKey: {
    readonly id: string;
    readonly publicId: string;
    readonly label: string;
    readonly createdAt: string;
    readonly revokedAt: string | null;
  };
}

/** The newest value of one metric that a source sent for one Tap, in canonical units. */
export interface TelemetrySourceLatestReading {
  readonly tapNumber: number;
  readonly metric: string;
  readonly value: number;
  readonly receivedAt: string;
}

export interface TapTelemetryRoleAuthority {
  readonly sourceId: string;
  readonly changedAt: string;
}

/** A Tap's sources by role; null where the role has no source. */
export interface TapTelemetryAuthority {
  readonly tapId: string;
  readonly level: TapTelemetryRoleAuthority | null;
  readonly condition: TapTelemetryRoleAuthority | null;
  readonly flow: TapTelemetryRoleAuthority | null;
}

export interface TelemetrySettings {
  readonly maxBatchSize: number;
  readonly maxFutureSkewSeconds: number;
  readonly reconnectHorizonSeconds: number;
  readonly rawRetentionSeconds: number;
  readonly receiptRetentionSeconds: number;
  readonly rateLimitSamplesPerMinute: number;
  readonly rateLimitBurstSamples: number;
  readonly hourlyRollupRetentionDays: number;
  readonly dailyRollupRetentionDays: number;
  readonly updatedAt: string;
}

export interface TelemetryRollupSettingsRow {
  readonly hourly_retention_days: number;
  readonly daily_retention_days: number;
  readonly updated_at: string;
}

export type TelemetryRollupResolution = "hourly" | "daily";

/** A validated rollup query; a missing `from`/`to` means the widest window ending now. */
export interface TelemetryRollupQuery {
  readonly metric: string;
  readonly resolution: TelemetryRollupResolution;
  readonly fromEpochMs?: number;
  readonly toEpochMs?: number;
}

export interface TelemetryRollupRow {
  readonly bucket_start_epoch_ms: number;
  readonly min_value: number;
  readonly max_value: number;
  readonly sum_value: number;
  readonly sample_count: number;
  readonly last_value: number;
  readonly last_measured_at_epoch_ms: number;
}

/** One rollup bucket of one Tap metric, in the metric's canonical unit. */
export interface TelemetryRollupBucket {
  readonly start: string;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly last: number;
  readonly lastMeasuredAt: string;
  readonly count: number;
}

export interface TelemetryRollupSeries {
  readonly tapId: string;
  readonly metric: string;
  readonly unit: string;
  readonly resolution: TelemetryRollupResolution;
  readonly from: string;
  readonly to: string;
  readonly buckets: readonly TelemetryRollupBucket[];
}

export interface TelemetryIngestReceipt {
  readonly id: string;
  readonly sourceId: string;
  readonly tapId: string;
  readonly identityKind: "client_sample_id" | "fallback";
  readonly clientSampleId: string | null;
  readonly measuredAtEpochMs: number;
  readonly payloadDigest: string;
  readonly normalizationVersion: number;
  readonly outcome: "accepted" | "rejected";
  readonly outcomeCode: string;
  readonly acceptedMeasurementId: string | null;
  readonly measuredAt: string;
  readonly receivedAt: string;
  readonly processedAt: string;
}

export interface TelemetryMeasurement {
  readonly id: string;
  readonly sourceId: string;
  readonly tapId: string;
  readonly measuredAt: string;
  readonly measuredAtEpochMs: number;
  readonly receivedAt: string;
  readonly normalizationVersion: number;
  readonly primaryKind: TelemetryPrimaryKind | null;
  readonly totalMassG: number | null;
  readonly remainingVolumeMl: number | null;
  readonly fillPercentage: number | null;
  readonly temperatureC: number | null;
  readonly capturedAssignmentId: string | null;
  readonly capturedFillId: string | null;
  readonly createdAt: string;
}

export interface TelemetrySourceTapStatus {
  readonly sourceId: string;
  readonly tapId: string;
  readonly latestMeasurementId: string | null;
  readonly latestMeasuredAt: string;
  readonly latestMeasuredAtEpochMs: number;
  readonly latestReceivedAt: string;
  readonly normalizationVersion: number;
  readonly primaryKind: TelemetryPrimaryKind;
  readonly totalMassG: number | null;
  readonly remainingVolumeMl: number | null;
  readonly fillPercentage: number | null;
  readonly temperatureC: number | null;
  readonly capturedAssignmentId: string | null;
  readonly capturedFillId: string | null;
  readonly updatedAt: string;
}

// --- Admin Inputs ---

export interface CreateTelemetrySourceInput {
  readonly name: string;
}

export interface RenameTelemetrySourceInput {
  readonly name: string;
}

/** How many inputs a Tap's role can have: a first choice and two that can take over. */
export const MAX_TAP_INPUTS = 3;

/** The sources of each of a Tap's roles, first choice first; empty for none. */
export type TapInputs = Readonly<Record<TelemetryAuthorityRole, readonly string[]>>;

/** One choice for a role, and how it is doing. */
export interface TapInput {
  readonly sourceId: string;
  readonly inUse: boolean;
  /** When it was last heard, since Tapboard started. */
  readonly heardAt: string | null;
  /** It missed so many readings that the next choice may take over. */
  readonly silent: boolean;
}

export type TapInputStatus = Readonly<Record<TelemetryAuthorityRole, readonly TapInput[]>>;

export interface UpdateTelemetrySettingsInput {
  readonly maxBatchSize?: number;
  readonly maxFutureSkewSeconds?: number;
  readonly reconnectHorizonSeconds?: number;
  readonly rawRetentionSeconds?: number;
  readonly receiptRetentionSeconds?: number;
  readonly rateLimitSamplesPerMinute?: number;
  readonly rateLimitBurstSamples?: number;
  readonly hourlyRollupRetentionDays?: number;
  readonly dailyRollupRetentionDays?: number;
}

/** One reading in its metric's canonical unit. */
export interface NormalizedTelemetryReading {
  readonly metric: string;
  readonly value: number;
}

export interface NormalizedTelemetrySample {
  readonly clientSampleId?: string;
  readonly measuredAt: string;
  readonly measuredAtEpochMs: number;
  readonly normalizationVersion: 1;
  /** Sorted by metric; at most one level reading. */
  readonly readings: readonly NormalizedTelemetryReading[];
}

export interface TelemetrySourceTapReadingRow {
  readonly source_id: string;
  readonly tap_id: string;
  readonly metric: string;
  readonly value: number;
  readonly measurement_id: string | null;
  /** The assignment the sample was attributed to; null when it had none. */
  readonly captured_assignment_id: string | null;
  readonly measured_at: string;
  readonly measured_at_epoch_ms: number;
  readonly received_at: string;
}

// --- Results & Extension Ports ---

export interface SingleIngestResult {
  readonly outcome: "accepted" | "rejected";
  readonly code: string;
  readonly duplicate: boolean;
  readonly acceptedMeasurementId?: string;
  readonly processedAt: string;
}

export interface BatchItemIngestResult {
  readonly index: number;
  readonly tapNumber: number;
  readonly clientSampleId?: string;
  readonly outcome: "accepted" | "rejected";
  readonly code: string;
  readonly duplicate: boolean;
  readonly acceptedMeasurementId?: string;
  readonly processedAt: string;
}

export interface BatchIngestResult {
  readonly processedCount: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly results: readonly BatchItemIngestResult[];
}

/** One role's source changed on a Tap. A `level` or `flow` change needs a fresh baseline. */
export interface AuthorityChangedEvent {
  readonly tapId: string;
  readonly role: TelemetryAuthorityRole;
  readonly previousSourceId: string | null;
  readonly newSourceId: string | null;
  readonly changedAt: string;
  readonly requiresFreshBaseline: boolean;
}

export interface TelemetryAuthorityExtensionPort {
  onAuthorityChanged(database: DatabaseExecutor, event: AuthorityChangedEvent): void;
}

/** What switching to another input must know about pours. */
export interface TapPourPort {
  /** Whether beer is flowing on a Tap; a scale that went silent can't say so any more. */
  pourInProgress(database: DatabaseExecutor, tapId: string, scaleIsSilent: boolean): boolean;
  /** Records the pour a scale had seen before it went silent, as another input takes over. */
  endSilentPour(database: DatabaseExecutor, tapId: string): void;
}

export interface AcceptedSampleEvent {
  readonly measurementId: string;
  readonly sourceId: string;
  readonly tapId: string;
  readonly measuredAt: string;
  readonly receivedAt: string;
  readonly normalizationVersion: 1;
  /** The sample's level reading; null for a sample that carries only other readings. */
  readonly primaryMeasurement: {
    readonly kind: TelemetryPrimaryKind;
    readonly value: number;
  } | null;
  readonly temperatureC: number | null;
  /** The sample's flow-meter counter in ml; null when it carries none. */
  readonly dispensedVolumeMl: number | null;
  readonly capturedAssignmentId: string | null;
  readonly capturedFillId: string | null;
}

export interface AcceptedTelemetryExtensionPort {
  onAcceptedSample(database: DatabaseExecutor, event: AcceptedSampleEvent): void;
}

export interface TelemetryRateLimiter {
  consume(
    key: string,
    count: number,
    nowMs: number,
    settings: {
      readonly rateLimitSamplesPerMinute: number;
      readonly rateLimitBurstSamples: number;
    },
  ): boolean;
  reset?(key?: string): void;
}
