import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import {
  clearSignInFailures,
  countSignInFailures,
  deleteBrowserFailures,
  deleteSignInFailure,
  forgetBrowsers,
  insertCredential,
  insertSession,
  insertSignInFailure,
  isKnownBrowser,
  limitSessionLifetimes,
  listActiveSessionSummaries,
  pruneSessions,
  pruneSignInFailures,
  readCredential,
  readSessionByDigest,
  readSessionById,
  readSessionPolicy,
  rememberBrowser,
  replaceCredential,
  replaceSessionCsrf,
  revokeAllSessions,
  revokeSession,
  conditionalTouchSession,
  updateSessionPolicy as persistSessionPolicy,
  type SessionRecord,
  type SignInSource,
} from "./repository.ts";
import { hashPin, verifyPin, type PinVerifier } from "./pin.ts";
import { countedAddress } from "../../infrastructure/http/security/client-address.ts";
import {
  ADMIN_BROWSER_SECONDS,
  serializeBrowserCookie,
  serializeSessionCookie,
} from "../../infrastructure/http/security/cookie.ts";
import {
  authorizeCookieMutation as authorizeCookieMutationGuard,
  type CookieMutationInput,
  validateCsrfToken,
} from "../../infrastructure/http/security/csrf.ts";
import { parseCanonicalOrigin } from "../../infrastructure/http/security/origin.ts";

const DAY_MS = 86_400_000;
const MAX_TIMEOUT_MS = 31_536_000_000;
/** Wrong PINs allowed for one browser that has signed in before, or for one other address. */
const SOURCE_LIMITS = [
  { failures: 5, withinMs: 15 * 60_000 },
  { failures: 20, withinMs: DAY_MS },
] as const;
/** Wrong PINs a day from all addresses together. It never applies to a recognized browser. */
const EVERY_ADDRESS_LIMIT = 50;
const MAX_KNOWN_BROWSERS = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DUMMY_VERIFIER: PinVerifier = {
  verifierVersion: 1,
  scryptN: 16_384,
  scryptR: 8,
  scryptP: 1,
  scryptKeyLength: 32,
  salt: new Uint8Array(16),
  verifier: new Uint8Array(32),
};

export interface SessionSettings {
  readonly inactivityMs: number;
  readonly absoluteMs: number;
}

export interface SessionPolicy extends SessionSettings {
  readonly configured: boolean;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface ActiveAdminSession {
  readonly id: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly expiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly current: boolean;
}

export interface AuthClockOptions {
  readonly now?: () => Date;
}

export interface AuthManagementOptions extends AuthClockOptions {
  readonly actorType?: "admin" | "operator" | "system";
  readonly actorId?: string;
  readonly sessionId?: string;
}

export interface ActiveSessionListOptions extends AuthClockOptions {
  readonly limit?: number;
  readonly currentSessionId?: string;
}

export interface AuthServiceOptions extends AuthClockOptions {
  readonly session?: Partial<SessionSettings>;
  readonly idFactory?: () => string;
  readonly randomBytes?: (size: number) => Uint8Array;
  readonly canonicalOrigin?: string;
}

export interface CredentialStatus {
  readonly configured: boolean;
  readonly revision: number | null;
}

/** Where a sign-in comes from. */
export interface SignInOrigin {
  readonly address?: string;
  /** The token from an earlier sign-in that recognizes this browser. */
  readonly browser?: string | undefined;
  /** The session this browser already has, which a new one replaces. */
  readonly session?: string | undefined;
}

export interface AuthenticationResult {
  readonly authenticated: boolean;
  readonly throttled: boolean;
  readonly session?: string;
  readonly csrfToken?: string;
  readonly sessionId?: string;
  readonly cookie?: string;
  readonly browserCookie?: string;
  readonly expiresAt?: string;
  readonly absoluteExpiresAt?: string;
}

export interface AuthenticatedSession {
  readonly id: string;
  readonly credentialRevision: number;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly expiresAt: string;
  readonly absoluteExpiresAt: string;
}

export interface SessionMaterial {
  readonly session: string;
  readonly csrfToken: string;
  readonly cookie: string;
  readonly sessionId: string;
  readonly expiresAt: string;
  readonly absoluteExpiresAt: string;
}

export interface CredentialChangeOptions extends AuthClockOptions {
  readonly actorType?: "admin" | "operator" | "system";
  readonly actorId?: string;
  readonly randomBytes?: (size: number) => Uint8Array;
}

function dateNow(factory: (() => Date) | undefined): Date {
  const value = factory?.() ?? new Date();
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError("Invalid authentication clock");
  }
  return value;
}

function timestamp(factory: (() => Date) | undefined): string {
  return dateNow(factory).toISOString();
}

function validateSettings(settings: SessionSettings): SessionSettings {
  if (
    !Number.isSafeInteger(settings.inactivityMs) ||
    !Number.isSafeInteger(settings.absoluteMs) ||
    settings.inactivityMs < 60_000 ||
    settings.inactivityMs > MAX_TIMEOUT_MS ||
    settings.absoluteMs < 60_000 ||
    settings.absoluteMs > MAX_TIMEOUT_MS ||
    settings.inactivityMs > settings.absoluteMs
  ) {
    throw new RangeError("Session lifetimes are invalid");
  }
  return settings;
}

function defaults(options: AuthServiceOptions): SessionSettings {
  return validateSettings({
    inactivityMs: options.session?.inactivityMs ?? 30 * DAY_MS,
    absoluteMs: options.session?.absoluteMs ?? 365 * DAY_MS,
  });
}

function invalidPolicy(): never {
  throw new ApplicationError({
    category: "validation",
    code: "auth.invalid_session_policy",
    clientMessage:
      "Session lifetimes must be whole milliseconds from one minute to one year, with inactivity no longer than the absolute lifetime.",
  });
}

function policyInput(value: unknown): SessionSettings & { readonly expectedRevision: number } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalidPolicy();
  const prototype: unknown = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) invalidPolicy();
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== 3 ||
    keys.some((key) => !["inactivityMs", "absoluteMs", "expectedRevision"].includes(String(key)))
  ) {
    invalidPolicy();
  }
  const values: Record<string, unknown> = {};
  for (const key of ["inactivityMs", "absoluteMs", "expectedRevision"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) invalidPolicy();
    values[key] = descriptor.value;
  }
  const { inactivityMs, absoluteMs, expectedRevision } = values;
  if (
    typeof inactivityMs !== "number" ||
    typeof absoluteMs !== "number" ||
    typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    expectedRevision >= Number.MAX_SAFE_INTEGER
  ) {
    invalidPolicy();
  }
  try {
    validateSettings({ inactivityMs, absoluteMs });
  } catch {
    invalidPolicy();
  }
  return { inactivityMs, absoluteMs, expectedRevision };
}

function policyConflict(): never {
  throw new ApplicationError({
    category: "conflict",
    code: "auth.session_policy_changed",
    clientMessage: "Session settings changed concurrently. Reload before saving.",
  });
}

function sessionIdentifier(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new ApplicationError({
      category: "validation",
      code: "auth.invalid_session_id",
      clientMessage: "Choose a valid session.",
    });
  }
  return value;
}

function activeSession(
  row: SessionRecord | undefined,
  credentialRevision: number | undefined,
  nowMs: number,
  policy: SessionPolicy,
): SessionRecord | undefined {
  if (
    row === undefined ||
    credentialRevision === undefined ||
    row.revokedAt !== null ||
    row.credentialRevision !== credentialRevision
  ) {
    return undefined;
  }
  const createdAt = canonicalTimestamp(row.createdAt);
  const lastUsedAt = canonicalTimestamp(row.lastUsedAt);
  const storedExpiresAt = canonicalTimestamp(row.expiresAt);
  const storedAbsoluteExpiresAt = canonicalTimestamp(row.absoluteExpiresAt);
  if (
    createdAt === undefined ||
    lastUsedAt === undefined ||
    storedExpiresAt === undefined ||
    storedAbsoluteExpiresAt === undefined
  ) {
    return undefined;
  }
  const absoluteExpiresAt = policy.configured
    ? Math.min(storedAbsoluteExpiresAt, createdAt + policy.absoluteMs)
    : storedAbsoluteExpiresAt;
  const expiresAt = policy.configured
    ? Math.min(storedExpiresAt, absoluteExpiresAt, lastUsedAt + policy.inactivityMs)
    : storedExpiresAt;
  if (nowMs >= expiresAt || nowMs >= absoluteExpiresAt) return undefined;
  return {
    ...row,
    expiresAt: new Date(expiresAt).toISOString(),
    absoluteExpiresAt: new Date(absoluteExpiresAt).toISOString(),
  };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "ascii").digest();
}

function tokenFromBytes(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function before(now: string, ms: number): string {
  return new Date(Date.parse(now) - ms).toISOString();
}

function canonicalTimestamp(value: string): number | undefined {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) return undefined;
  return parsed;
}

export function parseSessionToken(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  try {
    const decoded = Buffer.from(value, "base64url");
    if (decoded.length !== 32 || decoded.toString("base64url") !== value) return undefined;
    return new Uint8Array(decoded);
  } catch {
    return undefined;
  }
}

function rawSessionRecord(
  id: string,
  sessionDigest: Uint8Array,
  csrfDigest: Uint8Array,
  revision: number,
  now: string,
  expires: string,
  absoluteExpires: string,
): SessionRecord {
  return {
    id,
    sessionDigest,
    csrfDigest,
    credentialRevision: revision,
    createdAt: now,
    lastUsedAt: now,
    expiresAt: expires,
    absoluteExpiresAt: absoluteExpires,
    revokedAt: null,
  };
}

function publicSession(row: SessionRecord): AuthenticatedSession {
  return {
    id: row.id,
    credentialRevision: row.credentialRevision,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    absoluteExpiresAt: row.absoluteExpiresAt,
  };
}

function genericResult(throttled: boolean): AuthenticationResult {
  return { authenticated: false, throttled };
}

export class AuthService {
  readonly #database: DatabaseExecutor;
  readonly #options: AuthServiceOptions;
  readonly #settings: SessionSettings;
  readonly #sessionListeners = new Set<(id?: string) => void>();

  constructor(database: DatabaseExecutor, options: AuthServiceOptions = {}) {
    if (
      options.canonicalOrigin !== undefined &&
      parseCanonicalOrigin(options.canonicalOrigin) === undefined
    ) {
      throw new TypeError("Invalid canonical external origin");
    }
    this.#database = database;
    this.#options = options;
    this.#settings = defaults(options);
  }

  onSessionInvalidated(listener: (id?: string) => void): () => void {
    this.#sessionListeners.add(listener);
    return () => {
      this.#sessionListeners.delete(listener);
    };
  }

  #invalidateSessions(id?: string): void {
    for (const listener of this.#sessionListeners) listener(id);
  }

  csrfForSession(sessionId: string, cookie: string | undefined): string {
    const row = readSessionById(this.#database, sessionId);
    if (row === undefined) throw new Error("Active session is missing");
    if (cookie !== undefined && validateCsrfToken(cookie, row.csrfDigest)) return cookie;
    const token = tokenFromBytes(randomBytes(32));
    replaceSessionCsrf(this.#database, sessionId, digest(token));
    return token;
  }

  getCredentialStatus(): CredentialStatus {
    const credential = readCredential(this.#database);
    return credential === undefined
      ? { configured: false, revision: null }
      : { configured: true, revision: credential.revision };
  }

  getSessionPolicy(): SessionPolicy {
    const stored = readSessionPolicy(this.#database);
    return {
      inactivityMs: stored.inactivityMs ?? this.#settings.inactivityMs,
      absoluteMs: stored.absoluteMs ?? this.#settings.absoluteMs,
      configured: stored.inactivityMs !== null,
      revision: stored.revision,
      updatedAt: stored.updatedAt,
    };
  }

  updateSessionPolicy(input: unknown, options: AuthManagementOptions = {}): SessionPolicy {
    const parsed = policyInput(input);
    return this.#database.withTransaction(() => {
      const current = this.getSessionPolicy();
      if (current.revision !== parsed.expectedRevision) policyConflict();
      if (
        current.configured &&
        current.inactivityMs === parsed.inactivityMs &&
        current.absoluteMs === parsed.absoluteMs
      ) {
        return current;
      }
      const now = timestamp(options.now ?? this.#options.now);
      if (!persistSessionPolicy(this.#database, parsed, now)) policyConflict();
      limitSessionLifetimes(this.#database, parsed.inactivityMs, parsed.absoluteMs);
      const updated = this.getSessionPolicy();
      appendActivity(this.#database, {
        category: "admin",
        action: "configuration_changed",
        actorType: options.actorType ?? "admin",
        ...(options.actorId === undefined ? {} : { actorId: options.actorId }),
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        entityType: "auth_session_settings",
        entityId: "1",
        details: {
          inactivity_ms: updated.inactivityMs,
          absolute_ms: updated.absoluteMs,
          revision: updated.revision,
        },
        occurredAt: now,
      });
      return updated;
    });
  }

  listActiveSessions(options: ActiveSessionListOptions = {}): ActiveAdminSession[] {
    const limit = options.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new ApplicationError({
        category: "validation",
        code: "auth.invalid_session_limit",
        clientMessage: "Session list limit must be between 1 and 100.",
      });
    }
    const currentSessionId =
      options.currentSessionId === undefined
        ? undefined
        : sessionIdentifier(options.currentSessionId);
    const now = timestamp(options.now ?? this.#options.now);
    return this.#database.withTransaction(() => {
      const credential = readCredential(this.#database);
      if (credential === undefined) return [];
      return listActiveSessionSummaries(
        this.#database,
        credential.revision,
        now,
        limit,
        currentSessionId,
      ).map((row) => ({ ...row, current: row.id === currentSessionId }));
    });
  }

  revokeSessionById(id: unknown, options: AuthManagementOptions = {}): boolean {
    const sessionId = sessionIdentifier(id);
    const now = timestamp(options.now ?? this.#options.now);
    const revoked = this.#database.withTransaction(() => {
      const row = activeSession(
        readSessionById(this.#database, sessionId),
        readCredential(this.#database)?.revision,
        Date.parse(now),
        this.getSessionPolicy(),
      );
      if (row === undefined || !revokeSession(this.#database, sessionId, now)) return false;
      appendActivity(this.#database, {
        category: "security",
        action: "session_revoked",
        actorType: options.actorType ?? "admin",
        ...(options.actorId === undefined ? {} : { actorId: options.actorId }),
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        entityType: "admin_session",
        entityId: sessionId,
        occurredAt: now,
      });
      return true;
    });
    if (revoked) this.#invalidateSessions(sessionId);
    return revoked;
  }

  async setPin(pin: unknown, options: CredentialChangeOptions = {}): Promise<CredentialStatus> {
    const verifier = await hashPin(
      pin,
      options.randomBytes === undefined ? {} : { randomBytes: options.randomBytes },
    );
    const now = timestamp(options.now ?? this.#options.now);
    this.#database.withTransaction(() => {
      if (readCredential(this.#database) !== undefined) {
        throw new Error("Credential is already configured");
      }
      if (!insertCredential(this.#database, verifier, 1, now, now)) {
        throw new Error("Credential is already configured");
      }
      revokeAllSessions(this.#database, now);
      this.#activity("credential_changed", options, now);
    });
    this.#invalidateSessions();
    return this.getCredentialStatus();
  }

  /**
   * Signs out and forgets every browser, as someone who knew the old PIN may have used one. The
   * browser that changed it stays recognized, so nobody's wrong PINs can keep it out. A wrong
   * current PIN counts as a failed sign-in, or a browser left signed in could try them all.
   */
  async changePin(
    currentPin: unknown,
    newPin: unknown,
    options: CredentialChangeOptions = {},
    from: SignInOrigin = {},
  ): Promise<{ readonly browserCookie: string }> {
    const verifier = await hashPin(
      newPin,
      options.randomBytes === undefined ? {} : { randomBytes: options.randomBytes },
    );
    const now = timestamp(options.now ?? this.#options.now);
    const { credential: current, attempt } = this.#startAttempt(from, now);
    if (attempt === undefined) {
      throw new ApplicationError({
        category: "rate_limited",
        code: "auth.throttled",
        clientMessage: "Too many wrong PINs. Try again later.",
      });
    }
    if (current === undefined || !(await verifyPin(currentPin, current))) {
      if (attempt.last) this.#recordLoginActivity("auth_throttled", now);
      else if (attempt.first) this.#recordLoginActivity("auth_login_failed", now);
      throw new ApplicationError({
        category: "validation",
        code: "auth.wrong_pin",
        clientMessage: "The current PIN is wrong.",
        details: { field: "currentPin" },
      });
    }
    const result = this.#database.withTransaction(() => {
      const latest = readCredential(this.#database);
      // The PIN took a moment to check. The session may have been ended in the meantime.
      const isSignedOut =
        from.session !== undefined && this.validateSession(from.session, options) === undefined;
      if (latest === undefined || latest.revision !== current.revision || isSignedOut) {
        throw new Error("Credential change was rejected");
      }
      if (
        !replaceCredential(
          this.#database,
          verifier,
          current.revision,
          current.revision + 1,
          latest.createdAt,
          now,
        )
      ) {
        throw new Error("Credential change was rejected");
      }
      deleteSignInFailure(this.#database, attempt.id);
      revokeAllSessions(this.#database, now);
      this.#activity("credential_changed", options, now);
      forgetBrowsers(this.#database);
      return { browserCookie: this.#rememberBrowser(undefined, now) };
    });
    this.#invalidateSessions();
    return result;
  }

  async resetPin(pin: unknown, options: CredentialChangeOptions = {}): Promise<CredentialStatus> {
    const actorType = options.actorType ?? "operator";
    if (actorType !== "operator" && actorType !== "system") {
      throw new Error("Credential reset was rejected");
    }
    const expected = readCredential(this.#database);
    const verifier = await hashPin(
      pin,
      options.randomBytes === undefined ? {} : { randomBytes: options.randomBytes },
    );
    const now = timestamp(options.now ?? this.#options.now);
    this.#database.withTransaction(() => {
      const current = readCredential(this.#database);
      if (current?.revision !== expected?.revision) {
        throw new Error("Credential reset was rejected");
      }
      if (expected === undefined) {
        if (!insertCredential(this.#database, verifier, 1, now, now)) {
          throw new Error("Credential reset was rejected");
        }
      } else if (
        !replaceCredential(
          this.#database,
          verifier,
          expected.revision,
          expected.revision + 1,
          expected.createdAt,
          now,
        )
      ) {
        throw new Error("Credential reset was rejected");
      }
      revokeAllSessions(this.#database, now);
      clearSignInFailures(this.#database);
      forgetBrowsers(this.#database);
      this.#activity("operator_pin_reset", options, now, actorType);
    });
    this.#invalidateSessions();
    return this.getCredentialStatus();
  }

  resetOperatorPin(pin: unknown, options: CredentialChangeOptions = {}): Promise<CredentialStatus> {
    return this.resetPin(pin, { ...options, actorType: "operator" });
  }

  async authenticate(
    pin: unknown,
    from: SignInOrigin = {},
    options: AuthClockOptions = {},
  ): Promise<AuthenticationResult> {
    const now = timestamp(options.now ?? this.#options.now);
    const { browser, credential, known, attempt } = this.#startAttempt(from, now);
    // Every answer takes one scrypt, also when the attempt is already refused.
    const validPin = await verifyPin(
      pin,
      attempt === undefined ? DUMMY_VERIFIER : (credential ?? DUMMY_VERIFIER),
    );
    if (attempt === undefined) return genericResult(true);
    if (!validPin || credential === undefined) {
      if (attempt.last) this.#recordLoginActivity("auth_throttled", now);
      else if (attempt.first) this.#recordLoginActivity("auth_login_failed", now);
      return genericResult(false);
    }

    let replacedSessionId: string | undefined;
    const signedIn = this.#database.withTransaction(() => {
      if (readCredential(this.#database)?.revision !== credential.revision) return undefined;
      deleteSignInFailure(this.#database, attempt.id);
      if (known && browser !== undefined) deleteBrowserFailures(this.#database, browser);
      const previous = parseSessionToken(from.session);
      if (previous !== undefined) {
        const old = readSessionByDigest(this.#database, digest(tokenFromBytes(previous)));
        if (old !== undefined && revokeSession(this.#database, old.id, now))
          replacedSessionId = old.id;
      }
      const created = this.#makeSession(credential.revision, now);
      insertSession(this.#database, created.record);
      this.#activity("auth_login_succeeded", options, now, "admin", created.record.id);
      return {
        ...created.public,
        browserCookie: this.#rememberBrowser(known ? from.browser : undefined, now),
      };
    });
    if (signedIn === undefined) {
      this.#recordLoginActivity("auth_login_failed", now);
      return genericResult(false);
    }
    if (replacedSessionId !== undefined) this.#invalidateSessions(replacedSessionId);
    return { authenticated: true, throttled: false, ...signedIn };
  }

  /** Counted as wrong until the PIN proves right, so guesses sent together can't pass the limit. */
  #startAttempt(from: SignInOrigin, now: string) {
    const browser = from.browser === undefined ? undefined : digest(from.browser);
    return this.#database.withTransaction(() => {
      pruneSignInFailures(this.#database, before(now, DAY_MS), now);
      const known = browser !== undefined && isKnownBrowser(this.#database, browser);
      const source = known ? { browser } : { address: countedAddress(from.address ?? "unknown") };
      return {
        browser,
        credential: readCredential(this.#database),
        known,
        attempt: this.#reserveAttempt(source, now),
      };
    });
  }

  /** Counts an attempt before its PIN is checked, or returns undefined when a limit is reached. */
  #reserveAttempt(
    source: SignInSource,
    now: string,
  ): { readonly id: number | bigint; readonly first: boolean; readonly last: boolean } | undefined {
    const left = SOURCE_LIMITS.map(
      ({ failures, withinMs }) =>
        failures - countSignInFailures(this.#database, source, before(now, withinMs)),
    );
    const first = left[0] === SOURCE_LIMITS[0].failures;
    if ("address" in source)
      left.push(
        EVERY_ADDRESS_LIMIT -
          countSignInFailures(this.#database, "every address", before(now, DAY_MS)),
      );
    const least = Math.min(...left);
    if (least <= 0) return undefined;
    return { id: insertSignInFailure(this.#database, source, now), first, last: least === 1 };
  }

  /** Keeps a recognized browser's token, or gives a new browser one. */
  #rememberBrowser(token: string | undefined, now: string): string {
    const kept = token ?? tokenFromBytes(randomBytes(32));
    rememberBrowser(this.#database, digest(kept), now, MAX_KNOWN_BROWSERS);
    return serializeBrowserCookie(kept, { secure: this.#secure() });
  }

  authenticateSession(
    token: unknown,
    options: AuthClockOptions = {},
  ): AuthenticatedSession | undefined {
    const parsed = parseSessionToken(token);
    if (parsed === undefined) return undefined;
    const nowDate = dateNow(options.now ?? this.#options.now);
    return this.#database.withTransaction(() => {
      const nowMs = nowDate.getTime();
      const row = readSessionByDigest(this.#database, digest(token as string));
      const credential = readCredential(this.#database);
      const policy = this.getSessionPolicy();
      const active = activeSession(row, credential?.revision, nowMs, policy);
      if (row === undefined || active === undefined) return undefined;
      // A longer policy must still refresh an active session before its
      // previously captured, shorter inactivity deadline elapses.
      const capturedWindow = Date.parse(active.expiresAt) - Date.parse(active.lastUsedAt);
      const due = Math.min(5 * 60_000, policy.inactivityMs / 4, capturedWindow / 4);
      if (nowMs - Date.parse(active.lastUsedAt) >= due) {
        const nextExpires = new Date(
          Math.min(nowMs + policy.inactivityMs, Date.parse(active.absoluteExpiresAt)),
        ).toISOString();
        conditionalTouchSession(
          this.#database,
          row.id,
          row.lastUsedAt,
          nowDate.toISOString(),
          nextExpires,
          row.absoluteExpiresAt,
        );
        const refreshed = activeSession(
          readSessionByDigest(this.#database, digest(token as string)),
          credential?.revision,
          nowMs,
          policy,
        );
        return refreshed === undefined ? undefined : publicSession(refreshed);
      }
      return publicSession(active);
    });
  }

  validateSession(token: unknown, options?: AuthClockOptions): AuthenticatedSession | undefined {
    const parsed = parseSessionToken(token);
    if (parsed === undefined) return undefined;
    const nowDate = dateNow(options?.now ?? this.#options.now);
    const nowMs = nowDate.getTime();
    const row = readSessionByDigest(this.#database, digest(token as string));
    const credential = readCredential(this.#database);
    const active = activeSession(row, credential?.revision, nowMs, this.getSessionPolicy());
    return active === undefined ? undefined : publicSession(active);
  }

  revoke(token: unknown, options: AuthClockOptions = {}): boolean {
    if (typeof token !== "string") return false;
    const parsed = parseSessionToken(token);
    if (parsed === undefined) return false;
    const now = timestamp(options.now ?? this.#options.now);
    const revokedId = this.#database.withTransaction(() => {
      const row = readSessionByDigest(this.#database, digest(token));
      if (row === undefined || !revokeSession(this.#database, row.id, now)) return undefined;
      appendActivity(this.#database, {
        category: "security",
        action: "session_revoked",
        actorType: "system",
        sessionId: row.id,
        occurredAt: now,
      });
      return row.id;
    });
    if (revokedId !== undefined) this.#invalidateSessions(revokedId);
    return revokedId !== undefined;
  }

  revokeAll(options: AuthClockOptions = {}): number {
    const now = timestamp(options.now ?? this.#options.now);
    const revoked = this.#database.withTransaction(() => {
      const count = revokeAllSessions(this.#database, now);
      if (count > 0) {
        appendActivity(this.#database, {
          category: "security",
          action: "sessions_revoked",
          actorType: "system",
          details: { count },
          occurredAt: now,
        });
      }
      return count;
    });
    if (revoked > 0) this.#invalidateSessions();
    return revoked;
  }

  /** Rotate the active Admin session and invalidate stale forms in every workspace. */
  rotateForWorkspace(token: string): SessionMaterial | undefined {
    return this.#database.withTransaction(() => {
      const current = this.validateSession(token);
      if (current === undefined) return undefined;
      const now = timestamp(this.#options.now);
      const material = this.#makeSession(
        current.credentialRevision,
        now,
        current.absoluteExpiresAt,
      );
      const count = revokeAllSessions(this.#database, now);
      insertSession(this.#database, material.record);
      appendActivity(this.#database, {
        category: "security",
        action: "sessions_revoked",
        actorType: "admin",
        sessionId: current.id,
        details: { count, reason: "workspace_changed" },
        occurredAt: now,
      });
      return material.public;
    });
  }

  /** Also drops old wrong PINs and forgets browsers whose cookie has expired. */
  pruneExpiredSessions(options: AuthClockOptions = {}): number {
    const now = timestamp(options.now ?? this.#options.now);
    return this.#database.withTransaction(() => {
      pruneSignInFailures(this.#database, before(now, DAY_MS), now);
      forgetBrowsers(this.#database, before(now, ADMIN_BROWSER_SECONDS * 1_000));
      return pruneSessions(this.#database, now, 1_000);
    });
  }

  authorizeCookieMutation(
    input: CookieMutationInput,
    { isActivity = true, ...options }: AuthClockOptions & { readonly isActivity?: boolean } = {},
  ): AuthenticatedSession | undefined {
    const { canonicalOrigin } = this.#options;
    return this.#database.withTransaction(() => {
      let token: string | undefined;
      return authorizeCookieMutationGuard(
        { ...input, canonicalOrigin },
        (candidate) => {
          token = candidate;
          return isActivity
            ? this.authenticateSession(candidate, options)
            : this.validateSession(candidate, options);
        },
        () => {
          if (token === undefined) return new Uint8Array(0);
          const row = readSessionByDigest(this.#database, digest(token));
          return row?.csrfDigest ?? new Uint8Array(0);
        },
      ) as AuthenticatedSession | undefined;
    });
  }

  #makeSession(
    revision: number,
    now: string,
    absoluteExpiresAt?: string,
  ): { readonly record: SessionRecord; readonly public: SessionMaterial } {
    const random = this.#options.randomBytes ?? randomBytes;
    const sessionBytes = random(32);
    const csrfBytes = random(32);
    if (
      !(sessionBytes instanceof Uint8Array) ||
      !(csrfBytes instanceof Uint8Array) ||
      sessionBytes.byteLength !== 32 ||
      csrfBytes.byteLength !== 32
    ) {
      throw new TypeError("Invalid session randomness");
    }
    const token = tokenFromBytes(sessionBytes);
    const csrfToken = tokenFromBytes(csrfBytes);
    const policy = this.getSessionPolicy();
    const absolute = new Date(
      Math.min(
        Date.parse(now) + policy.absoluteMs,
        absoluteExpiresAt === undefined ? Infinity : Date.parse(absoluteExpiresAt),
      ),
    ).toISOString();
    const expires = new Date(
      Math.min(Date.parse(now) + policy.inactivityMs, Date.parse(absolute)),
    ).toISOString();
    const id = (this.#options.idFactory ?? randomUUID)();
    if (!UUID.test(id)) throw new TypeError("Invalid session identifier");
    const record = rawSessionRecord(
      id,
      digest(token),
      digest(csrfToken),
      revision,
      now,
      expires,
      absolute,
    );
    return {
      record,
      public: {
        session: token,
        csrfToken,
        cookie: serializeSessionCookie(token, absolute, {
          now: new Date(now),
          secure: this.#secure(),
        }),
        sessionId: id,
        expiresAt: expires,
        absoluteExpiresAt: absolute,
      },
    };
  }

  #secure(): boolean {
    return this.#options.canonicalOrigin?.startsWith("https:") === true;
  }

  #activity(
    action: "credential_changed" | "operator_pin_reset" | "auth_login_succeeded",
    options: { readonly now?: () => Date; readonly actorId?: string },
    occurredAt: string,
    actorType = "admin",
    sessionId?: string,
  ): void {
    appendActivity(this.#database, {
      category: action === "operator_pin_reset" ? "system" : "security",
      action,
      actorType,
      ...(options.actorId === undefined ? {} : { actorId: options.actorId }),
      ...(sessionId === undefined ? {} : { sessionId }),
      occurredAt,
    });
  }

  #recordLoginActivity(action: "auth_login_failed" | "auth_throttled", occurredAt: string): void {
    appendActivity(this.#database, {
      category: "security",
      action,
      actorType: "system",
      occurredAt,
    });
  }
}

export function createAuthService(
  database: DatabaseExecutor,
  options?: AuthServiceOptions,
): AuthService {
  return new AuthService(database, options);
}
