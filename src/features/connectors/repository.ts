import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { ConnectionLogEntry, ConnectionResultKind, ConnectorId } from "./types.ts";

export const CONNECTION_LOG_LIMIT = 200;
/** The same result again within this time adds to its line instead of starting another. */
const REPEAT_WINDOW_MS = 60 * 60_000;
const CODE = /^[a-z0-9_.:-]{1,120}$/u;

/** List a new source, account or destination; call it in the transaction that creates it. */
export function insertConnection(
  database: DatabaseExecutor,
  id: string,
  connectorId: ConnectorId,
  createdAt: string,
): void {
  database
    .prepare<[string, string, string]>(
      `INSERT INTO connections (id, adapter_id, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
    )
    .run(id, connectorId, createdAt);
}

export function readConnectorId(database: DatabaseExecutor, id: string): ConnectorId | undefined {
  return database
    .prepare<[string], { readonly adapter_id: ConnectorId }>(
      "SELECT adapter_id FROM connections WHERE id = ?",
    )
    .get(id)?.adapter_id;
}

export interface ConnectionResultInput {
  readonly connectionId: string;
  readonly kind: ConnectionResultKind;
  readonly outcome: "ok" | "problem";
  readonly code: string;
  readonly eventType?: string;
  readonly tapNumber?: number;
  readonly equipmentId?: string;
  readonly at: string;
}

/**
 * Add a result to a connection's history and keep the newest 200. History never gets in the way
 * of the work it describes: an unknown connection is ignored, and a code that isn't a plain code
 * is stored as `unknown`.
 */
export function recordConnectionResult(
  database: DatabaseExecutor,
  input: ConnectionResultInput,
): void {
  const code = CODE.test(input.code) ? input.code : "unknown";
  const eventType = input.eventType ?? null;
  const tapNumber = input.tapNumber ?? null;
  const equipmentId = input.equipmentId ?? null;
  const repeatedSince = new Date(Date.parse(input.at) - REPEAT_WINDOW_MS).toISOString();
  const repeated = database
    .prepare<
      [string, string, string, string, string, string | null, number | null, string | null, string]
    >(
      `UPDATE connection_log SET repeat_count = repeat_count + 1, last_at = max(last_at, ?)
       WHERE id = (
         SELECT id FROM connection_log
         WHERE connection_id = ? AND kind = ? AND outcome = ? AND code = ?
           AND event_type IS ? AND tap_number IS ? AND equipment_id IS ? AND last_at >= ?
         ORDER BY last_at DESC, id DESC LIMIT 1
       )`,
    )
    .run(
      input.at,
      input.connectionId,
      input.kind,
      input.outcome,
      code,
      eventType,
      tapNumber,
      equipmentId,
      repeatedSince,
    );
  if (repeated.changes > 0) return;
  const inserted = database
    .prepare<
      [string, string, string, string | null, number | null, string | null, string, string, string]
    >(
      `INSERT INTO connection_log
         (connection_id, kind, outcome, code, event_type, tap_number, equipment_id, first_at, last_at)
       SELECT id, ?, ?, ?, ?, ?, ?, ?, ? FROM connections WHERE id = ?`,
    )
    .run(
      input.kind,
      input.outcome,
      code,
      eventType,
      tapNumber,
      equipmentId,
      input.at,
      input.at,
      input.connectionId,
    );
  if (inserted.changes === 0) return;
  database
    .prepare<[string, number]>(
      `DELETE FROM connection_log WHERE id IN (
         SELECT id FROM connection_log WHERE connection_id = ?
         ORDER BY last_at DESC, id DESC LIMIT -1 OFFSET ?
       )`,
    )
    .run(input.connectionId, CONNECTION_LOG_LIMIT);
}

/** A connection's history, newest first. */
export function listConnectionLog(
  database: DatabaseExecutor,
  connectionId: string,
): readonly ConnectionLogEntry[] {
  return database
    .prepare<
      [string, number],
      {
        readonly kind: ConnectionResultKind;
        readonly outcome: "ok" | "problem";
        readonly code: string;
        readonly event_type: string | null;
        readonly tap_number: number | null;
        readonly equipment_id: string | null;
        readonly equipment: string | null;
        readonly repeat_count: number;
        readonly first_at: string;
        readonly last_at: string;
      }
    >(
      `SELECT l.kind, outcome, code, event_type, tap_number, equipment_id, e.name AS equipment,
              repeat_count, first_at, last_at
       FROM connection_log l LEFT JOIN equipment e ON e.id = l.equipment_id
       WHERE connection_id = ?
       ORDER BY last_at DESC, l.id DESC LIMIT ?`,
    )
    .all(connectionId, CONNECTION_LOG_LIMIT)
    .map((row) => ({
      kind: row.kind,
      outcome: row.outcome,
      code: row.code,
      eventType: row.event_type,
      tapNumber: row.tap_number,
      equipmentId: row.equipment_id,
      equipment: row.equipment,
      repeatCount: row.repeat_count,
      firstAt: row.first_at,
      lastAt: row.last_at,
    }));
}
