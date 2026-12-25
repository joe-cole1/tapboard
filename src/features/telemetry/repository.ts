import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type {
  TapTelemetryAuthorityRow,
  TapTelemetryInputRow,
  TelemetryAuthorityRole,
  TelemetryIngestReceiptRow,
  TelemetryMeasurementRow,
  TelemetryRollupResolution,
  TelemetryRollupRow,
  TelemetryRollupSettingsRow,
  TelemetrySettingsRow,
  TelemetrySourceLatestReading,
  TelemetrySourceRow,
  TelemetrySourceTapReadingRow,
  TelemetrySourceTapStatusRow,
} from "./types.ts";

/** Maximum rows removed per table by one bounded telemetry prune call. */
export const TELEMETRY_PRUNE_BATCH_SIZE = 500;

export function insertTelemetrySource(
  database: DatabaseExecutor,
  row: {
    readonly id: string;
    readonly name: string;
    readonly current_machine_key_id: string;
    readonly created_at: string;
    readonly updated_at: string;
    readonly disabled_at: string | null;
  },
): void {
  database
    .prepare<[string, string, string, string, string, string | null]>(
      `INSERT INTO telemetry_sources
       (id, name, current_machine_key_id, created_at, updated_at, disabled_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.name,
      row.current_machine_key_id,
      row.created_at,
      row.updated_at,
      row.disabled_at,
    );
}

export function updateTelemetrySourceName(
  database: DatabaseExecutor,
  id: string,
  name: string,
  updatedAt: string,
): boolean {
  const result = database
    .prepare<[string, string, string]>(
      `UPDATE telemetry_sources
       SET name = ?, updated_at = ?
       WHERE id = ? AND disabled_at IS NULL`,
    )
    .run(name, updatedAt, id);
  return result.changes > 0;
}

export function updateTelemetrySourceCurrentMachineKey(
  database: DatabaseExecutor,
  id: string,
  currentMachineKeyId: string,
  updatedAt: string,
): boolean {
  const result = database
    .prepare<[string, string, string]>(
      `UPDATE telemetry_sources
       SET current_machine_key_id = ?, updated_at = ?
       WHERE id = ? AND disabled_at IS NULL`,
    )
    .run(currentMachineKeyId, updatedAt, id);
  return result.changes > 0;
}

export function disableTelemetrySource(
  database: DatabaseExecutor,
  id: string,
  disabledAt: string,
  updatedAt: string,
): boolean {
  const result = database
    .prepare<[string, string, string]>(
      `UPDATE telemetry_sources
       SET disabled_at = ?, updated_at = ?
       WHERE id = ? AND disabled_at IS NULL`,
    )
    .run(disabledAt, updatedAt, id);
  return result.changes === 1;
}

export function readTelemetrySourceById(
  database: DatabaseExecutor,
  id: string,
): TelemetrySourceRow | undefined {
  return database
    .prepare<[string], TelemetrySourceRow>(
      `SELECT id, name, current_machine_key_id, created_at, updated_at, disabled_at
       FROM telemetry_sources
       WHERE id = ?`,
    )
    .get(id);
}

export function readTelemetrySourceByName(
  database: DatabaseExecutor,
  name: string,
): TelemetrySourceRow | undefined {
  return database
    .prepare<[string], TelemetrySourceRow>(
      `SELECT id, name, current_machine_key_id, created_at, updated_at, disabled_at
       FROM telemetry_sources
       WHERE name = ?`,
    )
    .get(name);
}

export function readTelemetrySourceByCurrentMachineKeyId(
  database: DatabaseExecutor,
  keyId: string,
): TelemetrySourceRow | undefined {
  return database
    .prepare<[string], TelemetrySourceRow>(
      `SELECT id, name, current_machine_key_id, created_at, updated_at, disabled_at
       FROM telemetry_sources
       WHERE current_machine_key_id = ?`,
    )
    .get(keyId);
}

/** List only telemetry-owned source rows. Key descriptors are resolved by the service. */
export function listTelemetrySources(database: DatabaseExecutor): readonly TelemetrySourceRow[] {
  return database
    .prepare<[], TelemetrySourceRow>(
      `SELECT id, name, current_machine_key_id, created_at, updated_at, disabled_at
       FROM telemetry_sources
       ORDER BY created_at ASC, name ASC`,
    )
    .all();
}

export function listActiveTelemetrySources(
  database: DatabaseExecutor,
): readonly TelemetrySourceRow[] {
  return database
    .prepare<[], TelemetrySourceRow>(
      `SELECT id, name, current_machine_key_id, created_at, updated_at, disabled_at
       FROM telemetry_sources
       WHERE disabled_at IS NULL
       ORDER BY created_at ASC, name ASC`,
    )
    .all();
}

export function countTapInputsForSource(database: DatabaseExecutor, sourceId: string): number {
  return (
    database
      .prepare<[string], { readonly count: number }>(
        `SELECT COUNT(DISTINCT tap_id) AS count
         FROM tap_telemetry_inputs
         WHERE source_id = ?`,
      )
      .get(sourceId)?.count ?? 0
  );
}

/** Whether a source's mapping still gives any Equipment its readings. */
export function feedsEquipment(database: DatabaseExecutor, sourceId: string): boolean {
  return (
    database
      .prepare<[string], unknown>(
        "SELECT 1 FROM signal_mappings WHERE connection_id = ? AND equipment_id IS NOT NULL LIMIT 1",
      )
      .get(sourceId) !== undefined
  );
}

// --- Tap Authority ---

export function readTapTelemetryAuthority(
  database: DatabaseExecutor,
  tapId: string,
  role: TelemetryAuthorityRole,
): TapTelemetryAuthorityRow | undefined {
  return database
    .prepare<[string, string], TapTelemetryAuthorityRow>(
      `SELECT tap_id, role, source_id, changed_at
       FROM tap_telemetry_authority
       WHERE tap_id = ? AND role = ?`,
    )
    .get(tapId, role);
}

export function listTapTelemetryAuthoritiesForTap(
  database: DatabaseExecutor,
  tapId: string,
): readonly TapTelemetryAuthorityRow[] {
  return database
    .prepare<[string], TapTelemetryAuthorityRow>(
      `SELECT tap_id, role, source_id, changed_at
       FROM tap_telemetry_authority
       WHERE tap_id = ?`,
    )
    .all(tapId);
}

export function upsertTapTelemetryAuthority(
  database: DatabaseExecutor,
  tapId: string,
  role: TelemetryAuthorityRole,
  sourceId: string,
  changedAt: string,
): void {
  database
    .prepare<[string, string, string, string]>(
      `INSERT INTO tap_telemetry_authority (tap_id, role, source_id, changed_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(tap_id, role) DO UPDATE SET
         source_id = excluded.source_id,
         changed_at = excluded.changed_at`,
    )
    .run(tapId, role, sourceId, changedAt);
}

export function deleteTapTelemetryAuthority(
  database: DatabaseExecutor,
  tapId: string,
  role: TelemetryAuthorityRole,
): boolean {
  const result = database
    .prepare<[string, string]>(`DELETE FROM tap_telemetry_authority WHERE tap_id = ? AND role = ?`)
    .run(tapId, role);
  return result.changes > 0;
}

export function listTapTelemetryAuthorities(
  database: DatabaseExecutor,
): readonly TapTelemetryAuthorityRow[] {
  return database
    .prepare<[], TapTelemetryAuthorityRow>(
      `SELECT tap_id, role, source_id, changed_at
       FROM tap_telemetry_authority
       ORDER BY changed_at ASC, tap_id ASC, role ASC`,
    )
    .all();
}

/** Every choice of one Tap, or of all, first choices first. */
export function listTapInputRows(
  database: DatabaseExecutor,
  tapId: string | null = null,
): readonly TapTelemetryInputRow[] {
  return database
    .prepare<[string | null, string | null], TapTelemetryInputRow>(
      `SELECT tap_id, role, source_id
       FROM tap_telemetry_inputs
       WHERE ? IS NULL OR tap_id = ?
       ORDER BY tap_id, role, position`,
    )
    .all(tapId, tapId);
}

export function replaceTapInputs(
  database: DatabaseExecutor,
  tapId: string,
  role: TelemetryAuthorityRole,
  sourceIds: readonly string[],
  at: string,
): void {
  database
    .prepare<[string, string]>("DELETE FROM tap_telemetry_inputs WHERE tap_id = ? AND role = ?")
    .run(tapId, role);
  const insert = database.prepare<[string, string, number, string, string]>(
    `INSERT INTO tap_telemetry_inputs (tap_id, role, position, source_id, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const [index, sourceId] of sourceIds.entries())
    insert.run(tapId, role, index + 1, sourceId, at);
}

// --- Telemetry Settings ---

export function readTelemetrySettings(database: DatabaseExecutor): TelemetrySettingsRow {
  const row = database
    .prepare<[], TelemetrySettingsRow>(
      `SELECT
         id,
         max_batch_size,
         max_future_skew_seconds,
         reconnect_horizon_seconds,
         raw_retention_seconds,
         receipt_retention_seconds,
         rate_limit_samples_per_minute,
         rate_limit_burst_samples,
         updated_at
       FROM telemetry_settings
       WHERE id = 1`,
    )
    .get();

  if (!row) {
    throw new Error("telemetry_settings row 1 is missing");
  }
  return row;
}

export function updateTelemetrySettings(
  database: DatabaseExecutor,
  settings: {
    readonly max_batch_size: number;
    readonly max_future_skew_seconds: number;
    readonly reconnect_horizon_seconds: number;
    readonly raw_retention_seconds: number;
    readonly receipt_retention_seconds: number;
    readonly rate_limit_samples_per_minute: number;
    readonly rate_limit_burst_samples: number;
    readonly updated_at: string;
  },
): void {
  database
    .prepare<[number, number, number, number, number, number, number, string]>(
      `UPDATE telemetry_settings
       SET
         max_batch_size = ?,
         max_future_skew_seconds = ?,
         reconnect_horizon_seconds = ?,
         raw_retention_seconds = ?,
         receipt_retention_seconds = ?,
         rate_limit_samples_per_minute = ?,
         rate_limit_burst_samples = ?,
         updated_at = ?
       WHERE id = 1`,
    )
    .run(
      settings.max_batch_size,
      settings.max_future_skew_seconds,
      settings.reconnect_horizon_seconds,
      settings.raw_retention_seconds,
      settings.receipt_retention_seconds,
      settings.rate_limit_samples_per_minute,
      settings.rate_limit_burst_samples,
      settings.updated_at,
    );
}

export function readTelemetryRollupSettings(
  database: DatabaseExecutor,
): TelemetryRollupSettingsRow {
  const row = database
    .prepare<[], TelemetryRollupSettingsRow>(
      `SELECT hourly_retention_days, daily_retention_days, updated_at
       FROM telemetry_rollup_settings
       WHERE id = 1`,
    )
    .get();
  if (!row) throw new Error("telemetry_rollup_settings row 1 is missing");
  return row;
}

export function updateTelemetryRollupSettings(
  database: DatabaseExecutor,
  settings: TelemetryRollupSettingsRow,
): void {
  database
    .prepare<[number, number, string]>(
      `UPDATE telemetry_rollup_settings
       SET hourly_retention_days = ?, daily_retention_days = ?, updated_at = ?
       WHERE id = 1`,
    )
    .run(settings.hourly_retention_days, settings.daily_retention_days, settings.updated_at);
}

// --- Rollups ---

const ROLLUP_TABLES: Readonly<Record<TelemetryRollupResolution, string>> = {
  hourly: "telemetry_rollups_hourly",
  daily: "telemetry_rollups_daily",
};

/** Bucket width of each rollup resolution. Buckets are aligned to UTC. */
export const TELEMETRY_ROLLUP_BUCKET_MS: Readonly<Record<TelemetryRollupResolution, number>> = {
  hourly: 3_600_000,
  daily: 86_400_000,
};

/**
 * Merge one reading into its bucket. A reading measured before the bucket's latest one (a late
 * sample) still counts toward min, max, sum and count but does not replace `last_value`.
 */
export function mergeTelemetryRollup(
  database: DatabaseExecutor,
  resolution: TelemetryRollupResolution,
  reading: {
    readonly tapId: string;
    readonly metric: string;
    readonly value: number;
    readonly measuredAtEpochMs: number;
  },
): void {
  const bucketMs = TELEMETRY_ROLLUP_BUCKET_MS[resolution];
  const bucketStart = Math.floor(reading.measuredAtEpochMs / bucketMs) * bucketMs;
  database
    .prepare<[string, string, number, number, number, number, number, number]>(
      `INSERT INTO ${ROLLUP_TABLES[resolution]} (
         tap_id, metric, bucket_start_epoch_ms, min_value, max_value, sum_value, sample_count,
         last_value, last_measured_at_epoch_ms
       ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (tap_id, metric, bucket_start_epoch_ms) DO UPDATE SET
         min_value = min(min_value, excluded.min_value),
         max_value = max(max_value, excluded.max_value),
         sum_value = sum_value + excluded.sum_value,
         sample_count = sample_count + 1,
         last_value = CASE
           WHEN excluded.last_measured_at_epoch_ms >= last_measured_at_epoch_ms
             THEN excluded.last_value
           ELSE last_value
         END,
         last_measured_at_epoch_ms = max(last_measured_at_epoch_ms, excluded.last_measured_at_epoch_ms)`,
    )
    .run(
      reading.tapId,
      reading.metric,
      bucketStart,
      reading.value,
      reading.value,
      reading.value,
      reading.value,
      reading.measuredAtEpochMs,
    );
}

/** Delete at most one batch of buckets that start before the cutoff. */
export function pruneTelemetryRollupsOlderThan(
  database: DatabaseExecutor,
  resolution: TelemetryRollupResolution,
  cutoffEpochMs: number,
): number {
  const table = ROLLUP_TABLES[resolution];
  return database
    .prepare<[number]>(
      `DELETE FROM ${table}
       WHERE (tap_id, metric, bucket_start_epoch_ms) IN (
         SELECT tap_id, metric, bucket_start_epoch_ms
         FROM ${table}
         WHERE bucket_start_epoch_ms < ?
         ORDER BY bucket_start_epoch_ms ASC, tap_id ASC, metric ASC
         LIMIT ${TELEMETRY_PRUNE_BATCH_SIZE}
       )`,
    )
    .run(cutoffEpochMs).changes;
}

export function listTelemetryRollups(
  database: DatabaseExecutor,
  resolution: TelemetryRollupResolution,
  query: {
    readonly tapId: string;
    readonly metric: string;
    readonly fromEpochMs: number;
    readonly toEpochMs: number;
    readonly limit: number;
  },
): readonly TelemetryRollupRow[] {
  // Every bucket that overlaps the window, including the one that contains `from`.
  const bucketMs = TELEMETRY_ROLLUP_BUCKET_MS[resolution];
  const firstBucketStart = Math.floor(query.fromEpochMs / bucketMs) * bucketMs;
  return database
    .prepare<[string, string, number, number, number], TelemetryRollupRow>(
      `SELECT bucket_start_epoch_ms, min_value, max_value, sum_value, sample_count, last_value,
              last_measured_at_epoch_ms
       FROM ${ROLLUP_TABLES[resolution]}
       WHERE tap_id = ? AND metric = ? AND bucket_start_epoch_ms >= ? AND bucket_start_epoch_ms < ?
       ORDER BY bucket_start_epoch_ms ASC
       LIMIT ?`,
    )
    .all(query.tapId, query.metric, firstBucketStart, query.toEpochMs, query.limit);
}

// --- Ingest Receipts ---

export function readReceiptByClientSampleId(
  database: DatabaseExecutor,
  sourceId: string,
  clientSampleId: string,
): TelemetryIngestReceiptRow | undefined {
  return database
    .prepare<[string, string], TelemetryIngestReceiptRow>(
      `SELECT
         id,
         source_id,
         tap_id,
         identity_kind,
         client_sample_id,
         measured_at_epoch_ms,
         payload_digest,
         normalization_version,
         outcome,
         outcome_code,
         accepted_measurement_id,
         measured_at,
         received_at,
         processed_at
       FROM telemetry_ingest_receipts
       WHERE source_id = ? AND client_sample_id = ?`,
    )
    .get(sourceId, clientSampleId);
}

export function readReceiptByFallbackIdentity(
  database: DatabaseExecutor,
  sourceId: string,
  tapId: string,
  measuredAtEpochMs: number,
): TelemetryIngestReceiptRow | undefined {
  return database
    .prepare<[string, string, number], TelemetryIngestReceiptRow>(
      `SELECT
         id,
         source_id,
         tap_id,
         identity_kind,
         client_sample_id,
         measured_at_epoch_ms,
         payload_digest,
         normalization_version,
         outcome,
         outcome_code,
         accepted_measurement_id,
         measured_at,
         received_at,
         processed_at
       FROM telemetry_ingest_receipts
       WHERE source_id = ? AND tap_id = ? AND measured_at_epoch_ms = ? AND client_sample_id IS NULL`,
    )
    .get(sourceId, tapId, measuredAtEpochMs);
}

export function insertTelemetryReceipt(
  database: DatabaseExecutor,
  receipt: TelemetryIngestReceiptRow,
): void {
  database
    .prepare<
      [
        string,
        string,
        string,
        string,
        string | null,
        number,
        string,
        number,
        string,
        string,
        string | null,
        string,
        string,
        string,
      ]
    >(
      `INSERT INTO telemetry_ingest_receipts (
         id,
         source_id,
         tap_id,
         identity_kind,
         client_sample_id,
         measured_at_epoch_ms,
         payload_digest,
         normalization_version,
         outcome,
         outcome_code,
         accepted_measurement_id,
         measured_at,
         received_at,
         processed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      receipt.id,
      receipt.source_id,
      receipt.tap_id,
      receipt.identity_kind,
      receipt.client_sample_id,
      receipt.measured_at_epoch_ms,
      receipt.payload_digest,
      receipt.normalization_version,
      receipt.outcome,
      receipt.outcome_code,
      receipt.accepted_measurement_id,
      receipt.measured_at,
      receipt.received_at,
      receipt.processed_at,
    );
}

export function pruneReceiptsOlderThan(database: DatabaseExecutor, processedAtIso: string): number {
  const result = database
    .prepare<[string]>(
      `DELETE FROM telemetry_ingest_receipts
       WHERE id IN (
         SELECT id
         FROM telemetry_ingest_receipts
         WHERE processed_at < ?
         ORDER BY processed_at ASC, id ASC
         LIMIT ${TELEMETRY_PRUNE_BATCH_SIZE}
       )`,
    )
    .run(processedAtIso);
  return result.changes;
}

// --- Measurements ---

export function insertTelemetryMeasurement(
  database: DatabaseExecutor,
  measurement: TelemetryMeasurementRow,
): void {
  database
    .prepare<
      [
        string,
        string,
        string,
        string,
        number,
        string,
        number,
        string | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string | null,
        string,
      ]
    >(
      `INSERT INTO telemetry_measurements (
         id,
         source_id,
         tap_id,
         measured_at,
         measured_at_epoch_ms,
         received_at,
         normalization_version,
         primary_kind,
         total_mass_g,
         remaining_volume_ml,
         fill_percentage,
         temperature_c,
         captured_assignment_id,
         captured_fill_id,
         created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      measurement.id,
      measurement.source_id,
      measurement.tap_id,
      measurement.measured_at,
      measurement.measured_at_epoch_ms,
      measurement.received_at,
      measurement.normalization_version,
      measurement.primary_kind,
      measurement.total_mass_g,
      measurement.remaining_volume_ml,
      measurement.fill_percentage,
      measurement.temperature_c,
      measurement.captured_assignment_id,
      measurement.captured_fill_id,
      measurement.created_at,
    );
}

export function readMeasurementById(
  database: DatabaseExecutor,
  id: string,
): TelemetryMeasurementRow | undefined {
  return database
    .prepare<[string], TelemetryMeasurementRow>(
      `SELECT
         id,
         source_id,
         tap_id,
         measured_at,
         measured_at_epoch_ms,
         received_at,
         normalization_version,
         primary_kind,
         total_mass_g,
         remaining_volume_ml,
         fill_percentage,
         temperature_c,
         captured_assignment_id,
         captured_fill_id,
         created_at
       FROM telemetry_measurements
       WHERE id = ?`,
    )
    .get(id);
}

export function pruneMeasurementsOlderThan(
  database: DatabaseExecutor,
  createdAtIso: string,
): number {
  const result = database
    .prepare<[string]>(
      `DELETE FROM telemetry_measurements
       WHERE id IN (
         SELECT id
         FROM telemetry_measurements
         WHERE created_at < ?
         ORDER BY created_at ASC, id ASC
         LIMIT ${TELEMETRY_PRUNE_BATCH_SIZE}
       )`,
    )
    .run(createdAtIso);
  return result.changes;
}

// --- Readings ---

export function insertTelemetryReadings(
  database: DatabaseExecutor,
  measurementId: string,
  readings: readonly { readonly metric: string; readonly value: number }[],
): void {
  const statement = database.prepare<[string, string, number]>(
    `INSERT INTO telemetry_readings (measurement_id, metric, value) VALUES (?, ?, ?)`,
  );
  for (const { metric, value } of readings) statement.run(measurementId, metric, value);
}

/** Records a source/Tap's latest value of one metric. Older readings never replace newer ones. */
export function upsertSourceTapReading(
  database: DatabaseExecutor,
  reading: TelemetrySourceTapReadingRow,
): boolean {
  const result = database
    .prepare<
      [string, string, string, number, string | null, string | null, string, number, string]
    >(
      `INSERT INTO telemetry_source_tap_readings (
         source_id, tap_id, metric, value, measurement_id, captured_assignment_id, measured_at,
         measured_at_epoch_ms, received_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, tap_id, metric) DO UPDATE SET
         value = excluded.value,
         measurement_id = excluded.measurement_id,
         captured_assignment_id = excluded.captured_assignment_id,
         measured_at = excluded.measured_at,
         measured_at_epoch_ms = excluded.measured_at_epoch_ms,
         received_at = excluded.received_at
       WHERE excluded.measured_at_epoch_ms > telemetry_source_tap_readings.measured_at_epoch_ms`,
    )
    .run(
      reading.source_id,
      reading.tap_id,
      reading.metric,
      reading.value,
      reading.measurement_id,
      reading.captured_assignment_id,
      reading.measured_at,
      reading.measured_at_epoch_ms,
      reading.received_at,
    );
  return result.changes > 0;
}

export function readSourceTapReading(
  database: DatabaseExecutor,
  sourceId: string,
  tapId: string,
  metric: string,
): TelemetrySourceTapReadingRow | undefined {
  return database
    .prepare<[string, string, string], TelemetrySourceTapReadingRow>(
      `SELECT source_id, tap_id, metric, value, measurement_id, captured_assignment_id,
         measured_at, measured_at_epoch_ms, received_at
       FROM telemetry_source_tap_readings
       WHERE source_id = ? AND tap_id = ? AND metric = ?`,
    )
    .get(sourceId, tapId, metric);
}

/** The newest total weights a source sent for a Tap, in grams, oldest first. */
export function listRecentWeights(
  database: DatabaseExecutor,
  sourceId: string,
  tapId: string,
  limit: number,
): readonly { readonly grams: number; readonly receivedAt: string }[] {
  return database
    .prepare<[string, string, number], { readonly grams: number; readonly receivedAt: string }>(
      `SELECT total_mass_g AS grams, received_at AS receivedAt
       FROM telemetry_measurements
       WHERE tap_id = ? AND source_id = ? AND total_mass_g IS NOT NULL
       ORDER BY measured_at_epoch_ms DESC LIMIT ?`,
    )
    .all(tapId, sourceId, limit)
    .reverse();
}

/** The newest value of every metric a source has sent, for each Tap by number, newest first. */
export function listLatestSourceReadings(
  database: DatabaseExecutor,
  sourceId: string,
): readonly TelemetrySourceLatestReading[] {
  return database
    .prepare<[string], TelemetrySourceLatestReading>(
      `SELECT t.tap_number AS tapNumber, r.metric, r.value, r.received_at AS receivedAt
       FROM telemetry_source_tap_readings r
       JOIN taps t ON t.id = r.tap_id
       WHERE r.source_id = ?
       ORDER BY r.received_at DESC, t.tap_number, r.metric`,
    )
    .all(sourceId);
}

/** When a source's newest accepted reading for a Tap arrived, or null before the first. */
export function readLastReceivedAt(
  database: DatabaseExecutor,
  sourceId: string,
  tapId: string,
): string | null {
  return (
    database
      .prepare<[string, string], { readonly received_at: string | null }>(
        `SELECT MAX(received_at) AS received_at
         FROM telemetry_source_tap_readings WHERE source_id = ? AND tap_id = ?`,
      )
      .get(sourceId, tapId)?.received_at ?? null
  );
}

/** The newest accepted sample time for a source/Tap, across every metric. */
export function readSourceTapWatermark(
  database: DatabaseExecutor,
  sourceId: string,
  tapId: string,
): number | null {
  const row = database
    .prepare<[string, string], { readonly watermark: number | null }>(
      `SELECT MAX(measured_at_epoch_ms) AS watermark
       FROM telemetry_source_tap_readings
       WHERE source_id = ? AND tap_id = ?`,
    )
    .get(sourceId, tapId);
  return row?.watermark ?? null;
}

// --- Source Tap Status ---

export function readSourceTapStatus(
  database: DatabaseExecutor,
  sourceId: string,
  tapId: string,
): TelemetrySourceTapStatusRow | undefined {
  return database
    .prepare<[string, string], TelemetrySourceTapStatusRow>(
      `SELECT
         source_id,
         tap_id,
         latest_measurement_id,
         latest_measured_at,
         latest_measured_at_epoch_ms,
         latest_received_at,
         normalization_version,
         primary_kind,
         total_mass_g,
         remaining_volume_ml,
         fill_percentage,
         temperature_c,
         captured_assignment_id,
         captured_fill_id,
         updated_at
       FROM telemetry_source_tap_status
       WHERE source_id = ? AND tap_id = ?`,
    )
    .get(sourceId, tapId);
}

export function upsertSourceTapStatus(
  database: DatabaseExecutor,
  status: TelemetrySourceTapStatusRow,
): boolean {
  const result = database
    .prepare<
      [
        string,
        string,
        string | null,
        string,
        number,
        string,
        number,
        string,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string | null,
        string,
      ]
    >(
      `INSERT INTO telemetry_source_tap_status (
         source_id,
         tap_id,
         latest_measurement_id,
         latest_measured_at,
         latest_measured_at_epoch_ms,
         latest_received_at,
         normalization_version,
         primary_kind,
         total_mass_g,
         remaining_volume_ml,
         fill_percentage,
         temperature_c,
         captured_assignment_id,
         captured_fill_id,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, tap_id) DO UPDATE SET
         latest_measurement_id = excluded.latest_measurement_id,
         latest_measured_at = excluded.latest_measured_at,
         latest_measured_at_epoch_ms = excluded.latest_measured_at_epoch_ms,
         latest_received_at = excluded.latest_received_at,
         normalization_version = excluded.normalization_version,
         primary_kind = excluded.primary_kind,
         total_mass_g = excluded.total_mass_g,
         remaining_volume_ml = excluded.remaining_volume_ml,
         fill_percentage = excluded.fill_percentage,
         temperature_c = excluded.temperature_c,
         captured_assignment_id = excluded.captured_assignment_id,
         captured_fill_id = excluded.captured_fill_id,
         updated_at = excluded.updated_at
       WHERE excluded.latest_measured_at_epoch_ms > telemetry_source_tap_status.latest_measured_at_epoch_ms`,
    )
    .run(
      status.source_id,
      status.tap_id,
      status.latest_measurement_id,
      status.latest_measured_at,
      status.latest_measured_at_epoch_ms,
      status.latest_received_at,
      status.normalization_version,
      status.primary_kind,
      status.total_mass_g,
      status.remaining_volume_ml,
      status.fill_percentage,
      status.temperature_c,
      status.captured_assignment_id,
      status.captured_fill_id,
      status.updated_at,
    );
  return result.changes > 0;
}

export function listSourceTapStatusesForTap(
  database: DatabaseExecutor,
  tapId: string,
): readonly TelemetrySourceTapStatusRow[] {
  return database
    .prepare<[string], TelemetrySourceTapStatusRow>(
      `SELECT
         source_id,
         tap_id,
         latest_measurement_id,
         latest_measured_at,
         latest_measured_at_epoch_ms,
         latest_received_at,
         normalization_version,
         primary_kind,
         total_mass_g,
         remaining_volume_ml,
         fill_percentage,
         temperature_c,
         captured_assignment_id,
         captured_fill_id,
         updated_at
       FROM telemetry_source_tap_status
       WHERE tap_id = ?
       ORDER BY latest_measured_at_epoch_ms DESC`,
    )
    .all(tapId);
}

export function listAllSourceTapStatuses(
  database: DatabaseExecutor,
): readonly TelemetrySourceTapStatusRow[] {
  return database
    .prepare<[], TelemetrySourceTapStatusRow>(
      `SELECT
         source_id,
         tap_id,
         latest_measurement_id,
         latest_measured_at,
         latest_measured_at_epoch_ms,
         latest_received_at,
         normalization_version,
         primary_kind,
         total_mass_g,
         remaining_volume_ml,
         fill_percentage,
         temperature_c,
         captured_assignment_id,
         captured_fill_id,
         updated_at
       FROM telemetry_source_tap_status
       ORDER BY tap_id ASC, source_id ASC`,
    )
    .all();
}
