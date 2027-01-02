import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { Workspace } from "../../shared/web/admin.ts";
import { countEntries, findEntry, insertEntry, pruneEntries, updateEntry } from "./repository.ts";

type MutationRequest = Pick<IncomingMessage, "method" | "url" | "headers">;
type Body = Readonly<Record<string, unknown>>;
interface Result {
  readonly status: number;
  readonly body: Body;
}

const TTL_MS = 10 * 60_000;
const MAX_ENTRIES = 512;
const MAX_RESPONSE_BYTES = 262_144;
const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu;

/**
 * Mixed into the hash of a request that carries a password or a key, and kept in memory only. The
 * stored hash can then never be used to guess them. A retry after a restart is refused, so it
 * can't act twice.
 */
const SECRET_HASH_KEY = randomBytes(32);

function identity(request: MutationRequest, body: unknown, hasSecret: boolean) {
  const key = request.headers["idempotency-key"];
  if (typeof key !== "string" || !UUID.test(key)) {
    throw new ApplicationError({
      category: "validation",
      code: "idempotency.invalid_key",
      clientMessage: "Send a UUID version 4 Idempotency-Key for this action.",
    });
  }
  const url = new URL(request.url ?? "/", "http://tapboard.local");
  const hash = hasSecret ? createHmac("sha256", SECRET_HASH_KEY) : createHash("sha256");
  const requestHash = hash
    .update(
      JSON.stringify([
        request.method,
        url.pathname,
        url.search,
        body === undefined ? "" : JSON.stringify(body),
      ]),
    )
    .digest("hex");
  return { key: key.toLowerCase(), requestHash, hasSecret };
}

function entry(requestHash: string, result: Result) {
  const responseJson = JSON.stringify(result.body);
  if (Buffer.byteLength(responseJson) > MAX_RESPONSE_BYTES) {
    throw new Error("Idempotent Admin response exceeds its storage limit");
  }
  return { requestHash, status: result.status, responseJson };
}

export class AdminIdempotency {
  readonly #database: DatabaseExecutor;
  readonly #workspace: Workspace;
  readonly #now: () => number;
  readonly #finishing = new Set<string>();

  constructor(database: DatabaseExecutor, workspace: Workspace, now = Date.now) {
    this.#database = database;
    this.#workspace = workspace;
    this.#now = now;
  }

  #lookup(
    { key, requestHash, hasSecret }: ReturnType<typeof identity>,
    now: number,
  ): Result | undefined {
    pruneEntries(this.#database, now);
    const existing = findEntry(this.#database, this.#workspace, key);
    if (existing !== undefined) {
      if (existing.requestHash !== requestHash) {
        throw new ApplicationError({
          category: "conflict",
          code: "idempotency.request_conflict",
          clientMessage: hasSecret
            ? "This may have been saved already. Reload the page and check before you try again."
            : "This action key was already used for a different request.",
        });
      }
      if (this.#finishing.has(key)) {
        throw new ApplicationError({
          category: "conflict",
          code: "idempotency.in_progress",
          clientMessage: "This action is still finishing. Try again shortly.",
          details: { retryAfterSeconds: 1 },
        });
      }
      return { status: existing.status, body: JSON.parse(existing.responseJson) as Body };
    }
    if (countEntries(this.#database, this.#workspace) >= MAX_ENTRIES) {
      throw new ApplicationError({
        category: "rate_limited",
        code: "idempotency.capacity",
        clientMessage: "Too many recent actions. Try again after their replay window expires.",
        details: { retryAfterSeconds: TTL_MS / 1_000 },
      });
    }
    return undefined;
  }

  /** `hasSecret`: the request carries a password or a key. */
  run(request: MutationRequest, body: unknown, work: () => Result, hasSecret = false): Result {
    const id = identity(request, body, hasSecret);
    const { key, requestHash } = id;
    return this.#database.withTransaction(() => {
      const now = this.#now();
      const replay = this.#lookup(id, now);
      if (replay !== undefined) return replay;
      const result = work();
      insertEntry(this.#database, this.#workspace, key, now + TTL_MS, entry(requestHash, result));
      return result;
    });
  }

  /** The local commit records a recoverable reply before optional external work starts. */
  async runWithFollowUp(
    request: MutationRequest,
    body: unknown,
    work: (record: (result: Result) => void) => Promise<Result>,
    hasSecret = false,
  ): Promise<Result> {
    const id = identity(request, body, hasSecret);
    const { key, requestHash } = id;
    const now = this.#now();
    const expiresAt = now + TTL_MS;
    const replay = this.#database.withTransaction(() => this.#lookup(id, now));
    if (replay !== undefined) return replay;
    this.#finishing.add(key);
    try {
      const result = await work((fallback) => {
        // Called inside the feature's write transaction, before any await.
        insertEntry(this.#database, this.#workspace, key, expiresAt, entry(requestHash, fallback));
      });
      updateEntry(this.#database, this.#workspace, key, expiresAt, entry(requestHash, result));
      return result;
    } finally {
      this.#finishing.delete(key);
    }
  }
}

export function sendMutation(
  response: ServerResponse,
  idempotency: AdminIdempotency | undefined,
  request: MutationRequest,
  input: unknown,
  work: () => Result,
  hasSecret = false,
): void {
  const result =
    idempotency === undefined ? work() : idempotency.run(request, input, work, hasSecret);
  sendJson(response, result.status, result.body);
}
