import { createHash, randomUUID } from "node:crypto";

import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { appendActivity } from "../activity/operations.ts";
import { createEventEnvelope, serializeEventEnvelope } from "../events/envelope.ts";
import { getEventDefinition } from "../events/types.ts";
import type { EventEnvelope, EventEnvelopeInput, EventType } from "../events/types.ts";
import { canonicalizeJson } from "../../infrastructure/canonical-json.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAFE_TEXT = /^[^\u0000-\u001f\u007f]*$/u;
const MAX_TARGETS = 32;
const MAX_PRUNE_BATCH = 100;
const DEFAULT_GLOBAL_ROWS = 10_000;
const DEFAULT_GLOBAL_BYTES = 64 * 1024 * 1024;
const DEFAULT_DESTINATION_ROWS = 2_000;
const DEFAULT_DESTINATION_BYTES = 16 * 1024 * 1024;
const MAX_ENVELOPE_BYTES = 16_384;
const MAX_ERROR_BYTES = 120;
const MAX_CYCLE_ATTEMPTS = 1_000;
const ACTIVE_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const MAX_RETRY_BACKOFF_MS = 3_600_000;

export interface OutboundDestinationDescriptor {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OutboundDestinationVersionDescriptor {
  readonly id: string;
  readonly destinationId: string;
  readonly versionNumber: number;
  readonly createdAt: string;
}

export interface DestinationInput {
  readonly id?: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly createdAt?: Date | string;
}

export interface DestinationVersionInput {
  readonly id?: string;
  readonly destinationId: string;
  readonly versionNumber: number;
  readonly createdAt?: Date | string;
}

export interface OutboxTarget {
  readonly destinationId: string;
  readonly destinationVersionId: string;
}

export interface OutboxIntent {
  readonly event: EventEnvelopeInput | EventEnvelope;
  readonly coalescingKey?: string;
  readonly targets?: readonly OutboxTarget[];
}

export interface OutboxQuotaOptions {
  readonly globalMaxRows?: number;
  readonly globalMaxBytes?: number;
  readonly destinationMaxRows?: number;
  readonly destinationMaxBytes?: number;
  readonly pruneBatch?: number;
}

export interface OutboxClockOptions {
  readonly now?: () => Date;
  readonly idFactory?: () => string;
}

export interface MutateAndAdmitOptions extends OutboxQuotaOptions, OutboxClockOptions {}

export type QueueResult =
  | {
      readonly status: "queued";
      readonly eventId: string;
      readonly pruned: number;
      readonly coalesced: boolean;
    }
  | {
      readonly status: "not_queued_capacity";
      readonly pruned: number;
      readonly coalesced: boolean;
    };

export interface DeliveryClaim {
  readonly deliveryId: string;
  readonly eventId: string;
  readonly destinationId: string;
  readonly destinationVersionId: string;
  readonly state: "leased";
  readonly attemptCount: number;
  readonly cycleAttemptCount: number;
  readonly activeFailureStartedAt: string | null;
  readonly lastAttemptAt: string | null;
  readonly revision: number;
  readonly leaseOwner: string;
  readonly leaseExpiresAt: string;
  readonly envelope: EventEnvelope;
  readonly envelopeJson: string;
}

export interface DeliveryResultInput {
  readonly deliveryId: string;
  readonly owner: string;
  readonly revision: number;
  readonly outcome: "success" | "retry" | "failure" | "permanent";
  readonly errorCode?: string;
  readonly now?: Date | string;
}

export interface OverflowIncident {
  readonly slot: number;
  readonly isCatchall: boolean;
  readonly incidentKey: string | null;
  readonly destinationId: string | null;
  readonly eventType: string | null;
  readonly state: "empty" | "open" | "recovered";
  readonly firstAt: string | null;
  readonly lastAt: string | null;
  readonly omittedCount: number;
  readonly representative: Readonly<Record<string, unknown>> | null;
}

function invalid(field: string, reason: string): TypeError {
  return new TypeError(`Invalid outbox ${field}: ${reason}`);
}

function uuid(value: string | undefined, field: string, factory: () => string): string {
  const result = value ?? factory();
  if (!UUID.test(result)) throw invalid(field, "must be a canonical UUID");
  return result;
}

function boundedText(value: string, field: string, maxBytes: number): string {
  if (typeof value !== "string" || value.length === 0)
    throw invalid(field, "must be non-empty text");
  if (!SAFE_TEXT.test(value) || Buffer.byteLength(value, "utf8") > maxBytes) {
    throw invalid(field, `must be printable UTF-8 text of at most ${maxBytes} bytes`);
  }
  return value;
}

function canonicalTime(value: Date | string | undefined, now: () => Date): string {
  const date =
    value === undefined
      ? now()
      : value instanceof Date
        ? new Date(value.getTime())
        : new Date(value);
  if (Number.isNaN(date.getTime())) throw invalid("time", "must be valid");
  const result = date.toISOString();
  if (typeof value === "string" && value !== result) throw invalid("time", "must be canonical UTC");
  return result;
}

function positiveInteger(value: number, field: string, maximum?: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || (maximum !== undefined && value > maximum)) {
    throw invalid(field, "must be a bounded positive integer");
  }
  return value;
}

function normalizeQuota(options: OutboxQuotaOptions): Required<OutboxQuotaOptions> {
  const globalMaxRows = options.globalMaxRows ?? DEFAULT_GLOBAL_ROWS;
  const globalMaxBytes = options.globalMaxBytes ?? DEFAULT_GLOBAL_BYTES;
  const destinationMaxRows = options.destinationMaxRows ?? DEFAULT_DESTINATION_ROWS;
  const destinationMaxBytes = options.destinationMaxBytes ?? DEFAULT_DESTINATION_BYTES;
  const pruneBatch = options.pruneBatch ?? MAX_PRUNE_BATCH;
  positiveInteger(globalMaxRows, "globalMaxRows", DEFAULT_GLOBAL_ROWS);
  positiveInteger(globalMaxBytes, "globalMaxBytes", DEFAULT_GLOBAL_BYTES);
  positiveInteger(destinationMaxRows, "destinationMaxRows", DEFAULT_DESTINATION_ROWS);
  positiveInteger(destinationMaxBytes, "destinationMaxBytes", DEFAULT_DESTINATION_BYTES);
  positiveInteger(pruneBatch, "pruneBatch", MAX_PRUNE_BATCH);
  return { globalMaxRows, globalMaxBytes, destinationMaxRows, destinationMaxBytes, pruneBatch };
}

function targetKey(target: OutboxTarget): string {
  return `${target.destinationId}\u0000${target.destinationVersionId}`;
}

function normalizeTargets(intent: OutboxIntent): OutboxTarget[] {
  const source = intent.targets ?? [];
  if (!Array.isArray(source) || source.length === 0 || source.length > MAX_TARGETS) {
    throw invalid("targets", "must contain between 1 and 32 destinations");
  }
  const targets = (source as readonly unknown[]).map((raw, index) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw invalid(`targets[${index}]`, "must be an object");
    }
    const target = raw as Record<string, unknown>;
    const keys = Object.keys(target).sort();
    if (keys.some((key) => key !== "destinationId" && key !== "destinationVersionId")) {
      throw invalid(`targets[${index}]`, "contains unknown fields");
    }
    if (typeof target.destinationId !== "string") {
      throw invalid(`targets[${index}].destinationId`, "must be a canonical UUID");
    }
    const destinationId = uuid(target.destinationId, `targets[${index}].destinationId`, () => "");
    const versionId = target.destinationVersionId;
    if (typeof versionId !== "string") {
      throw invalid(`targets[${index}].destinationVersionId`, "must be a canonical UUID");
    }
    const destinationVersionId = uuid(
      versionId,
      `targets[${index}].destinationVersionId`,
      () => "",
    );
    return { destinationId, destinationVersionId };
  });
  const keys = new Set(targets.map(targetKey));
  if (keys.size !== targets.length) throw invalid("targets", "must not contain duplicates");
  if (new Set(targets.map((target) => target.destinationId)).size !== targets.length) {
    throw invalid("targets", "must contain each destination only once");
  }
  return targets;
}

function envelopeInput(intent: OutboxIntent): EventEnvelopeInput {
  const allowed = new Set(["event", "coalescingKey", "targets"]);
  if (Object.keys(intent).some((key) => !allowed.has(key))) {
    throw invalid("intent", "contains unknown fields");
  }
  const direct = intent.event;
  if (direct === undefined) throw invalid("event", "is required");
  const key = intent.coalescingKey;
  return key === undefined ? direct : { ...direct, coalescing_key: key };
}

function buildEnvelope(
  intent: OutboxIntent,
  options: OutboxClockOptions,
): { envelope: EventEnvelope; json: string; bytes: number } {
  const input = envelopeInput(intent);
  const direct = intent.event;
  if (
    direct !== undefined &&
    typeof direct === "object" &&
    direct !== null &&
    Object.hasOwn(direct, "schema_version")
  ) {
    const json = serializeEventEnvelope(direct as EventEnvelope);
    const envelope = JSON.parse(json) as EventEnvelope;
    const definition = getEventDefinition(envelope.event_type);
    const key = getCoalescingKey(intent);
    if (
      definition === undefined ||
      (definition.requiresCoalescingKey && key === undefined) ||
      (!definition.requiresCoalescingKey && key !== undefined)
    ) {
      throw invalid("coalescingKey", "does not match the registered event contract");
    }
    const bytes = Buffer.byteLength(json, "utf8");
    return { envelope, json, bytes };
  }
  const buildOptions: { now?: () => Date; idFactory?: () => string; eventId?: string } = {};
  if (options.now !== undefined) buildOptions.now = options.now;
  if (options.idFactory !== undefined) buildOptions.idFactory = options.idFactory;
  const envelope = createEventEnvelope(input, buildOptions);
  const json = serializeEventEnvelope(envelope);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes < 1 || bytes > MAX_ENVELOPE_BYTES) throw invalid("envelope", "exceeds byte limit");
  return { envelope, json, bytes };
}

function assertDestinationExists(database: DatabaseExecutor, target: OutboxTarget): void {
  const row = database
    .prepare<[string, string], { readonly destination_id: string }>(
      `SELECT d.id AS destination_id
       FROM outbound_destinations d
       JOIN outbound_destination_versions v ON v.destination_id = d.id
       WHERE d.id = ? AND v.id = ? AND d.enabled = 1`,
    )
    .get(target.destinationId, target.destinationVersionId);
  if (row === undefined) throw new Error("Outbox destination or immutable version is missing");
}

function pruneTerminal(database: DatabaseExecutor, batchSize: number): number {
  const result = database
    .prepare<[number]>(
      `DELETE FROM outbound_deliveries
       WHERE id IN (
         SELECT id FROM outbound_deliveries
         WHERE state IN ('succeeded', 'terminal', 'dismissed')
         ORDER BY terminal_at ASC, id ASC
         LIMIT ?
       )`,
    )
    .run(batchSize);
  // Events left without deliveries get their own batch so they cannot accumulate under pressure.
  const events = database
    .prepare<[number]>(
      `DELETE FROM outbound_events
       WHERE id IN (
         SELECT e.id FROM outbound_events e
         WHERE NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.event_id = e.id)
         ORDER BY e.created_at ASC, e.id ASC LIMIT ?
       )`,
    )
    .run(batchSize);
  return result.changes + events.changes;
}

export interface TerminalOutboxPruneResult {
  readonly deliveries: number;
  readonly events: number;
  readonly versions: number;
}

export interface OutboxRetentionSettings {
  readonly retentionDays: number;
  readonly revision: number;
  readonly updatedAt: string;
}

export function readOutboxRetentionSettings(database: DatabaseExecutor): OutboxRetentionSettings {
  const row = database
    .prepare<[], { retention_days: number; revision: number; updated_at: string }>(
      "SELECT retention_days, revision, updated_at FROM outbox_retention WHERE id = 1",
    )
    .get();
  if (
    row === undefined ||
    !Number.isSafeInteger(row.retention_days) ||
    row.retention_days < 1 ||
    row.retention_days > 3_650 ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0
  )
    throw new Error("Outbox retention settings are invalid");
  const updatedAt = canonicalTime(row.updated_at, () => new Date());
  return { retentionDays: row.retention_days, revision: row.revision, updatedAt };
}

/** Update the feature-owned singleton without taking transaction ownership. */
export function updateOutboxRetentionSettings(
  database: DatabaseExecutor,
  retentionDays: number,
  updatedAt: string,
): OutboxRetentionSettings {
  positiveInteger(retentionDays, "retentionDays", 3_650);
  const timestamp = canonicalTime(updatedAt, () => new Date());
  const current = readOutboxRetentionSettings(database);
  if (current.retentionDays === retentionDays) return current;
  database
    .prepare<[number, string]>(
      "UPDATE outbox_retention SET retention_days = ?, revision = revision + 1, updated_at = ? WHERE id = 1",
    )
    .run(retentionDays, timestamp);
  return readOutboxRetentionSettings(database);
}

/**
 * One deterministic retention batch with a shared cap across deliveries,
 * orphan events and obsolete versions. Active deliveries and the currently
 * configured destination version always protect their referenced data.
 * Version-scoped secrets also retain the ownership metadata needed by
 * OutboundService to remove them during explicit destination retirement.
 */
export function pruneTerminalOutbox(
  database: DatabaseExecutor,
  cutoff: Date | string,
  limit = MAX_PRUNE_BATCH,
): TerminalOutboxPruneResult {
  const timestamp = canonicalTime(cutoff, () => new Date());
  positiveInteger(limit, "terminal retention limit", MAX_PRUNE_BATCH);
  return database.withTransaction(() => {
    const deliveries = database
      .prepare<[string, string, number]>(
        `DELETE FROM outbound_deliveries WHERE id IN (
           SELECT id FROM outbound_deliveries
           WHERE state IN ('succeeded', 'terminal', 'dismissed')
             AND terminal_at < ? AND updated_at < ?
             AND lease_owner IS NULL AND lease_expires_at IS NULL
           ORDER BY terminal_at ASC, id ASC LIMIT ?
         )`,
      )
      .run(timestamp, timestamp, limit).changes;
    let remaining = limit - deliveries;
    if (remaining === 0) return { deliveries, events: 0, versions: 0 };
    const events = database
      .prepare<[string, number]>(
        `DELETE FROM outbound_events WHERE id IN (
           SELECT e.id FROM outbound_events e
           WHERE e.created_at < ?
             AND NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.event_id = e.id)
           ORDER BY e.created_at ASC, e.id ASC LIMIT ?
         )`,
      )
      .run(timestamp, remaining).changes;
    remaining -= events;
    if (remaining === 0) return { deliveries, events, versions: 0 };
    const versions = database
      .prepare<[string, number]>(
        `DELETE FROM outbound_destination_versions WHERE id IN (
           SELECT v.id FROM outbound_destination_versions v
           WHERE v.created_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM outbound_deliveries d WHERE d.destination_version_id = v.id
             )
             AND NOT EXISTS (
               SELECT 1 FROM outbound_destination_profiles p WHERE p.current_version_id = v.id
             )
             AND NOT EXISTS (
               SELECT 1 FROM encrypted_secrets s
               WHERE s.integration_type = 'outbound' AND s.record_id = v.id
             )
           ORDER BY v.created_at ASC, v.id ASC LIMIT ?
         )`,
      )
      .run(timestamp, remaining).changes;
    return { deliveries, events, versions };
  });
}

function findCoalescibleEvent(
  database: DatabaseExecutor,
  eventType: EventType,
  coalescingKey: string,
  targets: readonly OutboxTarget[],
): string | undefined {
  // Only unattempted events qualify; filtering in SQL keeps retained history out of this loop.
  // Pending deliveries never hold a lease (schema CHECK).
  const rows = database
    .prepare<[string, string], { readonly event_id: string }>(
      `SELECT e.id AS event_id
       FROM outbound_events e
       WHERE e.event_type = ?
         AND e.coalescing_key = ?
         AND EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.event_id = e.id)
         AND NOT EXISTS (
           SELECT 1 FROM outbound_deliveries d
           WHERE d.event_id = e.id AND (d.state <> 'pending' OR d.attempt_count <> 0)
         )
       ORDER BY e.created_at ASC, e.id ASC`,
    )
    .all(eventType, coalescingKey);
  const wanted = new Set(targets.map(targetKey));
  for (const row of rows) {
    const deliveries = database
      .prepare<
        [string],
        { readonly destination_id: string; readonly destination_version_id: string }
      >("SELECT destination_id, destination_version_id FROM outbound_deliveries WHERE event_id = ?")
      .all(row.event_id);
    if (deliveries.length !== wanted.size) continue;
    const actual = new Set(
      deliveries.map((item) => `${item.destination_id}\u0000${item.destination_version_id}`),
    );
    if (actual.size === wanted.size && [...actual].every((key) => wanted.has(key)))
      return row.event_id;
  }
  return undefined;
}

function deleteEvent(database: DatabaseExecutor, eventId: string): void {
  database.prepare<[string]>("DELETE FROM outbound_events WHERE id = ?").run(eventId);
}

function usage(database: DatabaseExecutor): {
  rows: number;
  bytes: number;
  destination: Map<string, { rows: number; bytes: number }>;
} {
  const global = database
    .prepare<[], { readonly rows: number; readonly bytes: number }>(
      `SELECT
         (SELECT count(*) FROM outbound_events) + (SELECT count(*) FROM outbound_deliveries) AS rows,
         (SELECT coalesce(sum(envelope_bytes), 0) FROM outbound_events) +
         (SELECT coalesce(sum(envelope_bytes), 0) FROM outbound_deliveries) AS bytes`,
    )
    .get();
  if (global === undefined) throw new Error("Unable to read outbox usage");
  const destination = new Map<string, { rows: number; bytes: number }>();
  for (const row of database
    .prepare<
      [],
      { readonly destination_id: string; readonly rows: number; readonly bytes: number }
    >(
      `SELECT destination_id, count(*) AS rows, coalesce(sum(envelope_bytes), 0) AS bytes
     FROM outbound_deliveries GROUP BY destination_id`,
    )
    .all()) {
    destination.set(row.destination_id, { rows: row.rows, bytes: row.bytes });
  }
  return { rows: global.rows, bytes: global.bytes, destination };
}

function incidentKey(eventType: string, targets: readonly OutboxTarget[]): string {
  const ids = [...new Set(targets.map((target) => target.destinationId))].sort();
  return createHash("sha256")
    .update(`${eventType}\n${ids.join("\n")}`, "utf8")
    .digest("hex");
}

function representative(event: EventEnvelope, targets: readonly OutboxTarget[]): string {
  return canonicalizeJson(
    {
      event_type: event.event_type,
      destination_ids: [...new Set(targets.map((target) => target.destinationId))].sort(),
      representative_event_id: event.event_id,
    },
    { maxBytes: 1_024, maxKeys: 4, maxDepth: 2 },
  );
}

function recordCapacityIncident(
  database: DatabaseExecutor,
  event: EventEnvelope,
  targets: readonly OutboxTarget[],
  now: string,
): void {
  const key = incidentKey(event.event_type, targets);
  const normal = database
    .prepare<[string], { readonly slot: number }>(
      "SELECT slot FROM outbox_overflow_incidents WHERE incident_key = ? AND slot < 15",
    )
    .get(key);
  let slot = normal?.slot;
  if (slot === undefined) {
    slot = database
      .prepare<[], { readonly slot: number }>(
        "SELECT slot FROM outbox_overflow_incidents WHERE state IN ('empty', 'recovered') AND slot < 15 ORDER BY slot LIMIT 1",
      )
      .get()?.slot;
  }
  const isCatchall = slot === undefined;
  const selectedSlot = slot ?? 15;
  const rep = representative(event, targets);
  const existing = database
    .prepare<
      [number],
      { readonly omitted_count: number; readonly state: string; readonly first_at: string | null }
    >("SELECT omitted_count, state, first_at FROM outbox_overflow_incidents WHERE slot = ?")
    .get(selectedSlot);
  if (existing === undefined) throw new Error("Outbox overflow incident slots are missing");
  const continuing = existing.state === "open";
  database
    .prepare<[string, string | null, string | null, string, string, number, string, number]>(
      `UPDATE outbox_overflow_incidents
       SET incident_key = ?, destination_id = ?, event_type = ?, state = 'open',
           first_at = ?, last_at = ?, omitted_count = ?, representative_json = ?
       WHERE slot = ?`,
    )
    .run(
      isCatchall ? "catchall" : key,
      isCatchall ? null : (targets[0]?.destinationId ?? null),
      isCatchall ? null : event.event_type,
      continuing ? (existing.first_at ?? now) : now,
      now,
      continuing ? existing.omitted_count + 1 : 1,
      rep,
      selectedSlot,
    );
  const degradation = database
    .prepare<[], { readonly state: string }>("SELECT state FROM outbox_degradation WHERE id = 1")
    .get();
  if (degradation?.state === "healthy") {
    database
      .prepare<[string]>(
        "UPDATE outbox_degradation SET state = 'degraded', opened_at = ?, recovered_at = NULL, revision = revision + 1 WHERE id = 1",
      )
      .run(now);
    appendActivity(database, {
      category: "outbox",
      action: "capacity_degraded",
      actorType: "system",
      occurredAt: now,
      details: { incident_slot: selectedSlot, catchall: isCatchall },
    });
  }
}

function destinationHasRoom(
  current: ReturnType<typeof usage>,
  quota: Required<OutboxQuotaOptions>,
  eventBytes: number,
  target: OutboxTarget,
): boolean {
  const item = current.destination.get(target.destinationId) ?? { rows: 0, bytes: 0 };
  return (
    item.rows + 1 <= quota.destinationMaxRows &&
    item.bytes + eventBytes <= quota.destinationMaxBytes
  );
}

/** Targets are distinct destinations (see normalizeTargets). */
function validateCapacity(
  current: ReturnType<typeof usage>,
  quota: Required<OutboxQuotaOptions>,
  eventBytes: number,
  targets: readonly OutboxTarget[],
): boolean {
  const projectedRows = current.rows + 1 + targets.length;
  const projectedBytes = current.bytes + eventBytes * (targets.length + 1);
  if (projectedRows > quota.globalMaxRows || projectedBytes > quota.globalMaxBytes) return false;
  return targets.every((target) => destinationHasRoom(current, quota, eventBytes, target));
}

export function createDestination(
  database: DatabaseExecutor,
  input: DestinationInput,
  options: OutboxClockOptions = {},
): OutboundDestinationDescriptor {
  const id = uuid(input.id, "destination.id", options.idFactory ?? randomUUID);
  const label = boundedText(input.label, "destination.label", 120);
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw invalid("destination.enabled", "must be boolean");
  }
  const now = canonicalTime(input.createdAt, options.now ?? (() => new Date()));
  database
    .prepare<[string, string, number, string, string]>(
      `INSERT INTO outbound_destinations (id, label, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    )
    .run(id, label, input.enabled === false ? 0 : 1, now, now);
  return { id, label, enabled: input.enabled !== false, createdAt: now, updatedAt: now };
}

export function setDestinationEnabled(
  database: DatabaseExecutor,
  destinationId: string,
  enabled: boolean,
  now: Date | string = new Date(),
): OutboundDestinationDescriptor {
  const id = uuid(destinationId, "destinationId", randomUUID);
  if (typeof enabled !== "boolean") throw invalid("enabled", "must be boolean");
  const timestamp = canonicalTime(now, () => new Date());
  database
    .prepare<[number, string, string]>(
      "UPDATE outbound_destinations SET enabled = ?, updated_at = ? WHERE id = ?",
    )
    .run(enabled ? 1 : 0, timestamp, id);
  const result = readDestination(database, id);
  if (result === undefined) throw new Error("Outbound destination is missing");
  return result;
}

export function createDestinationVersion(
  database: DatabaseExecutor,
  input: DestinationVersionInput,
  options: OutboxClockOptions = {},
): OutboundDestinationVersionDescriptor {
  const id = uuid(input.id, "destinationVersion.id", options.idFactory ?? randomUUID);
  const destinationId = uuid(input.destinationId, "destinationId", randomUUID);
  positiveInteger(input.versionNumber, "versionNumber");
  const createdAt = canonicalTime(input.createdAt, options.now ?? (() => new Date()));
  database
    .prepare<[string, string, number, string]>(
      `INSERT INTO outbound_destination_versions (id, destination_id, version_number, created_at)
     VALUES (?, ?, ?, ?)`,
    )
    .run(id, destinationId, input.versionNumber, createdAt);
  return { id, destinationId, versionNumber: input.versionNumber, createdAt };
}

function readDestination(
  database: DatabaseExecutor,
  id: string,
): OutboundDestinationDescriptor | undefined {
  const row = database
    .prepare<
      [string],
      {
        readonly id: string;
        readonly label: string;
        readonly enabled: number;
        readonly created_at: string;
        readonly updated_at: string;
      }
    >("SELECT id, label, enabled, created_at, updated_at FROM outbound_destinations WHERE id = ?")
    .get(id);
  return row === undefined
    ? undefined
    : {
        id: row.id,
        label: row.label,
        enabled: row.enabled === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
}

export function getCapacityStatus(database: DatabaseExecutor): {
  readonly state: "healthy" | "degraded";
  readonly openedAt: string | null;
  readonly recoveredAt: string | null;
  readonly revision: number;
} {
  const row = database
    .prepare<
      [],
      {
        readonly state: "healthy" | "degraded";
        readonly opened_at: string | null;
        readonly recovered_at: string | null;
        readonly revision: number;
      }
    >("SELECT state, opened_at, recovered_at, revision FROM outbox_degradation WHERE id = 1")
    .get();
  if (row === undefined) throw new Error("Outbox degradation state is missing");
  return {
    state: row.state,
    openedAt: row.opened_at,
    recoveredAt: row.recovered_at,
    revision: row.revision,
  };
}

export function listOverflowIncidents(database: DatabaseExecutor): OverflowIncident[] {
  const rows = database
    .prepare<
      [],
      {
        readonly slot: number;
        readonly is_catchall: number;
        readonly incident_key: string | null;
        readonly destination_id: string | null;
        readonly event_type: string | null;
        readonly state: "empty" | "open" | "recovered";
        readonly first_at: string | null;
        readonly last_at: string | null;
        readonly omitted_count: number;
        readonly representative_json: string | null;
      }
    >(
      "SELECT slot, is_catchall, incident_key, destination_id, event_type, state, first_at, last_at, omitted_count, representative_json FROM outbox_overflow_incidents ORDER BY slot",
    )
    .all();
  return rows.map((row) => {
    let representativeValue: Readonly<Record<string, unknown>> | null = null;
    if (row.representative_json !== null) {
      const parsed: unknown = JSON.parse(row.representative_json);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        canonicalizeJson(parsed, { maxBytes: 1_024, maxKeys: 4, maxDepth: 2 }) !==
          row.representative_json
      ) {
        throw new Error("Stored outbox overflow incident is invalid");
      }
      representativeValue = parsed as Readonly<Record<string, unknown>>;
    }
    if (
      (row.first_at !== null && canonicalTime(row.first_at, () => new Date()) !== row.first_at) ||
      (row.last_at !== null && canonicalTime(row.last_at, () => new Date()) !== row.last_at)
    ) {
      throw new Error("Stored outbox overflow incident is invalid");
    }
    return {
      slot: row.slot,
      isCatchall: row.is_catchall === 1,
      incidentKey: row.incident_key,
      destinationId: row.destination_id,
      eventType: row.event_type,
      state: row.state,
      firstAt: row.first_at,
      lastAt: row.last_at,
      omittedCount: row.omitted_count,
      representative: representativeValue,
    };
  });
}

export function mutateAndAdmit(
  database: DatabaseExecutor,
  mutation: (database: DatabaseExecutor) => void,
  intent: OutboxIntent,
  options: MutateAndAdmitOptions = {},
): QueueResult {
  if (typeof mutation !== "function") throw new TypeError("Outbox mutation must be synchronous");
  const quota = normalizeQuota(options);
  const targets = normalizeTargets(intent);
  const admissionNow = canonicalTime(undefined, options.now ?? (() => new Date()));
  const built = buildEnvelope(intent, { ...options, now: () => new Date(admissionNow) });
  for (const target of targets) assertCanonicalTarget(target);
  return database.withTransaction(() => {
    const mutationResult: unknown = mutation(database);
    if (
      ((typeof mutationResult === "object" && mutationResult !== null) ||
        typeof mutationResult === "function") &&
      "then" in mutationResult &&
      typeof mutationResult.then === "function"
    ) {
      throw new TypeError("Outbox mutation must complete synchronously");
    }
    for (const target of targets) assertDestinationExists(database, target);
    // Terminal history ages out in the System retention sweep; admission prunes it only for room.
    const before = usage(database);
    const pruned = validateCapacity(before, quota, built.bytes, targets)
      ? 0
      : pruneTerminal(database, quota.pruneBatch);
    let coalesced = false;
    const definition = getEventDefinition(built.envelope.event_type);
    const coalescingKey = getCoalescingKey(intent);
    if (definition?.supersedable === true && coalescingKey !== undefined) {
      const oldId = findCoalescibleEvent(
        database,
        built.envelope.event_type,
        coalescingKey,
        targets,
      );
      if (oldId !== undefined && oldId !== built.envelope.event_id) {
        class ReplacementWouldExceedCapacity extends Error {}
        try {
          database.withTransaction(() => {
            deleteEvent(database, oldId);
            if (!validateCapacity(usage(database), quota, built.bytes, targets)) {
              throw new ReplacementWouldExceedCapacity();
            }
          });
          coalesced = true;
        } catch (error) {
          if (!(error instanceof ReplacementWouldExceedCapacity)) throw error;
        }
      }
    }
    const current = pruned === 0 && !coalesced ? before : usage(database);
    // A destination whose own queue is full misses the event; the others still get it.
    const admitted = targets.filter((target) =>
      destinationHasRoom(current, quota, built.bytes, target),
    );
    if (admitted.length === 0 || !validateCapacity(current, quota, built.bytes, admitted)) {
      recordCapacityIncident(database, built.envelope, targets, admissionNow);
      return { status: "not_queued_capacity", pruned, coalesced } as const;
    }
    if (admitted.length < targets.length) {
      const full = targets.filter((target) => !admitted.includes(target));
      recordCapacityIncident(database, built.envelope, full, admissionNow);
    }
    database
      .prepare<[string, string, string, string, number, string | null, string]>(
        `INSERT INTO outbound_events
       (id, event_type, schema_version, occurred_at, envelope_json, envelope_bytes, coalescing_key, created_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
      )
      .run(
        built.envelope.event_id,
        built.envelope.event_type,
        built.envelope.occurred_at,
        built.json,
        built.bytes,
        coalescingKey ?? null,
        admissionNow,
      );
    const insert = database.prepare<
      [string, string, string, string, string, number, string, string]
    >(
      `INSERT INTO outbound_deliveries
       (id, event_id, destination_id, destination_version_id, state, attempt_count, next_attempt_at, revision, envelope_bytes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, 0, ?, ?, ?)`,
    );
    for (const target of admitted) {
      insert.run(
        randomUUID(),
        built.envelope.event_id,
        target.destinationId,
        target.destinationVersionId,
        admissionNow,
        built.bytes,
        admissionNow,
        admissionNow,
      );
    }
    return { status: "queued", eventId: built.envelope.event_id, pruned, coalesced } as const;
  });
}

function getCoalescingKey(intent: OutboxIntent): string | undefined {
  if (intent.coalescingKey !== undefined) return intent.coalescingKey;
  const event: unknown = intent.event;
  if (typeof event !== "object" || event === null) return undefined;
  const value = (event as Record<string, unknown>)["coalescing_key"];
  return typeof value === "string" ? value : undefined;
}

function assertCanonicalTarget(target: OutboxTarget): void {
  if (!UUID.test(target.destinationId) || !UUID.test(target.destinationVersionId))
    throw invalid("target", "must use canonical UUIDs");
}

/** Only unfinished deliveries hold room: admission prunes finished ones when it needs space. */
function hasRoomAgain(database: DatabaseExecutor, quota: Required<OutboxQuotaOptions>): boolean {
  const unfinished = database
    .prepare<[], { readonly enabled: number; readonly rows: number; readonly bytes: number }>(
      `SELECT destination.enabled, count(*) AS rows,
              coalesce(sum(delivery.envelope_bytes), 0) AS bytes
       FROM outbound_deliveries delivery
       JOIN outbound_destinations destination ON destination.id = delivery.destination_id
       WHERE delivery.terminal_at IS NULL
       GROUP BY delivery.destination_id`,
    )
    .all();
  // Every delivery may hold its own stored event, so count each one twice against the total.
  const rows = unfinished.reduce((sum, item) => sum + item.rows * 2, 0);
  const bytes = unfinished.reduce((sum, item) => sum + item.bytes * 2, 0);
  return (
    rows <= quota.globalMaxRows * 0.8 &&
    bytes <= quota.globalMaxBytes * 0.8 &&
    // A disabled destination receives no new events, so its own full queue loses nothing.
    unfinished.every(
      (item) =>
        item.enabled === 0 ||
        (item.rows <= quota.destinationMaxRows * 0.8 &&
          item.bytes <= quota.destinationMaxBytes * 0.8),
    )
  );
}

/** End a "queue full" state once there is room again, so the next overflow is logged. */
export function recoverCapacity(
  database: DatabaseExecutor,
  now: Date | string = new Date(),
  options: OutboxQuotaOptions = {},
): boolean {
  const quota = normalizeQuota(options);
  const timestamp = canonicalTime(now, () => new Date());
  return database.withTransaction(() => {
    if (getCapacityStatus(database).state !== "degraded" || !hasRoomAgain(database, quota))
      return false;
    database
      .prepare<[string]>(
        "UPDATE outbox_overflow_incidents SET state = 'recovered', last_at = ? WHERE state = 'open'",
      )
      .run(timestamp);
    database
      .prepare<[string]>(
        "UPDATE outbox_degradation SET state = 'healthy', recovered_at = ?, revision = revision + 1 WHERE id = 1",
      )
      .run(timestamp);
    appendActivity(database, {
      category: "outbox",
      action: "capacity_recovered",
      actorType: "system",
      occurredAt: timestamp,
    });
    return true;
  });
}

function validateLease(owner: string, ttlMs: number, limit: number): void {
  boundedText(owner, "lease owner", 120);
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 3_600_000)
    throw invalid("ttlMs", "must be between 1 second and 1 hour");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw invalid("limit", "must be between 1 and 100");
}

/** The stored envelope, or undefined when this release can't read it (such as after a rollback). */
function readStoredEnvelope(json: string): EventEnvelope | undefined {
  try {
    const envelope = JSON.parse(json) as EventEnvelope;
    return serializeEventEnvelope(envelope) === json ? envelope : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Lease the oldest due delivery of each destination that has none in flight. `busyDestinationIds`
 * are still sending although their lease is gone, as after a pause. A stored event that can't be read ends its own delivery (terminal, `event_unreadable`) and the next one is claimed.
 */
export function claimDue(
  database: DatabaseExecutor,
  owner: string,
  now: Date | string = new Date(),
  ttlMs = 30_000,
  limit = 10,
  busyDestinationIds: readonly string[] = [],
): DeliveryClaim[] {
  validateLease(owner, ttlMs, limit);
  const timestamp = canonicalTime(now, () => new Date());
  const expires = new Date(Date.parse(timestamp) + ttlMs).toISOString();
  const failureCutoff = new Date(Date.parse(timestamp) - ACTIVE_FAILURE_WINDOW_MS).toISOString();
  return database.withTransaction(() => {
    const exhausted = database
      .prepare<
        [string, number, number, string, string, number],
        {
          readonly id: string;
          readonly revision: number;
          readonly cycle_attempt_count: number;
          readonly active_failure_started_at: string | null;
        }
      >(
        `SELECT d.id, d.revision, d.cycle_attempt_count, d.active_failure_started_at
         FROM outbound_deliveries d
         JOIN outbound_destinations destination ON destination.id = d.destination_id
         WHERE destination.enabled = 1 AND (
              (d.state = 'leased' AND d.lease_expires_at <= ? AND d.cycle_attempt_count >= ?)
              OR (d.state = 'retry' AND d.cycle_attempt_count >= ?)
              OR (
                d.active_failure_started_at IS NOT NULL
                AND d.active_failure_started_at <= ?
                AND (d.state = 'retry' OR (d.state = 'leased' AND d.lease_expires_at <= ?))
              )
            )
         ORDER BY coalesce(d.lease_expires_at, d.next_attempt_at) ASC, d.id ASC LIMIT ?`,
      )
      .all(timestamp, MAX_CYCLE_ATTEMPTS, MAX_CYCLE_ATTEMPTS, failureCutoff, timestamp, limit);
    for (const row of exhausted) {
      const timedOut =
        row.active_failure_started_at !== null && row.active_failure_started_at <= failureCutoff;
      const errorCode = timedOut
        ? "active_failure_timeout"
        : row.cycle_attempt_count >= MAX_CYCLE_ATTEMPTS
          ? "cycle_attempt_limit"
          : "active_failure_timeout";
      database
        .prepare<[string, string, string, string, number, string]>(
          `UPDATE outbound_deliveries
           SET state = 'terminal', lease_owner = NULL, lease_expires_at = NULL,
               terminal_at = ?, last_error_code = ?,
               updated_at = ?, revision = revision + 1
           WHERE id = ? AND revision = ?
             AND (state = 'retry' OR (state = 'leased' AND lease_expires_at <= ?))`,
        )
        .run(timestamp, errorCode, timestamp, row.id, row.revision, timestamp);
    }
    const due = database.prepare<
      [string, number, string, string, string, number],
      {
        readonly id: string;
        readonly event_id: string;
        readonly destination_id: string;
        readonly destination_version_id: string;
        readonly attempt_count: number;
        readonly cycle_attempt_count: number;
        readonly revision: number;
        readonly envelope_json: string;
        readonly active_failure_started_at: string | null;
      }
    >(
      `WITH candidates AS (
        SELECT d.id, d.event_id, d.destination_id, d.destination_version_id,
               d.attempt_count, d.cycle_attempt_count, d.revision,
               d.active_failure_started_at, e.envelope_json,
               CASE WHEN d.state = 'leased' THEN d.lease_expires_at ELSE d.next_attempt_at END AS due_at,
               row_number() OVER (
                 PARTITION BY d.destination_id ORDER BY d.created_at ASC, d.rowid ASC
               ) AS destination_rank
        FROM outbound_deliveries d
        JOIN outbound_events e ON e.id = d.event_id
        JOIN outbound_destinations destination ON destination.id = d.destination_id
        WHERE destination.enabled = 1
          AND d.destination_id NOT IN (SELECT value FROM json_each(?))
          AND d.cycle_attempt_count < ?
          AND (
            (d.state IN ('pending', 'retry') AND d.next_attempt_at <= ?)
            OR (d.state = 'leased' AND d.lease_expires_at <= ?)
          )
          AND NOT EXISTS (
            SELECT 1 FROM outbound_deliveries active
            WHERE active.destination_id = d.destination_id
              AND active.state = 'leased'
              AND active.lease_expires_at > ?
              AND active.id <> d.id
          )
      )
      SELECT id, event_id, destination_id, destination_version_id, attempt_count,
             cycle_attempt_count, revision, envelope_json, active_failure_started_at
      FROM candidates
      WHERE destination_rank = 1
      ORDER BY due_at ASC, id ASC
      LIMIT ?`,
    );
    const lease = database.prepare<[string, string, string, string, string, number]>(
      `UPDATE outbound_deliveries
       SET state = 'leased', attempt_count = attempt_count + 1,
           cycle_attempt_count = cycle_attempt_count + 1,
           revision = revision + 1, lease_owner = ?, lease_expires_at = ?,
           last_attempt_at = ?, updated_at = ?
       WHERE id = ? AND revision = ?`,
    );
    const failUnreadable = database.prepare<[string, string, string, number]>(
      `UPDATE outbound_deliveries
       SET state = 'terminal', lease_owner = NULL, lease_expires_at = NULL,
           terminal_at = ?, last_error_code = 'event_unreadable',
           updated_at = ?, revision = revision + 1
       WHERE id = ? AND revision = ?`,
    );
    const result: DeliveryClaim[] = [];
    let skipped: boolean;
    do {
      skipped = false;
      if (result.length === limit) break;
      for (const row of due.all(
        JSON.stringify(busyDestinationIds),
        MAX_CYCLE_ATTEMPTS,
        timestamp,
        timestamp,
        timestamp,
        limit - result.length,
      )) {
        const envelope = readStoredEnvelope(row.envelope_json);
        if (envelope === undefined) {
          failUnreadable.run(timestamp, timestamp, row.id, row.revision);
          skipped = true;
          continue;
        }
        lease.run(owner, expires, timestamp, timestamp, row.id, row.revision);
        result.push({
          deliveryId: row.id,
          eventId: row.event_id,
          destinationId: row.destination_id,
          destinationVersionId: row.destination_version_id,
          state: "leased",
          attemptCount: row.attempt_count + 1,
          cycleAttemptCount: row.cycle_attempt_count + 1,
          activeFailureStartedAt: row.active_failure_started_at,
          lastAttemptAt: timestamp,
          revision: row.revision + 1,
          leaseOwner: owner,
          leaseExpiresAt: expires,
          envelope,
          envelopeJson: row.envelope_json,
        });
      }
    } while (skipped);
    return result;
  });
}

export function applyDeliveryResult(
  database: DatabaseExecutor,
  input: DeliveryResultInput,
): boolean {
  if (!UUID.test(input.deliveryId)) throw invalid("deliveryId", "must be a canonical UUID");
  boundedText(input.owner, "owner", 120);
  positiveInteger(input.revision, "revision");
  if (
    input.outcome !== "success" &&
    input.outcome !== "retry" &&
    input.outcome !== "failure" &&
    input.outcome !== "permanent"
  ) {
    throw invalid("outcome", "is unsupported");
  }
  const timestamp = canonicalTime(input.now, () => new Date());
  const failureCutoff = new Date(Date.parse(timestamp) - ACTIVE_FAILURE_WINDOW_MS).toISOString();
  return database.withTransaction(() => {
    const row = database
      .prepare<
        [string],
        {
          readonly cycle_attempt_count: number;
          readonly lease_expires_at: string | null;
          readonly active_failure_started_at: string | null;
        }
      >(
        "SELECT cycle_attempt_count, lease_expires_at, active_failure_started_at FROM outbound_deliveries WHERE id = ?",
      )
      .get(input.deliveryId);
    if (row === undefined || row.lease_expires_at === null || row.lease_expires_at <= timestamp)
      return false;
    if (input.outcome === "success") {
      return (
        database
          .prepare<[string, string, string, string, number, string]>(
            `UPDATE outbound_deliveries SET state = 'succeeded', lease_owner = NULL, lease_expires_at = NULL, terminal_at = ?, updated_at = ?, revision = revision + 1
         WHERE id = ? AND state = 'leased' AND lease_owner = ? AND revision = ? AND lease_expires_at > ?`,
          )
          .run(timestamp, timestamp, input.deliveryId, input.owner, input.revision, timestamp)
          .changes === 1
      );
    }
    const errorCode = boundedText(
      input.errorCode ?? (input.outcome === "permanent" ? "delivery_permanent" : "delivery_failed"),
      "errorCode",
      MAX_ERROR_BYTES,
    );
    const activeFailureStartedAt = row.active_failure_started_at ?? timestamp;
    const cycleExhausted = row.cycle_attempt_count >= MAX_CYCLE_ATTEMPTS;
    const failureTimedOut = activeFailureStartedAt <= failureCutoff;
    if (input.outcome === "permanent" || cycleExhausted || failureTimedOut) {
      return (
        database
          .prepare<[string, string, string, string, string, string, number, string]>(
            `UPDATE outbound_deliveries SET state = 'terminal', lease_owner = NULL, lease_expires_at = NULL, terminal_at = ?, last_error_code = ?, active_failure_started_at = ?, updated_at = ?, revision = revision + 1
         WHERE id = ? AND state = 'leased' AND lease_owner = ? AND revision = ? AND lease_expires_at > ?`,
          )
          .run(
            timestamp,
            errorCode,
            activeFailureStartedAt,
            timestamp,
            input.deliveryId,
            input.owner,
            input.revision,
            timestamp,
          ).changes === 1
      );
    }
    const backoff = Math.min(
      MAX_RETRY_BACKOFF_MS,
      5_000 * 2 ** Math.max(0, row.cycle_attempt_count - 1),
    );
    const next = new Date(Date.parse(timestamp) + backoff).toISOString();
    return (
      database
        .prepare<[string, string, string, string, string, string, number, string]>(
          `UPDATE outbound_deliveries SET state = 'retry', next_attempt_at = ?, lease_owner = NULL, lease_expires_at = NULL, active_failure_started_at = ?, last_error_code = ?, updated_at = ?, revision = revision + 1
       WHERE id = ? AND state = 'leased' AND lease_owner = ? AND revision = ? AND lease_expires_at > ?`,
        )
        .run(
          next,
          activeFailureStartedAt,
          errorCode,
          timestamp,
          input.deliveryId,
          input.owner,
          input.revision,
          timestamp,
        ).changes === 1
    );
  });
}

export function retryDelivery(
  database: DatabaseExecutor,
  deliveryId: string,
  now: Date | string = new Date(),
): boolean {
  if (!UUID.test(deliveryId)) throw invalid("deliveryId", "must be a canonical UUID");
  const timestamp = canonicalTime(now, () => new Date());
  return (
    database
      .prepare<[string, string, string]>(
        `UPDATE outbound_deliveries SET state = 'retry', cycle_attempt_count = 0,
         active_failure_started_at = NULL, lease_owner = NULL, lease_expires_at = NULL,
         terminal_at = NULL, next_attempt_at = ?, revision = revision + 1, updated_at = ?
     WHERE id = ? AND state = 'terminal'`,
      )
      .run(timestamp, timestamp, deliveryId).changes === 1
  );
}

export function dismissDelivery(
  database: DatabaseExecutor,
  deliveryId: string,
  now: Date | string = new Date(),
): boolean {
  if (!UUID.test(deliveryId)) throw invalid("deliveryId", "must be a canonical UUID");
  const timestamp = canonicalTime(now, () => new Date());
  return (
    database
      .prepare<[string, string, string]>(
        `UPDATE outbound_deliveries SET state = 'dismissed', lease_owner = NULL, lease_expires_at = NULL, terminal_at = coalesce(terminal_at, ?), revision = revision + 1, updated_at = ?
     WHERE id = ? AND state = 'terminal'`,
      )
      .run(timestamp, timestamp, deliveryId).changes === 1
  );
}

export function listDeliveries(database: DatabaseExecutor): readonly Record<string, unknown>[] {
  return database
    .prepare(
      "SELECT id, event_id, destination_id, destination_version_id, state, attempt_count, cycle_attempt_count, next_attempt_at, lease_owner, lease_expires_at, revision, last_error_code, envelope_bytes, active_failure_started_at, last_attempt_at, created_at, updated_at, terminal_at FROM outbound_deliveries ORDER BY created_at, id",
    )
    .all() as Record<string, unknown>[];
}
