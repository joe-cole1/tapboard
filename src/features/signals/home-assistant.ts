import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { HomeAssistantEntity } from "../outbound/transports/home-assistant.ts";
import type { TelemetryActorOptions } from "../telemetry/service.ts";
import { mappedRole, type MappingRow, type SignalMapping } from "./mapping.ts";
import { readField, type MessageFields } from "./message.ts";
import { LinkedReadings, type LinkedReadingsDependencies } from "./linked-readings.ts";
import { listActiveInputs, type SignalInput } from "./repository.ts";
import type { MappingChoices } from "./service.ts";

const TICK_MS = 1_000;
/** Home Assistant only says what changed, so Tapboard repeats what it still shows this often. */
const REPEAT_MS = 5_000;
/** A counter is passed on when it changes; repeating it only shows that it's still there. */
const COUNTER_REPEAT_MS = 60_000;
/** While Home Assistant starts, its sensors aren't there yet. */
const ABSENT_MS = 60_000;
const LIST_KEPT_MS = 60_000;

const ENTITY_ID = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/u;
/** The kinds of entity that hold a number: sensors, and numbers someone sets by hand. */
const NUMBER_ENTITY = /^(?:sensor|number|input_number)\./u;

export const isEntityId = (field: string): boolean => ENTITY_ID.test(field);

/** Whether an entity is worth suggesting: a number, or a sensor with a unit that has none now. */
export const canGiveNumbers = ({ id, state, unit, fromTapboard }: HomeAssistantEntity): boolean =>
  !fromTapboard &&
  NUMBER_ENTITY.test(id) &&
  isEntityId(id) &&
  (unit !== "" || readField(state).number !== null);

/** The open connection to Home Assistant, which the outbound worker keeps and signs in. */
export interface HomeAssistantLink {
  entityStates(connectionId: string): ReadonlyMap<string, string> | undefined;
  listEntities(connectionId: string): Promise<readonly HomeAssistantEntity[] | undefined>;
  watchedEntitiesChanged(connectionId: string): void;
  /** Whether an entity shows what Tapboard sent there. */
  isFromTapboard(connectionId: string, entityId: string): boolean;
}

export interface HomeAssistantSensorsDependencies extends LinkedReadingsDependencies {
  readonly link: HomeAssistantLink;
  readonly clock?: () => Date;
  readonly onError?: () => void;
}

/** What was passed on since the connection was opened or its mapping saved. */
interface Sent {
  readonly revision: string;
  /** When the mapped entities were last there. */
  presentAt: number;
  /** By the row's place in the mapping. */
  readonly rows: Map<number, { readonly state: string | undefined; readonly at: number }>;
}

/**
 * Sensors in Home Assistant that feed a Tap, over the connection that also sends events there. A
 * mapped connection is a telemetry source with the same ID, and its readings take the same path as
 * a device's own JSON, with the entity ID as the field.
 */
export class HomeAssistantSensors {
  readonly #database: DatabaseConnection;
  readonly #telemetry: HomeAssistantSensorsDependencies["telemetryService"];
  readonly #signals: HomeAssistantSensorsDependencies["signalService"];
  readonly #readings: LinkedReadings;
  readonly #link: HomeAssistantLink;
  readonly #clock: () => Date;
  readonly #onError: () => void;
  readonly #sent = new Map<string, Sent>();
  readonly #lists = new Map<
    string,
    { readonly at: number; readonly entities: readonly HomeAssistantEntity[] }
  >();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(dependencies: HomeAssistantSensorsDependencies) {
    this.#readings = new LinkedReadings(dependencies);
    this.#database = dependencies.database;
    this.#telemetry = dependencies.telemetryService;
    this.#signals = dependencies.signalService;
    this.#link = dependencies.link;
    this.#clock = dependencies.clock ?? (() => new Date());
    this.#onError = dependencies.onError ?? (() => undefined);
  }

  // --- Settings ---

  getInput(id: string): SignalInput {
    return this.#readings.getInput(id);
  }

  /** The entities a connection's mapping names; what Tapboard asks Home Assistant for. */
  watchedEntities(id: string): readonly string[] {
    if (!this.#readings.isSource(id)) return [];
    const fields = this.getInput(id).rows.map((row) => row.field);
    return [...new Set(fields)].filter(isEntityId);
  }

  /** Saves a mapping. The first one also makes the connection a source of readings. */
  saveMapping(
    connection: { readonly id: string; readonly name: string },
    mapping: SignalMapping,
    choices: MappingChoices,
    options: TelemetryActorOptions = {},
  ): void {
    const { id } = connection;
    const own = mapping.rows.find(({ field }) => this.#link.isFromTapboard(id, field));
    if (own !== undefined)
      throw new ApplicationError({
        category: "conflict",
        code: "signals.own_state",
        clientMessage: `${own.field} shows what Tapboard sends to Home Assistant, so it can't be used as a reading. Choose the sensor itself.`,
      });
    this.#readings.saveMapping(connection, "home-assistant", mapping, choices, options);
    this.#link.watchedEntitiesChanged(id);
  }

  // --- Choosing sensors ---

  /** What Home Assistant shows now for the mapped entities; undefined while it isn't connected. */
  current(id: string): MessageFields | undefined {
    const states = this.#link.entityStates(id);
    return states === undefined
      ? undefined
      : new Map([...states].map(([entityId, state]) => [entityId, readField(state)]));
  }

  /**
   * Every entity by ID; undefined while Home Assistant isn't connected. Kept for a minute, because
   * a page asks again with every preview.
   */
  async entities(id: string): Promise<ReadonlyMap<string, HomeAssistantEntity> | undefined> {
    const now = this.#clock().getTime();
    let list = this.#lists.get(id);
    if (list === undefined || Math.abs(now - list.at) >= LIST_KEPT_MS) {
      const all = await this.#link.listEntities(id);
      this.#lists.delete(id);
      if (all === undefined) return undefined;
      list = { at: now, entities: all };
      this.#lists.set(id, list);
    }
    return new Map(list.entities.map((entity) => [entity.id, entity]));
  }

  // --- Reading ---

  start(): void {
    this.#timer ??= setInterval(() => this.tick(), TICK_MS).unref();
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Passes on what is due from every connection that is open now. */
  tick(): void {
    try {
      const ids = listActiveInputs(this.#database, "home-assistant");
      for (const id of this.#sent.keys()) if (!ids.includes(id)) this.#sent.delete(id);
      for (const id of ids) this.#pass(id);
    } catch {
      this.#onError();
    }
  }

  #pass(id: string): void {
    const states = this.#link.entityStates(id);
    const source = this.#telemetry.getSourceById(id);
    const { revision, ...input } = this.getInput(id);
    const rows = input.rows.filter((row) => isEntityId(row.field));
    if (states === undefined || source === undefined || rows.length === 0) {
      this.#sent.delete(id);
      return;
    }
    const now = this.#clock().getTime();
    let sent = this.#sent.get(id);
    // A clock that was set back starts over too.
    if (sent === undefined || sent.revision !== revision || sent.presentAt > now) {
      sent = { revision, presentAt: now, rows: new Map() };
      this.#sent.set(id, sent);
    }
    if (rows.some((row) => states.has(row.field))) sent.presentAt = now;
    else if (now - sent.presentAt < ABSENT_MS) return;

    // Maps, because an entity ID may be a name JavaScript gives a meaning to.
    const message = new Map<string, Map<string, string>>();
    let due = false;
    for (const [position, row] of rows.entries()) {
      const state = states.get(row.field);
      const last = sent.rows.get(position);
      if (last !== undefined && !isDue(row, last, state, now)) continue;
      due = true;
      sent.rows.set(position, { state, at: now });
      const [domain, name] = row.field.split(".") as [string, string];
      if (state !== undefined)
        message.set(domain, (message.get(domain) ?? new Map<string, string>()).set(name, state));
    }
    // Only a sensor that isn't there was due, while another one is.
    if (!due || (sent.presentAt === now && message.size === 0)) return;
    const json = Object.fromEntries(
      [...message].map(([domain, values]) => [domain, Object.fromEntries(values)]),
    );
    this.#signals.receive(source, JSON.stringify(json));
  }
}

/** A flow meter's changes go on at once, a second apart at most; the rest is repeated. */
function isDue(
  { metric }: MappingRow,
  last: { readonly state: string | undefined; readonly at: number },
  state: string | undefined,
  now: number,
): boolean {
  const elapsedMs = now - last.at;
  if (mappedRole(metric) !== "flow") return elapsedMs >= REPEAT_MS;
  if (state !== undefined && state !== last.state) return true;
  if (metric !== "flow_rate") return elapsedMs >= COUNTER_REPEAT_MS;
  // While beer flows, every second counts.
  return Number(state) > 0 || elapsedMs >= REPEAT_MS;
}
