import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { isPinVerifier, type PinVerifier } from "./pin.ts";

export interface CredentialRecord extends PinVerifier {
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SessionRecord {
  readonly id: string;
  readonly sessionDigest: Uint8Array;
  readonly csrfDigest: Uint8Array;
  readonly credentialRevision: number;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly expiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly revokedAt: string | null;
}

export type SessionSummaryRecord = Pick<
  SessionRecord,
  "id" | "createdAt" | "lastUsedAt" | "expiresAt" | "absoluteExpiresAt"
>;

export interface SessionPolicyRecord {
  readonly inactivityMs: number | null;
  readonly absoluteMs: number | null;
  readonly revision: number;
  readonly updatedAt: string;
}

interface CredentialRow {
  readonly id: number;
  readonly verifier_version: number;
  readonly scrypt_n: number;
  readonly scrypt_r: number;
  readonly scrypt_p: number;
  readonly scrypt_key_length: number;
  readonly salt: Buffer;
  readonly verifier: Buffer;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SessionRow {
  readonly id: string;
  readonly session_digest: Buffer;
  readonly csrf_digest: Buffer;
  readonly credential_revision: number;
  readonly created_at: string;
  readonly last_used_at: string;
  readonly expires_at: string;
  readonly absolute_expires_at: string;
  readonly revoked_at: string | null;
}

interface SessionSummaryRow {
  readonly id: string;
  readonly created_at: string;
  readonly last_used_at: string;
  readonly expires_at: string;
  readonly absolute_expires_at: string;
}

interface SessionPolicyRow {
  readonly inactivity_ms: number | null;
  readonly absolute_ms: number | null;
  readonly revision: number;
  readonly updated_at: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isCanonicalTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function cloneBytes(value: Uint8Array): Uint8Array {
  return new Uint8Array(value);
}

function mapCredential(row: CredentialRow): CredentialRecord {
  const mapped: CredentialRecord = {
    verifierVersion: row.verifier_version,
    scryptN: row.scrypt_n,
    scryptR: row.scrypt_r,
    scryptP: row.scrypt_p,
    scryptKeyLength: row.scrypt_key_length,
    salt: cloneBytes(row.salt),
    verifier: cloneBytes(row.verifier),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (!isCanonicalTimestamp(mapped.createdAt) || !isCanonicalTimestamp(mapped.updatedAt)) {
    throw new Error("Stored credential verifier is invalid");
  }
  return mapped;
}

function mapSession(row: SessionRow): SessionRecord {
  const mapped: SessionRecord = {
    id: row.id,
    sessionDigest: cloneBytes(row.session_digest),
    csrfDigest: cloneBytes(row.csrf_digest),
    credentialRevision: row.credential_revision,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
    revokedAt: row.revoked_at,
  };
  if (
    !UUID.test(mapped.id) ||
    mapped.sessionDigest.byteLength !== 32 ||
    mapped.csrfDigest.byteLength !== 32 ||
    !Number.isSafeInteger(mapped.credentialRevision) ||
    mapped.credentialRevision < 1 ||
    !isCanonicalTimestamp(mapped.createdAt) ||
    !isCanonicalTimestamp(mapped.lastUsedAt) ||
    !isCanonicalTimestamp(mapped.expiresAt) ||
    !isCanonicalTimestamp(mapped.absoluteExpiresAt) ||
    (mapped.revokedAt !== null && !isCanonicalTimestamp(mapped.revokedAt))
  ) {
    throw new Error("Stored session is invalid");
  }
  return mapped;
}

function mapSessionSummary(row: SessionSummaryRow): SessionSummaryRecord {
  if (
    !UUID.test(row.id) ||
    !isCanonicalTimestamp(row.created_at) ||
    !isCanonicalTimestamp(row.last_used_at) ||
    !isCanonicalTimestamp(row.expires_at) ||
    !isCanonicalTimestamp(row.absolute_expires_at)
  ) {
    throw new Error("Stored session is invalid");
  }
  return {
    id: row.id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
  };
}

export function readSessionPolicy(database: DatabaseExecutor): SessionPolicyRecord {
  const row = database
    .prepare<[], SessionPolicyRow>(
      `SELECT inactivity_ms, absolute_ms, revision, updated_at
       FROM auth_session_settings WHERE id = 1`,
    )
    .get();
  if (row === undefined) throw new Error("Session policy is missing");
  const inherited = row.inactivity_ms === null && row.absolute_ms === null;
  if (
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    !isCanonicalTimestamp(row.updated_at) ||
    (!inherited &&
      (row.inactivity_ms === null ||
        row.absolute_ms === null ||
        !Number.isSafeInteger(row.inactivity_ms) ||
        !Number.isSafeInteger(row.absolute_ms) ||
        row.inactivity_ms < 60_000 ||
        row.absolute_ms > 31_536_000_000 ||
        row.inactivity_ms > row.absolute_ms))
  ) {
    throw new Error("Stored session policy is invalid");
  }
  return {
    inactivityMs: row.inactivity_ms,
    absoluteMs: row.absolute_ms,
    revision: row.revision,
    updatedAt: row.updated_at,
  };
}

export function updateSessionPolicy(
  database: DatabaseExecutor,
  input: {
    readonly inactivityMs: number;
    readonly absoluteMs: number;
    readonly expectedRevision: number;
  },
  updatedAt: string,
): boolean {
  return (
    database
      .prepare<[number, number, string, number]>(
        `UPDATE auth_session_settings
         SET inactivity_ms = ?, absolute_ms = ?, revision = revision + 1, updated_at = ?
         WHERE id = 1 AND revision = ?`,
      )
      .run(input.inactivityMs, input.absoluteMs, updatedAt, input.expectedRevision).changes === 1
  );
}

/** Persist shorter deadlines so a later policy change cannot revive old sessions. */
export function limitSessionLifetimes(
  database: DatabaseExecutor,
  inactivityMs: number,
  absoluteMs: number,
): void {
  database
    .prepare<[number, number, number]>(
      `UPDATE admin_sessions
       SET expires_at = MIN(
             expires_at,
             absolute_expires_at,
             strftime('%Y-%m-%dT%H:%M:%fZ', unixepoch(last_used_at, 'subsec') + ? / 1000.0, 'unixepoch'),
             strftime('%Y-%m-%dT%H:%M:%fZ', unixepoch(created_at, 'subsec') + ? / 1000.0, 'unixepoch')
           ),
           absolute_expires_at = MIN(
             absolute_expires_at,
             strftime('%Y-%m-%dT%H:%M:%fZ', unixepoch(created_at, 'subsec') + ? / 1000.0, 'unixepoch')
           )
       WHERE revoked_at IS NULL`,
    )
    .run(inactivityMs, absoluteMs, absoluteMs);
}

export function listActiveSessionSummaries(
  database: DatabaseExecutor,
  credentialRevision: number,
  now: string,
  limit: number,
  currentSessionId?: string,
): SessionSummaryRecord[] {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("Session list limit must be between 1 and 100");
  }
  return database
    .prepare<[number, string, string, string, number], SessionSummaryRow>(
      `SELECT id, created_at, last_used_at, expires_at, absolute_expires_at
       FROM admin_sessions
       WHERE credential_revision = ? AND revoked_at IS NULL
         AND expires_at > ? AND absolute_expires_at > ?
       ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, last_used_at DESC, id ASC
       LIMIT ?`,
    )
    .all(credentialRevision, now, now, currentSessionId ?? "", limit)
    .map(mapSessionSummary);
}

export function readCredential(database: DatabaseExecutor): CredentialRecord | undefined {
  const row = database
    .prepare<[], CredentialRow>(
      `SELECT id, verifier_version, scrypt_n, scrypt_r, scrypt_p,
              scrypt_key_length, salt, verifier, revision, created_at, updated_at
       FROM admin_credentials WHERE id = 1`,
    )
    .get();
  if (row === undefined) return undefined;
  const credential = mapCredential(row);
  if (
    !isPinVerifier(credential) ||
    !Number.isSafeInteger(credential.revision) ||
    credential.revision < 1
  ) {
    throw new Error("Stored credential verifier is invalid");
  }
  return credential;
}

export function insertCredential(
  database: DatabaseExecutor,
  verifier: PinVerifier,
  revision: number,
  createdAt: string,
  updatedAt: string,
): boolean {
  const result = database
    .prepare<[number, number, number, number, number, Buffer, Buffer, number, string, string]>(
      `INSERT OR IGNORE INTO admin_credentials
       (id, verifier_version, scrypt_n, scrypt_r, scrypt_p, scrypt_key_length,
        salt, verifier, revision, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      verifier.verifierVersion,
      verifier.scryptN,
      verifier.scryptR,
      verifier.scryptP,
      verifier.scryptKeyLength,
      Buffer.from(verifier.salt),
      Buffer.from(verifier.verifier),
      revision,
      createdAt,
      updatedAt,
    );
  return result.changes === 1;
}

export function replaceCredential(
  database: DatabaseExecutor,
  verifier: PinVerifier,
  expectedRevision: number | null,
  revision: number,
  createdAt: string,
  updatedAt: string,
): boolean {
  const result = database
    .prepare<[number, number, number, number, number, Buffer, Buffer, number, string, number]>(
      `UPDATE admin_credentials
       SET verifier_version = ?, scrypt_n = ?, scrypt_r = ?, scrypt_p = ?,
           scrypt_key_length = ?, salt = ?, verifier = ?, revision = ?, updated_at = ?
       WHERE id = 1 AND revision = ?`,
    )
    .run(
      verifier.verifierVersion,
      verifier.scryptN,
      verifier.scryptR,
      verifier.scryptP,
      verifier.scryptKeyLength,
      Buffer.from(verifier.salt),
      Buffer.from(verifier.verifier),
      revision,
      updatedAt,
      expectedRevision ?? -1,
    );
  return result.changes === 1;
}

/** Whose wrong PINs these are: a browser that has signed in before, or else an address. */
export type SignInSource = { readonly browser: Uint8Array } | { readonly address: string };

export function isKnownBrowser(database: DatabaseExecutor, digest: Uint8Array): boolean {
  return (
    database
      .prepare<[Buffer]>("SELECT 1 FROM known_browsers WHERE token_digest = ?")
      .get(Buffer.from(digest)) !== undefined
  );
}

/** Remembers a browser that just signed in, and forgets all but the newest `keep`. */
export function rememberBrowser(
  database: DatabaseExecutor,
  digest: Uint8Array,
  now: string,
  keep: number,
): void {
  database
    .prepare<[Buffer, string, string]>(
      `INSERT INTO known_browsers (token_digest, created_at, last_signed_in_at) VALUES (?, ?, ?)
       ON CONFLICT (token_digest) DO UPDATE SET last_signed_in_at = excluded.last_signed_in_at`,
    )
    .run(Buffer.from(digest), now, now);
  database
    .prepare<[Buffer, number]>(
      `DELETE FROM known_browsers WHERE token_digest NOT IN (
         SELECT token_digest FROM known_browsers
         ORDER BY token_digest = ? DESC, last_signed_in_at DESC, rowid DESC LIMIT ?
       )`,
    )
    .run(Buffer.from(digest), keep);
}

export function forgetBrowsers(database: DatabaseExecutor, lastSignedInUntil?: string): void {
  if (lastSignedInUntil === undefined) database.prepare("DELETE FROM known_browsers").run();
  else
    database
      .prepare<[string]>("DELETE FROM known_browsers WHERE last_signed_in_at <= ?")
      .run(lastSignedInUntil);
}

/** Wrong PINs after `since`: of one source, or of every address together. */
export function countSignInFailures(
  database: DatabaseExecutor,
  source: SignInSource | "every address",
  since: string,
): number {
  const [where, values] =
    source === "every address"
      ? ["address IS NOT NULL", []]
      : "browser" in source
        ? ["browser_digest = ?", [Buffer.from(source.browser)]]
        : ["address = ?", [source.address]];
  return database
    .prepare<(string | Buffer)[], { readonly count: number }>(
      `SELECT count(*) AS count FROM sign_in_failures WHERE ${where} AND failed_at > ?`,
    )
    .get(...values, since)!.count;
}

export function insertSignInFailure(
  database: DatabaseExecutor,
  source: SignInSource,
  now: string,
): number | bigint {
  return database
    .prepare<[Buffer | null, string | null, string]>(
      "INSERT INTO sign_in_failures (browser_digest, address, failed_at) VALUES (?, ?, ?)",
    )
    .run(
      "browser" in source ? Buffer.from(source.browser) : null,
      "address" in source ? source.address : null,
      now,
    ).lastInsertRowid;
}

export function deleteSignInFailure(database: DatabaseExecutor, id: number | bigint): void {
  database.prepare<[number | bigint]>("DELETE FROM sign_in_failures WHERE id = ?").run(id);
}

export function deleteBrowserFailures(database: DatabaseExecutor, digest: Uint8Array): void {
  database
    .prepare<[Buffer]>("DELETE FROM sign_in_failures WHERE browser_digest = ?")
    .run(Buffer.from(digest));
}

export function clearSignInFailures(database: DatabaseExecutor): void {
  database.prepare("DELETE FROM sign_in_failures").run();
}

/** Drops failures up to `until`, and any after `now`, which a clock that was wrong left behind. */
export function pruneSignInFailures(database: DatabaseExecutor, until: string, now: string): void {
  database
    .prepare<[string, string]>("DELETE FROM sign_in_failures WHERE failed_at <= ? OR failed_at > ?")
    .run(until, now);
}

export function insertSession(database: DatabaseExecutor, session: SessionRecord): void {
  database
    .prepare<[string, Buffer, Buffer, number, string, string, string, string]>(
      `INSERT INTO admin_sessions
       (id, session_digest, csrf_digest, credential_revision, created_at,
        last_used_at, expires_at, absolute_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session.id,
      Buffer.from(session.sessionDigest),
      Buffer.from(session.csrfDigest),
      session.credentialRevision,
      session.createdAt,
      session.lastUsedAt,
      session.expiresAt,
      session.absoluteExpiresAt,
    );
}

export function readSessionByDigest(
  database: DatabaseExecutor,
  digest: Uint8Array,
): SessionRecord | undefined {
  const row = database
    .prepare<[Buffer], SessionRow>(
      `SELECT id, session_digest, csrf_digest, credential_revision,
              created_at, last_used_at, expires_at, absolute_expires_at, revoked_at
       FROM admin_sessions WHERE session_digest = ?`,
    )
    .get(Buffer.from(digest));
  return row === undefined ? undefined : mapSession(row);
}

export function readSessionById(database: DatabaseExecutor, id: string): SessionRecord | undefined {
  const row = database
    .prepare<[string], SessionRow>(
      `SELECT id, session_digest, csrf_digest, credential_revision,
              created_at, last_used_at, expires_at, absolute_expires_at, revoked_at
       FROM admin_sessions WHERE id = ?`,
    )
    .get(id);
  return row === undefined ? undefined : mapSession(row);
}

export function revokeSession(database: DatabaseExecutor, id: string, revokedAt: string): boolean {
  const result = database
    .prepare<[string, string]>(
      `UPDATE admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
    )
    .run(revokedAt, id);
  return result.changes === 1;
}

export function revokeAllSessions(database: DatabaseExecutor, revokedAt: string): number {
  return database
    .prepare<[string]>(`UPDATE admin_sessions SET revoked_at = ? WHERE revoked_at IS NULL`)
    .run(revokedAt).changes;
}

export function conditionalTouchSession(
  database: DatabaseExecutor,
  id: string,
  expectedLastUsedAt: string,
  lastUsedAt: string,
  expiresAt: string,
  absoluteExpiresAt: string,
): boolean {
  const result = database
    .prepare<[string, string, string, string, string]>(
      `UPDATE admin_sessions
       SET last_used_at = ?, expires_at = ?
       WHERE id = ? AND last_used_at = ? AND revoked_at IS NULL
         AND absolute_expires_at = ?`,
    )
    .run(lastUsedAt, expiresAt, id, expectedLastUsedAt, absoluteExpiresAt);
  return result.changes === 1;
}

export function pruneSessions(database: DatabaseExecutor, now: string, limit = 1_000): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
    throw new RangeError("Session prune limit must be between 1 and 1000");
  }
  return database
    .prepare<[string, string, number]>(
      `DELETE FROM admin_sessions
       WHERE id IN (
         SELECT id FROM admin_sessions
         WHERE (revoked_at IS NOT NULL OR expires_at <= ? OR absolute_expires_at <= ?)
         ORDER BY COALESCE(revoked_at, expires_at), id LIMIT ?
       )`,
    )
    .run(now, now, limit).changes;
}

export function replaceSessionCsrf(
  database: DatabaseExecutor,
  id: string,
  digest: Uint8Array,
): void {
  database
    .prepare<[Buffer, string]>("UPDATE admin_sessions SET csrf_digest = ? WHERE id = ?")
    .run(Buffer.from(digest), id);
}
