import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { ConnectorId } from "../connectors/types.ts";
import type { MappingRow } from "./mapping.ts";

export type StoredMappingRow = Pick<MappingRow, "field" | "metric" | "unit" | "scale" | "offset"> &
  (
    | { readonly tapNumber: number; readonly tapId: string; readonly line?: true }
    | { readonly equipment: string; readonly equipmentId: string }
    | { readonly unbound: true }
  );

export type TapMappingRow = Extract<StoredMappingRow, { readonly tapId: string }>;

/** The rows that belong to a Tap; the others are Equipment's. */
export const tapRows = (rows: readonly StoredMappingRow[]): readonly TapMappingRow[] =>
  rows.filter((row) => "tapId" in row);

/** What a connection's messages mean, and where a JSON webhook's device puts the key. */
export interface SignalInput {
  readonly keyInAddress: boolean;
  readonly timeField: string | null;
  /** When it last changed; a save from an older page is refused. */
  readonly revision: string;
  readonly rows: readonly StoredMappingRow[];
}

export function insertSignalInput(
  database: DatabaseExecutor,
  connectionId: string,
  keyInAddress: boolean,
  at: string,
): void {
  database
    .prepare<[string, number, string]>(
      "INSERT INTO signal_inputs (connection_id, key_in_address, updated_at) VALUES (?, ?, ?)",
    )
    .run(connectionId, keyInAddress ? 1 : 0, at);
}

export function readSignalInput(
  database: DatabaseExecutor,
  connectionId: string,
): SignalInput | undefined {
  const input = database
    .prepare<
      [string],
      {
        readonly key_in_address: number;
        readonly time_field: string | null;
        readonly updated_at: string;
      }
    >("SELECT key_in_address, time_field, updated_at FROM signal_inputs WHERE connection_id = ?")
    .get(connectionId);
  if (input === undefined) return undefined;
  return {
    keyInAddress: input.key_in_address === 1,
    timeField: input.time_field,
    revision: input.updated_at,
    // A Tap's number and Equipment's name can change, so the row keeps the ID.
    rows: database
      .prepare<
        [string],
        Pick<StoredMappingRow, "field" | "metric" | "unit" | "scale" | "offset"> & {
          readonly tapId: string | null;
          readonly tapNumber: number;
          readonly equipmentId: string | null;
          readonly line: number;
          readonly equipment: string;
        }
      >(
        `SELECT m.field, m.metric, m.unit, m.scale, m.value_offset AS "offset",
                m.tap_id AS tapId, t.tap_number AS tapNumber,
                m.equipment_id AS equipmentId, e.name AS equipment, m.line
         FROM signal_mappings m
         LEFT JOIN taps t ON t.id = m.tap_id
         LEFT JOIN equipment e ON e.id = m.equipment_id
         WHERE m.connection_id = ? ORDER BY m.position`,
      )
      .all(connectionId)
      .map(({ tapId, tapNumber, equipmentId, equipment, line, ...row }) =>
        tapId !== null
          ? { ...row, tapId, tapNumber, ...(line === 1 ? { line: true } : {}) }
          : equipmentId !== null
            ? { ...row, equipmentId, equipment }
            : { ...row, unbound: true },
      ),
  };
}

export function updateKeyPlace(
  database: DatabaseExecutor,
  connectionId: string,
  keyInAddress: boolean,
): void {
  database
    .prepare<[number, string]>(
      "UPDATE signal_inputs SET key_in_address = ? WHERE connection_id = ?",
    )
    .run(keyInAddress ? 1 : 0, connectionId);
}

export function replaceMapping(
  database: DatabaseExecutor,
  connectionId: string,
  timeField: string | null,
  rows: readonly StoredMappingRow[],
  revision: string,
): void {
  database
    .prepare<[string | null, string, string]>(
      "UPDATE signal_inputs SET time_field = ?, updated_at = ? WHERE connection_id = ?",
    )
    .run(timeField, revision, connectionId);
  database
    .prepare<[string]>("DELETE FROM signal_mappings WHERE connection_id = ?")
    .run(connectionId);
  const insert = database.prepare<
    [string, number, string, string, string, number, number, string | null, string | null, number]
  >(
    `INSERT INTO signal_mappings
       (connection_id, position, field, metric, unit, scale, value_offset, tap_id, equipment_id, line)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [position, row] of rows.entries())
    insert.run(
      connectionId,
      position,
      row.field,
      row.metric,
      row.unit,
      row.scale,
      row.offset,
      "tapId" in row ? row.tapId : null,
      "equipmentId" in row ? row.equipmentId : null,
      "tapId" in row && row.line ? 1 : 0,
    );
}

/** The connections of one kind that can have a mapping and weren't removed. */
export function listActiveInputs(
  database: DatabaseExecutor,
  connectorId: ConnectorId,
): readonly string[] {
  return database
    .prepare<[string], { readonly id: string }>(
      `SELECT i.connection_id AS id
       FROM signal_inputs i
       JOIN connections c ON c.id = i.connection_id
       JOIN telemetry_sources s ON s.id = i.connection_id
       WHERE c.adapter_id = ? AND s.disabled_at IS NULL ORDER BY i.connection_id`,
    )
    .all(connectorId)
    .map(({ id }) => id);
}

/** Every connection with a mapping, and what it is mapped to on one Tap; null when it isn't. */
export function listMappedMetrics(
  database: DatabaseExecutor,
  tapId: string,
): readonly { readonly connectionId: string; readonly metric: string | null }[] {
  return database
    .prepare<[string], { readonly connectionId: string; readonly metric: string | null }>(
      `SELECT i.connection_id AS connectionId, m.metric FROM signal_inputs i
       LEFT JOIN signal_mappings m ON m.connection_id = i.connection_id AND m.tap_id = ?`,
    )
    .all(tapId);
}

/** An address Tapboard reads JSON from. The secret header's value is stored encrypted elsewhere. */
export interface SignalPoll {
  readonly url: string;
  readonly intervalSeconds: number;
  readonly allowPrivateNetwork: boolean;
  readonly headerName: string | null;
  /** When it last changed; a save from an older page and an answer to older settings are refused. */
  readonly revision: string;
}

export function insertSignalPoll(
  database: DatabaseExecutor,
  connectionId: string,
  poll: SignalPoll,
): void {
  database
    .prepare<[string, string, number, number, string | null, string]>(
      `INSERT INTO signal_polls
         (connection_id, url, interval_seconds, allow_private_network, header_name, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      connectionId,
      poll.url,
      poll.intervalSeconds,
      poll.allowPrivateNetwork ? 1 : 0,
      poll.headerName,
      poll.revision,
    );
}

export function readSignalPoll(
  database: DatabaseExecutor,
  connectionId: string,
): SignalPoll | undefined {
  const poll = database
    .prepare<
      [string],
      {
        readonly url: string;
        readonly interval_seconds: number;
        readonly allow_private_network: number;
        readonly header_name: string | null;
        readonly updated_at: string;
      }
    >(
      `SELECT url, interval_seconds, allow_private_network, header_name, updated_at
       FROM signal_polls WHERE connection_id = ?`,
    )
    .get(connectionId);
  if (poll === undefined) return undefined;
  return {
    url: poll.url,
    intervalSeconds: poll.interval_seconds,
    allowPrivateNetwork: poll.allow_private_network === 1,
    headerName: poll.header_name,
    revision: poll.updated_at,
  };
}

export function updateSignalPoll(
  database: DatabaseExecutor,
  connectionId: string,
  poll: SignalPoll,
): void {
  database
    .prepare<[string, number, number, string | null, string, string]>(
      `UPDATE signal_polls SET url = ?, interval_seconds = ?, allow_private_network = ?,
         header_name = ?, updated_at = ?
       WHERE connection_id = ?`,
    )
    .run(
      poll.url,
      poll.intervalSeconds,
      poll.allowPrivateNetwork ? 1 : 0,
      poll.headerName,
      poll.revision,
      connectionId,
    );
}

/** The addresses of every connection that wasn't removed. */
export function listActivePolls(
  database: DatabaseExecutor,
): readonly { readonly id: string; readonly intervalSeconds: number }[] {
  return database
    .prepare<[], { readonly id: string; readonly intervalSeconds: number }>(
      `SELECT p.connection_id AS id, p.interval_seconds AS intervalSeconds
       FROM signal_polls p JOIN telemetry_sources s ON s.id = p.connection_id
       WHERE s.disabled_at IS NULL ORDER BY p.connection_id`,
    )
    .all();
}
