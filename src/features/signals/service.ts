import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import { recordConnectionResult } from "../connectors/repository.ts";
import { findTapByNumber } from "../taps/repository.ts";
import type { DetectorService } from "../telemetry/detector-service.ts";
import { InMemoryTelemetryRateLimiter } from "../telemetry/rate-limiter.ts";
import type { TelemetryActorOptions, TelemetryService } from "../telemetry/service.ts";
import {
  TELEMETRY_AUTHORITY_ROLES,
  TELEMETRY_NORMALIZATION_VERSION,
  type SingleIngestResult,
  type TapTelemetryAuthority,
  type TelemetryAuthorityRole,
  type TelemetrySource,
} from "../telemetry/types.ts";
import { addFlowRate, type FlowRateCounter } from "./flow-rate.ts";
import { evaluateRow, mappedRole, type SignalMapping } from "./mapping.ts";
import { readMessage, type MessageFields, type MessageProblem } from "./message.ts";
import {
  insertSignalInput,
  listMappedMetrics,
  readSignalInput,
  replaceMapping,
  updateKeyPlace,
  type SignalInput,
  type StoredMappingRow,
} from "./repository.ts";

/** One value this often isn't a number before anyone is told; a restarting device sends a few. */
const BAD_VALUES_IN_A_ROW = 3;
/** The same problem is written to the history at most this often. */
const NOTE_EVERY_MS = 60_000;

export type SignalProblem = MessageProblem | "signal.time_unreadable" | "signal.no_match";

export interface SkippedField {
  readonly field: string;
  readonly tapNumber: number;
  readonly reason: "missing" | "not_a_number" | "out_of_bounds";
}

export type ReceivedMessage =
  | { readonly outcome: "problem"; readonly code: SignalProblem }
  | { readonly outcome: "unmapped" }
  | {
      readonly outcome: "read";
      readonly taps: readonly {
        readonly tapNumber: number;
        readonly outcome: SingleIngestResult["outcome"];
        readonly code: string;
        readonly metrics: readonly string[];
      }[];
      readonly skipped: readonly SkippedField[];
    };

/** What one mapping row last received. */
export interface LastValue {
  readonly input: number;
  readonly value: number;
  readonly at: string;
}

export interface LastMessage {
  readonly at: string;
  readonly fields: MessageFields;
}

export interface SignalStatus {
  readonly problem?: { readonly code: string; readonly since: string; readonly tapNumber?: number };
  /** Messages arrive, but nothing says what they mean yet. */
  readonly unmapped?: true;
}

interface RowState {
  last?: LastValue;
  notANumber: number;
  problem?: { readonly code: string; readonly since: string };
  rate?: FlowRateCounter;
}

/**
 * What a connection last sent, in memory only: a message is never stored. After a restart it
 * fills in with the next message.
 */
interface LiveState {
  message?: LastMessage;
  problem?: { readonly code: string; readonly since: string };
  rows: Map<number, RowState>;
  readonly notedAt: Map<string, number>;
}

export interface TakenRole {
  /** Names exactly this takeover, so agreeing to one never agrees to another. */
  readonly key: string;
  readonly tapNumber: number;
  readonly role: TelemetryAuthorityRole;
  readonly sourceName: string;
}

export interface SignalServiceDependencies {
  readonly database: DatabaseConnection;
  readonly telemetryService: TelemetryService;
  readonly detectorService: Pick<DetectorService, "onInputRemapped">;
  readonly clock?: () => Date;
}

function conflict(code: string, clientMessage: string): ApplicationError {
  return new ApplicationError({ category: "conflict", code, clientMessage });
}

const roleSource = (authority: TapTelemetryAuthority, role: TelemetryAuthorityRole) =>
  authority[role]?.sourceId ?? null;

/** Two rows that give the detectors the same numbers. */
const sameSignal = (left: StoredMappingRow | undefined, right: StoredMappingRow | undefined) =>
  left?.field === right?.field &&
  left?.metric === right?.metric &&
  left?.unit === right?.unit &&
  left?.scale === right?.scale &&
  left?.offset === right?.offset;

/**
 * A device's own JSON, posted to a JSON webhook or read from its address: a mapping says which
 * field is which reading of which Tap. Each connection is also a telemetry source, so its readings
 * take the ordinary path to the detectors, with the same receipts, order rules and Tap roles.
 */
export class SignalService {
  readonly #database: DatabaseConnection;
  readonly #telemetry: TelemetryService;
  readonly #detector: SignalServiceDependencies["detectorService"];
  readonly #clock: () => Date;
  readonly #limiter = new InMemoryTelemetryRateLimiter();
  readonly #live = new Map<string, LiveState>();

  constructor(dependencies: SignalServiceDependencies) {
    this.#database = dependencies.database;
    this.#telemetry = dependencies.telemetryService;
    this.#detector = dependencies.detectorService;
    this.#clock = dependencies.clock ?? (() => new Date());
  }

  createWebhook(
    input: { readonly name: string; readonly keyInAddress: boolean },
    options: TelemetryActorOptions = {},
  ): { readonly source: TelemetrySource; readonly token: string } {
    return this.#database.withTransaction(() => {
      const { source, initialToken } = this.#telemetry.createSource(
        { name: input.name },
        options,
        "json-webhook",
      );
      insertSignalInput(this.#database, source.id, input.keyInAddress, source.createdAt);
      return { source, token: initialToken };
    });
  }

  /** A key works in one place only, so changing the place always takes a new key. */
  replaceKey(id: string, keyInAddress: boolean, options: TelemetryActorOptions = {}): string {
    return this.#database.withTransaction(() => {
      this.getInput(id);
      const { replacementToken } = this.#telemetry.rotateSourceKey(id, options);
      updateKeyPlace(this.#database, id, keyInAddress);
      return replacementToken;
    });
  }

  getInput(id: string): SignalInput {
    const input = readSignalInput(this.#database, id);
    if (input === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "signals.not_found",
        clientMessage: "Connection not found.",
      });
    return input;
  }

  /** The connection a key belongs to, only at its own address and in the place chosen for it. */
  authenticate(
    id: string,
    token: string,
    place: "header" | "address",
  ): TelemetrySource | undefined {
    const source = this.#telemetry.authenticateSourceToken(token, "json-webhook");
    if (source === undefined || source.id !== id) return undefined;
    const input = readSignalInput(this.#database, id);
    return input?.keyInAddress === (place === "address") ? source : undefined;
  }

  // --- Mapping ---

  /** The jobs this mapping would take from other connections. */
  takenRoles(id: string, mapping: SignalMapping): readonly TakenRole[] {
    return this.#roleChanges([], this.#stored(mapping)).flatMap(({ tapNumber, roles, now }) =>
      [...roles].flatMap((role) => {
        const holder = roleSource(now, role);
        if (holder === null || holder === id) return [];
        const sourceName = this.#telemetry.getSourceById(holder)?.name ?? "another connection";
        return [{ key: `${tapNumber}:${role}:${holder}`, tapNumber, role, sourceName }];
      }),
    );
  }

  /** The jobs every connection with a mapping has on a Tap, if any. */
  mappedRoles(tapId: string): ReadonlyMap<string, ReadonlySet<TelemetryAuthorityRole>> {
    const roles = new Map<string, Set<TelemetryAuthorityRole>>();
    for (const { connectionId, metric } of listMappedMetrics(this.#database, tapId)) {
      const mapped = roles.get(connectionId) ?? new Set<TelemetryAuthorityRole>();
      if (metric !== null) mapped.add(mappedRole(metric));
      roles.set(connectionId, mapped);
    }
    return roles;
  }

  /**
   * Saves a mapping and makes this connection the Taps' sensor for exactly what it maps, in one
   * transaction. Numbers that mean something else now start a fresh level, so a new scale factor
   * never looks like a pour.
   */
  saveMapping(
    id: string,
    mapping: SignalMapping,
    choices: {
      readonly revision: string;
      /** The keys of the jobs to take from the connections that do them now. */
      readonly replace: readonly string[];
    },
    options: TelemetryActorOptions = {},
  ): void {
    this.#database.withTransaction(() => {
      const input = this.getInput(id);
      if (this.#telemetry.getSourceById(id)?.disabledAt !== null)
        throw conflict("signals.removed", "This connection was removed.");
      if (input.revision !== choices.revision)
        throw conflict(
          "signals.mapping_changed",
          "This mapping changed since you opened the page. Check it and save again.",
        );
      const rows = this.#stored(mapping);
      if (this.takenRoles(id, mapping).some(({ key }) => !choices.replace.includes(key)))
        throw conflict("signals.role_taken", "Another connection does this now.");

      const now = this.#clock().getTime();
      const at = new Date(Math.max(now, Date.parse(input.revision) + 1)).toISOString();
      replaceMapping(this.#database, id, mapping.timeField, rows, at);
      for (const change of this.#roleChanges(input.rows, rows)) {
        const next = (role: TelemetryAuthorityRole) => {
          const holder = roleSource(change.now, role);
          return change.roles.has(role) ? id : holder === id ? null : holder;
        };
        if (TELEMETRY_AUTHORITY_ROLES.some((role) => next(role) !== roleSource(change.now, role))) {
          this.#telemetry.setTapAuthority(
            change.tapId,
            {
              levelSourceId: next("level"),
              conditionSourceId: next("condition"),
              flowSourceId: next("flow"),
            },
            options,
          );
        }
        const signal = (from: readonly StoredMappingRow[], role: TelemetryAuthorityRole) =>
          from.find((row) => row.tapId === change.tapId && mappedRole(row.metric) === role);
        // Only for a job it already had: a new or lost one starts fresh with the Tap's sensors.
        if (
          (["level", "flow"] as const).some(
            (role) =>
              change.roles.has(role) &&
              roleSource(change.now, role) === id &&
              !sameSignal(signal(input.rows, role), signal(rows, role)),
          )
        )
          this.#detector.onInputRemapped(this.#database, change.tapId, this.#clock().toISOString());
      }
      appendActivity(
        this.#database,
        {
          category: "domain",
          action: "entity_changed",
          actorType: options.actorType ?? "operator",
          ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
          ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
          entityType: "telemetry_source",
          entityId: id,
          details: { change: "mapping_changed" },
        },
        { now: this.#clock },
      );
    });
    // What the rows received says nothing about the new ones.
    const live = this.#live.get(id);
    if (live !== undefined) {
      live.rows = new Map();
      delete live.problem;
    }
  }

  #stored(mapping: SignalMapping): readonly StoredMappingRow[] {
    return mapping.rows.map((row) => {
      const tap = findTapByNumber(this.#database, row.tapNumber);
      if (tap === undefined || tap.retiredAt !== null)
        throw conflict("signals.tap_not_found", `There is no Tap ${row.tapNumber}.`);
      return { ...row, tapId: tap.id };
    });
  }

  /** Every Tap the old or new rows name, the roles the new ones need, and who has them now. */
  #roleChanges(before: readonly StoredMappingRow[], after: readonly StoredMappingRow[]) {
    const taps = new Map([...before, ...after].map((row) => [row.tapId, row.tapNumber]));
    return [...taps].map(([tapId, tapNumber]) => ({
      tapId,
      tapNumber,
      roles: new Set(
        after.filter((row) => row.tapId === tapId).map((row) => mappedRole(row.metric)),
      ),
      now: this.#telemetry.getTapAuthority(tapId),
    }));
  }

  // --- Messages ---

  /** Whether another message may be read; asked before its body is. */
  admit(id: string): boolean {
    const now = this.#clock();
    if (this.#limiter.consume(id, 1, now.getTime(), this.#telemetry.getSettings())) return true;
    this.#note(id, "problem", "signal.rate_limited", now);
    return false;
  }

  /** A message that can't be used: say so in the history and the status. */
  refuse(id: string, code: SignalProblem): ReceivedMessage {
    const now = this.#clock();
    const live = this.#liveState(id);
    if (live.problem?.code !== code) live.problem = { code, since: now.toISOString() };
    this.#note(id, "problem", code, now);
    return { outcome: "problem", code };
  }

  /** The device's address keeps failing (null: that is over); its next message clears it too. */
  unreachable(id: string, problem: { readonly code: string; readonly since: string } | null): void {
    const live = this.#liveState(id);
    if (problem === null) {
      delete live.problem;
      return;
    }
    live.problem = problem;
    this.#note(id, "problem", problem.code, this.#clock());
  }

  receive(source: TelemetrySource, text: string): ReceivedMessage {
    const { id } = source;
    const message = readMessage(text);
    if ("problem" in message) return this.refuse(id, message.problem);
    const { fields } = message;
    const now = this.#clock();
    const live = this.#liveState(id);
    live.message = { at: now.toISOString(), fields };

    const input = this.getInput(id);
    if (input.rows.length === 0) {
      delete live.problem;
      this.#note(id, "ok", "signal.message_arrived", now);
      return { outcome: "unmapped" };
    }
    const results = input.rows.map((row) => evaluateRow(row, fields));
    if (results.every((result) => result.state === "missing"))
      return this.refuse(id, "signal.no_match");
    const time = input.timeField === null ? undefined : fields.get(input.timeField);
    const measuredAtMs = time === undefined || time.type === "empty" ? now.getTime() : time.timeMs;
    if (measuredAtMs === null) return this.refuse(id, "signal.time_unreadable");
    delete live.problem;

    const skipped: SkippedField[] = [];
    const samples = new Map<
      number,
      {
        readonly metric: string;
        readonly value: number;
        readonly state: RowState;
        readonly rate?: FlowRateCounter;
      }[]
    >();
    for (const [position, result] of results.entries()) {
      const row = input.rows[position]!;
      const { metric, tapNumber } = row;
      const state = live.rows.get(position) ?? { notANumber: 0 };
      live.rows.set(position, state);
      if (result.state !== "ok") {
        skipped.push({ field: row.field, tapNumber, reason: result.state });
        if (result.state === "missing") continue;
        state.notANumber = result.state === "not_a_number" ? state.notANumber + 1 : 0;
        if (result.state === "not_a_number" && state.notANumber < BAD_VALUES_IN_A_ROW) continue;
        const code = `signal.${result.state}.${metric}`;
        if (state.problem?.code !== code) state.problem = { code, since: now.toISOString() };
        this.#note(id, "problem", code, now, tapNumber);
        continue;
      }
      state.notANumber = 0;
      delete state.problem;
      state.last = { input: result.input, value: result.value, at: now.toISOString() };
      const rate =
        metric === "flow_rate" ? addFlowRate(state.rate, result.value, measuredAtMs) : undefined;
      const reading = {
        metric: mappedRole(metric) === "flow" ? "dispensed_volume" : metric,
        value: rate?.totalMl ?? result.value,
        state,
        ...(rate === undefined ? {} : { rate }),
      };
      samples.set(tapNumber, [...(samples.get(tapNumber) ?? []), reading]);
    }

    const taps = [...samples].map(([tapNumber, readings]) => {
      const result = this.#telemetry.ingestSingle(source, tapNumber, {
        measuredAt: new Date(measuredAtMs).toISOString(),
        measuredAtEpochMs: measuredAtMs,
        normalizationVersion: TELEMETRY_NORMALIZATION_VERSION,
        readings: readings
          .map(({ metric, value }) => ({ metric, value }))
          .sort((left, right) => (left.metric < right.metric ? -1 : 1)),
      });
      // A refused reading never happened, so its flow isn't counted either.
      if (result.outcome === "accepted")
        for (const { state, rate } of readings) if (rate !== undefined) state.rate = rate;
      return {
        tapNumber,
        outcome: result.outcome,
        code: result.code,
        metrics: readings.map(({ metric }) => metric),
      };
    });
    return { outcome: "read", taps, skipped };
  }

  /** The last readable message: names, types and numbers, never text. */
  lastMessage(id: string): LastMessage | undefined {
    return this.#live.get(id)?.message;
  }

  /** What each row of the saved mapping last received, by its position. */
  lastValues(id: string): ReadonlyMap<number, LastValue> {
    return new Map(
      [...(this.#live.get(id)?.rows ?? [])].flatMap(([position, { last }]) =>
        last === undefined ? [] : [[position, last]],
      ),
    );
  }

  /** What the messages themselves say about a connection; the rest is judged as for a scale. */
  status(id: string): SignalStatus {
    const live = this.#live.get(id);
    if (live === undefined) return {};
    const { rows } = this.getInput(id);
    const problems = rows
      .flatMap((row, position) => {
        const problem = live.rows.get(position)?.problem;
        return problem === undefined ? [] : [{ ...problem, tapNumber: row.tapNumber }];
      })
      .sort((left, right) => left.tapNumber - right.tapNumber);
    const problem = live.problem ?? problems[0];
    if (problem !== undefined) return { problem };
    return rows.length === 0 && live.message !== undefined ? { unmapped: true } : {};
  }

  #liveState(id: string): LiveState {
    const live = this.#live.get(id) ?? { rows: new Map(), notedAt: new Map() };
    this.#live.set(id, live);
    return live;
  }

  #note(id: string, outcome: "ok" | "problem", code: string, now: Date, tapNumber?: number): void {
    const { notedAt } = this.#liveState(id);
    const key = `${code} ${tapNumber ?? ""}`;
    if (now.getTime() - (notedAt.get(key) ?? -Infinity) < NOTE_EVERY_MS) return;
    notedAt.set(key, now.getTime());
    this.#database.withTransaction(() =>
      recordConnectionResult(this.#database, {
        connectionId: id,
        kind: "reading",
        outcome,
        code,
        ...(tapNumber === undefined ? {} : { tapNumber }),
        at: now.toISOString(),
      }),
    );
  }
}
