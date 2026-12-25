import type { EquipmentReading } from "../equipment/types.ts";
import type { StoryTapState } from "../story/service.ts";
import type { EquipmentNames, StateMessage, StateStatus } from "./messages.ts";
import type { SendingSettings, LiveStateSettings } from "./types.ts";

/** A new keg, Mystery or name is sent this long after it was first seen, so one change is one message. */
const SETTLE_MS = 5_000;
/** Nothing announces that a reading got old, so everything is looked at this often. */
const CHECK_ALL_MS = 30_000;
const FIRST_RETRY_MS = 30_000;
const LAST_RETRY_MS = 15 * 60_000;

export interface LiveStateTarget {
  readonly kind: "tap" | "equipment";
  readonly id: string;
}

type EquipmentSource = EquipmentNames & {
  readonly readings: readonly Pick<EquipmentReading, "metric" | "value" | "measuredAtMs">[];
};

/** Where the current state comes from. */
export interface LiveStateSources {
  /** The Taps that are on. */
  tapIds(): readonly string[];
  /** Undefined for a Tap that is off or removed. */
  tap(id: string, showMystery: boolean): StoryTapState | undefined;
  equipment(id: string): EquipmentSource | undefined;
  equipmentOldAfterMs(): number;
}

/** The message without the time it is sent. */
type Unsent<T> = T extends unknown ? Omit<T, "sent_at"> : never;
type StateBody = Unsent<StateMessage>;

interface CurrentState {
  readonly body: StateBody;
  /** Tells one keg from the next, also when it is the same beer. Never sent. */
  readonly keg: string | null;
  /** A steady level follows within moments, so what isn't asked for can wait for it. */
  readonly settling?: true;
}

interface SettledLevel {
  readonly fillId: string;
  readonly measuredAt: string;
  readonly level: NonNullable<Extract<StateBody, { target: "tap" }>["level"]>;
}

const NO_LEVEL = { percent: null, volume_ml: null, capacity_ml: null, servings: null };

const rounded = (value: number | null, digits: number): number | null =>
  value === null ? null : Number(value.toFixed(digits));

/**
 * Reads what a Tap or Equipment shows now. While beer is poured, and while a Tap that switched to
 * another sensor waits for its first reading, the last steady level of the same keg stands.
 */
export class LiveStateReader {
  readonly #sources: LiveStateSources;
  readonly #settled = new Map<string, SettledLevel>();

  constructor(sources: LiveStateSources) {
    this.#sources = sources;
  }

  tapIds(): readonly string[] {
    return this.#sources.tapIds();
  }

  /** Undefined: it is gone. */
  read(target: LiveStateTarget, showMystery: boolean, nowMs: number): CurrentState | undefined {
    return target.kind === "tap"
      ? this.#tap(target.id, showMystery, nowMs)
      : this.#equipment(target.id, nowMs);
  }

  #tap(id: string, showMystery: boolean, nowMs: number): CurrentState | undefined {
    const now = this.#sources.tap(id, showMystery);
    if (now === undefined) {
      this.#settled.delete(id);
      return undefined;
    }
    const isOld = (measuredAt: string): boolean => nowMs - Date.parse(measuredAt) >= now.oldAfterMs;
    const state = (
      status: StateStatus,
      level: typeof NO_LEVEL | SettledLevel["level"],
      measuredAt: string | null,
    ): CurrentState => ({
      body: {
        type: "tapboard.state",
        version: 1,
        target: "tap",
        id,
        status,
        tap: now.tap,
        beverage: now.beverage,
        level,
        temperature_c: now.fillId === null ? null : rounded(now.temperatureC, 1),
        measured_at: measuredAt,
        line_cleaned_at: now.lineCleaning.cleanedAt,
        line_cleaning_due_at: now.lineCleaning.dueAt,
      },
      keg: now.fillId,
    });
    if (now.fillId === null) {
      this.#settled.delete(id);
      return state("empty", NO_LEVEL, null);
    }
    const { measuredAt, remainingVolumeMl } = now;
    const known = measuredAt !== null && remainingVolumeMl !== null;
    const level = {
      percent: rounded(now.fillPercent, 1),
      volume_ml: rounded(remainingVolumeMl, 0),
      capacity_ml: rounded(now.capacityMl, 0),
      servings:
        now.servingsRemaining === null ? null : Math.max(0, Math.floor(now.servingsRemaining)),
    };
    const last = this.#settled.get(id);
    const sameKeg = last?.fillId === now.fillId;
    if (known && now.settled) {
      this.#settled.set(id, { fillId: now.fillId, measuredAt, level });
    } else {
      if (sameKeg && !isOld(last.measuredAt)) return state("ok", last.level, last.measuredAt);
      if (known && !sameKeg && !isOld(measuredAt))
        return { ...state("waiting", NO_LEVEL, null), settling: true };
    }
    if (!known) return state("waiting", NO_LEVEL, null);
    return state(isOld(measuredAt) ? "old" : "ok", level, measuredAt);
  }

  #equipment(id: string, nowMs: number): CurrentState | undefined {
    const equipment = this.#sources.equipment(id);
    if (equipment === undefined) return undefined;
    const oldAfterMs = this.#sources.equipmentOldAfterMs();
    const { readings, name, kind } = equipment;
    const fresh = readings.filter(({ measuredAtMs }) => nowMs - measuredAtMs < oldAfterMs);
    // Beside a current reading an old one would pass as current too.
    const shown = fresh.length > 0 ? fresh : readings;
    const value = (metric: EquipmentReading["metric"], digits: number): number | null =>
      rounded(shown.find((reading) => reading.metric === metric)?.value ?? null, digits);
    return {
      body: {
        type: "tapboard.state",
        version: 1,
        target: "equipment",
        id,
        status: readings.length === 0 ? "waiting" : fresh.length > 0 ? "ok" : "old",
        equipment: { name, kind },
        readings: {
          weight_g: value("total_weight", 0),
          percent: value("fill_percentage", 1),
          temperature_c: value("temperature", 1),
          pressure_kpa: value("pressure", 1),
        },
        measured_at:
          shown.length === 0
            ? null
            : new Date(Math.max(...shown.map(({ measuredAtMs }) => measuredAtMs))).toISOString(),
      },
      keg: null,
    };
  }
}

/** The last message about something that no longer exists, or is off. */
function removed(last: StateBody): StateBody {
  return last.target === "tap"
    ? {
        ...last,
        status: "removed",
        beverage: null,
        level: null,
        temperature_c: null,
        measured_at: null,
        line_cleaned_at: null,
        line_cleaning_due_at: null,
      }
    : { ...last, status: "removed", readings: null, measured_at: null };
}

type Difference = "none" | "small" | "large";

/** Large: another keg, name or status, or a value that came or went. Small: a value moved enough. */
function difference(
  before: CurrentState,
  after: CurrentState,
  settings: LiveStateSettings,
): Difference {
  const [a, b] = [before.body, after.body];
  const identity = (body: StateBody): string =>
    JSON.stringify([
      body.status,
      body.target === "tap" ? [body.tap, body.beverage] : body.equipment,
      body.target === "tap"
        ? [body.level?.capacity_ml, body.line_cleaned_at, body.line_cleaning_due_at]
        : null,
    ]);
  if (before.keg !== after.keg || identity(a) !== identity(b)) return "large";
  const { minPercent, minTemperatureC } = settings;
  /** What has no fixed size, a weight or a pressure, has to change by a part of what it was. */
  const part = (value: number | null | undefined): number =>
    Math.max((Math.abs(value ?? 0) * minPercent) / 100, 0.1);
  const values =
    a.target === "tap" && b.target === "tap"
      ? [
          [a.level?.percent, b.level?.percent, minPercent],
          [a.temperature_c, b.temperature_c, minTemperatureC],
        ]
      : a.target === "equipment" && b.target === "equipment"
        ? [
            [a.readings?.percent, b.readings?.percent, minPercent],
            [a.readings?.temperature_c, b.readings?.temperature_c, minTemperatureC],
            [a.readings?.weight_g, b.readings?.weight_g, part(a.readings?.weight_g)],
            [a.readings?.pressure_kpa, b.readings?.pressure_kpa, part(a.readings?.pressure_kpa)],
          ]
        : [];
  let result: Difference = "none";
  for (const [from, to, least] of values as [
    number | null | undefined,
    number | null | undefined,
    number,
  ][]) {
    if ((from ?? null) === null && (to ?? null) === null) continue;
    if ((from ?? null) === null || (to ?? null) === null) return "large";
    // One decimal is what is sent; the rest is how computers write 0.1.
    if (Math.abs(from! - to!) >= least - 1e-9) result = "small";
  }
  return result;
}

interface Entry {
  sent?: CurrentState & { readonly at: number };
  /** The receiver may have missed or lost it. */
  sendAgain: boolean;
  /** Since when something is different that shouldn't wait for the shortest gap. */
  changedAt: number | undefined;
  /** The receiver said no to this one; the others go on. */
  refused:
    { readonly state: CurrentState; readonly count: number; readonly at: number } | undefined;
  /** When it has to be looked at again. */
  checkAt: number;
  triedAt: number;
}

export interface LiveStateItem extends CurrentState {
  readonly key: string;
  readonly message: StateMessage;
}

export type LiveStateOptions = Pick<SendingSettings, "filter" | "showMysteryNames"> & {
  readonly liveState: LiveStateSettings;
};

const retryAfter = (count: number): number =>
  Math.min(FIRST_RETRY_MS * 2 ** Math.min(count - 1, 10), LAST_RETRY_MS);

const keyOf = ({ kind, id }: LiveStateTarget): string => `${kind}:${id}`;

/**
 * What one destination still has to be told. Only the newest state counts: nothing waits in line,
 * and nothing is stored, so after a restart every state is sent once.
 */
export class LiveStateQueue {
  readonly #reader: LiveStateReader;
  readonly #options: LiveStateOptions;
  readonly #entries = new Map<string, Entry>();
  readonly #changed = new Set<string>();
  #checkedAllAt: number | undefined;
  #down: { readonly count: number; readonly at: number } | undefined;
  #lastSentAt: number | undefined;

  constructor(reader: LiveStateReader, options: LiveStateOptions) {
    this.#reader = reader;
    this.#options = options;
  }

  /** When a message last arrived. */
  get lastSentAt(): number | undefined {
    return this.#lastSentAt;
  }

  /** Whether everything that was tried last arrived. */
  get isWell(): boolean {
    return this.#down === undefined && ![...this.#entries.values()].some(({ refused }) => refused);
  }

  /** A Tap may look different now. */
  tapChanged(id: string): void {
    this.#changed.add(keyOf({ kind: "tap", id }));
  }

  equipmentChanged(): void {
    this.#checkedAllAt = undefined;
  }

  /** The receiver started over: it gets every current state once more. */
  sendAll(): void {
    this.#down = undefined;
    this.#checkedAllAt = undefined;
    for (const entry of this.#entries.values()) entry.sendAgain = true;
  }

  /** The state to send now, if any. It counts as sent only after `arrived`. */
  next(nowMs: number): LiveStateItem | undefined {
    if (this.#down !== undefined && nowMs < this.#down.at && this.#down.at - nowMs <= LAST_RETRY_MS)
      return undefined;
    let first:
      { readonly entry: Entry; readonly state: CurrentState; readonly key: string } | undefined;
    for (const target of this.#toCheck(nowMs)) {
      const key = keyOf(target);
      const entry = this.#entries.get(key) ?? {
        sendAgain: false,
        changedAt: undefined,
        refused: undefined,
        checkAt: 0,
        triedAt: 0,
      };
      let state = this.#reader.read(target, this.#options.showMysteryNames, nowMs);
      this.#changed.delete(key);
      if (state?.settling) {
        entry.checkAt = Infinity;
        continue;
      }
      if (state === undefined) {
        // Nobody has to hear about what they never heard of.
        if (entry.sent === undefined) {
          this.#entries.delete(key);
          continue;
        }
        state = { body: removed(entry.sent.body), keg: null };
      }
      this.#entries.set(key, entry);
      entry.checkAt = this.#dueAt(entry, state, nowMs);
      if (entry.checkAt <= nowMs && (first === undefined || entry.triedAt < first.entry.triedAt))
        first = { entry, state, key };
    }
    if (first === undefined) return undefined;
    const { entry, state, key } = first;
    entry.triedAt = nowMs;
    return {
      ...state,
      key,
      message: { ...state.body, sent_at: new Date(nowMs).toISOString() } as StateMessage,
    };
  }

  arrived({ key, body, keg }: LiveStateItem, nowMs: number): void {
    this.#lastSentAt = nowMs;
    if (this.#down !== undefined) this.sendAll();
    const entry = this.#entries.get(key);
    if (body.status === "removed") this.#entries.delete(key);
    if (entry === undefined) return;
    entry.sent = { body, keg, at: nowMs };
    entry.sendAgain = false;
    entry.changedAt = undefined;
    entry.refused = undefined;
    entry.checkAt = nowMs;
  }

  /** The receiver couldn't be reached, or let nobody in: one message is tried now and then. */
  failed(nowMs: number): void {
    const count = (this.#down?.count ?? 0) + 1;
    this.#down = { count, at: nowMs + retryAfter(count) };
  }

  /** The receiver is there, but doesn't want this message. */
  refused({ key, body, keg }: LiveStateItem, nowMs: number): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    const count = (entry.refused?.count ?? 0) + 1;
    entry.refused = { state: { body, keg }, count, at: nowMs + retryAfter(count) };
    entry.checkAt = entry.refused.at;
  }

  #toCheck(nowMs: number): readonly LiveStateTarget[] {
    const { filter, liveState } = this.#options;
    const known = [...this.#entries.keys()].map((key): LiveStateTarget => {
      const [kind, id] = key.split(":") as [LiveStateTarget["kind"], string];
      return { kind, id };
    });
    const since = this.#checkedAllAt === undefined ? Infinity : nowMs - this.#checkedAllAt;
    // Less than nothing: the clock was set back.
    if (since < CHECK_ALL_MS && since >= 0)
      return [
        ...known.filter(
          (target) =>
            this.#changed.has(keyOf(target)) || this.#entries.get(keyOf(target))!.checkAt <= nowMs,
        ),
        ...[...this.#changed]
          .filter((key) => !this.#entries.has(key))
          .map((key): LiveStateTarget => ({ kind: "tap", id: key.slice("tap:".length) }))
          .filter(({ id }) => filter.tapIds?.includes(id) !== false),
      ];
    this.#checkedAllAt = nowMs;
    const all = new Map(known.map((target) => [keyOf(target), target]));
    for (const id of this.#reader.tapIds())
      if (filter.tapIds?.includes(id) !== false) all.set(`tap:${id}`, { kind: "tap", id });
    for (const id of liveState.equipmentIds) all.set(`equipment:${id}`, { kind: "equipment", id });
    return [...all.values()];
  }

  #dueAt(entry: Entry, state: CurrentState, nowMs: number): number {
    const { liveState } = this.#options;
    const { refused } = entry;
    if (refused !== undefined && difference(refused.state, state, liveState) !== "large")
      return Math.min(refused.at, nowMs + LAST_RETRY_MS);
    if (entry.sent === undefined || entry.sendAgain) return nowMs;
    // A clock that was set back must not hold a message up.
    if (entry.sent.at > nowMs) entry.sent = { ...entry.sent, at: nowMs };
    const { at } = entry.sent;
    const change = difference(entry.sent, state, liveState);
    if (change === "large") entry.changedAt = Math.min(entry.changedAt ?? nowMs, nowMs);
    else entry.changedAt = undefined;
    return Math.min(
      at + liveState.repeatSeconds * 1_000,
      change === "large"
        ? entry.changedAt! + SETTLE_MS
        : change === "small"
          ? at + liveState.minGapSeconds * 1_000
          : Infinity,
    );
  }
}
