import { createHash } from "node:crypto";

import type { QuietHours } from "./quiet-hours.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { parseBrokerUrl } from "../../infrastructure/network-address.ts";
import { EVENT_TYPES, type EventType } from "../events/types.ts";
import { BLOCKED_FILTER, NO_FILTER, type DestinationFilter } from "./filter.ts";
import { NO_TEMPLATES, parseTemplate, TemplateProblem, type MessageTemplates } from "./template.ts";
import {
  PAYLOAD_FORMATS,
  WEBHOOK_METHODS,
  type WebhookMethod,
  type CreateOutboundDestinationInput,
  type LiveStateSettings,
  type OutboundHeader,
  type OutboundSettingsInput,
  type OutboundTransport,
  type OutboundUrlSummary,
  type PayloadFormat,
  type SendingSettings,
} from "./types.ts";
import { parseWebhookUrl } from "./webhook-url.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;
const SLOT = /^[a-z][a-z0-9_-]{0,31}$/u;
const DANGEROUS_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "cookie",
  "expect",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "via",
]);

export const DEFAULT_OUTBOUND_SUBSCRIPTIONS: readonly EventType[] = EVENT_TYPES;
export const MAX_OUTBOUND_DESTINATIONS = 32;
export const MAX_STATIC_HEADERS = 8;
export const MAX_SECRET_HEADERS = 8;
export const MAX_CONFIGURED_HEADERS = 8;
export const MAX_HEADER_NAME_BYTES = 64;
export const MAX_HEADER_VALUE_BYTES = 1_024;
export const MAX_HEADER_TOTAL_BYTES = 4_096;
export const HA_TOKEN_SLOT = "token_current";
export const WEBHOOK_ENDPOINT_SLOT = "endpoint";
export const MQTT_PASSWORD_SLOT = "password";
export const DEFAULT_TOPIC_WORD = "tapboard";
const TOPIC_WORD = /^[A-Za-z0-9_-]{1,40}$/u;
/** What `config_json` can hold. */
const MAX_CONFIG_BYTES = 16_384;

export const DEFAULT_LIVE_STATE: LiveStateSettings = {
  equipmentIds: [],
  minPercent: 1,
  minTemperatureC: 0.5,
  minGapSeconds: 60,
  repeatSeconds: 15 * 60,
};
export const LIVE_STATE_LIMITS = {
  minPercent: [0.1, 50],
  minTemperatureC: [0.1, 20],
  minGapSeconds: [5, 86_400],
  repeatSeconds: [60, 86_400],
} as const satisfies Readonly<Record<string, readonly [number, number]>>;

export function validateHomeAssistantToken(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    Buffer.byteLength(value, "utf8") > 16_384 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    fail("token", "must be non-empty bounded text");
  }
  return value;
}

/** Kept exactly as typed: a space at the end can be part of it. */
export function validateBrokerPassword(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    Buffer.byteLength(value, "utf8") > 1_024 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    fail("password", "must be printable text of at most 1024 bytes");
  return value;
}

function headerValue(value: unknown, field: string): string {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail(field, "must not contain control characters");
  }
  // HTTP carries header values as Latin-1; anything else fails on every send.
  if (/[^\u0000-\u00ff]/u.test(value)) {
    fail(field, "has a character that HTTP headers can't carry, such as € or an emoji");
  }
  return bounded(value, field, MAX_HEADER_VALUE_BYTES);
}

export function validateHeaderSecretValue(value: unknown): string {
  return headerValue(value, "header secret");
}

export function configuredHeaderBytes(
  headers: readonly { readonly name: string; readonly value: string }[],
): number {
  return headers.reduce(
    (total, header) =>
      total + Buffer.byteLength(header.name, "utf8") + Buffer.byteLength(header.value, "utf8"),
    0,
  );
}

export interface NormalizedSecretHeader {
  readonly name: string;
  readonly slot: string;
}

/** A transport as `transport_kind` stores it. */
export type StoredTransport = "ha" | "webhook" | "mqtt";

export interface NormalizedDestinationConfig {
  readonly transport: OutboundTransport;
  readonly transportKind: StoredTransport;
  readonly baseUrl?: string;
  readonly brokerUrl?: string;
  readonly endpointSummary: OutboundUrlSummary;
  readonly endpointSlot?: string;
  readonly authSlot?: string;
  readonly payloadFormat: PayloadFormat;
  readonly allowPrivateNetwork: boolean;
  readonly staticHeaders: readonly OutboundHeader[];
  readonly secretHeaders: readonly NormalizedSecretHeader[];
  /** Safe JSON only; never include endpoint, token, or header secret values. */
  readonly configJson: string;
  readonly safeSummary: string;
}

/** Invalid operator input, shown on the form with the field it names. */
function fail(field: string, reason: string): never {
  throw new ApplicationError({
    category: "validation",
    code: "outbound.invalid_input",
    clientMessage: `Invalid outbound ${field}: ${reason}`,
    details: { field, reason },
  });
}

export function validateOutboundId(value: unknown, field = "id"): string {
  if (typeof value !== "string" || !UUID.test(value.trim())) fail(field, "must be a UUID");
  return value.trim().toLowerCase();
}

function bounded(value: unknown, field: string, maxBytes: number): string {
  if (typeof value !== "string") fail(field, "must be text");
  const normalized = value.trim();
  if (normalized.length === 0) fail(field, "must not be empty");
  if (/\p{Cc}/u.test(normalized) || Buffer.byteLength(normalized, "utf8") > maxBytes) {
    fail(field, `must be printable text of at most ${maxBytes} bytes`);
  }
  return normalized;
}

export function validateDestinationLabel(value: unknown): string {
  return bounded(value, "label", 120);
}

export function validateOutboundTransport(value: unknown): OutboundTransport {
  if (value === "ha" || value === "home_assistant") return "home_assistant";
  if (value === "webhook" || value === "mqtt") return value;
  fail("transport", "must be home_assistant, webhook or mqtt");
}

export function validateSubscriptions(value: unknown): readonly EventType[] {
  if (value === undefined) return DEFAULT_OUTBOUND_SUBSCRIPTIONS;
  if (!Array.isArray(value) || value.length > EVENT_TYPES.length) {
    fail("subscriptions", "must contain at most 6 event types");
  }
  const normalized = value.map((item, index) => {
    if (typeof item !== "string" || !(EVENT_TYPES as readonly string[]).includes(item)) {
      fail(`subscriptions[${index}]`, "is not a registered event type");
    }
    return item as EventType;
  });
  if (new Set(normalized).size !== normalized.length)
    fail("subscriptions", "must not repeat events");
  return normalized;
}

function headerName(value: unknown, field: string): string {
  const result = bounded(value, field, MAX_HEADER_NAME_BYTES);
  const normalized = result.toLowerCase();
  if (!HEADER_NAME.test(result)) fail(field, "must be an RFC token header name");
  if (
    DANGEROUS_HEADERS.has(normalized) ||
    normalized === "x-forwarded" ||
    normalized.startsWith("x-forwarded-")
  ) {
    fail(field, "is reserved by the transport");
  }
  return result;
}

export function validateStaticHeaders(value: unknown): readonly OutboundHeader[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_STATIC_HEADERS) {
    fail("staticHeaders", "must contain at most 8 headers");
  }
  let total = 0;
  const names = new Set<string>();
  return value.map((raw, index) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail(`staticHeaders[${index}]`, "must be an object");
    }
    const item = raw as Record<string, unknown>;
    const name = headerName(item.name, `staticHeaders[${index}].name`);
    const text = headerValue(item.value, `staticHeaders[${index}].value`);
    const key = name.toLowerCase();
    if (key === "authorization") {
      fail(`staticHeaders[${index}].name`, "must use a secret header value");
    }
    if (names.has(key)) fail("staticHeaders", "must not repeat header names");
    names.add(key);
    total += Buffer.byteLength(name, "utf8") + Buffer.byteLength(text, "utf8");
    if (total > MAX_HEADER_TOTAL_BYTES) fail("staticHeaders", "exceed 4096 total bytes");
    return { name, value: text };
  });
}

export function validateSecretHeaders(
  value: unknown,
  staticHeaders: readonly OutboundHeader[] = [],
): readonly NormalizedSecretHeader[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_SECRET_HEADERS) {
    fail("secretHeaders", "must contain at most 8 headers");
  }
  const names = new Set(staticHeaders.map((item) => item.name.toLowerCase()));
  const slots = new Set<string>();
  return value.map((raw, index) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail(`secretHeaders[${index}]`, "must be an object");
    }
    const item = raw as Record<string, unknown>;
    const name = headerName(item.name, `secretHeaders[${index}].name`);
    const key = name.toLowerCase();
    if (names.has(key)) fail("secretHeaders", "must not repeat static header names");
    names.add(key);
    const slot =
      item.slot === undefined || item.slot === null
        ? stableHeaderSlot(name)
        : bounded(item.slot, `secretHeaders[${index}].slot`, 32);
    if (!SLOT.test(slot)) fail(`secretHeaders[${index}].slot`, "is not a stable logical slot");
    if (slot === HA_TOKEN_SLOT || slot === WEBHOOK_ENDPOINT_SLOT) {
      fail(`secretHeaders[${index}].slot`, "is reserved by the transport");
    }
    if (slots.has(slot)) fail("secretHeaders", "must not repeat secret slots");
    slots.add(slot);
    return { name, slot };
  });
}

function stableHeaderSlot(name: string): string {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  const digest = createHash("sha256").update(name.toLowerCase(), "utf8").digest("hex").slice(0, 8);
  const prefix = normalized.slice(0, 20) || "header";
  return `${prefix}_${digest}`.slice(0, 32);
}

export function validatePayloadFormat(value: unknown): PayloadFormat {
  if (value === undefined) return "standard";
  const format = PAYLOAD_FORMATS.find((candidate) => candidate === value);
  return format ?? fail("payloadFormat", `must be ${PAYLOAD_FORMATS.join(", ")}`);
}

function idList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) fail(field, "must be a list");
  return [...new Set(value.map((item) => validateOutboundId(item, field)))].sort();
}

function validateFilter(value: DestinationFilter): DestinationFilter {
  if (typeof value !== "object" || value === null) fail("filter", "must be an object");
  const { tapIds, equipmentIds, minSeverity } = value;
  if (minSeverity !== null && minSeverity !== "warning" && minSeverity !== "critical")
    fail("filter", "has a severity that doesn't exist");
  return {
    tapIds: tapIds === null ? null : idList(tapIds, "Taps"),
    equipmentIds: equipmentIds === null ? null : idList(equipmentIds, "Equipment"),
    minSeverity,
  };
}

function validateTemplates(value: MessageTemplates): MessageTemplates {
  const read = (kind: "event" | "state", name: string): string | null => {
    try {
      return parseTemplate(value[kind] ?? "", kind);
    } catch (error) {
      if (error instanceof TemplateProblem) fail(name, error.message);
      throw error;
    }
  };
  return {
    event: read("event", "template for events"),
    state: read("state", "template for live state"),
    omitEmpty: value.omitEmpty,
  };
}

function validateLiveState(value: LiveStateSettings): LiveStateSettings {
  const number = (field: keyof typeof LIVE_STATE_LIMITS, name: string): number => {
    const [low, high] = LIVE_STATE_LIMITS[field];
    const amount = value[field];
    if (typeof amount !== "number" || !(amount >= low && amount <= high))
      fail(name, `must be between ${low} and ${high}`);
    return amount;
  };
  const result = {
    equipmentIds: idList(value.equipmentIds, "Equipment"),
    minPercent: number("minPercent", "level change"),
    minTemperatureC: number("minTemperatureC", "temperature change"),
    minGapSeconds: number("minGapSeconds", "shortest gap"),
    repeatSeconds: number("repeatSeconds", "repeat time"),
  };
  if (result.repeatSeconds < result.minGapSeconds)
    fail("repeat time", "can't be shorter than the shortest gap");
  return result;
}

function validateQuietHours(value: QuietHours): QuietHours {
  const { from, until, urgent } = value;
  const isMinute = (minute: unknown): boolean =>
    Number.isInteger(minute) && (minute as number) >= 0 && (minute as number) < 1_440;
  if (!isMinute(from) || !isMinute(until) || typeof urgent !== "boolean")
    fail("quiet hours", "need a start and an end time");
  if (from === until) fail("quiet hours", "can't start and end at the same time");
  return { from, until, urgent };
}

/** The quiet hours of a stored configuration. Ones that can't be read are none. */
function readQuietHours({ quietHours }: Record<string, unknown>): QuietHours | null {
  if (quietHours === undefined) return null;
  try {
    return validateQuietHours(quietHours as QuietHours);
  } catch {
    return null;
  }
}

/** Only what is set, so a configuration saved before these existed is unchanged. */
function storedSettings(
  { filter, showMysteryNames, liveState, quietHours }: SendingSettings,
  templates: MessageTemplates,
): Record<string, unknown> {
  const set = Object.entries(filter).filter(([, value]) => value !== null);
  const { event, state, omitEmpty } = templates;
  return {
    ...(set.length === 0 ? {} : { filter: Object.fromEntries(set) }),
    ...(showMysteryNames ? { showMysteryNames } : {}),
    ...(liveState === null ? {} : { liveState }),
    ...(quietHours === null ? {} : { quietHours }),
    ...(event === null && state === null && !omitEmpty
      ? {}
      : {
          templates: {
            ...(event === null ? {} : { event: JSON.parse(event) as unknown }),
            ...(state === null ? {} : { state: JSON.parse(state) as unknown }),
            ...(omitEmpty ? { omitEmpty } : {}),
          },
        }),
  };
}

/** The stored names of the settings that say what is sent, but not where or with what. */
const SETTINGS_KEYS = [
  "filter",
  "showMysteryNames",
  "liveState",
  "quietHours",
  "templates",
  "topicWord",
  "discovery",
];

/** What decides whether a destination can be reached. */
export function connectionPart(configJson: string): string {
  const config = JSON.parse(configJson) as Record<string, unknown>;
  return JSON.stringify(
    Object.fromEntries(Object.entries(config).filter(([key]) => !SETTINGS_KEYS.includes(key))),
  );
}

function storedList(value: unknown): readonly string[] | null {
  if (value === undefined) return null;
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** The filter of a stored configuration. One that can't be read lets nothing through. */
export function readFilter(config: Record<string, unknown>): DestinationFilter {
  const { filter } = config;
  if (filter === undefined) return NO_FILTER;
  if (typeof filter !== "object" || filter === null || Array.isArray(filter)) return BLOCKED_FILTER;
  const { tapIds, equipmentIds, minSeverity } = filter as Record<string, unknown>;
  return {
    tapIds: storedList(tapIds),
    equipmentIds: storedList(equipmentIds),
    minSeverity:
      minSeverity === undefined ? null : minSeverity === "warning" ? "warning" : "critical",
  };
}

export function readSettings(
  config: Record<string, unknown>,
): SendingSettings & { readonly templates: MessageTemplates } {
  const templates = (config.templates ?? {}) as Record<string, unknown>;
  const template = (value: unknown): string | null =>
    value === undefined ? null : JSON.stringify(value);
  return {
    filter: readFilter(config),
    showMysteryNames: config.showMysteryNames === true,
    liveState:
      typeof config.liveState === "object" && config.liveState !== null
        ? { ...DEFAULT_LIVE_STATE, ...(config.liveState as Partial<LiveStateSettings>) }
        : null,
    quietHours: readQuietHours(config),
    templates: {
      event: template(templates.event),
      state: template(templates.state),
      omitEmpty: templates.omitEmpty === true,
    },
  };
}

export function validateWebhookMethod(value: unknown): WebhookMethod {
  if (value === undefined) return "POST";
  return (
    WEBHOOK_METHODS.find((method) => method === value) ??
    fail("webhookMethod", "must be POST, PUT or PATCH")
  );
}

export function parseOutboundWebhookUrl(value: unknown) {
  const text = bounded(value, "webhookUrl", 2_048);
  try {
    const { url, pathTemplate } = parseWebhookUrl(text);
    const parsed = parseOutboundUrl(url.toString(), "webhookUrl");
    return pathTemplate === undefined
      ? { ...parsed, pathTemplate: false }
      : { ...parsed, pathTemplate: true, url: `${url.origin}${pathTemplate}${url.search}` };
  } catch {
    return fail(
      "webhookUrl",
      "must be an HTTP or HTTPS URL with supported placeholders only in its path",
    );
  }
}

export function parseOutboundUrl(
  value: unknown,
  field: string,
): {
  readonly url: string;
  readonly summary: OutboundUrlSummary;
} {
  const text = bounded(value, field, 2_048);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    fail(field, "must be an absolute URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    fail(field, "must use http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") fail(field, "must not contain credentials");
  if (parsed.hash !== "") fail(field, "must not contain a fragment");
  const url = parsed.toString();
  return {
    url,
    summary: {
      scheme: parsed.protocol.slice(0, -1) as "http" | "https",
      host: parsed.hostname.toLowerCase(),
      port: parsed.port === "" ? null : Number(parsed.port),
    },
  };
}

/**
 * Stored destination secrets belong to the transport and URL origin they were
 * entered for. `undefined` means the origin cannot be determined.
 */
export function credentialOrigin(transport: string, url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    // `origin` is "null" for every address that isn't http or https, so all brokers would be one.
    if (transport === "mqtt") return `${transport} ${parseBrokerUrl(url).url}`;
    return `${transport} ${new URL(url).origin}`;
  } catch {
    return undefined;
  }
}

function safeConfigJson(config: {
  readonly transport: StoredTransport;
  readonly baseUrl?: string;
  readonly broker?: {
    readonly brokerUrl: string;
    readonly username: string | null;
    readonly topicWord: string;
    readonly discovery: boolean;
  };
  readonly summary: OutboundUrlSummary;
  readonly endpointSlot?: string;
  readonly authSlot?: string;
  readonly staticHeaders: readonly OutboundHeader[];
  readonly secretHeaders: readonly NormalizedSecretHeader[];
  readonly payloadFormat?: PayloadFormat;
  readonly webhookMethod?: WebhookMethod;
  readonly pathTemplate?: boolean;
  readonly allowPrivateNetwork?: boolean;
  readonly settings: Record<string, unknown>;
}): string {
  const safe: Record<string, unknown> = {
    transport: config.transport,
    urlSummary: config.summary,
    staticHeaders: config.staticHeaders,
    secretHeaders: config.secretHeaders,
  };
  if (config.baseUrl !== undefined) safe.baseUrl = config.baseUrl;
  Object.assign(safe, config.broker);
  if (config.endpointSlot !== undefined) safe.endpointSlot = config.endpointSlot;
  if (config.authSlot !== undefined) safe.authSlot = config.authSlot;
  if (config.payloadFormat !== undefined) safe.payloadFormat = config.payloadFormat;
  if (config.webhookMethod !== undefined && config.webhookMethod !== "POST")
    safe.webhookMethod = config.webhookMethod;
  if (config.pathTemplate === true) safe.pathTemplate = true;
  // Written only when on, so configurations saved before the option existed are unchanged.
  if (config.allowPrivateNetwork === true) safe.allowPrivateNetwork = true;
  const json = JSON.stringify({ ...safe, ...config.settings });
  if (Buffer.byteLength(json, "utf8") > MAX_CONFIG_BYTES)
    fail("settings", "take up too much space together. Shorten the templates, lists or headers");
  return json;
}

/** Everything a configuration version records, before validation. */
export type DestinationConfigInput = Pick<
  CreateOutboundDestinationInput,
  | "transport"
  | "baseUrl"
  | "webhookUrl"
  | "webhookMethod"
  | "brokerUrl"
  | "username"
  | "topicWord"
  | "discovery"
  | "staticHeaders"
  | "secretHeaders"
  | "payloadFormat"
  | "allowPrivateNetwork"
> &
  Pick<
    OutboundSettingsInput,
    "filter" | "showMysteryNames" | "liveState" | "quietHours" | "templates"
  >;

function normalizeBroker({
  brokerUrl,
  username,
  topicWord = DEFAULT_TOPIC_WORD,
  discovery = false,
}: DestinationConfigInput) {
  const address = bounded(brokerUrl, "address", 2_048);
  let parsed: ReturnType<typeof parseBrokerUrl>;
  try {
    parsed = parseBrokerUrl(address);
  } catch {
    fail("address", "must look like mqtt://host or mqtts://host, without a user name or path");
  }
  if (!TOPIC_WORD.test(topicWord))
    fail("topic word", "must be one word of at most 40 letters, digits, - and _");
  // Home Assistant says there whether it is online, and looks there for devices.
  if (topicWord.toLowerCase() === "homeassistant")
    fail("topic word", "can't be homeassistant, which Home Assistant uses itself");
  return {
    summary: {
      scheme: parsed.secure ? ("mqtts" as const) : ("mqtt" as const),
      host: parsed.hostname,
      port: parsed.port,
    },
    brokerUrl: parsed.url,
    username:
      username == null || username.trim() === "" ? null : bounded(username, "user name", 256),
    topicWord,
    discovery,
  };
}

export function normalizeDestinationConfig(
  input: DestinationConfigInput,
  { storedStaticAddress = false }: { readonly storedStaticAddress?: boolean } = {},
): NormalizedDestinationConfig {
  const transport = validateOutboundTransport(input.transport);
  const baseUrl = input.baseUrl;
  const webhookUrl = input.webhookUrl;
  if (transport !== "webhook" && input.webhookMethod !== undefined)
    fail("webhookMethod", "applies only to webhooks");
  const webhookMethod = validateWebhookMethod(input.webhookMethod);
  const staticHeaders = validateStaticHeaders(input.staticHeaders);
  const secretHeaders = validateSecretHeaders(
    input.secretHeaders?.map((header) =>
      header.slot === undefined ? { name: header.name } : { name: header.name, slot: header.slot },
    ),
    staticHeaders,
  );
  if (staticHeaders.length + secretHeaders.length > MAX_CONFIGURED_HEADERS) {
    fail("headers", "must contain at most 8 total static and secret headers");
  }
  const payloadFormat = validatePayloadFormat(input.payloadFormat);
  const allowPrivateNetwork = input.allowPrivateNetwork ?? false;
  if (typeof allowPrivateNetwork !== "boolean") fail("allowPrivateNetwork", "must be boolean");
  const liveState = input.liveState == null ? null : validateLiveState(input.liveState);
  if (liveState !== null && payloadFormat === "discord")
    fail("live state", "isn't available for Discord. Turn it off or choose another format");
  const settings = storedSettings(
    {
      filter: input.filter === undefined ? NO_FILTER : validateFilter(input.filter),
      showMysteryNames: input.showMysteryNames === true,
      liveState,
      quietHours:
        input.quietHours == null || transport === "mqtt"
          ? null
          : validateQuietHours(input.quietHours),
    },
    transport === "webhook" && input.templates !== undefined
      ? validateTemplates(input.templates)
      : NO_TEMPLATES,
  );

  if (transport === "home_assistant") {
    // Home Assistant already accepts the LAN address it is configured with.
    if (allowPrivateNetwork) fail("allowPrivateNetwork", "applies only to webhooks");
    // The connection's own handshake headers; a second value would break it.
    for (const header of [...staticHeaders, ...secretHeaders]) {
      if (header.name.toLowerCase().startsWith("sec-websocket-"))
        fail("headers", `can't include ${header.name}, which the connection sets itself`);
    }
    const parsed = parseOutboundUrl(baseUrl, "baseUrl");
    const parsedBase = new URL(parsed.url);
    if (parsedBase.search !== "") fail("baseUrl", "must not contain a query");
    parsedBase.pathname = parsedBase.pathname.replace(/\/+$/u, "");
    const normalizedBaseUrl = parsedBase.toString().replace(/\/$/u, "");
    const configJson = safeConfigJson({
      transport: "ha",
      baseUrl: normalizedBaseUrl,
      summary: parsed.summary,
      authSlot: HA_TOKEN_SLOT,
      staticHeaders,
      secretHeaders,
      payloadFormat,
      settings,
    });
    return {
      transport,
      transportKind: "ha",
      baseUrl: normalizedBaseUrl,
      endpointSummary: parsed.summary,
      authSlot: HA_TOKEN_SLOT,
      payloadFormat,
      allowPrivateNetwork,
      staticHeaders,
      secretHeaders,
      configJson,
      safeSummary: JSON.stringify(parsed.summary),
    };
  }

  if (transport === "mqtt") {
    if (staticHeaders.length + secretHeaders.length > 0)
      fail("headers", "aren't part of MQTT. Use the user name and password");
    const { summary, ...broker } = normalizeBroker(input);
    return {
      transport,
      transportKind: "mqtt",
      brokerUrl: broker.brokerUrl,
      endpointSummary: summary,
      payloadFormat: "standard",
      allowPrivateNetwork,
      staticHeaders,
      secretHeaders,
      configJson: safeConfigJson({
        transport: "mqtt",
        broker,
        summary,
        staticHeaders,
        secretHeaders,
        allowPrivateNetwork,
        settings,
      }),
      safeSummary: JSON.stringify(summary),
    };
  }

  const parsed = storedStaticAddress
    ? { ...parseOutboundUrl(webhookUrl, "webhookUrl"), pathTemplate: false }
    : parseOutboundWebhookUrl(webhookUrl);
  const configJson = safeConfigJson({
    transport: "webhook",
    summary: parsed.summary,
    endpointSlot: WEBHOOK_ENDPOINT_SLOT,
    webhookMethod,
    pathTemplate: parsed.pathTemplate,
    staticHeaders,
    secretHeaders,
    payloadFormat,
    allowPrivateNetwork,
    settings,
  });
  return {
    transport,
    transportKind: "webhook",
    endpointSummary: parsed.summary,
    endpointSlot: WEBHOOK_ENDPOINT_SLOT,
    staticHeaders,
    secretHeaders,
    payloadFormat,
    allowPrivateNetwork,
    configJson,
    safeSummary: JSON.stringify(parsed.summary),
  };
}

/** A broker gets live state only. */
export function withoutEvents(value: readonly EventType[]): readonly EventType[] {
  if (value.length > 0) fail("subscriptions", "aren't sent to an MQTT broker, only live state");
  return [];
}

function brokerSecret({ username, password }: CreateOutboundDestinationInput): string | undefined {
  if (password === undefined) return undefined;
  if (username == null || username.trim() === "") fail("password", "needs a user name");
  return validateBrokerPassword(password);
}

export function normalizeCreateInput(input: CreateOutboundDestinationInput): {
  readonly label: string;
  readonly transport: OutboundTransport;
  readonly required: boolean;
  readonly enabled: boolean;
  readonly subscriptions: readonly EventType[];
  readonly config: NormalizedDestinationConfig;
  /** The transport's own secret: the token, the webhook's address or the broker's password. */
  readonly secret?: string;
} {
  const label = validateDestinationLabel(input.label);
  const transport = validateOutboundTransport(input.transport);
  if (input.required !== undefined && typeof input.required !== "boolean")
    fail("required", "must be boolean");
  if (input.enabled !== undefined && typeof input.enabled !== "boolean")
    fail("enabled", "must be boolean");
  const config = normalizeDestinationConfig(input);
  if (transport !== "home_assistant" && input.token !== undefined) {
    fail("token", "is only for Home Assistant");
  }
  const secret =
    transport === "webhook"
      ? parseOutboundWebhookUrl(input.webhookUrl).url
      : transport === "mqtt"
        ? brokerSecret(input)
        : input.token === undefined
          ? undefined
          : validateHomeAssistantToken(input.token);
  return {
    label,
    transport,
    required: input.required ?? false,
    enabled: input.enabled ?? true,
    subscriptions:
      transport === "mqtt"
        ? withoutEvents(input.subscriptions ?? [])
        : validateSubscriptions(input.subscriptions),
    config,
    ...(secret === undefined ? {} : { secret }),
  };
}
