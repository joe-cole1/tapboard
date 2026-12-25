import { randomUUID } from "node:crypto";

import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import type { ActivityAction } from "../activity/types.ts";
import { insertConnection, recordConnectionResult } from "../connectors/repository.ts";
import type { MachineKeyService } from "../machine-keys/service.ts";
import type { LiveStateReader } from "../outbound/live-state.ts";
import type { StateMessage } from "../outbound/messages.ts";
import { InMemoryTelemetryRateLimiter } from "../telemetry/rate-limiter.ts";
import type { TelemetryActorOptions } from "../telemetry/service.ts";
import {
  insertReadClient,
  listReadClients,
  readReadClient,
  readReadClientByKey,
  readReadClientByName,
  updateReadClient,
  type ClientKind,
  type ReadClientRow,
} from "./repository.ts";

const RATE = { rateLimitSamplesPerMinute: 120, rateLimitBurstSamples: 60 } as const;
/** A key that asks every second must not write every second. */
const HISTORY_EVERY_MS = 5 * 60_000;
const MAX_NAME_BYTES = 120;

/** What one key may read. */
export interface ReadScope {
  /** `null` is every Tap that is on, also later ones; an empty list is none. */
  readonly tapIds: readonly string[] | null;
  readonly equipmentIds: readonly string[];
  readonly showMysteryNames: boolean;
}

export interface ReadClient {
  readonly id: string;
  readonly name: string;
  readonly scope: ReadScope;
  readonly keyPublicId: string;
  readonly keyCreatedAt: string;
  /** For the key it has now; kept to about five minutes. */
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly removedAt: string | null;
}

interface ReadClientInput {
  readonly name: unknown;
  /** A maintenance key has none: it reads nothing. */
  readonly scope?: ReadScope;
}

const NOTHING: ReadScope = { tapIds: [], equipmentIds: [], showMysteryNames: false };

const isTextList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** A stored choice that can't be read shows nothing: it must never turn into "everything". */
function storedScope(json: string): ReadScope {
  const { tapIds, equipmentIds, showMysteryNames } = JSON.parse(json) as Record<string, unknown>;
  if ((tapIds !== null && !isTextList(tapIds)) || !isTextList(equipmentIds)) return NOTHING;
  return { tapIds, equipmentIds, showMysteryNames: showMysteryNames === true };
}

const conflict = (code: string, clientMessage: string): ApplicationError =>
  new ApplicationError({ category: "conflict", code, clientMessage });

function validateName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name === "" || Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES || /\p{Cc}/u.test(name))
    throw new ApplicationError({
      category: "validation",
      code: "read_api.invalid_name",
      clientMessage: `Enter a name of at most ${MAX_NAME_BYTES} characters.`,
    });
  return name;
}

const KINDS = {
  "read-key": { permission: "read", answered: "read.answered", refused: "read.rate_limited" },
  "maintenance-key": {
    permission: "maintain",
    answered: "maintenance.received",
    refused: "maintenance.rate_limited",
  },
} as const satisfies Record<ClientKind, object>;

/** Keys for the operator's own programs: to ask for the current state, or to log maintenance. */
export class ClientKeyService {
  readonly #database: DatabaseExecutor;
  readonly #machineKeys: MachineKeyService;
  readonly #clock: () => Date;
  readonly #kind: ClientKind;
  readonly #limiter = new InMemoryTelemetryRateLimiter();
  readonly #recordedAt = new Map<string, number>();

  constructor(dependencies: {
    readonly database: DatabaseExecutor;
    readonly machineKeyService: MachineKeyService;
    readonly kind: ClientKind;
    readonly clock?: () => Date;
  }) {
    this.#database = dependencies.database;
    this.#machineKeys = dependencies.machineKeyService;
    this.#clock = dependencies.clock ?? (() => new Date());
    this.#kind = dependencies.kind;
  }

  list(): readonly ReadClient[] {
    return listReadClients(this.#database, this.#kind).map((row) => this.#client(row));
  }

  get(id: string): ReadClient {
    return this.#client(this.#row(id));
  }

  create(
    input: ReadClientInput,
    actor: TelemetryActorOptions = {},
  ): { readonly client: ReadClient; readonly token: string } {
    const name = validateName(input.name);
    return this.#database.withTransaction(() => {
      this.#requireFreeName(name);
      const issued = this.#machineKeys.create(name, {
        permission: KINDS[this.#kind].permission,
        now: this.#clock,
        suppressActivity: true,
      });
      const at = this.#clock().toISOString();
      const id = randomUUID();
      insertConnection(this.#database, id, this.#kind, at);
      insertReadClient(this.#database, {
        connection_id: id,
        name,
        current_machine_key_id: issued.descriptor.id,
        config_json: JSON.stringify(input.scope ?? {}),
        created_at: at,
        updated_at: at,
        removed_at: null,
      });
      this.#announce("api_key_created", id, actor);
      return { client: this.get(id), token: issued.token };
    });
  }

  /** `revision` is the `updatedAt` the operator saw. */
  update(
    id: string,
    input: ReadClientInput,
    revision: string,
    actor: TelemetryActorOptions = {},
  ): ReadClient {
    const name = validateName(input.name);
    return this.#database.withTransaction(() => {
      const row = this.#activeRow(id);
      if (row.updated_at !== revision)
        throw conflict(
          "read_api.changed",
          "Not saved. This key was changed since you opened the page. Check it and save again.",
        );
      if (row.name !== name) this.#requireFreeName(name);
      updateReadClient(this.#database, {
        ...row,
        name,
        config_json: JSON.stringify(input.scope ?? {}),
        updated_at: this.#later(row),
      });
      this.#announce("entity_changed", id, actor);
      return this.get(id);
    });
  }

  /** The new key; the old one stops working at once. */
  replaceKey(id: string, actor: TelemetryActorOptions = {}): string {
    return this.#database.withTransaction(() => {
      const row = this.#activeRow(id);
      const issued = this.#machineKeys.rotate(row.current_machine_key_id, row.name, {
        now: this.#clock,
        suppressActivity: true,
      });
      updateReadClient(this.#database, {
        ...row,
        current_machine_key_id: issued.descriptor.id,
        updated_at: this.#later(row),
      });
      this.#announce("api_key_rotated", id, actor);
      return issued.token;
    });
  }

  remove(id: string, actor: TelemetryActorOptions = {}): void {
    this.#database.withTransaction(() => {
      const row = this.#activeRow(id);
      this.#machineKeys.revoke(row.current_machine_key_id, {
        now: this.#clock,
        suppressActivity: true,
      });
      const at = this.#later(row);
      updateReadClient(this.#database, { ...row, updated_at: at, removed_at: at });
      this.#announce("api_key_revoked", id, actor);
    });
  }

  authenticate(token: string): ReadClient | undefined {
    const verified = this.#machineKeys.verify(token, {
      permission: KINDS[this.#kind].permission,
      now: this.#clock,
    });
    if (verified === undefined) return undefined;
    const row = readReadClientByKey(this.#database, this.#kind, verified.id);
    return row === undefined || row.removed_at !== null ? undefined : this.#client(row);
  }

  /** Whether it may ask now; counts the request and keeps the history. */
  admit(id: string): boolean {
    const now = this.#clock();
    const admitted = this.#limiter.consume(id, 1, now.getTime(), RATE);
    const code = KINDS[this.#kind][admitted ? "answered" : "refused"];
    const key = `${id}:${code}`;
    const since = now.getTime() - (this.#recordedAt.get(key) ?? -Infinity);
    // Less than nothing: the clock was set back.
    if (since >= HISTORY_EVERY_MS || since < 0) {
      this.#recordedAt.set(key, now.getTime());
      recordConnectionResult(this.#database, {
        connectionId: id,
        kind: this.#kind === "read-key" ? "read" : "maintenance",
        outcome: admitted ? "ok" : "problem",
        code,
        at: now.toISOString(),
      });
    }
    return admitted;
  }

  #row(id: string): ReadClientRow {
    const row = readReadClient(this.#database, this.#kind, id);
    if (row === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "connections.not_found",
        clientMessage: "Connection not found.",
      });
    return row;
  }

  #activeRow(id: string): ReadClientRow {
    const row = this.#row(id);
    if (row.removed_at !== null)
      throw conflict("read_api.removed", "This key was removed and can't be changed.");
    return row;
  }

  #requireFreeName(name: string): void {
    if (readReadClientByName(this.#database, name) !== undefined)
      throw conflict("read_api.name_conflict", `A key named "${name}" already exists.`);
  }

  /** Two changes in one millisecond must still be two revisions. */
  #later(row: ReadClientRow): string {
    return new Date(
      Math.max(this.#clock().getTime(), Date.parse(row.updated_at) + 1),
    ).toISOString();
  }

  #announce(action: ActivityAction, id: string, actor: TelemetryActorOptions): void {
    appendActivity(
      this.#database,
      {
        category: action === "entity_changed" ? "domain" : "integration",
        action,
        actorType: actor.actorType ?? "operator",
        ...(actor.actorId === undefined ? {} : { actorId: actor.actorId }),
        ...(actor.sessionId === undefined ? {} : { sessionId: actor.sessionId }),
        entityType: "read_client",
        entityId: id,
      },
      { now: this.#clock },
    );
  }

  #client(row: ReadClientRow): ReadClient {
    const key = this.#machineKeys.get(row.current_machine_key_id);
    if (key === undefined) throw new Error("A read key has no stored key");
    return {
      id: row.connection_id,
      name: row.name,
      scope: storedScope(row.config_json),
      keyPublicId: key.publicId,
      keyCreatedAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      removedAt: row.removed_at,
    };
  }
}

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** The same states live state sends, for what `scope` allows: Taps by number, then Equipment. */
export function currentState(
  reader: LiveStateReader,
  scope: ReadScope,
  now: Date,
): {
  readonly version: 1;
  readonly sent_at: string;
  readonly states: readonly StateMessage[];
} {
  const sentAt = now.toISOString();
  const states = [
    ...reader
      .tapIds()
      .filter((id) => scope.tapIds?.includes(id) !== false)
      .map((id) => ({ kind: "tap", id }) as const),
    ...scope.equipmentIds.map((id) => ({ kind: "equipment", id }) as const),
  ].flatMap((target) => {
    const state = reader.read(target, scope.showMysteryNames, now.getTime());
    return state === undefined ? [] : [{ ...state.body, sent_at: sentAt }];
  });
  return {
    version: 1,
    sent_at: sentAt,
    states: states.sort((left, right) => {
      if (left.target === "tap")
        return right.target === "tap" ? left.tap.number - right.tap.number : -1;
      return right.target === "tap" ? 1 : byName.compare(left.equipment.name, right.equipment.name);
    }),
  };
}
