import type { MqttClient } from "mqtt";

import type { EquipmentMetric } from "../../equipment/types.ts";
import type { LiveStateTarget } from "../live-state.ts";
import type { StateMessage } from "../messages.ts";
import { discoveryMessage, discoveryTopic, stateTopic, statusTopic } from "../mqtt-topics.ts";
import {
  failureResult,
  successResult,
  type ConnectionStateListener,
  type TransportAttemptResult,
} from "../transport-types.ts";
import {
  connectToBroker,
  MAX_PAYLOAD_BYTES,
  MQTT_TIMEOUT_MS,
  type MqttOptions,
  type MqttSignIn,
} from "./mqtt-connection.ts";

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 60_000;

/** How a connection sends live state. */
export interface MqttSending {
  /** The first level of every topic Tapboard sends to. */
  readonly word: string;
  /** Whether Home Assistant is told about the Taps and Equipment as devices. */
  readonly discovery: boolean;
}

export interface MqttBroker extends MqttSignIn {
  readonly destinationId: string;
  readonly destinationVersionId: string;
  readonly bindingGeneration: string;
  /** Null while live state is off. */
  readonly sending: MqttSending | null;
}

export interface MqttReceived {
  readonly topic: string;
  readonly payload: Buffer;
  /** The broker had stored it before Tapboard asked, so nobody knows how old it is. */
  readonly stored: boolean;
}

/** What Tapboard could have sent state for, and what it sends now. */
export interface MqttTargets {
  readonly known: readonly LiveStateTarget[];
  readonly sent: readonly LiveStateTarget[];
}

export interface MqttConnectionsOptions extends MqttOptions {
  readonly firstRetryMs?: number;
  /** The exact topics a connection reads. */
  readonly topics?: (destinationId: string) => readonly string[];
  readonly targets?: (destinationId: string) => MqttTargets;
  readonly equipmentMetrics?: (equipmentId: string) => readonly EquipmentMetric[];
  readonly onMessage?: (destinationId: string, message: MqttReceived) => void;
  readonly onTooLarge?: (destinationId: string) => void;
  readonly onConnectionStateChanged?: ConnectionStateListener;
  readonly onError?: (error: unknown) => void;
}

interface Connection {
  readonly broker: MqttBroker;
  /** Aborted once Tapboard doesn't want this connection any more. */
  readonly closed: AbortController;
  client: MqttClient | undefined;
  /** The one with the settings before these, open until this one has said that Tapboard is online. */
  previous: MqttClient | undefined;
  opening: Promise<string | undefined> | undefined;
  openedAt: number;
  /** The broker said no to the user name or password, so asking again is pointless. */
  refused: boolean;
  attempts: number;
  retry: NodeJS.Timeout | undefined;
  readonly topics: Set<string>;
  /** What Home Assistant was told about each device over this connection. */
  readonly described: Map<string, string>;
}

function result(problem: string | undefined): TransportAttemptResult {
  if (problem === undefined) return successResult();
  const final = problem === "mqtt_auth_refused" || problem === "mqtt_topic_refused";
  return failureResult(final ? "permanent_failure" : "retryable_failure", problem);
}

/** What decides which of its topics a connection still sends to. */
export type MqttNext = Pick<MqttBroker, "url" | "sending">;

/** Whether a connection with the settings `next` sends to the same topics as one with `before`. */
const sameTopics = (before: MqttNext, next: MqttNext): boolean =>
  before.sending !== null && before.url === next.url && before.sending.word === next.sending?.word;

/**
 * One open connection per broker, because MQTT only delivers over one. It is open while a mapping
 * reads topics there or live state is sent there. A broker that is down delays nothing else.
 */
export class MqttConnections {
  readonly #options: MqttConnectionsOptions;
  readonly #timeoutMs: number;
  readonly #connections = new Map<string, Connection>();
  readonly #stopped = new AbortController();

  constructor(options: MqttConnectionsOptions = {}) {
    this.#options = options;
    this.#timeoutMs = options.timeoutMs ?? MQTT_TIMEOUT_MS;
  }

  /** Opens the connection, or brings an open one up to date. Undefined: there is no use for it. */
  async connect(broker: MqttBroker): Promise<TransportAttemptResult | undefined> {
    const { destinationId: id } = broker;
    if (broker.sending === null && this.#topics(id).length === 0) {
      this.close(id, broker);
      return undefined;
    }
    const connection = this.#connectionFor(broker);
    if (connection.client === undefined) return result(await this.#ready(connection));
    return result(await this.#subscribe(connection, connection.client));
  }

  /** The current state of a Tap or piece of Equipment, stored by the broker for whoever asks later. */
  async sendState(broker: MqttBroker, message: StateMessage): Promise<TransportAttemptResult> {
    const { sending } = broker;
    if (sending === null) return failureResult("permanent_failure", "mqtt_invalid_settings");
    const connection = this.#connectionFor(broker);
    const problem = await this.#ready(connection);
    const { client } = connection;
    if (client === undefined) return result(problem ?? "mqtt_closed");

    const { word, discovery } = sending;
    const target: LiveStateTarget = { kind: message.target, id: message.id };
    const topic = stateTopic(word, target);
    const json = JSON.stringify(message);
    if (message.status === "removed") {
      connection.described.delete(message.id);
      // Whoever listens now learns it from the message; whoever comes later finds nothing.
      return result(
        (await this.#publish(client, topic, json, false)) ??
          (await this.#erase(client, leftovers([target], sending))),
      );
    }
    if (discovery) {
      const metrics =
        message.target === "equipment" ? (this.#options.equipmentMetrics?.(message.id) ?? []) : [];
      const device = discoveryMessage(word, message, metrics);
      if (connection.described.get(message.id) !== device) {
        const refused = await this.#publish(client, discoveryTopic(word, target), device, true);
        if (refused !== undefined) return result(refused);
        // As above: nothing is stored after a connection was removed.
        if (connection.client !== client) return result("mqtt_closed");
        connection.described.set(message.id, device);
      }
    }
    return result(await this.#publish(client, topic, json, true));
  }

  /** Signs in over its own connection and asks for the mapped topics. It publishes nothing. */
  async test(broker: MqttBroker): Promise<TransportAttemptResult> {
    return this.#briefly(broker, async (client) =>
      result(await this.#ask(client, this.#topics(broker.destinationId))),
    );
  }

  /** Passes on what arrives on `filter` for a while, over its own connection. */
  async listen(
    broker: MqttBroker,
    filter: string,
    forMs: number,
    onMessage: (message: MqttReceived) => void,
  ): Promise<TransportAttemptResult> {
    return this.#briefly(broker, async (client) => {
      client.on("message", (topic, payload, { retain }) =>
        onMessage({ topic, payload, stored: retain }),
      );
      const refused = await this.#ask(client, [filter]);
      if (refused !== undefined) return result(refused);
      const lost = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), forMs);
        client.once("close", () => {
          clearTimeout(timer);
          resolve(!this.#stopped.signal.aborted);
        });
      });
      return result(lost ? "mqtt_closed" : undefined);
    });
  }

  /**
   * Closes a connection. `next` is what its settings are now, or null once it was removed. What it
   * stored at the broker and won't be sent there again is deleted first. When it is only turned
   * off the states stay, and the broker itself marks them offline.
   */
  close(destinationId: string, next?: MqttNext | null): void {
    const connection = this.#connections.get(destinationId);
    if (connection === undefined) return;
    this.#connections.delete(destinationId);
    const client = this.#release(connection);
    if (client === undefined) return;
    const topics = next === undefined ? [] : this.#left(connection.broker, next);
    if (topics.length === 0) client.end(true);
    else
      void this.#erase(client, topics).then((problem) =>
        // Saying goodbye keeps the broker from adding "offline" to what was just deleted.
        client.end(problem !== undefined),
      );
  }

  stop(): void {
    this.#stopped.abort();
    for (const id of [...this.#connections.keys()]) this.close(id);
  }

  // --- Opening ---

  #connectionFor(broker: MqttBroker): Connection {
    const { destinationId: id } = broker;
    const current = this.#connections.get(id);
    if (current !== undefined && JSON.stringify(current.broker) === JSON.stringify(broker))
      return current;
    let previous: MqttClient | undefined;
    if (current !== undefined && sameTopics(current.broker, broker)) {
      previous = this.#release(current);
      if (previous !== undefined) void this.#erase(previous, this.#left(current.broker, broker));
    } else this.close(id, broker);
    const connection: Connection = {
      broker,
      closed: new AbortController(),
      client: undefined,
      previous,
      opening: undefined,
      openedAt: 0,
      refused: false,
      attempts: 0,
      retry: undefined,
      topics: new Set(),
      described: new Map(),
    };
    if (this.#stopped.signal.aborted) connection.closed.abort();
    else this.#connections.set(id, connection);
    return connection;
  }

  /** Gives up a connection, and gives what is still open of it to whoever takes over or closes it. */
  #release(connection: Connection): MqttClient | undefined {
    connection.closed.abort();
    clearTimeout(connection.retry);
    const { client, previous } = connection;
    connection.client = undefined;
    connection.previous = undefined;
    if (client !== undefined && previous !== undefined) this.#leave(previous);
    return client ?? previous;
  }

  /** Ends a connection with a goodbye, so that the broker doesn't mark the states offline. */
  #leave(client: MqttClient): void {
    client.end(false);
    // The library first waits for every answer, and a broker may never give them.
    const timer = setTimeout(() => client.stream.destroy(), this.#timeoutMs).unref();
    client.once("close", () => clearTimeout(timer));
  }

  /** Resolves to what is wrong, if anything; one attempt serves everyone who waits. */
  async #ready(connection: Connection): Promise<string | undefined> {
    clearTimeout(connection.retry);
    if (connection.closed.signal.aborted) return "mqtt_closed_here";
    if (connection.refused) return "mqtt_auth_refused";
    if (connection.client !== undefined) return undefined;
    connection.opening ??= this.#open(connection)
      .catch((error: unknown) => {
        this.#options.onError?.(error);
        return this.#lost(connection, connection.client, "transport_exception");
      })
      .finally(() => {
        connection.opening = undefined;
      });
    return connection.opening;
  }

  async #open(connection: Connection): Promise<string | undefined> {
    const { broker, closed } = connection;
    const { destinationId: id, sending } = broker;
    const opened = await connectToBroker(
      broker,
      closed.signal,
      {
        ...(sending === null
          ? {}
          : { will: { topic: statusTopic(sending.word), payload: "offline" } }),
        onTooLarge: () => this.#tell(() => this.#options.onTooLarge?.(id)),
      },
      this.#options,
    );
    if ("problem" in opened) {
      connection.refused = opened.problem === "mqtt_auth_refused";
      return this.#lost(connection, undefined, opened.problem);
    }
    const { client } = opened;
    connection.client = client;
    connection.openedAt = Date.now();
    connection.topics.clear();
    connection.described.clear();
    // Every message that waits for the broker listens for this too, and there can be many.
    client.setMaxListeners(0);
    client.once("close", () => void this.#lost(connection, client, "mqtt_closed"));
    client.on("message", (topic, payload, { retain }) => {
      if (connection.client !== client) return;
      this.#tell(() => {
        if (payload.length > MAX_PAYLOAD_BYTES) this.#options.onTooLarge?.(id);
        else this.#options.onMessage?.(id, { topic, payload, stored: retain });
      });
    });
    const refused = await this.#subscribe(connection, client);
    if (sending !== null && connection.client === client) {
      // First what is no longer sent, such as a Tap that was removed while the broker was away.
      const { known, sent } = this.#targets(id);
      const gone = known.filter((target) => !sent.some(({ id: other }) => other === target.id));
      const problem =
        (await this.#erase(client, leftovers(gone, sending))) ??
        // It may have been removed meanwhile, and everything it stored deleted.
        (connection.client === client
          ? await this.#publish(client, statusTopic(sending.word), "online", true)
          : "mqtt_closed");
      if (problem !== undefined) return this.#lost(connection, client, problem);
      if (connection.previous !== undefined) this.#leave(connection.previous);
      connection.previous = undefined;
    }
    if (connection.client !== client) return "mqtt_closed";
    this.#report(connection, refused);
    return refused;
  }

  /** Tells the worker why there is no connection, and tries again later. */
  #lost(connection: Connection, client: MqttClient | undefined, problem: string): string {
    if (connection.client !== client || connection.closed.signal.aborted) return problem;
    connection.client = undefined;
    client?.end(true);
    // Nobody keeps the states up to date now, so the broker may say so.
    connection.previous?.end(true);
    connection.previous = undefined;
    this.#report(connection, problem);
    if (connection.refused) return problem;
    // A broker that takes the connection and drops it again isn't well yet.
    if (client !== undefined && Date.now() - connection.openedAt >= LAST_RETRY_MS)
      connection.attempts = 0;
    const delay = Math.min(
      (this.#options.firstRetryMs ?? FIRST_RETRY_MS) * 2 ** connection.attempts,
      LAST_RETRY_MS,
    );
    connection.attempts += 1;
    clearTimeout(connection.retry);
    connection.retry = setTimeout(() => void this.#ready(connection), delay);
    return problem;
  }

  #report({ broker, client }: Connection, problem: string | undefined): void {
    const { destinationId, destinationVersionId, bindingGeneration } = broker;
    this.#tell(() =>
      this.#options.onConnectionStateChanged?.({
        destinationId,
        destinationVersionId,
        bindingGeneration,
        isOpen: client !== undefined,
        result: result(problem),
      }),
    );
  }

  /** What goes wrong in Tapboard must not end the connection it happened on. */
  #tell(someone: () => void): void {
    try {
      someone();
    } catch (error) {
      this.#options.onError?.(error);
    }
  }

  // --- Topics ---

  /** Asks for the mapped topics it doesn't have yet, and stops those no longer mapped. */
  async #subscribe(connection: Connection, client: MqttClient): Promise<string | undefined> {
    const wanted = this.#topics(connection.broker.destinationId);
    const old = [...connection.topics].filter((topic) => !wanted.includes(topic));
    if (old.length > 0) client.unsubscribe(old);
    for (const topic of old) connection.topics.delete(topic);
    const added = wanted.filter((topic) => !connection.topics.has(topic));
    const problem = await this.#ask(client, added);
    if (problem === undefined) for (const topic of added) connection.topics.add(topic);
    return problem;
  }

  #ask(client: MqttClient, topics: readonly string[]): Promise<string | undefined> {
    if (topics.length === 0) return Promise.resolve(undefined);
    return this.#answer(client, "mqtt_topic_refused", (done) =>
      client.subscribe([...topics], { qos: 0 }, done),
    );
  }

  #publish(
    client: MqttClient,
    topic: string,
    payload: string,
    retain: boolean,
  ): Promise<string | undefined> {
    return this.#answer(client, "mqtt_closed", (done) =>
      client.publish(topic, payload, { qos: 1, retain }, done),
    );
  }

  /** An empty message is how MQTT deletes a stored one. */
  async #erase(client: MqttClient, topics: readonly string[]): Promise<string | undefined> {
    const answers = await Promise.all(
      topics.map((topic) => this.#publish(client, topic, "", true)),
    );
    return answers.find((problem) => problem !== undefined);
  }

  /** The library never answers what it sent before a connection was lost, so this does. */
  #answer(
    client: MqttClient,
    refused: string,
    send: (done: (error?: Error | null) => void) => void,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      const finish = (problem: string | undefined): void => {
        clearTimeout(timer);
        client.off("close", closed);
        resolve(problem);
      };
      const closed = (): void => finish("mqtt_closed");
      const timer = setTimeout(() => finish("mqtt_timeout"), this.#timeoutMs);
      client.once("close", closed);
      send((error) => finish(error ? (client.connected ? refused : "mqtt_closed") : undefined));
    });
  }

  /** What `broker` stored that `next` won't replace. */
  #left({ destinationId, url, sending }: MqttBroker, next: MqttNext | null): readonly string[] {
    if (sending === null) return [];
    const { known } = this.#targets(destinationId);
    const same = next?.sending;
    if (same && next.url === url && same.word === sending.word)
      return sending.discovery && !same.discovery
        ? known.map((target) => discoveryTopic(sending.word, target))
        : [];
    return [...leftovers(known, sending), statusTopic(sending.word)];
  }

  async #briefly(
    broker: MqttBroker,
    use: (client: MqttClient) => Promise<TransportAttemptResult>,
  ): Promise<TransportAttemptResult> {
    const opened = await connectToBroker(broker, this.#stopped.signal, {}, this.#options);
    if ("problem" in opened) return result(opened.problem);
    const stop = (): void => void opened.client.end(true);
    this.#stopped.signal.addEventListener("abort", stop, { once: true });
    try {
      return await use(opened.client);
    } finally {
      this.#stopped.signal.removeEventListener("abort", stop);
      stop();
    }
  }

  #topics(id: string): readonly string[] {
    return this.#options.topics?.(id) ?? [];
  }

  #targets(id: string): MqttTargets {
    return this.#options.targets?.(id) ?? { known: [], sent: [] };
  }
}

/** The topics of these Taps and Equipment. The device goes first, so its sensors don't go empty. */
const leftovers = (
  targets: readonly LiveStateTarget[],
  { word, discovery }: MqttSending,
): readonly string[] => [
  ...(discovery ? targets.map((target) => discoveryTopic(word, target)) : []),
  ...targets.map((target) => stateTopic(word, target)),
];
