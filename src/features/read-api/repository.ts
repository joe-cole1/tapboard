import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";

export interface ReadClientRow {
  readonly connection_id: string;
  readonly name: string;
  readonly current_machine_key_id: string;
  readonly config_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly removed_at: string | null;
}

/** What a client's key is for; the two never stand in for each other. */
export type ClientKind = "read-key" | "maintenance-key";

const SELECT = `SELECT connection_id, name, current_machine_key_id, config_json, created_at,
                       updated_at, removed_at
                FROM read_clients`;
const OF_KIND = "connection_id IN (SELECT id FROM connections WHERE adapter_id = ?)";

export function listReadClients(
  database: DatabaseExecutor,
  kind: ClientKind,
): readonly ReadClientRow[] {
  return database
    .prepare<[string], ReadClientRow>(
      `${SELECT} WHERE ${OF_KIND} ORDER BY created_at, connection_id`,
    )
    .all(kind);
}

export function readReadClient(
  database: DatabaseExecutor,
  kind: ClientKind,
  id: string,
): ReadClientRow | undefined {
  return database
    .prepare<[string, string], ReadClientRow>(`${SELECT} WHERE connection_id = ? AND ${OF_KIND}`)
    .get(id, kind);
}

/** Of either kind: a name stands for one connection. */
export function readReadClientByName(
  database: DatabaseExecutor,
  name: string,
): ReadClientRow | undefined {
  return database.prepare<[string], ReadClientRow>(`${SELECT} WHERE name = ?`).get(name);
}

export function readReadClientByKey(
  database: DatabaseExecutor,
  kind: ClientKind,
  machineKeyId: string,
): ReadClientRow | undefined {
  return database
    .prepare<[string, string], ReadClientRow>(
      `${SELECT} WHERE current_machine_key_id = ? AND ${OF_KIND}`,
    )
    .get(machineKeyId, kind);
}

export function insertReadClient(database: DatabaseExecutor, row: ReadClientRow): void {
  database
    .prepare<[string, string, string, string, string, string]>(
      `INSERT INTO read_clients
         (connection_id, name, current_machine_key_id, config_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.connection_id,
      row.name,
      row.current_machine_key_id,
      row.config_json,
      row.created_at,
      row.updated_at,
    );
}

export function updateReadClient(database: DatabaseExecutor, row: ReadClientRow): void {
  database
    .prepare<[string, string, string, string, string | null, string]>(
      `UPDATE read_clients SET name = ?, current_machine_key_id = ?, config_json = ?,
         updated_at = ?, removed_at = ? WHERE connection_id = ?`,
    )
    .run(
      row.name,
      row.current_machine_key_id,
      row.config_json,
      row.updated_at,
      row.removed_at,
      row.connection_id,
    );
}
