import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { isValidActivityPair } from "../activity/types.ts";
import type { ActivityCategory } from "../activity/types.ts";
import {
  SYSTEM_ACTIVITY_ENTITY_TYPES,
  SYSTEM_ACTIVITY_IDENTIFIED_ENTITY_TYPES,
  SYSTEM_ACTIVITY_PAGE_SIZE,
  type SystemActivityCursor,
  type SystemActivityEntityType,
  type SystemActivityFacts,
  type SystemActivityItem,
  type SystemDiagnosticCounts,
  type SystemStorageDiagnostics,
} from "./types.ts";

interface SafeActivityRow {
  readonly id: string;
  readonly occurred_at: string;
  readonly category: string;
  readonly action: string;
  readonly actor_type: string;
  readonly entity_type: string | null;
  readonly entity_id: string | null;
  readonly change: unknown;
  readonly transition: unknown;
  readonly role: unknown;
  readonly check_id: unknown;
  readonly severity: unknown;
  readonly maintenance_type: unknown;
  readonly enabled: unknown;
  readonly featured: unknown;
  readonly cleared: unknown;
  readonly failed: unknown;
  readonly active: unknown;
  readonly count: unknown;
  readonly synced: unknown;
  readonly volume_ml: unknown;
  readonly tap_number: unknown;
  readonly target_tap_number: unknown;
  readonly keg_number: unknown;
  readonly beverage_name: unknown;
  readonly name: unknown;
  readonly previous_name: unknown;
  readonly record_exists: number;
}

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function canonicalTimestamp(value: string): boolean {
  return Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function safeInteger(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("System diagnostic count is invalid");
  return value;
}

function code(value: unknown): string | null {
  return typeof value === "string" && CODE.test(value) ? value : null;
}
function flag(value: unknown): boolean | null {
  return value === 1 ? true : value === 0 ? false : null;
}
function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function recordName(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function projectFacts(row: SafeActivityRow): SystemActivityFacts {
  return {
    change: code(row.change),
    transition: code(row.transition),
    role: code(row.role),
    checkId: code(row.check_id),
    severity: code(row.severity),
    maintenanceType: code(row.maintenance_type),
    enabled: flag(row.enabled),
    featured: flag(row.featured),
    cleared: flag(row.cleared),
    failed: flag(row.failed),
    active: flag(row.active),
    count: amount(row.count),
    synced: amount(row.synced),
    volumeMl: amount(row.volume_ml),
    tapNumber: amount(row.tap_number),
    targetTapNumber: amount(row.target_tap_number),
    kegNumber: amount(row.keg_number),
    beverageName: recordName(row.beverage_name),
    name: recordName(row.name),
    previousName: recordName(row.previous_name),
    exists: row.record_exists === 1,
  };
}

function projectActivity(row: SafeActivityRow): SystemActivityItem {
  if (
    !UUID.test(row.id) ||
    !canonicalTimestamp(row.occurred_at) ||
    !isValidActivityPair(row.category, row.action)
  )
    throw new Error("Stored System Activity projection is invalid");
  const actorType = row.actor_type;
  if (
    actorType !== "admin" &&
    actorType !== "operator" &&
    actorType !== "system" &&
    actorType !== "machine"
  )
    throw new Error("Stored System Activity actor is invalid");
  const entityType =
    row.entity_type !== null &&
    (SYSTEM_ACTIVITY_ENTITY_TYPES as readonly string[]).includes(row.entity_type)
      ? (row.entity_type as SystemActivityEntityType)
      : null;
  return {
    id: row.id,
    occurredAt: row.occurred_at,
    category: row.category as ActivityCategory,
    action: row.action,
    actorType,
    entityType,
    entityId:
      entityType !== null &&
      (SYSTEM_ACTIVITY_IDENTIFIED_ENTITY_TYPES as readonly string[]).includes(entityType) &&
      row.entity_id !== null &&
      UUID.test(row.entity_id)
        ? row.entity_id
        : null,
    facts: projectFacts(row),
  };
}

/**
 * Select only presentation-safe columns, the named details below and the names of the records an
 * entry is about; never load whole Activity details, typed reasons or session identifiers.
 */
export function readSystemActivityPageRows(
  database: DatabaseExecutor,
  query: {
    readonly category?: ActivityCategory;
    readonly cursor?: SystemActivityCursor;
    /** Only entries recorded against this Tap (the Tap page's History tab). */
    readonly tapId?: string;
  },
): SystemActivityItem[] {
  const category = query.category ?? null;
  const occurredAt = query.cursor?.occurredAt ?? null;
  const id = query.cursor?.id ?? null;
  const tapId = query.tapId ?? null;
  return database
    .prepare<
      [
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        number,
      ],
      SafeActivityRow
    >(
      `WITH page AS (
       SELECT id, occurred_at, category, action, actor_type, entity_type, entity_id,
         CASE WHEN json_valid(details_json) THEN details_json END AS d
       FROM activity_log
       WHERE (? IS NULL OR category = ?)
         AND (? IS NULL OR (entity_type = 'tap' AND entity_id = ?))
         AND (? IS NULL OR occurred_at < ? OR (occurred_at = ? AND id < ?))
       ORDER BY occurred_at DESC, id DESC LIMIT ?
     ), refs AS (
       SELECT page.*,
         COALESCE(json_extract(d, '$.fill_id'), CASE entity_type WHEN 'fill' THEN entity_id END) AS fill_ref,
         COALESCE(json_extract(d, '$.tap_id'), CASE
           WHEN entity_type IN ('tap', 'tap_detector_override', 'tap_card_display_override', 'health_tap_override')
             THEN entity_id
           WHEN entity_type = 'health_incident'
             THEN (SELECT tap_id FROM health_incidents WHERE health_incidents.id = page.entity_id)
         END) AS tap_ref
       FROM page
     )
     SELECT refs.id, refs.occurred_at, refs.category, refs.action, refs.actor_type,
       refs.entity_type, refs.entity_id,
       json_extract(d, '$.change') AS change,
       json_extract(d, '$.transition') AS transition,
       json_extract(d, '$.role') AS role,
       json_extract(d, '$.check_id') AS check_id,
       json_extract(d, '$.severity') AS severity,
       CASE refs.entity_type WHEN 'tap_line_maintenance' THEN json_extract(d, '$.maintenance_type') END AS maintenance_type,
       json_extract(d, '$.enabled') AS enabled,
       json_extract(d, '$.featured') AS featured,
       json_extract(d, '$.cleared') AS cleared,
       CASE WHEN refs.entity_type = 'brewfather_account'
         THEN json_type(d, '$.error') IS NOT NULL OR COALESCE(json_extract(d, '$.linked_errors'), 0) > 0
       END AS failed,
       CASE
         WHEN json_type(d, '$.to') IS NOT NULL THEN json_extract(d, '$.to') = 'active'
         WHEN json_type(d, '$.role') IS NOT NULL THEN json_extract(d, '$.newSourceId') IS NOT NULL
       END AS active,
       json_extract(d, '$.count') AS count,
       json_extract(d, '$.linked_synced') AS synced,
       COALESCE(json_extract(d, '$.volume_ml'), json_extract(d, '$.pour_size_ml'),
         json_extract(d, '$.serving_size_ml')) AS volume_ml,
       COALESCE(tap.tap_number, json_extract(d, '$.tap_number'), json_extract(d, '$.tapNumber')) AS tap_number,
       target.tap_number AS target_tap_number,
       COALESCE(keg.keg_number, json_extract(d, '$.keg_number')) AS keg_number,
       COALESCE(
         CASE
           WHEN beverage.ownership_type = 'custom' THEN custom.name
           WHEN presentation.override_name_present = 1 AND presentation.name IS NOT NULL
             THEN presentation.name
           ELSE brewfather.name
         END,
         CASE WHEN refs.entity_type = 'beverage' THEN json_extract(d, '$.name') END
       ) AS beverage_name,
       CASE refs.entity_type
         WHEN 'telemetry_source' THEN COALESCE(
           json_extract(d, '$.newName'),
           (SELECT name FROM telemetry_sources WHERE telemetry_sources.id = refs.entity_id),
           json_extract(d, '$.name'))
         WHEN 'outbound_destination' THEN
           (SELECT label FROM outbound_destinations WHERE outbound_destinations.id = refs.entity_id)
         WHEN 'read_client' THEN
           (SELECT name FROM read_clients WHERE read_clients.connection_id = refs.entity_id)
         WHEN 'equipment' THEN COALESCE(
           (SELECT name FROM equipment WHERE equipment.id = refs.entity_id),
           json_extract(d, '$.name'))
         WHEN 'health_incident' THEN
           (SELECT name FROM equipment WHERE equipment.id =
             (SELECT equipment_id FROM health_incidents WHERE health_incidents.id = refs.entity_id))
         WHEN 'detector_arbitration_group' THEN
           (SELECT name FROM detector_arbitration_groups WHERE detector_arbitration_groups.id = refs.entity_id)
         WHEN 'tap' THEN
           (SELECT name FROM telemetry_sources WHERE telemetry_sources.id = json_extract(d, '$.newSourceId'))
       END AS name,
       (SELECT name FROM telemetry_sources
         WHERE telemetry_sources.id = json_extract(d, '$.previousSourceId')) AS previous_name,
       COALESCE(CASE refs.entity_type
         WHEN 'tap' THEN tap.id
         WHEN 'fill' THEN fill.id
         WHEN 'keg' THEN keg.id
         WHEN 'beverage' THEN beverage.id
         WHEN 'equipment' THEN (SELECT id FROM equipment WHERE equipment.id = refs.entity_id)
       END = refs.entity_id, 0) AS record_exists
     FROM refs
     LEFT JOIN fills AS fill ON fill.id = refs.fill_ref
     LEFT JOIN taps AS tap ON tap.id = refs.tap_ref
     LEFT JOIN taps AS target ON target.id = json_extract(d, '$.target_tap_id')
     LEFT JOIN kegs AS keg ON keg.id = COALESCE(json_extract(d, '$.keg_id'), fill.keg_id,
       CASE refs.entity_type WHEN 'keg' THEN refs.entity_id END)
     LEFT JOIN beverages AS beverage ON beverage.id = COALESCE(json_extract(d, '$.beverage_id'),
       fill.beverage_id, CASE refs.entity_type WHEN 'beverage' THEN refs.entity_id END)
     LEFT JOIN custom_beverage_profiles AS custom ON custom.beverage_id = beverage.id
     LEFT JOIN brewfather_source_profiles AS brewfather ON brewfather.beverage_id = beverage.id
     LEFT JOIN brewfather_presentation_overrides AS presentation
       ON presentation.beverage_id = beverage.id
     ORDER BY refs.occurred_at DESC, refs.id DESC`,
    )
    .all(
      category,
      category,
      tapId,
      tapId,
      occurredAt,
      occurredAt,
      occurredAt,
      id,
      SYSTEM_ACTIVITY_PAGE_SIZE + 1,
    )
    .map(projectActivity);
}

/** Fixed aggregate queries and storage metadata, with no config, filenames or raw records. */
export function readSystemDiagnostics(database: DatabaseExecutor): {
  readonly counts: SystemDiagnosticCounts;
  readonly storage: SystemStorageDiagnostics;
} {
  const row = database
    .prepare<[], SystemDiagnosticCounts>(
      `SELECT
       (SELECT count(*) FROM activity_log) AS activity,
       (SELECT count(*) FROM telemetry_measurements) AS rawTelemetry,
       (SELECT count(*) FROM telemetry_ingest_receipts) AS ingestReceipts,
       (SELECT count(*) FROM telemetry_rollups_hourly)
         + (SELECT count(*) FROM telemetry_rollups_daily) AS telemetryRollups,
       (SELECT count(*) FROM outbound_deliveries WHERE state = 'pending') AS outboxPending,
       (SELECT count(*) FROM outbound_deliveries WHERE state = 'leased') AS outboxLeased,
       (SELECT count(*) FROM outbound_deliveries WHERE state = 'retry') AS outboxRetry,
       (SELECT count(*) FROM outbound_deliveries WHERE state IN ('succeeded', 'terminal', 'dismissed')) AS outboxTerminal,
       (SELECT count(*) FROM admin_sessions) AS sessions`,
    )
    .get();
  if (row === undefined) throw new Error("System diagnostic counts are unavailable");
  return {
    counts: {
      activity: safeInteger(row.activity),
      rawTelemetry: safeInteger(row.rawTelemetry),
      ingestReceipts: safeInteger(row.ingestReceipts),
      telemetryRollups: safeInteger(row.telemetryRollups),
      outboxPending: safeInteger(row.outboxPending),
      outboxLeased: safeInteger(row.outboxLeased),
      outboxRetry: safeInteger(row.outboxRetry),
      outboxTerminal: safeInteger(row.outboxTerminal),
      sessions: safeInteger(row.sessions),
    },
    storage: {
      schemaVersion: safeInteger(database.pragma<number>("user_version", { simple: true })),
      pageCount: safeInteger(database.pragma<number>("page_count", { simple: true })),
      freePageCount: safeInteger(database.pragma<number>("freelist_count", { simple: true })),
      pageSizeBytes: safeInteger(database.pragma<number>("page_size", { simple: true })),
    },
  };
}
