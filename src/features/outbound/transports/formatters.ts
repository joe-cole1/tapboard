import { canonicalizeJson } from "../../../infrastructure/canonical-json.ts";
import { serializeEventEnvelope } from "../../events/envelope.ts";
import type {
  EventData,
  EventEnvelope,
  EventType,
  FillEndedData,
  HealthTransitionedData,
  IntegrationStatusChangedData,
  KegEmptySoonData,
  KegLowData,
  PourCompletedData,
} from "../../events/types.ts";
import {
  eventValues,
  formatNamedEvent,
  NO_NAMES,
  stateValues,
  type MessageNames,
  type MessageNamesResolver,
  type StateMessage,
} from "../messages.ts";
import { fillTemplate, NO_TEMPLATES, type MessageTemplates } from "../template.ts";
import type { PayloadFormat } from "../types.ts";
import { SAMPLES } from "../samples.ts";
import { eventSentence, type SentenceSettings } from "../sentences.ts";
import type { EventEnvelopeInput } from "../transport-types.ts";

const MAX_DISCORD_CONTENT_BYTES = 1_000;

export function parseEnvelope(input: EventEnvelopeInput): EventEnvelope {
  if (typeof input !== "string") return input;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch {
    throw new TypeError("Invalid event envelope JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("Invalid event envelope JSON");
  }
  return parsed as EventEnvelope;
}

/**
 * Return the standard envelope as canonical JSON, without adding provider
 * fields or display metadata.  A canonical input string is returned byte for
 * byte; object inputs are serialized through the authoritative envelope
 * validator.
 */
export function formatStandardEvent(input: EventEnvelopeInput): string {
  if (typeof input === "string") {
    const canonical = serializeEventEnvelope(parseEnvelope(input));
    return canonical === input ? input : canonical;
  }
  return serializeEventEnvelope(input);
}

function boundedText(value: unknown, maximumBytes: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
  if (normalized.length === 0) return undefined;
  if (Buffer.byteLength(normalized, "utf8") <= maximumBytes) return normalized;

  let result = "";
  for (const character of normalized) {
    if (Buffer.byteLength(`${result}${character}…`, "utf8") > maximumBytes) break;
    result += character;
  }
  return `${result}…`;
}

function finiteNumber(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "unknown";
}

function reason(data: EventData): string {
  return (data as FillEndedData).reason;
}

/** `event.summary` has had these words since templates began, so saved templates keep them. */
function summaryTitle(eventType: EventType): string {
  switch (eventType) {
    case "fill.assigned":
      return "Fill assigned";
    case "fill.ended":
      return "Fill ended";
    case "pour.completed":
      return "Pour completed";
    case "keg.low":
      return "Keg low";
    case "keg.empty_soon":
      return "Keg empty soon";
    case "health.transitioned":
      return "Health transitioned";
    case "integration.status_changed":
      return "Integration status changed";
  }
}

/** Equipment has a name guests know nothing of, so its warnings can be plain sentences. */
const EQUIPMENT_READINGS: Readonly<
  Record<string, { readonly name: string; readonly problem: string }>
> = {
  equipment_weight: { name: "weight", problem: "weight outside its limits" },
  equipment_percentage: { name: "percentage left", problem: "percentage left outside its limits" },
  equipment_temperature: { name: "temperature", problem: "temperature outside its limits" },
  equipment_pressure: { name: "pressure", problem: "pressure outside its limits" },
  equipment_availability: { name: "missing readings", problem: "no readings" },
};

function summaryDetails(eventType: EventType, data: EventData): string {
  switch (eventType) {
    case "fill.assigned":
      return "A fill was assigned.";
    case "fill.ended":
      return `Reason: ${boundedText(reason(data), 32) ?? "other"}`;
    case "pour.completed":
      return `${finiteNumber((data as PourCompletedData).volume_ml)} mL poured`;
    case "keg.low": {
      const low = data as KegLowData;
      return `${finiteNumber(low.remaining_percent)}% remaining · threshold ${finiteNumber(
        low.threshold_percent,
      )}%`;
    }
    case "keg.empty_soon":
      return `about ${finiteNumber((data as KegEmptySoonData).days_remaining)} days left`;
    case "health.transitioned": {
      const health = data as HealthTransitionedData;
      const check = boundedText(health.check_id, 48) ?? "health";
      const state = boundedText(health.state, 24) ?? "unknown";
      const severity = boundedText(health.severity, 24) ?? "none";
      const equipment = EQUIPMENT_READINGS[health.check_id];
      if (equipment !== undefined)
        return state === "active" ? equipment.problem : `${equipment.name} warning ended`;
      return `${check} · ${state} · ${severity}`;
    }
    case "integration.status_changed": {
      const integration = data as IntegrationStatusChangedData;
      const name = boundedText(integration.integration_type, 48) ?? "integration";
      const state = boundedText(integration.state, 24) ?? "unknown";
      const code = boundedText(integration.reason_code, 48);
      return code === undefined ? `${name} · ${state}` : `${name} · ${state} · ${code}`;
    }
  }
}

/**
 * The Test button's message. `connection.test` is not one of the registered events: it can't be
 * queued or subscribed to, and it says nothing about the taproom.
 */
export function formatTestEvent(
  payloadFormat: PayloadFormat,
  eventId: string,
  occurredAt: string,
  templates: MessageTemplates = NO_TEMPLATES,
): string {
  // These show what a real message looks like, with a Tap 99 that isn't in the taproom.
  if (payloadFormat === "names" || payloadFormat === "template") {
    const { envelope, names } = SAMPLES.pour;
    const sample = { ...envelope, event_id: eventId, occurred_at: occurredAt };
    if (payloadFormat === "names") return formatNamedEvent(sample, names);
    if (templates.event !== null)
      return formatTemplateEvent(sample, names, templates, {
        eventTypes: [],
        timeZone: "UTC",
        now: new Date(occurredAt),
      });
    return formatState({ ...SAMPLES.tap.state, sent_at: occurredAt }, templates);
  }
  return JSON.stringify(
    payloadFormat === "discord"
      ? { allowed_mentions: { parse: [] }, content: "Tapboard test: this connection works." }
      : {
          data: {},
          event_id: eventId,
          event_type: "connection.test",
          identifiers: {},
          occurred_at: occurredAt,
          schema_version: 1,
        },
  );
}

/** A Discord message: one line, which also reads well in a phone's notification. */
function formatDiscordEvent(
  envelope: EventEnvelope,
  names: MessageNames,
  sentence: SentenceSettings,
): string {
  // Only an event that was queued before the connection became a Discord one has no sentence.
  const line = eventSentence(envelope, names, sentence) ?? eventSummary(envelope);
  return canonicalizeJson({
    allowed_mentions: { parse: [] },
    content: boundedText(line, MAX_DISCORD_CONTENT_BYTES) ?? "Tapboard event",
  });
}

function eventSummary({ event_type: type, data }: EventEnvelope): string {
  return `${summaryTitle(type)}: ${summaryDetails(type, data)}`;
}

export function eventNames(
  { identifiers }: EventEnvelope,
  resolver: MessageNamesResolver | undefined,
  showMystery: boolean,
): MessageNames {
  try {
    return resolver?.(identifiers, showMystery) ?? NO_NAMES;
  } catch {
    // Names are extra; without them the event still arrives.
    return NO_NAMES;
  }
}

function formatTemplateEvent(
  envelope: EventEnvelope,
  names: MessageNames,
  { event, omitEmpty }: MessageTemplates,
  sentence: SentenceSettings,
): string {
  if (event === null) throw new TypeError("There is no template for events");
  const values = eventValues(envelope, names, {
    summary: eventSummary(envelope),
    message: eventSentence(envelope, names, sentence),
  });
  return fillTemplate(event, values, omitEmpty);
}

export interface EventFormat {
  readonly payloadFormat: PayloadFormat;
  readonly templates: MessageTemplates;
  /** The operator lets this destination see the names a Mystery Tap hides. */
  readonly showMystery: boolean;
  readonly namesResolver?: MessageNamesResolver | undefined;
  readonly sentence: SentenceSettings;
}

/** The body of a webhook message about an event. */
export function formatEvent(input: EventEnvelopeInput, format: EventFormat): string {
  const { payloadFormat, templates, showMystery } = format;
  if (payloadFormat === "standard") return formatStandardEvent(input);
  const envelope = parseEnvelope(input);
  serializeEventEnvelope(envelope);
  const names = eventNames(envelope, format.namesResolver, showMystery);
  if (payloadFormat === "names") return formatNamedEvent(envelope, names);
  return payloadFormat === "discord"
    ? formatDiscordEvent(envelope, names, format.sentence)
    : formatTemplateEvent(envelope, names, templates, format.sentence);
}

/**
 * The event Home Assistant gets: the standard envelope with one extra key, `message`, when there
 * is something to say.
 */
export function formatHomeAssistantEvent(
  input: EventEnvelopeInput,
  format: Pick<EventFormat, "showMystery" | "namesResolver" | "sentence">,
): string {
  const envelope = parseEnvelope(input);
  const standard = JSON.parse(serializeEventEnvelope(envelope)) as Record<string, unknown>;
  const names = eventNames(envelope, format.namesResolver, format.showMystery);
  const message = eventSentence(envelope, names, format.sentence);
  return canonicalizeJson(message === null ? standard : { ...standard, message });
}

/** The body of a live state message; without a template it is the state itself. */
export function formatState(state: StateMessage, templates?: MessageTemplates): string {
  if (templates === undefined) return JSON.stringify(state);
  if (templates.state === null) throw new TypeError("There is no template for live state");
  return fillTemplate(templates.state, stateValues(state), templates.omitEmpty);
}
