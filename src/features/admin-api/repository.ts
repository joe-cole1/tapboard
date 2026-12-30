import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { Workspace } from "../../shared/web/admin.ts";

interface Entry {
  readonly requestHash: string;
  readonly status: number;
  readonly responseJson: string;
}

export function findEntry(database: DatabaseExecutor, workspace: Workspace, key: string) {
  return database
    .prepare<[Workspace, string], Entry>(
      `SELECT request_hash AS requestHash, status, response_json AS responseJson
       FROM admin_idempotency WHERE workspace = ? AND key = ?`,
    )
    .get(workspace, key);
}

export function pruneEntries(database: DatabaseExecutor, now: number): void {
  database.prepare<[number]>("DELETE FROM admin_idempotency WHERE expires_at <= ?").run(now);
}

export function countEntries(database: DatabaseExecutor, workspace: Workspace): number {
  return database
    .prepare<[Workspace], { count: number }>(
      "SELECT count(*) AS count FROM admin_idempotency WHERE workspace = ?",
    )
    .get(workspace)!.count;
}

export function insertEntry(
  database: DatabaseExecutor,
  workspace: Workspace,
  key: string,
  expiresAt: number,
  entry: Entry,
): void {
  database
    .prepare<[Workspace, string, string, number, string, number]>(
      `INSERT INTO admin_idempotency (workspace, key, request_hash, status, response_json, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(workspace, key, entry.requestHash, entry.status, entry.responseJson, expiresAt);
}

export function updateEntry(
  database: DatabaseExecutor,
  workspace: Workspace,
  key: string,
  expiresAt: number,
  entry: Entry,
): void {
  database
    .prepare<[number, string, Workspace, string, string, number]>(
      `UPDATE admin_idempotency SET status = ?, response_json = ?
       WHERE workspace = ? AND key = ? AND request_hash = ? AND expires_at = ?`,
    )
    .run(entry.status, entry.responseJson, workspace, key, entry.requestHash, expiresAt);
}
