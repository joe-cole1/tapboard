import type { ConnectionTestResult } from "../connectors/types.ts";
import { isOwnTopic } from "../outbound/mqtt-topics.ts";
import type { MqttReceived } from "../outbound/transports/mqtt.ts";
import type { TelemetryActorOptions } from "../telemetry/service.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { LinkedReadings, type LinkedReadingsDependencies } from "./linked-readings.ts";
import type { SignalMapping } from "./mapping.ts";
import {
  canonicalPath,
  firstKey,
  MAX_FIELD_BYTES,
  readMessage,
  type MessageFields,
} from "./message.ts";
import type { SignalInput } from "./repository.ts";
import type { MappingChoices, SignalService } from "./service.ts";

/** Long enough for a scale that reports every few seconds, short enough to wait for. */
const LISTEN_MS = 10_000;
const MAX_FOUND_TOPICS = 50;
/** Long enough to choose what the found topics mean. */
const FOUND_KEPT_MS = 600_000;

/** The open connections to brokers, which the outbound worker keeps and signs in. */
export interface MqttLink {
  /** The topics a mapping needs changed. */
  topicsChanged(connectionId: string): void;
  /** The first level of the topics this connection sends to. */
  topicWord(connectionId: string): string | undefined;
  /** Passes on what arrives on a filter for a while, over a connection of its own. */
  listen(
    connectionId: string,
    filter: string,
    forMs: number,
    onMessage: (message: MqttReceived) => void,
  ): Promise<ConnectionTestResult>;
}

export interface MqttSensorsDependencies extends LinkedReadingsDependencies {
  readonly signalService: Pick<SignalService, "admit" | "receive" | "refuse" | "saveMapping">;
  readonly link: MqttLink;
  readonly clock?: () => Date;
  readonly listenMs?: number;
}

/** What a topic last said: names, types and numbers, never text. */
export interface TopicMessage {
  readonly topic: string;
  readonly at: string;
  /** The broker had stored it, so its values are never used. */
  readonly stored: boolean;
  readonly fields: MessageFields;
}

/** The topic a mapping's field starts with. */
export const fieldTopic = (field: string): string => firstKey(field) ?? "";

/** A field as someone would type it: scale/kg in place of ["scale/kg"], where that means the same. */
export function shortField(field: string): string {
  const short = field.replace(/^\["([^"\\]+)"\]/u, "$1");
  return canonicalPath(short) === field ? short : field;
}

const PLUS_OR_HASH = /[+#]/u;

/** Whether every level of a filter is a name, `+`, or `#` at the end. */
export function isTopicFilter(filter: string): boolean {
  const levels = filter.split("/");
  return (
    filter !== "" &&
    Buffer.byteLength(filter) <= MAX_FIELD_BYTES &&
    !/\p{Cc}/u.test(filter) &&
    levels.every(
      (level, index) =>
        !PLUS_OR_HASH.test(level) ||
        level === "+" ||
        (level === "#" && index === levels.length - 1),
    )
  );
}

/**
 * A message as the JSON of one field, its topic. Undefined for what is never a reading: an empty
 * message, which only deletes a stored one, and live state, whichever Tapboard sent it.
 */
function asJson({ topic, payload }: MqttReceived): string | undefined {
  const text = payload.toString("utf8");
  if (text.trim() === "") return undefined;
  let value: unknown = text;
  try {
    value = JSON.parse(text);
  } catch {
    // A plain value, such as 21.5 kg.
  }
  if (
    typeof value === "object" &&
    value !== null &&
    (value as { readonly type?: unknown }).type === "tapboard.state"
  )
    return undefined;
  return JSON.stringify(Object.fromEntries([[topic, value]]));
}

/**
 * Topics on an MQTT broker that feed a Tap or Equipment, over the connection that also sends live
 * state there. Every message is passed on once, as it arrives, so the detectors see how often a
 * scale really reports. The readings take the same path as a device's own JSON.
 */
export class MqttSensors {
  readonly #readings: LinkedReadings;
  readonly #telemetry: MqttSensorsDependencies["telemetryService"];
  readonly #signals: MqttSensorsDependencies["signalService"];
  readonly #link: MqttLink;
  readonly #clock: () => Date;
  readonly #listenMs: number;
  /** By connection and topic, only for topics that are mapped. */
  readonly #latest = new Map<string, Map<string, TopicMessage>>();
  /** What Find topics last found, by connection. */
  readonly #found = new Map<string, { readonly atMs: number; topics: readonly TopicMessage[] }>();

  constructor(dependencies: MqttSensorsDependencies) {
    this.#readings = new LinkedReadings(dependencies);
    this.#telemetry = dependencies.telemetryService;
    this.#signals = dependencies.signalService;
    this.#link = dependencies.link;
    this.#clock = dependencies.clock ?? (() => new Date());
    this.#listenMs = dependencies.listenMs ?? LISTEN_MS;
  }

  getInput(id: string): SignalInput {
    return this.#readings.getInput(id);
  }

  /** The topics a connection's mapping names; what Tapboard asks the broker for. */
  topics(id: string): readonly string[] {
    if (!this.#readings.isSource(id)) return [];
    return [...new Set(this.getInput(id).rows.map(({ field }) => fieldTopic(field)))];
  }

  saveMapping(
    connection: { readonly id: string; readonly name: string },
    mapping: SignalMapping,
    choices: MappingChoices,
    options: TelemetryActorOptions = {},
  ): void {
    const { id } = connection;
    const word = this.#link.topicWord(id);
    for (const { field } of mapping.rows) {
      const topic = fieldTopic(field);
      const refused = (code: string, clientMessage: string) =>
        new ApplicationError({ category: "conflict", code, clientMessage });
      if (word !== undefined && isOwnTopic(word, topic))
        throw refused(
          "signals.own_state",
          `Tapboard itself sends to ${topic}, so it can't be used as a reading. Choose the sensor's own topic.`,
        );
      if (PLUS_OR_HASH.test(topic))
        throw refused(
          "signals.topic_not_exact",
          `${topic} stands for more than one topic. Write the whole topic of one sensor.`,
        );
    }
    this.#readings.saveMapping(connection, "mqtt", mapping, choices, options);
    this.#latest.delete(id);
    this.#link.topicsChanged(id);
  }

  receive(id: string, message: MqttReceived): void {
    const { topic, stored } = message;
    const source = this.#telemetry.getSourceById(id);
    // The mapping may have changed while the message was on its way.
    if (source === undefined || !this.topics(id).includes(topic)) return;
    // Before it is read, so a flood costs little. Stored ones come once.
    if (!stored && !this.#signals.admit(id, topic)) return;
    const json = asJson(message);
    if (json === undefined) return;
    const read = readMessage(json);
    if ("fields" in read) {
      const latest = this.#latest.get(id) ?? new Map<string, TopicMessage>();
      latest.set(topic, { topic, at: this.#clock().toISOString(), stored, fields: read.fields });
      this.#latest.set(id, latest);
    }
    // Nobody knows how old a stored message is, so it never becomes a reading.
    if (!stored) this.#signals.receive(source, json);
  }

  /** A mapped topic sent more than Tapboard reads. */
  tooLarge(id: string): void {
    if (this.#readings.isSource(id)) this.#signals.refuse(id, "signal.message_too_large");
  }

  /** What the mapped topics last said, in memory only. */
  latest(id: string): readonly TopicMessage[] {
    return [...(this.#latest.get(id)?.values() ?? [])];
  }

  /** What Find topics found a moment ago, in memory only. */
  found(id: string): readonly TopicMessage[] | undefined {
    const found = this.#found.get(id);
    if (found !== undefined && this.#clock().getTime() - found.atMs < FOUND_KEPT_MS)
      return found.topics;
    this.#found.delete(id);
    return undefined;
  }

  /** Listens for a moment to learn which topics there are. None of it becomes a reading. */
  async findTopics(id: string, filter: string): Promise<ConnectionTestResult> {
    if (!isTopicFilter(filter))
      throw new ApplicationError({
        category: "validation",
        code: "signals.topic_filter_invalid",
        clientMessage: "Enter a topic, such as scale/#. A # stands for everything below it.",
      });
    const word = this.#link.topicWord(id);
    const found = new Map<string, TopicMessage>();
    const result = await this.#link.listen(id, filter, this.#listenMs, (message) => {
      const { topic, stored } = message;
      if (word !== undefined && isOwnTopic(word, topic)) return;
      if (!found.has(topic) && found.size >= MAX_FOUND_TOPICS) return;
      const json = asJson(message);
      const read = json === undefined ? undefined : readMessage(json);
      if (read === undefined || !("fields" in read)) return;
      found.set(topic, { topic, at: this.#clock().toISOString(), stored, fields: read.fields });
    });
    if (result.outcome === "ok")
      this.#found.set(id, {
        atMs: this.#clock().getTime(),
        topics: [...found.values()].sort((left, right) => left.topic.localeCompare(right.topic)),
      });
    return result;
  }
}
