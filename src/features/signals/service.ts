import type { CanonicalReading, ReadingTarget } from "../../shared/telemetry/reading.ts";
import { canonicalReading, storedReading } from "../telemetry/canonical-reading.ts";
import { ChannelDiscovery, type ChannelSnapshot } from "./discovery.ts";
import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import { recordConnectionResult } from "../connectors/repository.ts";
import { findEquipmentByName, listInputs } from "../equipment/repository.ts";
import type { EquipmentService } from "../equipment/service.ts";
import type { EquipmentMetric } from "../equipment/types.ts";
import { findTapByNumber } from "../taps/repository.ts";
import type { DetectorService } from "../telemetry/detector-service.ts";
import { readSourceTapReading } from "../telemetry/repository.ts";
import { InMemoryTelemetryRateLimiter } from "../telemetry/rate-limiter.ts";
import type { TelemetryActorOptions, TelemetryService } from "../telemetry/service.ts";
import {
  MAX_TAP_INPUTS,
  TELEMETRY_NORMALIZATION_VERSION,
  type SingleIngestResult,
  type TelemetryAuthorityRole,
  type TelemetrySource,
} from "../telemetry/types.ts";
import { addFlowRate, type FlowRateCounter } from "./flow-rate.ts";
import { evaluateRow, mappedRole, type BoundMappingTarget, type SignalMapping } from "./mapping.ts";
import { readMessage, type MessageFields, type MessageProblem } from "./message.ts";
import {
  insertSignalInput,
  listMappedMetrics,
  readSignalInput,
  replaceMapping,
  tapRows,
  updateKeyPlace,
  type SignalInput,
  type StoredMappingRow,
} from "./repository.ts";

/** One value this often isn't a number before anyone is told; a restarting device sends a few. */
const BAD_VALUES_IN_A_ROW = 3;
/** The same problem is written to the history at most this often. */
const NOTE_EVERY_MS = 60_000;

export type SignalProblem = MessageProblem | "signal.time_unreadable" | "signal.no_match";

export type SkippedField = BoundMappingTarget & {
  readonly field: string;
  readonly reason: "missing" | "not_a_number" | "out_of_bounds";
};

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
      readonly equipment: readonly {
        readonly name: string;
        readonly outcome: "accepted" | "rejected";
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
  readonly reading: CanonicalReading;
}

export interface LastMessage {
  readonly at: string;
  readonly fields: MessageFields;
}

export interface SignalStatus {
  readonly problem?: { readonly code: string; readonly since: string } & Partial<
    Record<"tapNumber", number> & Record<"equipment", string>
  >;
  /** Messages arrive, but nothing says what they mean yet. */
  readonly unmapped?: true;
}

const KEPT_INPUTS = 20;

interface RowState {
  last?: LastValue;
  /** The newest numbers as the device sent them, oldest first, for checking a scale. */
  recent: { readonly atMs: number; readonly value: number }[];
  notANumber: number;
  problem?: { readonly code: string; readonly since: string };
  rate?: FlowRateCounter;
  delta?: { readonly atMs: number; readonly totalMl: number };
}

/**
 * What a connection last sent, in memory only: a message is never stored. After a restart it
 * fills in with the next message.
 */
interface LiveState {
  arrivedAtMs?: number;
  problem?: { readonly code: string; readonly since: string };
  rows: Map<number, RowState>;
  readonly notedAt: Map<string, number>;
}

/** Where a Tap's level comes from in a mapping. */
export interface MappedLevel {
  readonly position: number;
  readonly revision: string;
  readonly row: StoredMappingRow;
}

/** A job other connections do now, which this mapping also wants. */
export interface TakenRole {
  /** Names exactly this job and who does it, so agreeing to one never agrees to another. */
  readonly key: string;
  readonly tapNumber: number;
  readonly role: TelemetryAuthorityRole;
  /** The Tap's choices for the job, first choice first. */
  readonly sourceNames: readonly string[];
}

/** Take over when the others go silent, or do the job instead of them. */
export type TakenRoleAnswer = "add" | "instead";

export interface MappingChoices {
  readonly revision: string;
  /** What to do about each taken job, by its key. */
  readonly taken: Readonly<Record<string, TakenRoleAnswer>>;
}

export interface SignalServiceDependencies {
  readonly database: DatabaseConnection;
  readonly telemetryService: TelemetryService;
  readonly detectorService: Pick<DetectorService, "onInputRemapped">;
  readonly equipmentService: Pick<EquipmentService, "ingest" | "forgetReading">;
  readonly clock?: () => Date;
}

function conflict(code: string, clientMessage: string): ApplicationError {
  return new ApplicationError({ category: "conflict", code, clientMessage });
}

function remember(state: RowState, atMs: number, value: number): void {
  state.recent = [...state.recent.slice(1 - KEPT_INPUTS), { atMs, value }];
}

/** Sorts Taps by number, and Equipment after them. */
const tapFirst = (target: BoundMappingTarget) =>
  "tapNumber" in target ? target.tapNumber : Number.MAX_SAFE_INTEGER;

/** Two rows that give the detectors the same numbers. */
const sameSignal = (left: StoredMappingRow | undefined, right: StoredMappingRow | undefined) =>
  left?.field === right?.field &&
  left?.metric === right?.metric &&
  left?.unit === right?.unit &&
  left?.scale === right?.scale &&
  left?.offset === right?.offset;

/**
 * A device's own JSON, posted to a JSON webhook or read from its address: a mapping says which
 * field is which reading of which Tap or Equipment. Each connection is also a telemetry source, so
 * its readings for a Tap take the ordinary path to the detectors, with the same receipts, order
 * rules and Tap roles.
 */
export class SignalService {
  readonly #database: DatabaseConnection;
  readonly #telemetry: TelemetryService;
  readonly #detector: SignalServiceDependencies["detectorService"];
  readonly #equipment: SignalServiceDependencies["equipmentService"];
  readonly #clock: () => Date;
  readonly #limiter = new InMemoryTelemetryRateLimiter();
  readonly #live = new Map<string, LiveState>();
  readonly #discovery = new ChannelDiscovery();

  constructor(dependencies: SignalServiceDependencies) {
    this.#database = dependencies.database;
    this.#telemetry = dependencies.telemetryService;
    this.#detector = dependencies.detectorService;
    this.#equipment = dependencies.equipmentService;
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

  /** The jobs this mapping wants that other connections do now. */
  takenRoles(id: string, mapping: SignalMapping): readonly TakenRole[] {
    return this.#roleChanges([], this.#stored(id, mapping)).flatMap(({ tapNumber, roles, now }) =>
      [...roles].flatMap((role) => {
        const sources = now[role].map((input) => input.sourceId);
        if (sources.length === 0 || sources.includes(id)) return [];
        const sourceNames = sources.map(
          (source) => this.#telemetry.getSourceById(source)?.name ?? "another connection",
        );
        return [{ key: `${tapNumber}:${role}:${sources.join("+")}`, tapNumber, role, sourceNames }];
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
   * Saves a mapping and makes this connection a choice for exactly the jobs it maps, in one
   * transaction. Numbers that mean something else now start a fresh level, so a new scale factor
   * never looks like a pour.
   */
  saveMapping(
    id: string,
    mapping: SignalMapping,
    choices: MappingChoices,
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
      const rows = this.#stored(id, mapping);
      const taken = this.takenRoles(id, mapping);
      if (
        taken.some(
          ({ key, sourceNames }) =>
            !Object.hasOwn(choices.taken, key) ||
            (choices.taken[key] === "add" && sourceNames.length >= MAX_TAP_INPUTS),
        )
      )
        throw conflict(
          "signals.role_taken",
          "Another connection does this now. Choose what to do about it.",
        );
      const added = (tapNumber: number, role: TelemetryAuthorityRole) =>
        taken.some(
          (job) =>
            job.tapNumber === tapNumber && job.role === role && choices.taken[job.key] === "add",
        );

      const now = this.#clock().getTime();
      const at = new Date(Math.max(now, Date.parse(input.revision) + 1)).toISOString();
      replaceMapping(this.#database, id, mapping.timeField, rows, at);
      for (const change of this.#roleChanges(input.rows, rows)) {
        const next = (role: TelemetryAuthorityRole): readonly string[] => {
          const sources = change.now[role].map((input) => input.sourceId);
          if (!change.roles.has(role)) return sources.filter((source) => source !== id);
          if (sources.includes(id)) return sources;
          return added(change.tapNumber, role) ? [...sources, id] : [id];
        };
        this.#telemetry.setTapInputs(
          change.tapId,
          { level: next("level"), condition: next("condition"), flow: next("flow") },
          options,
        );
        const signal = (from: readonly StoredMappingRow[], role: TelemetryAuthorityRole) =>
          tapRows(from).find(
            (row) => row.tapId === change.tapId && mappedRole(row.metric) === role,
          );
        // Only for a job it already had: a new or lost one starts fresh with the Tap's sensors.
        if (
          (["level", "flow"] as const).some(
            (role) =>
              change.roles.has(role) &&
              change.now[role].some((input) => input.inUse && input.sourceId === id) &&
              !sameSignal(signal(input.rows, role), signal(rows, role)),
          )
        )
          this.#detector.onInputRemapped(this.#database, change.tapId, this.#clock().toISOString());
      }
      // A reading Equipment no longer gets, or that means something else now, is forgotten.
      for (const row of input.rows)
        if (
          "equipmentId" in row &&
          !rows.some(
            (next) =>
              "equipmentId" in next &&
              next.equipmentId === row.equipmentId &&
              sameSignal(row, next),
          )
        )
          this.#equipment.forgetReading(row.equipmentId, row.metric as EquipmentMetric);
      this.#recordMappingChange(id, options);
    });
    this.#forgetValues(id);
  }

  /** The row that gives a Tap its weight or level, if this connection has a mapping. */
  levelRow(id: string, tapId: string): MappedLevel | undefined {
    const input = readSignalInput(this.#database, id);
    const position = input?.rows.findIndex(
      (row) => "tapId" in row && row.tapId === tapId && mappedRole(row.metric) === "level",
    );
    if (input === undefined || position === undefined || position < 0) return undefined;
    return { position, revision: input.revision, row: input.rows[position]! };
  }

  /** The newest numbers a row of the mapping received, as the device sent them, oldest first. */
  recentInputs(id: string, position: number): RowState["recent"] {
    return this.#live.get(id)?.rows.get(position)?.recent ?? [];
  }

  /** Changes only how one row converts its number, and nothing about who does which job. */
  correctLevel(
    id: string,
    tapId: string,
    correction: { readonly scale: number; readonly offset: number; readonly revision: string },
    options: TelemetryActorOptions = {},
  ): void {
    this.#database.withTransaction(() => {
      const input = this.getInput(id);
      const level = this.levelRow(id, tapId);
      if (level === undefined || input.revision !== correction.revision)
        throw conflict(
          "signals.mapping_changed",
          "This scale's mapping changed since you started. Start the check again.",
        );
      const at = new Date(Math.max(this.#clock().getTime(), Date.parse(input.revision) + 1));
      const { scale, offset } = correction;
      replaceMapping(
        this.#database,
        id,
        input.timeField,
        input.rows.map((row, position) =>
          position === level.position ? { ...row, scale, offset } : row,
        ),
        at.toISOString(),
      );
      if (this.#telemetry.getTapAuthority(tapId).level?.sourceId === id)
        this.#detector.onInputRemapped(this.#database, tapId, this.#clock().toISOString());
      this.#recordMappingChange(id, options);
    });
    this.#forgetValues(id);
  }

  #recordMappingChange(id: string, options: TelemetryActorOptions): void {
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
  }

  /** What the rows received says nothing about the new ones. */
  #forgetValues(id: string): void {
    const live = this.#live.get(id);
    if (live === undefined) return;
    live.rows = new Map();
    delete live.problem;
  }

  /** The rows with the IDs they point at. Each reading of Equipment comes from one connection. */
  #stored(id: string, mapping: SignalMapping): readonly StoredMappingRow[] {
    return mapping.rows.map((row) => {
      if ("equipment" in row) {
        const equipment = findEquipmentByName(this.#database, row.equipment);
        if (equipment === undefined)
          throw conflict(
            "signals.equipment_not_found",
            `There is no Equipment called ${row.equipment}.`,
          );
        const input = listInputs(this.#database, equipment.id).get(row.metric as EquipmentMetric);
        if (input !== undefined && input.connectionId !== id)
          throw conflict(
            "signals.equipment_taken",
            `${input.connectionName} already gives ${equipment.name} this reading. Take it out of that mapping first.`,
          );
        return { ...row, equipment: equipment.name, equipmentId: equipment.id };
      }
      if ("unbound" in row) return row;
      const tap = findTapByNumber(this.#database, row.tapNumber);
      if (tap === undefined || tap.retiredAt !== null)
        throw conflict("signals.tap_not_found", `There is no Tap ${row.tapNumber}.`);
      return { ...row, tapId: tap.id };
    });
  }

  /** Every Tap the old or new rows name, the roles the new ones need, and who has them now. */
  #roleChanges(before: readonly StoredMappingRow[], after: readonly StoredMappingRow[]) {
    const taps = new Map(tapRows([...before, ...after]).map((row) => [row.tapId, row.tapNumber]));
    return [...taps].map(([tapId, tapNumber]) => ({
      tapId,
      tapNumber,
      roles: new Set(
        tapRows(after)
          .filter((row) => row.tapId === tapId)
          .map((row) => mappedRole(row.metric)),
      ),
      now: this.#telemetry.getTapInputs(tapId),
    }));
  }

  // --- Messages ---

  /**
   * Whether another message may be read; asked before its body is. A broker's topics are devices of
   * their own, so each has its own limit.
   */
  admit(id: string, topic = ""): boolean {
    const now = this.#clock();
    if (this.#limiter.consume(`${id} ${topic}`, 1, now.getTime(), this.#telemetry.getSettings()))
      return true;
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
    const input = this.getInput(id);
    const receivedAtMs = now.getTime();
    const time = input.timeField === null ? undefined : fields.get(input.timeField);
    const measuredAtMs =
      time === undefined || time.type === "empty"
        ? this.#arrivalMs(live, receivedAtMs)
        : time.timeMs;
    const hasBoundRows = input.rows.some((row) => !("unbound" in row));
    if (measuredAtMs === null && hasBoundRows) {
      const matches = input.rows.some((row) => !("unbound" in row) && fields.has(row.field));
      return this.refuse(id, matches ? "signal.time_unreadable" : "signal.no_match");
    }

    const observedAtMs = measuredAtMs ?? receivedAtMs;
    const unbound = new Map<string, CanonicalReading>();
    const skipped: SkippedField[] = [];
    interface Reading {
      readonly reading: CanonicalReading;
      readonly state: RowState;
      readonly rate?: FlowRateCounter;
      readonly delta?: RowState["delta"];
      readonly deltaMl?: number;
    }
    const samples = new Map<number, Reading[]>();
    const equipmentSamples = new Map<string, { readonly name: string; readings: Reading[] }>();
    let matched = false;
    delete live.problem;
    for (const [position, row] of input.rows.entries()) {
      const { metric } = row;
      const result = evaluateRow(row, fields);
      const target: ReadingTarget =
        "tapId" in row
          ? { kind: row.line ? "line" : "tap", tapId: row.tapId }
          : "equipmentId" in row
            ? { kind: "equipment", equipmentId: row.equipmentId }
            : { kind: "unbound" };
      const normalize = (value: number) =>
        canonicalReading(
          metric === "pulses" || metric === "pulses_delta" ? "dispensed_volume" : metric,
          metric === "flow_rate" ? value / 60 : value,
          {
            sourceId: id,
            channel: row.field,
            target,
            measuredAtMs: observedAtMs,
            receivedAtMs,
            quality: "ok",
          },
        );
      if ("unbound" in row) {
        if (result.state === "ok") unbound.set(row.field, normalize(result.value));
        continue;
      }
      matched ||= result.state !== "missing";
      const belongs = "tapId" in row ? { tapNumber: row.tapNumber } : { equipment: row.equipment };
      const state = live.rows.get(position) ?? { recent: [], notANumber: 0 };
      live.rows.set(position, state);
      if (result.state !== "ok") {
        skipped.push({ field: row.field, ...belongs, reason: result.state });
        if (result.state === "missing") continue;
        state.notANumber = result.state === "not_a_number" ? state.notANumber + 1 : 0;
        // A scale whose zero is off can weigh less than nothing, which is when it needs a check.
        if (result.state === "out_of_bounds") remember(state, now.getTime(), result.input);
        if (result.state === "not_a_number" && state.notANumber < BAD_VALUES_IN_A_ROW) continue;
        const code = `signal.${result.state}.${metric}`;
        if (state.problem?.code !== code) state.problem = { code, since: now.toISOString() };
        this.#note(id, "problem", code, now, row);
        continue;
      }
      state.notANumber = 0;
      delete state.problem;
      const canonical = normalize(result.value);
      state.last = {
        input: result.input,
        value: result.value,
        at: now.toISOString(),
        reading: canonical,
      };
      remember(state, receivedAtMs, result.input);
      const rate =
        metric === "flow_rate" ? addFlowRate(state.rate, result.value, observedAtMs) : undefined;
      const delta =
        metric === "pulses_delta" && "tapId" in row
          ? this.#addDelta(id, row.tapId, state.delta, canonical.value, observedAtMs)
          : undefined;
      const totalMl = rate?.totalMl ?? delta?.totalMl;
      if (totalMl !== undefined && !Number.isFinite(totalMl)) {
        delete state.last;
        skipped.push({ field: row.field, ...belongs, reason: "out_of_bounds" });
        continue;
      }
      const reading = {
        reading:
          totalMl === undefined
            ? canonical
            : {
                ...canonical,
                quantity: "dispensed_volume" as const,
                unit: "ml" as const,
                value: totalMl,
              },
        state,
        ...(rate === undefined ? {} : { rate }),
        ...(delta === undefined ? {} : { delta, deltaMl: canonical.value }),
      };
      if ("tapId" in row)
        samples.set(row.tapNumber, [...(samples.get(row.tapNumber) ?? []), reading]);
      else {
        const sample = equipmentSamples.get(row.equipmentId) ?? {
          name: row.equipment,
          readings: [],
        };
        sample.readings.push(reading);
        equipmentSamples.set(row.equipmentId, sample);
      }
    }

    this.#discovery.capture(id, fields, observedAtMs, receivedAtMs, unbound);
    if (!hasBoundRows) {
      this.#note(id, "ok", "signal.message_arrived", now);
      return { outcome: "unmapped" };
    }
    if (!matched) return this.refuse(id, "signal.no_match");

    const markStale = (readings: readonly Reading[], code: string) => {
      if (code !== "telemetry.out_of_order" && code !== "telemetry.stale_timestamp") return;
      for (const { state } of readings) {
        const last = state.last!;
        state.last = { ...last, reading: { ...last.reading, quality: "stale" } };
      }
    };
    const taps = [...samples].map(([tapNumber, readings]) => {
      const normalized = readings.map(({ reading, deltaMl }) => ({
        ...storedReading(reading),
        canonical: reading,
        ...(deltaMl === undefined ? {} : { deltaMl }),
      }));
      const result = this.#telemetry.ingestSingle(source, tapNumber, {
        measuredAt: new Date(observedAtMs).toISOString(),
        measuredAtEpochMs: observedAtMs,
        normalizationVersion: TELEMETRY_NORMALIZATION_VERSION,
        readings: [...normalized].sort((left, right) => (left.metric < right.metric ? -1 : 1)),
      });
      markStale(readings, result.code);
      // A refused or repeated packet never adds to a counter.
      if (result.outcome === "accepted" && !result.duplicate)
        for (const { state, rate, delta } of readings) {
          if (rate !== undefined) state.rate = rate;
          if (delta !== undefined) state.delta = delta;
        }
      return {
        tapNumber,
        outcome: result.outcome,
        code: result.code,
        metrics: normalized.map(({ metric }) => metric),
      };
    });
    const equipment = [...equipmentSamples].map(([equipmentId, { name, readings }]) => {
      const normalized = readings.map(({ reading }) => storedReading(reading));
      const result = this.#equipment.ingest(id, {
        equipmentId,
        measuredAtMs: observedAtMs,
        readings: normalized.map(({ metric, value }) => ({
          metric: metric as EquipmentMetric,
          value,
        })),
      });
      markStale(readings, result.code);
      return { name, ...result, metrics: normalized.map(({ metric }) => metric) };
    });
    return { outcome: "read", taps, equipment, skipped };
  }

  #addDelta(id: string, tapId: string, previous: RowState["delta"], ml: number, atMs: number) {
    if (previous === undefined) {
      const stored = readSourceTapReading(this.#database, id, tapId, "dispensed_volume");
      if (stored !== undefined)
        previous = { atMs: stored.measured_at_epoch_ms, totalMl: stored.value };
    }
    return previous !== undefined && atMs <= previous.atMs
      ? previous
      : {
          atMs,
          totalMl: (previous?.totalMl ?? 0) + ml,
        };
  }

  /** The last readable message: names, types and numbers, never text. */
  lastMessage(id: string): LastMessage | undefined {
    return this.#discovery.lastMessage(id);
  }

  /** Latest unbound channels for the inspector, including channels seen in earlier messages. */
  discoverChannels(id: string): readonly ChannelSnapshot[] {
    const { rows, timeField } = this.getInput(id);
    const bound = new Set(rows.filter((row) => !("unbound" in row)).map(({ field }) => field));
    return this.#discovery
      .latest(id)
      .filter(({ channel }) => channel !== timeField && !bound.has(channel));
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
        return problem === undefined || "unbound" in row
          ? []
          : [
              {
                ...problem,
                ...("tapId" in row ? { tapNumber: row.tapNumber } : { equipment: row.equipment }),
              },
            ];
      })
      .sort((left, right) => tapFirst(left) - tapFirst(right));
    const problem = live.problem ?? problems[0];
    if (problem !== undefined) return { problem };
    return rows.every((row) => "unbound" in row) && this.lastMessage(id) !== undefined
      ? { unmapped: true }
      : {};
  }

  /**
   * When a message without a time of its own arrived. A device that sends two at once, each with
   * another reading for the same Tap, gets a millisecond for each, because a second reading of the
   * same moment is refused as a repeat.
   */
  #arrivalMs(live: LiveState, nowMs: number): number {
    const last = live.arrivedAtMs;
    // Further ahead than a second: the clock was set back.
    const next = last !== undefined && last >= nowMs && last - nowMs < 1_000 ? last + 1 : nowMs;
    live.arrivedAtMs = next;
    return next;
  }

  #liveState(id: string): LiveState {
    const live = this.#live.get(id) ?? { rows: new Map(), notedAt: new Map() };
    this.#live.set(id, live);
    return live;
  }

  #note(
    id: string,
    outcome: "ok" | "problem",
    code: string,
    now: Date,
    row?: StoredMappingRow,
  ): void {
    const { notedAt } = this.#liveState(id);
    const target =
      row === undefined
        ? {}
        : "tapId" in row
          ? { tapNumber: row.tapNumber }
          : "equipmentId" in row
            ? { equipmentId: row.equipmentId }
            : {};
    const key = `${code} ${Object.values(target).join("")}`;
    if (now.getTime() - (notedAt.get(key) ?? -Infinity) < NOTE_EVERY_MS) return;
    notedAt.set(key, now.getTime());
    this.#database.withTransaction(() =>
      recordConnectionResult(this.#database, {
        connectionId: id,
        kind: "reading",
        outcome,
        code,
        ...target,
        at: now.toISOString(),
      }),
    );
  }
}
