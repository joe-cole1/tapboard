import { createHash } from "node:crypto";

import { canonicalizeJson } from "../../../shared/canonical-json.ts";
import type { StateMessage } from "../messages.ts";
import { formatStandardEvent } from "./formatters.ts";
import {
  failureResult,
  successResult,
  type EventEnvelopeInput,
  type TransportAttemptResult,
} from "../transport-types.ts";

const WEBSOCKET_OPEN = 1;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_AUTH_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 60_000;
const DEFAULT_MAX_PENDING_REQUESTS = 64;
const MAX_DESTINATION_ID_BYTES = 256;
const MAX_DESTINATION_VERSION_ID_BYTES = 256;
const MAX_BINDING_GENERATION_BYTES = 256;
const MAX_TOKEN_BYTES = 16_384;
const MAX_FRAME_BYTES = 32_768;
/** Home Assistant sends the states of every entity it has in one message. */
const MAX_INCOMING_BYTES = 16 * 1024 * 1024;
/** While Tapboard only listens, this finds a connection that died without saying so. */
const CHECK_EVERY_MS = 30_000;

export type TimerHandle = ReturnType<typeof setTimeout> | number;
type Schedule = (handler: () => void, timeoutMs: number) => TimerHandle;
type Cancel = (handle: TimerHandle) => void;

export interface WebSocketEventLike {
  readonly data?: unknown;
  readonly code?: unknown;
  readonly reason?: unknown;
}

export interface WebSocketLike {
  readonly readyState?: number;
  addEventListener(type: string, listener: (event: WebSocketEventLike) => void): void;
  removeEventListener?(type: string, listener: (event: WebSocketEventLike) => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => WebSocketLike;

/**
 * Adapter for Node 24's native EventTarget-style WebSocket. It sends the headers on the upgrade
 * request only, and refuses redirects, so they never reach another address.
 */
export const nativeWebSocketFactory: WebSocketFactory = (url, headers) => {
  // The browser typings Playwright brings in don't know Node's options argument.
  const NodeWebSocket = WebSocket as unknown as new (
    url: string,
    options: { readonly headers: Readonly<Record<string, string>> },
  ) => WebSocketLike;
  return new NodeWebSocket(url, { headers });
};

export interface HomeAssistantDestination {
  readonly destinationId?: string;
  readonly id?: string;
  /** Immutable delivery-bound version metadata for connection-state evidence. */
  readonly destinationVersionId?: string;
  readonly baseUrl?: string;
  readonly url?: string;
  readonly token: string;
  /** Extra headers for the connection request, such as a reverse proxy's login. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Explicit logical binding generation supplied by the caller. */
  readonly bindingGeneration?: string | number | null;
  /** Changes when a secret is replaced, even when the URL is unchanged. */
  readonly tokenGeneration?: string | number | null;
  /** Alias accepted by callers that version credentials explicitly. */
  readonly tokenVersion?: string | number | null;
  /** Optional endpoint/config generation; URL changes are always detected. */
  readonly endpointVersion?: string | number | null;
}

export interface HomeAssistantTransportOptions {
  readonly webSocketFactory?: WebSocketFactory;
  readonly createWebSocket?: WebSocketFactory;
  readonly connectTimeoutMs?: number;
  readonly authTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly reconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
  readonly maxPendingRequests?: number;
  readonly schedule?: Schedule;
  readonly cancel?: Cancel;
  readonly onConnectionStateChanged?: HomeAssistantConnectionStateListener;
  /** The entities whose states Tapboard wants from this Home Assistant, such as `sensor.keg_1`. */
  readonly watchedEntities?: (destinationId: string) => readonly string[];
}

/** An entity Home Assistant has, with what it shows for it now. */
export interface HomeAssistantEntity {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly unit: string;
  /** It shows what Tapboard itself sent as live state, so it must never feed a Tap. */
  readonly fromTapboard: boolean;
}

/** Sanitized evidence emitted by the HA connection manager. */
export interface HomeAssistantConnectionStateEvent {
  readonly destinationId: string;
  readonly destinationVersionId?: string;
  readonly bindingGeneration?: string;
  readonly result: TransportAttemptResult;
}

export type HomeAssistantConnectionStateListener = (
  event: HomeAssistantConnectionStateEvent,
) => void;

interface BoundDestination {
  readonly destinationId: string;
  readonly destinationVersionId?: string;
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly token: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bindingGeneration?: string;
  readonly bindingKey: string;
}

interface PendingRequest {
  readonly timer: TimerHandle;
  /** `value` is what Home Assistant answered with, if it did. */
  readonly resolve: (result: TransportAttemptResult, value?: unknown) => void;
}

interface EntitySubscription {
  readonly id: number;
  /** Undefined until the first states arrive. */
  states: Map<string, string> | undefined;
}

interface Connection {
  destination: BoundDestination;
  socket: WebSocketLike | undefined;
  phase: "idle" | "connecting" | "authenticating" | "ready" | "closed";
  authRequired: boolean;
  authSent: boolean;
  invalidAuth: boolean;
  nextRequestId: number;
  pending: Map<number, PendingRequest>;
  subscription: EntitySubscription | undefined;
  /** The entities that show what Tapboard sent. */
  readonly fromTapboard: Set<string>;
  checkTimer: TimerHandle | undefined;
  connectPromise: Promise<void> | undefined;
  connectResolve: (() => void) | undefined;
  connectReject: ((error: ConnectionFailure) => void) | undefined;
  /** Bounds connecting, then signing in. */
  setupTimer: TimerHandle | undefined;
  reconnectTimer: TimerHandle | undefined;
  reconnectAttempts: number;
  reconnectExponent: number;
  closed: boolean;
  onOpen: (event: WebSocketEventLike) => void;
  onMessage: (event: WebSocketEventLike) => void;
  onError: (event: WebSocketEventLike) => void;
  onClose: (event: WebSocketEventLike) => void;
}

class ConnectionFailure extends Error {
  readonly result: TransportAttemptResult;

  constructor(result: TransportAttemptResult) {
    super("Home Assistant connection failed");
    this.name = "ConnectionFailure";
    this.result = result;
  }
}

function boundedDuration(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > 3_600_000) {
    throw new TypeError("Home Assistant timeout is invalid");
  }
  return result;
}

function boundedCount(value: number | undefined, fallback: number, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 0 || result > maximum) {
    throw new TypeError("Home Assistant transport limit is invalid");
  }
  return result;
}

function identity(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("Home Assistant destination ID is invalid");
  }
  if (
    Buffer.byteLength(value, "utf8") > MAX_DESTINATION_ID_BYTES ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError("Home Assistant destination ID is invalid");
  }
  return value;
}

function token(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("Home Assistant token is invalid");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_TOKEN_BYTES || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new TypeError("Home Assistant token is invalid");
  }
  return value;
}

function optionalMetadata(value: unknown, field: string, maxBytes: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`Home Assistant ${field} is invalid`);
  }
  if (Buffer.byteLength(value, "utf8") > maxBytes || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new TypeError(`Home Assistant ${field} is invalid`);
  }
  return value;
}

function bindingGeneration(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("Home Assistant binding generation is invalid");
  }
  if (typeof value !== "string" && typeof value !== "number") {
    throw new TypeError("Home Assistant binding generation is invalid");
  }
  return optionalMetadata(String(value), "binding generation", MAX_BINDING_GENERATION_BYTES);
}

function urlInput(destination: HomeAssistantDestination): string {
  const value = destination.baseUrl ?? destination.url;
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("Home Assistant base URL is invalid");
  }
  return value;
}

function containsUserInfo(input: string): boolean {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/iu.exec(input)?.[1];
  return authority?.includes("@") === true;
}

/** Normalize an HA HTTP(S) base URL while preserving an optional path prefix. */
export function normalizeHomeAssistantBaseUrl(input: string): string {
  if (
    typeof input !== "string" ||
    input.length === 0 ||
    input.includes("?") ||
    input.includes("#")
  ) {
    throw new TypeError("Home Assistant URL must not contain a query or fragment");
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new TypeError("Home Assistant URL is invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError("Home Assistant URL must use http or https");
  }
  if (
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.host.includes("@") ||
    containsUserInfo(input)
  ) {
    throw new TypeError("Home Assistant URL must not contain userinfo");
  }
  const path = parsed.pathname.replace(/\/+$/u, "");
  parsed.pathname = path;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/u, "");
}

export function deriveHomeAssistantWebSocketUrl(input: string): string {
  const base = new URL(normalizeHomeAssistantBaseUrl(input));
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  const prefix = base.pathname.replace(/\/+$/u, "");
  base.pathname = `${prefix}/api/websocket`;
  base.search = "";
  base.hash = "";
  return base.toString();
}

function eventData(event: WebSocketEventLike): unknown {
  const value = event.data;
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  if (value instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(value));
  return undefined;
}

function objectMessage(event: WebSocketEventLike): Record<string, unknown> | undefined {
  const raw = eventData(event);
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_INCOMING_BYTES)
    return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The attribute that the sensors for live state carry; a template may turn it into text. */
export const LIVE_STATE_MARKER = "tapboard_state";
const hasMarker = (attributes: unknown): boolean => {
  const { [LIVE_STATE_MARKER]: marker } = record(attributes);
  return marker === true || text(marker).toLowerCase() === "true";
};

function readEntities(value: unknown): readonly HomeAssistantEntity[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const { entity_id: id, state, attributes } = record(item);
    if (typeof id !== "string" || typeof state !== "string") return [];
    const { friendly_name: name, unit_of_measurement: unit } = record(attributes);
    return [{ id, name: text(name), state, unit: text(unit), fromTapboard: hasMarker(attributes) }];
  });
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function failure(errorCode: string, status?: number): ConnectionFailure {
  return new ConnectionFailure(failureResult("retryable_failure", errorCode, status));
}

function permanent(errorCode: string): ConnectionFailure {
  return new ConnectionFailure(failureResult("permanent_failure", errorCode));
}

function resultFromError(error: unknown): TransportAttemptResult {
  return error instanceof ConnectionFailure
    ? error.result
    : failureResult("retryable_failure", "ha_connection_failed");
}

function sanitizeResult(result: TransportAttemptResult): TransportAttemptResult {
  return result.outcome === "success"
    ? successResult(result.status)
    : failureResult(result.outcome, result.errorCode, result.status);
}

function credentialFingerprint(secret: string, headers: Readonly<Record<string, string>>): string {
  return createHash("sha256")
    .update(JSON.stringify([secret, Object.entries(headers)]), "utf8")
    .digest("hex");
}

function resolveDestination(input: HomeAssistantDestination): BoundDestination {
  const destinationId = identity(input.destinationId ?? input.id);
  const destinationVersionId = optionalMetadata(
    input.destinationVersionId,
    "destination version ID",
    MAX_DESTINATION_VERSION_ID_BYTES,
  );
  const baseUrl = normalizeHomeAssistantBaseUrl(urlInput(input));
  const wsUrl = deriveHomeAssistantWebSocketUrl(baseUrl);
  const secret = token(input.token);
  const headers = input.headers ?? {};
  const generation = bindingGeneration(
    input.bindingGeneration ?? input.tokenGeneration ?? input.tokenVersion,
  );
  const normalizedGeneration = generation ?? "";
  return {
    destinationId,
    ...(destinationVersionId === undefined ? {} : { destinationVersionId }),
    baseUrl,
    wsUrl,
    token: secret,
    headers,
    ...(generation === undefined ? {} : { bindingGeneration: generation }),
    // Historical destination versions intentionally do not create separate
    // sockets.  Only an actual endpoint, header or credential binding change does.
    // Keep the token and headers out of the in-memory binding identifier; they are
    // retained only on the bound destination because connecting requires them.
    bindingKey: `${wsUrl}\u0000${normalizedGeneration}\u0000${credentialFingerprint(secret, headers)}`,
  };
}

export class HomeAssistantConnectionManager {
  readonly #webSocketFactory: WebSocketFactory;
  readonly #connectTimeoutMs: number;
  readonly #authTimeoutMs: number;
  readonly #requestTimeoutMs: number;
  readonly #reconnectDelayMs: number;
  readonly #maxReconnectDelayMs: number;
  readonly #maxPendingRequests: number;
  readonly #schedule: Schedule;
  readonly #cancel: Cancel;
  readonly #onConnectionStateChanged: HomeAssistantConnectionStateListener | undefined;
  readonly #watchedEntities: (destinationId: string) => readonly string[];
  readonly #connections = new Map<string, Connection>();
  #stopped = false;

  constructor(options: HomeAssistantTransportOptions = {}) {
    this.#webSocketFactory =
      options.webSocketFactory ?? options.createWebSocket ?? nativeWebSocketFactory;
    this.#connectTimeoutMs = boundedDuration(options.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
    this.#authTimeoutMs = boundedDuration(options.authTimeoutMs, DEFAULT_AUTH_TIMEOUT_MS);
    this.#requestTimeoutMs = boundedDuration(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    this.#reconnectDelayMs = boundedDuration(options.reconnectDelayMs, DEFAULT_RECONNECT_DELAY_MS);
    this.#maxReconnectDelayMs = boundedDuration(
      options.maxReconnectDelayMs,
      DEFAULT_MAX_RECONNECT_DELAY_MS,
    );
    this.#maxPendingRequests = boundedCount(
      options.maxPendingRequests,
      DEFAULT_MAX_PENDING_REQUESTS,
      256,
    );
    this.#schedule = options.schedule ?? ((handler, timeoutMs) => setTimeout(handler, timeoutMs));
    this.#cancel = options.cancel ?? ((handle) => clearTimeout(handle));
    this.#onConnectionStateChanged = options.onConnectionStateChanged;
    this.#watchedEntities = options.watchedEntities ?? (() => []);
  }

  async sendEvent(
    destinationInput: HomeAssistantDestination,
    envelope: EventEnvelopeInput,
  ): Promise<TransportAttemptResult> {
    return this.#send(destinationInput, "tapboard_event", () => formatStandardEvent(envelope));
  }

  /** A Tap's or Equipment's current state, as the event `tapboard_state`. */
  async sendState(
    destinationInput: HomeAssistantDestination,
    state: StateMessage,
  ): Promise<TransportAttemptResult> {
    return this.#send(destinationInput, "tapboard_state", () => JSON.stringify(state));
  }

  async #send(
    destinationInput: HomeAssistantDestination,
    eventType: "tapboard_event" | "tapboard_state",
    format: () => string,
  ): Promise<TransportAttemptResult> {
    if (this.#stopped) return failureResult("permanent_failure", "ha_stopped");

    let destination: BoundDestination;
    let eventJson: string;
    try {
      destination = resolveDestination(destinationInput);
      eventJson = format();
    } catch {
      return failureResult("permanent_failure", "ha_invalid_configuration");
    }

    const connection = this.#connectionFor(destination);

    try {
      await this.#ensureReady(connection);
    } catch (error) {
      return resultFromError(error);
    }
    return this.#fireEvent(connection, eventType, eventJson);
  }

  /**
   * Establish/authenticate the bound logical destination without firing an
   * event.  This is useful as startup/re-enable recovery evidence and shares
   * the exact same one-connection cache as sendEvent().
   */
  async ensureAuthenticated(
    destinationInput: HomeAssistantDestination,
  ): Promise<TransportAttemptResult> {
    if (this.#stopped) return failureResult("permanent_failure", "ha_stopped");
    let destination: BoundDestination;
    try {
      destination = resolveDestination(destinationInput);
    } catch {
      return failureResult("permanent_failure", "ha_invalid_configuration");
    }
    const connection = this.#connectionFor(destination);
    try {
      await this.#ensureReady(connection);
      return successResult();
    } catch (error) {
      return resultFromError(error);
    }
  }

  /**
   * What Home Assistant shows now for the watched entities, by entity ID. Undefined while it isn't
   * connected, so an old state is never taken for a current one.
   */
  entityStates(destinationId: string): ReadonlyMap<string, string> | undefined {
    return this.#connections.get(destinationId)?.subscription?.states;
  }

  /** Every entity Home Assistant has, over the open connection; undefined if there is none. */
  async listEntities(destinationId: string): Promise<readonly HomeAssistantEntity[] | undefined> {
    const connection = this.#connections.get(destinationId);
    if (connection === undefined) return undefined;
    const { result, value } = await this.#request(connection, { type: "get_states" });
    if (result.outcome !== "success") return undefined;
    const entities = readEntities(value);
    connection.fromTapboard.clear();
    for (const { id, fromTapboard } of entities) if (fromTapboard) connection.fromTapboard.add(id);
    return entities;
  }

  /** Whether an entity shows what Tapboard sent, as far as Home Assistant has said. */
  isFromTapboard(destinationId: string, entityId: string): boolean {
    return this.#connections.get(destinationId)?.fromTapboard.has(entityId) === true;
  }

  /** The watched entities changed: ask for the new ones. Without a connection, signing in does. */
  watchedEntitiesChanged(destinationId: string): void {
    const connection = this.#connections.get(destinationId);
    if (connection?.phase === "ready") this.#subscribe(connection);
  }

  closeDestination(destinationId: string): void {
    let id: string;
    try {
      id = identity(destinationId);
    } catch {
      return;
    }
    const connection = this.#connections.get(id);
    if (connection === undefined) return;
    this.#connections.delete(id);
    this.#closeConnection(connection, "ha_destination_closed");
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    for (const [id, connection] of this.#connections) {
      this.#connections.delete(id);
      this.#closeConnection(connection, "ha_stopped");
    }
  }

  #createConnection(destination: BoundDestination): Connection {
    const connection = { fromTapboard: new Set<string>() } as Connection;
    connection.destination = destination;
    connection.socket = undefined;
    connection.phase = "idle";
    connection.authRequired = false;
    connection.authSent = false;
    connection.invalidAuth = false;
    connection.nextRequestId = 1;
    connection.pending = new Map();
    connection.subscription = undefined;
    connection.checkTimer = undefined;
    connection.connectPromise = undefined;
    connection.connectResolve = undefined;
    connection.connectReject = undefined;
    connection.setupTimer = undefined;
    connection.reconnectTimer = undefined;
    connection.reconnectAttempts = 0;
    connection.reconnectExponent = 0;
    connection.closed = false;
    connection.onOpen = (event) => this.#onOpen(connection, event);
    connection.onMessage = (event) => this.#onMessage(connection, event);
    connection.onError = () => this.#onSocketFailure(connection, "ha_socket_error");
    connection.onClose = () => this.#onSocketFailure(connection, "ha_socket_closed");
    return connection;
  }

  #connectionFor(destination: BoundDestination): Connection {
    let connection = this.#connections.get(destination.destinationId);
    if (connection === undefined || connection.destination.bindingKey !== destination.bindingKey) {
      if (connection !== undefined) this.#closeConnection(connection, "ha_destination_changed");
      connection = this.#createConnection(destination);
      this.#connections.set(destination.destinationId, connection);
    } else {
      // Version metadata may advance without changing endpoint or credentials.
      // Keep the physical socket while ensuring later health evidence is bound
      // to the current immutable destination version.
      connection.destination = destination;
    }
    return connection;
  }

  #ensureReady(connection: Connection): Promise<void> {
    this.#clearReconnectTimer(connection);
    if (connection.phase === "ready" && connection.socket !== undefined) return Promise.resolve();
    if (connection.invalidAuth) return Promise.reject(permanent("ha_auth_invalid"));
    if (connection.connectPromise !== undefined) return connection.connectPromise;

    connection.phase = "connecting";
    let resolveConnect!: () => void;
    let rejectConnect!: (error: ConnectionFailure) => void;
    const connectPromise = new Promise<void>((resolve, reject) => {
      resolveConnect = resolve;
      rejectConnect = reject;
    });
    connection.connectPromise = connectPromise;
    connection.connectResolve = resolveConnect;
    connection.connectReject = rejectConnect;

    let socket: WebSocketLike;
    try {
      socket = this.#webSocketFactory(connection.destination.wsUrl, connection.destination.headers);
      connection.socket = socket;
      this.#listen(connection, socket);
      this.#armSetupTimer(connection, this.#connectTimeoutMs, "ha_connect_timeout");
      if (socket.readyState === WEBSOCKET_OPEN) this.#onOpen(connection, {});
    } catch {
      this.#onSocketFailure(connection, "ha_connect_failed");
    }
    return connectPromise;
  }

  #listen(connection: Connection, socket: WebSocketLike): void {
    socket.addEventListener("open", connection.onOpen);
    socket.addEventListener("message", connection.onMessage);
    socket.addEventListener("error", connection.onError);
    socket.addEventListener("close", connection.onClose);
  }

  #unlisten(connection: Connection, socket: WebSocketLike): void {
    socket.removeEventListener?.("open", connection.onOpen);
    socket.removeEventListener?.("message", connection.onMessage);
    socket.removeEventListener?.("error", connection.onError);
    socket.removeEventListener?.("close", connection.onClose);
  }

  #onOpen(connection: Connection, _event: WebSocketEventLike): void {
    if (connection.closed || connection.socket === undefined) return;
    connection.phase = "authenticating";
    connection.authRequired = false;
    connection.authSent = false;
    this.#armSetupTimer(connection, this.#authTimeoutMs, "ha_auth_timeout");
  }

  #onMessage(connection: Connection, event: WebSocketEventLike): void {
    if (connection.closed) return;
    const message = objectMessage(event);
    if (message === undefined || typeof message.type !== "string") return;

    if (message.type === "auth_required") {
      if (connection.phase !== "authenticating" || connection.authSent) return;
      connection.authRequired = true;
      connection.authSent = true;
      try {
        connection.socket?.send(
          JSON.stringify({ type: "auth", access_token: connection.destination.token }),
        );
      } catch {
        this.#onSocketFailure(connection, "ha_auth_send_failed");
      }
      return;
    }

    if (message.type === "auth_ok") {
      if (connection.phase !== "authenticating" || !connection.authRequired || !connection.authSent)
        return;
      this.#clearSetupTimer(connection);
      connection.phase = "ready";
      connection.reconnectAttempts = 0;
      connection.reconnectExponent = 0;
      this.#clearReconnectTimer(connection);
      this.#finishConnectSuccess(connection);
      this.#emitState(connection, successResult());
      this.#subscribe(connection);
      return;
    }

    if (message.type === "auth_invalid") {
      connection.invalidAuth = true;
      connection.phase = "closed";
      this.#forgetStates(connection);
      this.#clearSetupTimer(connection);
      this.#finishConnectFailure(connection, permanent("ha_auth_invalid"));
      this.#rejectPending(connection, failureResult("permanent_failure", "ha_auth_invalid"));
      this.#emitState(connection, failureResult("permanent_failure", "ha_auth_invalid"));
      this.#closeSocket(connection);
      return;
    }

    if (!isInteger(message.id)) return;
    if (message.type === "event") {
      this.#onEntityEvent(connection, message.id, record(message.event));
      return;
    }
    if (message.type !== "result" && message.type !== "pong") return;
    const pending = connection.pending.get(message.id);
    if (pending === undefined) return;
    connection.pending.delete(message.id);
    this.#cancel(pending.timer);
    if (message.success === true || message.type === "pong")
      pending.resolve(successResult(), message.result);
    else pending.resolve(failureResult("permanent_failure", "ha_result_failed"));
  }

  /** Asks for the watched entities' states and their changes, instead of any earlier ones. */
  #subscribe(connection: Connection): void {
    const previous = connection.subscription;
    this.#forgetStates(connection);
    if (previous !== undefined)
      void this.#request(connection, { type: "unsubscribe_events", subscription: previous.id });
    let entityIds: readonly string[];
    try {
      entityIds = this.#watchedEntities(connection.destination.destinationId);
    } catch {
      // Unknown for now; the next check asks again.
      this.#scheduleCheck(connection);
      return;
    }
    // An empty list would mean every entity.
    if (entityIds.length === 0 || connection.phase !== "ready") return;
    let subscription: EntitySubscription | undefined;
    void this.#request(connection, { type: "subscribe_entities", entity_ids: entityIds }, (id) => {
      connection.subscription = subscription = { id, states: undefined };
    }).then(({ result }) => {
      // Refused: the next check asks again.
      if (result.outcome !== "success" && connection.subscription === subscription)
        connection.subscription = undefined;
    });
    this.#scheduleCheck(connection);
  }

  /** `a`: entities with their whole state, `c`: what changed, `r`: entities that are gone. */
  #onEntityEvent(connection: Connection, id: number, event: Record<string, unknown>): void {
    const { subscription } = connection;
    if (subscription?.id !== id) return;
    const states = (subscription.states ??= new Map());
    const { fromTapboard } = connection;
    const show = (entityId: string, state: unknown): void => {
      if (fromTapboard.has(entityId)) states.delete(entityId);
      else if (typeof state === "string") states.set(entityId, state);
    };
    for (const [entityId, entity] of Object.entries(record(event.a))) {
      const { s, a } = record(entity);
      if (hasMarker(a)) fromTapboard.add(entityId);
      else fromTapboard.delete(entityId);
      show(entityId, s);
    }
    for (const [entityId, change] of Object.entries(record(event.c))) {
      const { s, a } = record(record(change)["+"]);
      if (LIVE_STATE_MARKER in record(a)) {
        if (hasMarker(a)) fromTapboard.add(entityId);
        else fromTapboard.delete(entityId);
      }
      show(entityId, s);
    }
    if (Array.isArray(event.r)) for (const entityId of event.r) states.delete(text(entityId));
  }

  #scheduleCheck(connection: Connection): void {
    connection.checkTimer = this.#schedule(() => {
      connection.checkTimer = undefined;
      if (connection.subscription === undefined) {
        this.#subscribe(connection);
        return;
      }
      // Without an answer in time, the request itself ends the connection and starts a new one.
      void this.#request(connection, { type: "ping" });
      if (connection.phase === "ready") this.#scheduleCheck(connection);
    }, CHECK_EVERY_MS);
  }

  #forgetStates(connection: Connection): void {
    connection.subscription = undefined;
    if (connection.checkTimer !== undefined) this.#cancel(connection.checkTimer);
    connection.checkTimer = undefined;
  }

  #onSocketFailure(connection: Connection, errorCode: string): void {
    if (connection.closed || connection.invalidAuth) return;
    if (
      connection.socket === undefined &&
      connection.phase === "idle" &&
      connection.connectPromise === undefined
    ) {
      return;
    }
    const hadSocket = connection.socket !== undefined;
    this.#clearSetupTimer(connection);
    connection.phase = "idle";
    this.#forgetStates(connection);
    this.#finishConnectFailure(connection, failure(errorCode));
    this.#rejectPending(connection, failureResult("retryable_failure", errorCode));
    this.#emitState(connection, failureResult("retryable_failure", errorCode));
    if (hadSocket) this.#closeSocket(connection);
    this.#scheduleReconnect(connection);
  }

  #emitState(connection: Connection, result: TransportAttemptResult): void {
    if (
      this.#stopped ||
      connection.closed ||
      this.#connections.get(connection.destination.destinationId) !== connection
    ) {
      return;
    }
    const destination = connection.destination;
    const event: HomeAssistantConnectionStateEvent = {
      destinationId: destination.destinationId,
      ...(destination.destinationVersionId === undefined
        ? {}
        : { destinationVersionId: destination.destinationVersionId }),
      ...(destination.bindingGeneration === undefined
        ? {}
        : { bindingGeneration: destination.bindingGeneration }),
      result: sanitizeResult(result),
    };
    try {
      this.#onConnectionStateChanged?.(event);
    } catch {
      // Connection evidence must not change transport control flow.
    }
  }

  #finishConnectSuccess(connection: Connection): void {
    const resolve = connection.connectResolve;
    connection.connectResolve = undefined;
    connection.connectReject = undefined;
    connection.connectPromise = undefined;
    resolve?.();
  }

  #finishConnectFailure(connection: Connection, error: ConnectionFailure): void {
    const reject = connection.connectReject;
    connection.connectResolve = undefined;
    connection.connectReject = undefined;
    connection.connectPromise = undefined;
    reject?.(error);
  }

  #armSetupTimer(connection: Connection, timeoutMs: number, errorCode: string): void {
    this.#clearSetupTimer(connection);
    connection.setupTimer = this.#schedule(() => {
      if (connection.phase !== "ready" && !connection.closed) {
        this.#onSocketFailure(connection, errorCode);
      }
    }, timeoutMs);
  }

  #clearSetupTimer(connection: Connection): void {
    if (connection.setupTimer !== undefined) this.#cancel(connection.setupTimer);
    connection.setupTimer = undefined;
  }

  #clearReconnectTimer(connection: Connection): void {
    if (connection.reconnectTimer !== undefined) this.#cancel(connection.reconnectTimer);
    connection.reconnectTimer = undefined;
  }

  #allocateRequestId(connection: Connection): number | undefined {
    for (let attempt = 0; attempt < 2_147_483_647; attempt += 1) {
      const candidate = connection.nextRequestId;
      connection.nextRequestId = candidate >= 2_147_483_647 ? 1 : candidate + 1;
      if (!connection.pending.has(candidate)) return candidate;
    }
    return undefined;
  }

  async #fireEvent(
    connection: Connection,
    eventType: string,
    eventJson: string,
  ): Promise<TransportAttemptResult> {
    let parsedEvent: unknown;
    try {
      parsedEvent = JSON.parse(eventJson) as unknown;
    } catch {
      return failureResult("permanent_failure", "ha_invalid_event");
    }
    const { result } = await this.#request(connection, {
      event_data: parsedEvent,
      event_type: eventType,
      type: "fire_event",
    });
    return result;
  }

  /** Sends one command and waits for its result. Never rejects. `sending` learns the ID first. */
  #request(
    connection: Connection,
    command: Readonly<Record<string, unknown>>,
    sending: (id: number) => void = () => undefined,
  ): Promise<{ readonly result: TransportAttemptResult; readonly value?: unknown }> {
    const refused = (outcome: "retryable_failure" | "permanent_failure", code: string) =>
      Promise.resolve({ result: failureResult(outcome, code) });
    const socket = connection.socket;
    if (connection.phase !== "ready" || socket === undefined)
      return refused("retryable_failure", "ha_not_ready");
    if (connection.pending.size >= this.#maxPendingRequests)
      return refused("retryable_failure", "ha_pending_limit");
    const id = this.#allocateRequestId(connection);
    if (id === undefined) return refused("retryable_failure", "ha_id_exhausted");
    let frame: string;
    try {
      frame = canonicalizeJson({ ...command, id }, { maxBytes: MAX_FRAME_BYTES });
    } catch {
      return refused("permanent_failure", "ha_invalid_event");
    }
    sending(id);

    return new Promise((settle) => {
      const resolve: PendingRequest["resolve"] = (result, value) => settle({ result, value });
      const timer = this.#schedule(() => {
        const pending = connection.pending.get(id);
        if (pending === undefined) return;
        connection.pending.delete(id);
        pending.resolve(failureResult("retryable_failure", "ha_request_timeout"));
        this.#onSocketFailure(connection, "ha_request_timeout");
      }, this.#requestTimeoutMs);
      connection.pending.set(id, { timer, resolve });
      try {
        socket.send(frame);
      } catch {
        const pending = connection.pending.get(id);
        if (pending !== undefined) {
          connection.pending.delete(id);
          this.#cancel(pending.timer);
          pending.resolve(failureResult("retryable_failure", "ha_send_failed"));
        }
        this.#onSocketFailure(connection, "ha_send_failed");
      }
    });
  }

  #rejectPending(connection: Connection, result: TransportAttemptResult): void {
    for (const [id, pending] of connection.pending) {
      connection.pending.delete(id);
      this.#cancel(pending.timer);
      pending.resolve(result);
    }
  }

  #scheduleReconnect(connection: Connection): void {
    if (
      this.#stopped ||
      connection.closed ||
      connection.invalidAuth ||
      this.#connections.get(connection.destination.destinationId) !== connection ||
      connection.reconnectTimer !== undefined ||
      connection.phase === "ready"
    ) {
      return;
    }
    connection.reconnectAttempts += 1;
    connection.reconnectExponent = Math.min(connection.reconnectExponent + 1, 31);
    const delay = Math.min(
      this.#reconnectDelayMs * 2 ** Math.max(0, connection.reconnectExponent - 1),
      this.#maxReconnectDelayMs,
    );
    const destinationId = connection.destination.destinationId;
    connection.reconnectTimer = this.#schedule(() => {
      connection.reconnectTimer = undefined;
      if (
        connection.closed ||
        connection.invalidAuth ||
        this.#stopped ||
        this.#connections.get(destinationId) !== connection
      )
        return;
      void this.#ensureReady(connection).catch(() => this.#scheduleReconnect(connection));
    }, delay);
  }

  #closeSocket(connection: Connection): void {
    const socket = connection.socket;
    connection.socket = undefined;
    if (socket === undefined) return;
    this.#unlisten(connection, socket);
    try {
      socket.close(1000, "Tapboard shutdown");
    } catch {
      // The adapter is already closing; no provider error is safe to expose.
    }
  }

  #closeConnection(connection: Connection, errorCode: string): void {
    if (connection.closed) return;
    connection.closed = true;
    connection.phase = "closed";
    this.#forgetStates(connection);
    this.#clearSetupTimer(connection);
    this.#clearReconnectTimer(connection);
    this.#finishConnectFailure(connection, failure(errorCode));
    this.#rejectPending(connection, failureResult("retryable_failure", errorCode));
    this.#closeSocket(connection);
  }
}
