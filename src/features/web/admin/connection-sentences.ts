import {
  hasMapping,
  worksBothWays,
  type ConnectionLogEntry,
  type ConnectorId,
  type ConnectionSummary,
} from "../../connectors/types.ts";
import type { EventType } from "../../events/types.ts";
import { zonedParts } from "../../../shared/time-zone.ts";
import { SIGNAL_NOUNS } from "./connection-presentation.ts";
import { ADMIN_TIMESTAMP_MONTHS, relativeTimeLabel } from "./presentation.ts";

export const EVENT_FIELDS = [
  {
    eventType: "fill.assigned",
    name: "subscription_fill_assigned",
    label: "Filled Keg put on a Tap",
  },
  { eventType: "fill.ended", name: "subscription_fill_ended", label: "Keg kicked" },
  { eventType: "pour.completed", name: "subscription_pour_completed", label: "Pour finished" },
  { eventType: "keg.low", name: "subscription_keg_low", label: "Low keg level" },
  {
    eventType: "keg.empty_soon",
    name: "subscription_keg_empty_soon",
    label: "Keg probably empty soon",
  },
  {
    eventType: "health.transitioned",
    name: "subscription_health_transitioned",
    label: "Health warning started or ended",
  },
  {
    eventType: "integration.status_changed",
    name: "subscription_integration_status_changed",
    label: "Connection status changed",
  },
] as const satisfies readonly {
  readonly eventType: EventType;
  readonly name: string;
  readonly label: string;
}[];

export function eventLabel(eventType: string): string {
  return EVENT_FIELDS.find((field) => field.eventType === eventType)?.label ?? eventType;
}

/** Shown for a code this version does not know, such as one written by a newer version. */
export const UNKNOWN_PROBLEM = "Something went wrong that this version can't describe";

const HA_LOST = "The connection to Home Assistant was lost";
const HA_UNREACHABLE = "Can't reach Home Assistant at that address";
const HA_SLOW = "Home Assistant took too long to answer";
const HA_SETTINGS = "The Home Assistant address, token or headers can't be used";
const RECEIVER_LOST = "The receiver closed the connection before it answered";
const RECEIVER_SLOW = "The receiver took too long to answer";
const KEY_UNUSABLE =
  "The saved key or token can't be read. Check TAPBOARD_SECRET_KEY on the server";
const HEADER_MISSING = "A secret header has no value";
const ADDRESS_NOT_ALLOWED =
  "That address is on a private network or this server, which isn't allowed for this connection";
const CHANGED = "The settings changed while it was sending";
const RESTARTED = "Tapboard stopped while it was sending";

/** One sentence per result code, without its full stop. */
const PROBLEMS: Readonly<Record<string, string>> = {
  // Home Assistant
  ha_auth_invalid: "Home Assistant refused the access token",
  ha_auth_send_failed: HA_LOST,
  ha_auth_timeout: HA_SLOW,
  ha_connect_failed: HA_UNREACHABLE,
  ha_connect_timeout: HA_UNREACHABLE,
  ha_connection_failed: HA_UNREACHABLE,
  ha_destination_changed: CHANGED,
  ha_destination_closed: CHANGED,
  ha_id_exhausted: HA_LOST,
  ha_invalid_configuration: HA_SETTINGS,
  ha_invalid_event: "The event could not be prepared for Home Assistant",
  ha_not_ready: HA_LOST,
  ha_pending_limit: "Too many events were waiting for Home Assistant to answer",
  ha_probe_failed: HA_LOST,
  ha_request_timeout: HA_SLOW,
  ha_result_failed: "Home Assistant refused the event",
  ha_send_failed: HA_LOST,
  ha_socket_closed: HA_LOST,
  ha_socket_error: HA_UNREACHABLE,
  ha_stopped: RESTARTED,
  token_missing: "The access token is missing",
  // Webhooks
  webhook_connect_timeout: "Can't reach that address",
  webhook_dns_failed: "Can't find that address",
  webhook_dns_unsafe: ADDRESS_NOT_ALLOWED,
  webhook_invalid_configuration: "The address or headers can't be used",
  webhook_message_too_large: "The message was too long to send",
  webhook_invalid_status: "The receiver sent an answer Tapboard can't read",
  webhook_redirect: "The receiver points to another address, and Tapboard doesn't follow that",
  webhook_request_error: "Can't reach that address",
  webhook_response_aborted: RECEIVER_LOST,
  webhook_response_closed: RECEIVER_LOST,
  webhook_response_error: RECEIVER_LOST,
  webhook_response_timeout: RECEIVER_SLOW,
  webhook_response_too_large: "The receiver's answer was too long",
  webhook_stopped: RESTARTED,
  webhook_timeout: RECEIVER_SLOW,
  endpoint_missing: "The address is missing",
  // MQTT brokers
  mqtt_address_not_allowed: ADDRESS_NOT_ALLOWED,
  mqtt_auth_refused: "The broker refused the user name or password",
  mqtt_certificate: "The broker's certificate can't be trusted",
  mqtt_closed: "The broker closed the connection",
  mqtt_closed_here: CHANGED,
  mqtt_invalid_settings: "The broker's address can't be used",
  mqtt_not_found: "Can't find that address",
  mqtt_refused: "The broker refused the connection",
  mqtt_timeout: "The broker took too long to answer",
  mqtt_topic_refused: "The broker doesn't let Tapboard read one of the topics",
  mqtt_unreachable: "Can't reach a broker at that address",
  mqtt_unreadable: "The broker sent an answer Tapboard can't read",
  password_missing: "The password is missing",
  // Any kind
  header_secret_missing: HEADER_MISSING,
  secret_missing: HEADER_MISSING,
  pending_secret: HEADER_MISSING,
  event_unreadable: "A stored event could not be read",
  origin_changed: "The address changed before it was sent",
  transport_exception: "Sending failed unexpectedly",
  transport_failed: "Sending failed",
  delivery_failed: "Sending failed",
  delivery_permanent: "The receiver refused the event",
  "secrets.key_unusable": KEY_UNUSABLE,
  // Brewfather
  "brewfather.auth": "Brewfather refused the User ID or API key",
  "brewfather.forbidden": "The API key isn't allowed to read batches",
  "brewfather.not_found": "Brewfather no longer has one of the batches",
  "brewfather.rate_limited": "Brewfather asked Tapboard to slow down",
  "brewfather.timeout": "Brewfather took too long to answer",
  "brewfather.network": "Can't reach Brewfather",
  "brewfather.response_too_large": "Brewfather's answer was too large",
  "brewfather.invalid_response": "Brewfather sent an answer Tapboard can't read",
  "brewfather.transient": "Brewfather is having problems",
  "brewfather.configuration": "The User ID or API key can't be used",
  "brewfather.disposed": RESTARTED,
  "brewfather.key_missing": "The API key is missing",
  "brewfather.beers_failed": "Some beers couldn't be refreshed",
  "brewfather.unexpected": "The refresh failed unexpectedly",
  // JSON addresses
  "polling.address_not_allowed": ADDRESS_NOT_ALLOWED,
  "polling.certificate": "The device's certificate can't be trusted",
  "polling.cut_off": "The device closed the connection before it answered",
  "polling.invalid_settings": "The address or headers can't be used",
  "polling.not_found": "Can't find that address",
  "polling.redirect": "The device points to another address, and Tapboard doesn't follow that",
  "polling.timeout": "The device took too long to answer",
  "polling.unreachable": "Can't reach that address",
  // The JSON of a webhook or an address
  "signal.message_unreadable": "Refused a message, because it isn't a JSON object or list",
  "signal.message_too_large": "Refused a message that was too large or too deeply nested",
  "signal.time_unreadable": "Refused a message, because its time can't be read",
  "signal.no_match": "A message had none of the mapped fields",
  "signal.rate_limited": "Refused messages that came too fast",
  // Read keys
  "read.rate_limited": "Refused requests that came too fast",
  // Maintenance keys
  "maintenance.rate_limited": "Refused requests that came too fast",
};

/** A key the operator's own program uses, and nothing Tapboard could reach itself. */
const isClientKey = ({ connectorId }: Pick<ConnectionSummary, "connectorId">): boolean =>
  connectorId === "read-key" || connectorId === "maintenance-key";

/** What a problem is about: a Tap, Equipment, or neither, such as Equipment that was removed. */
export interface SentenceTarget {
  readonly tapNumber?: number | null;
  readonly equipment?: string | null;
}

const targetLabel = ({ tapNumber, equipment }: SentenceTarget, unknown = "a Tap"): string =>
  typeof tapNumber === "number" ? `Tap ${tapNumber}` : (equipment ?? unknown);

/** Why a reading was refused; the sentence names what it was for. */
const REFUSALS: Readonly<Record<string, (tap: string) => string>> = {
  "telemetry.not_authoritative": (tap) => `${tap} doesn't use this scale or sensor for it`,
  "telemetry.tap_retired": (tap) => `${tap} is retired`,
  "telemetry.future_timestamp": () => "the device's clock is ahead",
  "telemetry.stale_timestamp": () => "it was too old",
  "telemetry.out_of_order": () => "a newer one had already arrived",
  "telemetry.idempotency_conflict": () => "a different reading already used its ID",
  "taps.tap_not_found": (tap) => `there is no ${tap}`,
};

/** A code as a sentence without its full stop. */
export function problemSentence(
  code: string,
  target: SentenceTarget = {},
  connectorId?: ConnectorId,
): string {
  const homeAssistant = connectorId === "home-assistant";
  if (homeAssistant && code === "signal.no_match")
    return "Home Assistant has none of the chosen sensors";
  const tap = targetLabel(target);
  const refusal = REFUSALS[code];
  if (refusal !== undefined) return `Refused a reading for ${tap}, because ${refusal(tap)}`;
  if (code === "telemetry.rate_limited") return `Refused readings for ${tap} that came too fast`;
  if (code === "telemetry.silent") return `No readings for ${tap}`;
  const [, state, metric = ""] =
    /^signal\.(not_a_number|out_of_bounds)\.([a-z_]+)$/u.exec(code) ?? [];
  if (state !== undefined && SIGNAL_NOUNS[metric] !== undefined) {
    const value = `${tap} ${SIGNAL_NOUNS[metric]}`;
    if (homeAssistant && state === "not_a_number")
      return `Home Assistant has no number for ${tap}'s ${SIGNAL_NOUNS[metric]}`;
    return state === "not_a_number"
      ? `${value} isn't a number`
      : `Refused ${value}, because Tapboard doesn't accept a value that high or low`;
  }
  const answered = /^polling\.http_(\d{3})$/u.exec(code)?.[1];
  if (answered === "401" || answered === "403")
    return `The device refused the sign-in (${answered})`;
  if (answered !== undefined) return `The device answered with an error (${answered})`;
  const status = /^webhook_http_(\d{3})$/u.exec(code)?.[1];
  if (status === "401" || status === "403") return `The receiver refused the sign-in (${status})`;
  if (status === "404" || status === "410")
    return `The receiver has nothing at that address (${status})`;
  if (status !== undefined) return `The receiver answered with an error (${status})`;
  return PROBLEMS[code] ?? UNKNOWN_PROBLEM;
}

/** One line of a connection's history. */
export function historySentence(entry: ConnectionLogEntry, connectorId?: ConnectorId): string {
  const event = entry.eventType === null ? null : `"${eventLabel(entry.eventType)}"`;
  if (entry.outcome === "problem") {
    const problem = problemSentence(entry.code, entry, connectorId);
    if (entry.kind === "test") return `Test failed: ${problem}`;
    if (entry.kind === "state") return `Live state not sent: ${problem}`;
    return event === null ? problem : `${event} not sent: ${problem}`;
  }
  const target = targetLabel(entry, "removed Equipment");
  switch (entry.code) {
    case "delivered":
      return event === null ? "Event sent" : `Sent ${event}`;
    case "state_sent":
      return "Live state sent";
    case "read.answered":
      return "Answered with the current state";
    case "maintenance.received":
      return "Got a maintenance message";
    case "connected":
      return connectorId === "mqtt" ? "Connected to the broker" : "Connected to Home Assistant";
    case "tested":
      return "Test worked";
    case "account_saved":
      return "Account saved";
    case "synced":
      return "Beers refreshed";
    case "signal.message_arrived":
      return "A message arrived, and its fields aren't mapped yet";
    case "readings_started":
      return `First reading for ${target}`;
    case "readings_took_over":
      return `Tap ${entry.tapNumber} started using this`;
    case "readings_resumed":
      return `Readings for ${target} came back`;
    default:
      return "Worked";
  }
}

/** "9:14 AM" today, "Dec 20, 9:14 AM" before that. */
export function sinceLabel(value: string, now: Date, timeZone: string): string {
  const at = zonedParts(new Date(value), timeZone);
  const today = zonedParts(now, timeZone);
  const time = `${at.hour12}:${String(at.minute).padStart(2, "0")} ${at.dayPeriod}`;
  const sameDay = at.year === today.year && at.month === today.month && at.day === today.day;
  return sameDay ? time : `${ADMIN_TIMESTAMP_MONTHS[at.month - 1]} ${at.day}, ${time}`;
}

const STATUS_BADGES = {
  working: { label: "Working", tone: "healthy" },
  waiting: { label: "Waiting for first data", tone: "muted" },
  attention: { label: "Needs attention", tone: "degraded" },
  off: { label: "Off", tone: "muted" },
} as const;

/** The one status word for every kind of connection. */
export function connectionBadge({
  status,
}: Pick<ConnectionSummary, "status">): (typeof STATUS_BADGES)[keyof typeof STATUS_BADGES] {
  return STATUS_BADGES[status.word];
}

/** Whether it only gives readings: a scale or sensor, or a device's own JSON. */
export function isTelemetrySource({
  connectorId,
}: Pick<ConnectionSummary, "connectorId">): boolean {
  return (
    connectorId === "tapboard-telemetry" || (hasMapping(connectorId) && !worksBothWays(connectorId))
  );
}

/** What the status word means for this connection, as one sentence. */
export function statusSentence(connection: ConnectionSummary, now: Date, timeZone: string): string {
  const { status } = connection;
  switch (status.word) {
    case "off":
      if (connection.removed) return "Removed.";
      return status.stopped
        ? "Tapboard stopped it while something was missing. Turn it on to send again."
        : "Turned off.";
    case "attention": {
      const { code, since, ...target } = status.problem ?? { code: "unknown", since: null };
      const sentence = problemSentence(code, target, connection.connectorId);
      return since === null
        ? `${sentence}.`
        : `${sentence} (since ${sinceLabel(since, now, timeZone)}).`;
    }
    case "waiting":
      if (isClientKey(connection)) return "Not used yet.";
      if (connection.connectorId === "brewfather") return "Not checked yet.";
      if (connection.connectorId === "json-webhook")
        return status.unmapped
          ? "A message arrived. Choose what its fields mean."
          : "No messages yet.";
      if (
        connection.connectorId === "mqtt" &&
        connection.taps.length + connection.equipment.length === 0 &&
        connection.liveState === null
      )
        return "Nothing to do yet. Choose topics to read, or turn on live state.";
      if (connection.connectorId === "json-polling")
        return status.unmapped
          ? "The device answered. Choose what its fields mean."
          : "No answer yet.";
      if (
        connection.connectorId !== "tapboard-telemetry" &&
        connection.taps.length + connection.equipment.length === 0
      )
        return "Nothing sent yet.";
      return connection.taps.every((tap) => tap.retired) && connection.equipment.length === 0
        ? "No Tap uses it yet."
        : "No readings yet.";
    case "working": {
      const at = status.lastWorkedAt;
      if (at === null || at === undefined) return "The last check worked.";
      const ago = relativeTimeLabel(at, now.toISOString(), timeZone);
      if (isClientKey(connection)) return `Last used ${ago}.`;
      if (isTelemetrySource(connection) || connection.readings[0]?.receivedAt === at)
        return `Last reading ${ago}.`;
      return connection.connectorId === "brewfather"
        ? `Last checked ${ago}.`
        : `Last worked ${ago}.`;
    }
  }
}
