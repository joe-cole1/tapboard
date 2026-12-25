import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { recordConnectionResult } from "../connectors/repository.ts";
import type { ConnectionTestResult } from "../connectors/types.ts";
import type { EventType } from "../events/types.ts";
import {
  applyDeliveryResult,
  claimDue,
  dismissClaim,
  holdDeliveries,
  listDestinations,
  listLiveStateDestinations,
  listQuietHours,
  markTokenMissing,
  readClaimConfiguration,
  readDestination,
  readDestinationCredentialRevision,
  readDestinationProfile,
  recordFailure,
  clearConnectivityState,
  recordSuccess,
  releaseClaim,
  setEnabledState,
  type DeliveryClaim,
  type OutboundSecretDescriptorLike,
} from "./repository.ts";
import { quietUntil } from "./quiet-hours.ts";
import { LiveStateQueue, type LiveStateItem, type LiveStateReader } from "./live-state.ts";
import type {
  OutboundDestination,
  OutboundDestinationVersion,
  OutboundFailureClass,
  OutboundIntegrationState,
  OutboundSecretStore,
  OutboundTransportRouter,
  OutboundTransportSendInput,
  OutboundWorkerClock,
  OutboundWorkerOptions,
} from "./types.ts";
import {
  HA_TOKEN_SLOT,
  MQTT_PASSWORD_SLOT,
  MAX_OUTBOUND_DESTINATIONS,
  WEBHOOK_ENDPOINT_SLOT,
  credentialOrigin,
} from "./outbound-validation.ts";
import type { MqttReceived } from "./transports/mqtt.ts";
import {
  boundedErrorCode,
  type ConnectionStateEvent,
  type TransportAttemptResult,
} from "./transport-types.ts";

const DEFAULT_OWNER = "outbound-worker";
/**
 * Longer than the longest send, so a late success still counts: a webhook may take 40 s (10 s for
 * DNS, then 30 s) and Home Assistant 30 s (10 s each to connect, sign in and confirm the event).
 */
const DEFAULT_LEASE_TTL_MS = 60_000;
/** One send at a time for every destination, so slow ones never use up the others' turn. */
const DEFAULT_CONCURRENCY = MAX_OUTBOUND_DESTINATIONS;
const DEFAULT_POLL_INTERVAL_MS = 1_000;

function now(clock: OutboundWorkerClock | undefined): Date {
  const value = clock?.now() ?? new Date();
  if (!(value instanceof Date) || Number.isNaN(value.getTime()))
    throw new TypeError("Invalid outbound worker clock");
  return new Date(value.getTime());
}

function descriptors(
  secrets: OutboundSecretStore | undefined,
): readonly OutboundSecretDescriptorLike[] {
  const rows = secrets?.list?.() ?? [];
  return rows.map((row) => ({
    integrationType: row.integrationType,
    recordId: row.recordId,
    fieldName: row.fieldName,
    configured: row.configured,
    available: row.available,
  }));
}

function normalizeResult(value: TransportAttemptResult): {
  readonly outcome: "success" | "retry" | "permanent";
  readonly code: string;
  readonly failureClass: OutboundFailureClass;
} {
  if (value.outcome === "success") return { outcome: "success", code: "", failureClass: "unknown" };
  if (value.outcome === "retryable_failure") {
    return {
      outcome: "retry",
      code: boundedErrorCode(value.errorCode),
      failureClass: "connectivity",
    };
  }
  const code = boundedErrorCode(value.errorCode, "delivery_failed");
  const { status } = value;
  const authentication =
    code.includes("auth") ||
    code.includes("token") ||
    code.includes("unauthorized") ||
    code.includes("forbidden") ||
    status === 401 ||
    status === 403;
  return {
    outcome: "permanent",
    code,
    // A permanent delivery outcome (for example an ordinary webhook 4xx) is
    // still meaningful transport evidence. It must remain visible and start
    // the Required-destination degradation clock even though this individual
    // delivery will not be retried.
    failureClass: authentication ? "authentication" : "connectivity",
  };
}

function promiseLike<T>(value: T | PromiseLike<T>): Promise<T> {
  return Promise.resolve(value);
}

type MissingSecret = "token" | "password" | "endpoint" | "header";
const RESULT_CODES = {
  connect: "connected",
  delivery: "delivered",
  state: "state_sent",
  test: "tested",
} as const;
const MISSING_SECRET_CODES: Readonly<Record<MissingSecret, string>> = {
  token: "token_missing",
  password: "password_missing",
  endpoint: "endpoint_missing",
  header: "header_secret_missing",
};

/** A destination's stored secrets can't supply what its configuration needs. */
class MissingSecretError extends Error {
  readonly missing: MissingSecret;

  constructor(missing: MissingSecret) {
    super("An outbound secret is missing");
    this.name = "MissingSecretError";
    this.missing = missing;
  }
}

export class OutboundWorker {
  readonly #database: DatabaseExecutor;
  readonly #transports: OutboundTransportRouter;
  readonly #secrets: OutboundSecretStore | undefined;
  readonly #owner: string;
  readonly #leaseTtlMs: number;
  readonly #concurrency: number;
  readonly #pollIntervalMs: number;
  readonly #clock: OutboundWorkerClock | undefined;
  readonly #onError: ((error: unknown) => void) | undefined;
  readonly #onStatusChanged: OutboundWorkerOptions["onStatusChanged"];
  readonly #inFlightDestinations = new Map<string, number>();
  readonly #testing = new Set<string>();
  readonly #liveState: LiveStateReader | undefined;
  readonly #timeZone: () => string;
  /** By destination, for as long as its settings and credentials stay the same. */
  readonly #stateQueues = new Map<
    string,
    { readonly binding: string; readonly queue: LiveStateQueue; logged?: "ok" | "problem" }
  >();
  /** Beside `#inFlightDestinations`, so a state never takes an event's turn, nor waits for one. */
  readonly #sendingState = new Set<string>();
  #running = false;
  #stopRequested = false;
  #generation = 0;
  #timer: unknown = undefined;

  constructor(options: OutboundWorkerOptions) {
    this.#database = options.database;
    this.#transports = options.transports;
    this.#secrets = options.secrets;
    this.#owner = options.owner ?? DEFAULT_OWNER;
    this.#leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.#concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    this.#pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.#clock = options.clock;
    this.#onError = options.onError;
    this.#onStatusChanged = options.onStatusChanged;
    this.#liveState = options.liveState;
    this.#timeZone = options.timeZone ?? (() => "UTC");
    if (!Number.isSafeInteger(this.#leaseTtlMs) || this.#leaseTtlMs < 1_000)
      throw new TypeError("Invalid outbound lease TTL");
    if (!Number.isSafeInteger(this.#concurrency) || this.#concurrency < 1 || this.#concurrency > 32)
      throw new TypeError("Invalid outbound concurrency");
    if (!Number.isSafeInteger(this.#pollIntervalMs) || this.#pollIntervalMs < 1)
      throw new TypeError("Invalid outbound poll interval");
  }

  get running(): boolean {
    return this.#running;
  }

  start(): void {
    if (this.#running) return;
    this.#stopRequested = false;
    this.#running = true;
    const generation = this.#generation;
    this.#timer = this.#setInterval(() => this.#poll(generation), this.#pollIntervalMs);
    void this.#openConnections(generation).catch((error: unknown) =>
      this.#reportError(error, generation),
    );
    this.#poll(generation);
  }

  stop(): void {
    if (this.#stopRequested) return;
    // Constructor-time manual polls and lifecycle probes also belong to this
    // generation, even when start() has never been called.
    this.#stopRequested = true;
    this.#running = false;
    this.#generation += 1;
    const timer = this.#timer;
    this.#timer = undefined;
    this.#inFlightDestinations.clear();
    this.#sendingState.clear();
    this.#stateQueues.clear();
    let failure: { readonly error: unknown } | undefined;
    try {
      if (timer !== undefined) this.#clearInterval(timer);
    } catch (error) {
      failure = { error };
    }
    try {
      this.#transports.stop?.();
    } catch (error) {
      failure ??= { error };
    }
    if (failure) throw failure.error;
  }

  /** Send what is due now, at most one delivery per destination, and wait for the results. */
  async pollOnce(): Promise<number> {
    const sends = this.#sendDue(this.#generation);
    await Promise.all(sends);
    return sends.length;
  }

  /**
   * Start what is due without waiting for it. Each delivered event polls again, so every
   * destination works through its own queue at its own speed.
   */
  #poll(generation: number): void {
    if (!this.#isCurrent(generation) || !this.#running) return;
    try {
      for (const send of this.#sendDue(generation)) {
        void send.then(
          (delivered) => {
            // Anything else waits for the timer, so a destination that is down isn't hammered.
            if (delivered) this.#poll(generation);
          },
          (error: unknown) => this.#reportError(error, generation),
        );
      }
    } catch (error) {
      this.#reportError(error, generation);
    }
    try {
      for (const send of this.#sendDueStates(generation))
        void send.then(
          (arrived) => {
            if (arrived) this.#poll(generation);
          },
          (error: unknown) => this.#reportError(error, generation),
        );
    } catch (error) {
      this.#reportError(error, generation);
    }
  }

  // --- Live state ---

  /** Send the states that are due now, at most one per destination, and wait for the results. */
  async sendStatesOnce(): Promise<number> {
    const sends = this.#sendDueStates(this.#generation);
    await Promise.all(sends);
    return sends.length;
  }

  /** A Tap may look different now. */
  onTapChanged(tapId: string): void {
    for (const { queue } of this.#stateQueues.values()) queue.tapChanged(tapId);
  }

  onEquipmentChanged(): void {
    for (const { queue } of this.#stateQueues.values()) queue.equipmentChanged();
  }

  /** When this destination last took a state, since Tapboard started. */
  liveStateSentAt(destinationId: string): Date | undefined {
    const at = this.#stateQueues.get(destinationId)?.queue.lastSentAt;
    return at === undefined ? undefined : new Date(at);
  }

  #sendDueStates(generation: number): readonly Promise<boolean>[] {
    const reader = this.#liveState;
    if (reader === undefined || this.#transports.sendState === undefined) return [];
    if (!this.#isCurrent(generation)) return [];
    const nowMs = now(this.#clock).getTime();
    const destinations = listLiveStateDestinations(this.#database);
    for (const id of this.#stateQueues.keys())
      if (!destinations.some((destination) => destination.id === id)) this.#stateQueues.delete(id);
    const sends: Promise<boolean>[] = [];
    for (const { id, versionId, options } of destinations) {
      if (this.#sendingState.has(id)) continue;
      const binding = `${versionId} ${readDestinationCredentialRevision(this.#database, id)}`;
      let state = this.#stateQueues.get(id);
      if (state?.binding !== binding) {
        state = { binding, queue: new LiveStateQueue(reader, options) };
        this.#stateQueues.set(id, state);
      }
      const item = state.queue.next(nowMs);
      if (item === undefined) continue;
      this.#sendingState.add(id);
      sends.push(
        this.#sendState(id, binding, item, generation).finally(() => {
          if (this.#generation === generation) this.#sendingState.delete(id);
        }),
      );
    }
    return sends;
  }

  /** Resolves to whether the state arrived. */
  async #sendState(
    id: string,
    binding: string,
    item: LiveStateItem,
    generation: number,
  ): Promise<boolean> {
    const destination = this.#readDestination(id, item.message.sent_at);
    const version = destination?.currentVersion;
    if (destination === undefined || version == null) return false;
    let result: TransportAttemptResult;
    try {
      const input = this.#transportInput(destination, version);
      result = await promiseLike(this.#transports.sendState!(input, item.message));
    } catch (error) {
      result =
        error instanceof MissingSecretError
          ? { outcome: "retryable_failure", errorCode: MISSING_SECRET_CODES[error.missing] }
          : { outcome: "retryable_failure", errorCode: "transport_exception" };
    }
    if (!this.#isCurrent(generation)) return false;
    const { outcome, code, failureClass } = normalizeResult(result);
    return this.#database.withTransaction(() => {
      const answeredAt = now(this.#clock);
      const state = this.#stateQueues.get(id);
      const current = this.#readDestination(id, answeredAt.toISOString());
      // What was sent was right for settings that have changed since: the new ones start over.
      if (
        state === undefined ||
        current === undefined ||
        !current.enabled ||
        current.retiredAt !== null ||
        binding !==
          `${current.currentVersion?.id} ${readDestinationCredentialRevision(this.#database, id)}`
      )
        return false;
      const { queue } = state;
      if (outcome === "success") queue.arrived(item, answeredAt.getTime());
      else if (outcome === "retry" || failureClass === "authentication")
        queue.failed(answeredAt.getTime());
      else queue.refused(item, answeredAt.getTime());
      // The first that arrives, and the first after a problem; not one a minute.
      if (outcome !== "success" || (queue.isWell && state.logged !== "ok")) {
        this.#recordResult(id, "state", { outcome, code }, answeredAt.toISOString());
        state.logged = outcome === "success" ? "ok" : "problem";
      }
      return outcome === "success";
    });
  }

  // --- Events ---

  /** Before anything is claimed, because a claim counts as a try: first sends and retries alike. */
  #holdForQuietHours(): void {
    const at = now(this.#clock);
    for (const { destinationId, quietHours } of listQuietHours(this.#database)) {
      const until = quietUntil(quietHours, at, this.#timeZone());
      if (until === null) continue;
      holdDeliveries(
        this.#database,
        destinationId,
        until.toISOString(),
        quietHours.urgent,
        at.toISOString(),
      );
    }
  }

  /** Claim what is due for idle destinations and start sending it; each resolves to whether it arrived. */
  #sendDue(generation: number): readonly Promise<boolean>[] {
    if (!this.#isCurrent(generation)) return [];
    const availableCapacity = this.#concurrency - this.#inFlightDestinations.size;
    if (availableCapacity < 1) return [];
    this.#holdForQuietHours();
    const timestamp = now(this.#clock).toISOString();
    const claims = claimDue(
      this.#database,
      this.#owner,
      timestamp,
      this.#leaseTtlMs,
      availableCapacity,
      [...this.#inFlightDestinations.keys()],
    );
    const sends: Promise<boolean>[] = [];
    for (const claim of claims) {
      this.#inFlightDestinations.set(claim.destinationId, generation);
      sends.push(
        this.#processClaim(claim, generation).finally(() => {
          if (this.#inFlightDestinations.get(claim.destinationId) === generation)
            this.#inFlightDestinations.delete(claim.destinationId);
        }),
      );
    }
    return sends;
  }

  /**
   * The Test button: reach the destination now with its current settings, on or off. The result
   * counts only if the address and credentials are still the ones that were tested.
   */
  async testDestination(destinationId: string): Promise<ConnectionTestResult> {
    const generation = this.#generation;
    const test = this.#transports.test?.bind(this.#transports);
    if (test === undefined) throw new Error("This transport has no test");
    const tried = await this.#tryOut(destinationId, test);
    if ("missing" in tried) {
      const at = now(this.#clock).toISOString();
      const result = { outcome: "permanent", code: tried.missing } as const;
      this.#recordResult(destinationId, "test", result, at);
      return { outcome: "problem", code: tried.missing };
    }
    const { destination, result, isCurrent } = tried;
    const wasWorking = destination.state === "healthy";
    const stored = this.#database.withTransaction(() => {
      const current = isCurrent();
      if (current === undefined) return undefined;
      const finishedAt = now(this.#clock).toISOString();
      this.#recordResult(destinationId, "test", result, finishedAt);
      // A connection that is off keeps its state; turning it on checks it again.
      if (current.enabled)
        this.#recordTransportStatus(destinationId, result, finishedAt, generation);
      return { enabled: current.enabled };
    });
    if (stored === undefined) return { outcome: "changed" };
    if (result.outcome !== "success") return { outcome: "problem", code: result.code };
    // The connection that stays open may have given up on a refused sign-in.
    if (stored.enabled && !wasWorking && destination.transport !== "webhook")
      this.onDestinationCredentialsChanged(destinationId);
    return { outcome: "ok" };
  }

  /** Passes on what a broker's topics say for a while. Nothing of it is recorded. */
  async listen(
    destinationId: string,
    filter: string,
    forMs: number,
    onMessage: (message: MqttReceived) => void,
  ): Promise<ConnectionTestResult> {
    const listen = this.#transports.listen?.bind(this.#transports);
    if (listen === undefined) throw new Error("This transport can't listen");
    const tried = await this.#tryOut(destinationId, (input) =>
      listen(input, filter, forMs, onMessage),
    );
    if ("missing" in tried) return { outcome: "problem", code: tried.missing };
    if (tried.isCurrent() === undefined) return { outcome: "changed" };
    const { outcome, code } = tried.result;
    return outcome === "success" ? { outcome: "ok" } : { outcome: "problem", code };
  }

  /** Reaches a destination once with its current settings, on or off, one attempt at a time. */
  async #tryOut(
    destinationId: string,
    attempt: (
      input: Omit<OutboundTransportSendInput, "envelope">,
    ) => TransportAttemptResult | PromiseLike<TransportAttemptResult>,
  ): Promise<
    | { readonly missing: string }
    | {
        readonly destination: OutboundDestination;
        readonly result: ReturnType<typeof normalizeResult>;
        /** The destination, while its address and credentials are still the ones that were tried. */
        readonly isCurrent: () => OutboundDestination | undefined;
      }
  > {
    const generation = this.#generation;
    const destination = this.#readDestination(destinationId, now(this.#clock).toISOString());
    const version = destination?.currentVersion ?? null;
    if (destination === undefined || version === null || destination.retiredAt !== null)
      throw new ApplicationError({
        category: "conflict",
        code: "connections.removed",
        clientMessage: "This connection was removed, so it can't be tested.",
      });
    if (this.#testing.has(destinationId))
      throw new ApplicationError({
        category: "conflict",
        code: "connections.test_running",
        clientMessage: "A test is already running. Wait for its result.",
      });
    this.#testing.add(destinationId);
    try {
      let input: Omit<OutboundTransportSendInput, "envelope">;
      try {
        input = this.#transportInput(destination, version);
      } catch (error) {
        if (!(error instanceof MissingSecretError)) throw error;
        return { missing: MISSING_SECRET_CODES[error.missing] };
      }
      let result: TransportAttemptResult;
      try {
        result = await promiseLike(attempt(input));
      } catch {
        result = { outcome: "retryable_failure", errorCode: "transport_exception" };
      }
      return {
        destination,
        result: normalizeResult(result),
        isCurrent: () => {
          const current = this.#readDestination(destinationId, now(this.#clock).toISOString());
          return this.#isCurrent(generation) &&
            current?.retiredAt === null &&
            current.currentVersion?.id === version.id &&
            input.bindingGeneration ===
              readDestinationCredentialRevision(this.#database, destinationId)
            ? current
            : undefined;
        },
      };
    } finally {
      this.#testing.delete(destinationId);
    }
  }

  /** Lifecycle callback used by the application when a destination is enabled. */
  onDestinationEnabled(destinationId: string): void {
    const generation = this.#generation;
    void this.#openConnection(destinationId, generation).catch((error: unknown) =>
      this.#reportError(error, generation),
    );
  }

  /** Open the connection again with what it needs now; a webhook has none. */
  onDestinationCredentialsChanged(destinationId: string): void {
    this.#closeConnection(destinationId);
    this.onDestinationEnabled(destinationId);
  }

  /** Lifecycle callback used by the application when disabled or retired. */
  onDestinationDisabled(destinationId: string): void {
    this.#closeConnection(destinationId);
  }

  #closeConnection(destinationId: string): void {
    if (this.#stopRequested) return;
    let destination: OutboundDestination | undefined;
    try {
      destination = this.#readDestination(destinationId, now(this.#clock).toISOString());
    } catch (error) {
      this.#reportError(error, this.#generation);
    }
    this.#transports.closeDestination?.(destinationId, destination);
  }

  closeDestination(destinationId: string): void {
    this.onDestinationDisabled(destinationId);
  }

  /** What happened to a connection that stays open, if it still has the current settings. */
  onConnectionState(event: ConnectionStateEvent): void {
    const generation = this.#generation;
    if (!this.#isCurrent(generation)) return;
    // The other side may have restarted, so it gets every current state again.
    if (event.result.outcome === "success" || event.isOpen === true)
      this.#stateQueues.get(event.destinationId)?.queue.sendAll();
    this.#database.withTransaction(() => {
      const timestamp = now(this.#clock).toISOString();
      const destination = this.#readDestination(event.destinationId, timestamp);
      if (
        destination === undefined ||
        !destination.enabled ||
        destination.retiredAt !== null ||
        destination.transport === "webhook" ||
        destination.currentVersion === null ||
        destination.currentVersion.id !== event.destinationVersionId ||
        event.bindingGeneration !==
          readDestinationCredentialRevision(this.#database, event.destinationId)
      ) {
        return;
      }
      const profileRevision = readDestinationProfile(
        this.#database,
        event.destinationId,
      )?.profile_revision;
      if (profileRevision === undefined) return;
      const normalized = normalizeResult(event.result);
      const stored = this.#recordTransportStatus(
        event.destinationId,
        normalized,
        timestamp,
        generation,
        profileRevision,
        event.destinationVersionId,
        event.bindingGeneration,
      );
      if (stored) this.#recordResult(event.destinationId, "connect", normalized, timestamp);
    });
  }

  /** Resolves to whether the event was delivered. */
  async #processClaim(claim: DeliveryClaim, generation: number): Promise<boolean> {
    if (!this.#isCurrent(generation)) return false;
    const timestamp = now(this.#clock).toISOString();
    const config = readClaimConfiguration(this.#database, claim, descriptors(this.#secrets));
    if (
      config === undefined ||
      !config.destination.enabled ||
      config.destination.retiredAt !== null ||
      config.destination.disabledAt !== null
    ) {
      releaseClaim(this.#database, claim, timestamp);
      return false;
    }
    // Destination-scoped secrets are the current ones, so a claim pinned to an
    // older version may only send them to the origin they were entered for.
    if (!this.#pinnedOriginIsCurrent(config.destination, config.version)) {
      dismissClaim(this.#database, claim, "origin_changed", timestamp);
      return false;
    }
    let input: OutboundTransportSendInput;
    try {
      input = {
        ...this.#transportInput(config.destination, config.version),
        envelope: claim.envelope,
      };
    } catch (error) {
      if (error instanceof MissingSecretError) {
        // Disabling pauses every unfinished delivery, this claim included.
        this.#disableForMissingSecret(claim.destinationId, error.missing, timestamp);
        return false;
      }
      releaseClaim(this.#database, claim, timestamp);
      throw error;
    }

    let result: TransportAttemptResult;
    try {
      result = await promiseLike(this.#transports.send(input));
    } catch {
      result = { outcome: "retryable_failure", errorCode: "transport_exception" };
    }
    // Graceful shutdown deliberately leaves an unresolved lease for normal
    // expiry/reclaim. Transport teardown is not evidence of a delivery
    // failure and must not consume retry horizon or terminalize work.
    if (!this.#isCurrent(generation)) return false;
    const normalized = normalizeResult(result);
    this.#database.withTransaction(() => {
      // Sample time only after SQLite grants the write transaction. A wait on
      // BEGIN IMMEDIATE must not let an already-expired lease complete using a
      // stale pre-lock timestamp.
      const completionTimestamp = now(this.#clock).toISOString();
      const applied = applyDeliveryResult(this.#database, {
        deliveryId: claim.deliveryId,
        owner: claim.leaseOwner,
        revision: claim.revision,
        outcome: normalized.outcome,
        ...(normalized.outcome === "success" ? {} : { errorCode: normalized.code }),
        now: completionTimestamp,
      });
      if (!applied) return;
      this.#recordResult(
        claim.destinationId,
        "delivery",
        normalized,
        completionTimestamp,
        claim.envelope.event_type,
      );
      this.#recordTransportStatus(
        claim.destinationId,
        normalized,
        completionTimestamp,
        generation,
        config.profileRevision,
        config.version.id,
        input.bindingGeneration,
      );
    });
    if (
      this.#isCurrent(generation) &&
      config.destination.transport === "home_assistant" &&
      config.version.id !== config.destination.currentVersion?.id
    ) {
      await this.#openConnection(claim.destinationId, generation);
    }
    return normalized.outcome === "success";
  }

  /** Stop a destination that can't be sent as configured, and say so like any other status change. */
  #disableForMissingSecret(destinationId: string, missing: MissingSecret, timestamp: string): void {
    const reason =
      missing === "token" || missing === "password"
        ? MISSING_SECRET_CODES[missing]
        : "secret_missing";
    this.#database.withTransaction(() => {
      const before = this.#integrationStatus(destinationId, timestamp);
      this.#recordResult(
        destinationId,
        "connect",
        { outcome: "permanent", code: MISSING_SECRET_CODES[missing] },
        timestamp,
      );
      if (missing === "token") markTokenMissing(this.#database, destinationId, timestamp);
      else {
        recordFailure(
          this.#database,
          destinationId,
          MISSING_SECRET_CODES[missing],
          "authentication",
          timestamp,
        );
      }
      setEnabledState(this.#database, destinationId, false, timestamp, reason);
      if (before === undefined || before.state === "disabled") return;
      this.#onStatusChanged?.(this.#database, {
        destinationId,
        integrationType: before.transport,
        previousState: before.state,
        state: "disabled",
        reasonCode: reason,
        occurredAt: timestamp,
      });
    });
    this.#transports.closeDestination?.(destinationId);
  }

  /** Claims on the current version skip this; an origin that can't be read fails closed. */
  #pinnedOriginIsCurrent(
    destination: OutboundDestination,
    version: OutboundDestinationVersion,
  ): boolean {
    const current = destination.currentVersion;
    if (current?.id === version.id) return true;
    if (current === null) return false;
    const pinned = this.#versionOrigin(version);
    return pinned !== undefined && pinned === this.#versionOrigin(current);
  }

  #versionOrigin(version: OutboundDestinationVersion): string | undefined {
    const config = version.config;
    if (config.transport === "home_assistant") {
      return credentialOrigin(config.transport, config.baseUrl);
    }
    if (config.transport === "mqtt") return credentialOrigin(config.transport, config.brokerUrl);
    if (!config.endpointConfigured || !config.endpointAvailable || this.#secrets === undefined) {
      return undefined;
    }
    try {
      const endpoint = this.#secrets.revealPrivileged(
        "outbound",
        version.id,
        WEBHOOK_ENDPOINT_SLOT,
      );
      return credentialOrigin(config.transport, endpoint);
    } catch {
      return undefined;
    }
  }

  #transportInput(
    destination: OutboundDestination,
    version: OutboundDestinationVersion,
  ): Omit<OutboundTransportSendInput, "envelope"> {
    const config = version.config;
    if (config.transport !== "webhook") {
      // One connection carries everything, so it is always made with the current settings.
      const current = destination.currentVersion ?? version;
      return {
        ...this.#connectionInput(destination, current),
        version,
        showMysteryNames: current.config.showMysteryNames,
      };
    }
    const connection = this.#connectionInput(destination, version);
    if (!config.endpointConfigured || !config.endpointAvailable || this.#secrets === undefined)
      throw new MissingSecretError("endpoint");
    const endpoint = this.#secrets.revealPrivileged("outbound", version.id, WEBHOOK_ENDPOINT_SLOT);
    // Opting out applies at once: an older version's opt-in counts only while the current one agrees.
    const current = destination.currentVersion?.config;
    return {
      ...connection,
      endpoint,
      payloadFormat: config.payloadFormat,
      templates: config.templates,
      showMysteryNames: config.showMysteryNames && current?.showMysteryNames === true,
      allowPrivateNetwork:
        config.allowPrivateNetwork &&
        current?.transport === "webhook" &&
        current.allowPrivateNetwork,
    };
  }

  /** What every connection to a destination needs: its headers, and its token or password. */
  #connectionInput(
    destination: OutboundDestination,
    version: OutboundDestinationVersion,
  ): Omit<OutboundTransportSendInput, "envelope"> {
    const config = version.config;
    const headers: Record<string, string> = {};
    for (const header of config.staticHeaders) headers[header.name] = header.value;
    for (const header of config.secretHeaders) {
      if (!header.configured || header.available !== true || this.#secrets === undefined)
        throw new MissingSecretError("header");
      headers[header.name] = this.#secrets.revealPrivileged(
        "outbound",
        destination.id,
        header.slot,
      );
    }
    const connection = {
      destination,
      version,
      headers,
      bindingGeneration: readDestinationCredentialRevision(this.#database, destination.id),
    };
    if (config.transport === "webhook") return connection;
    if (config.transport === "mqtt") {
      if (config.username === null) return connection;
      if (!config.passwordAvailable || this.#secrets === undefined)
        throw new MissingSecretError("password");
      return {
        ...connection,
        password: this.#secrets.revealPrivileged("outbound", destination.id, MQTT_PASSWORD_SLOT),
      };
    }
    if (!config.authConfigured || !config.authAvailable || this.#secrets === undefined)
      throw new MissingSecretError("token");
    return {
      ...connection,
      token: this.#secrets.revealPrivileged("outbound", destination.id, HA_TOKEN_SLOT),
      endpoint: config.baseUrl,
    };
  }

  async #openConnections(generation: number): Promise<void> {
    if (!this.#isCurrent(generation)) return;
    const destinations = listDestinations(this.#database, {
      secrets: descriptors(this.#secrets),
      now: now(this.#clock),
    });
    await Promise.all(
      destinations
        .filter(
          (destination) =>
            destination.enabled &&
            destination.retiredAt === null &&
            destination.transport !== "webhook",
        )
        .map((destination) => this.#openConnection(destination.id, generation)),
    );
  }

  async #openConnection(destinationId: string, generation: number): Promise<void> {
    if (!this.#isCurrent(generation)) return;
    if (this.#transports.ensureHealthy === undefined) return;
    const timestamp = now(this.#clock).toISOString();
    const destination = this.#readDestination(destinationId, timestamp);
    if (
      destination === undefined ||
      !destination.enabled ||
      destination.retiredAt !== null ||
      destination.transport === "webhook" ||
      destination.currentVersion === null
    )
      return;
    const version = destination.currentVersion;
    const profileRevision = readDestinationProfile(this.#database, destinationId)?.profile_revision;
    if (profileRevision === undefined) return;
    let input: Omit<OutboundTransportSendInput, "envelope">;
    try {
      input = this.#connectionInput(destination, version);
    } catch (error) {
      if (!(error instanceof MissingSecretError)) throw error;
      this.#disableForMissingSecret(destinationId, error.missing, timestamp);
      return;
    }
    let result: TransportAttemptResult | undefined;
    try {
      result = await promiseLike(this.#transports.ensureHealthy(input));
    } catch {
      result = {
        outcome: "retryable_failure",
        errorCode:
          destination.transport === "home_assistant" ? "ha_probe_failed" : "transport_exception",
      };
    }
    if (!this.#isCurrent(generation)) return;
    if (result === undefined) {
      this.#forgetConnectivity(destinationId, version.id);
      return;
    }
    const normalized = normalizeResult(result);
    const completedAt = now(this.#clock).toISOString();
    this.#database.withTransaction(() => {
      const stored = this.#recordTransportStatus(
        destinationId,
        normalized,
        completedAt,
        generation,
        profileRevision,
        version.id,
        input.bindingGeneration,
      );
      if (stored) this.#recordResult(destinationId, "connect", normalized, completedAt);
    });
  }

  /** Nothing is read or sent any more, so how the last connection went says nothing now. */
  #forgetConnectivity(destinationId: string, versionId: string): void {
    this.#database.withTransaction(() => {
      const timestamp = now(this.#clock).toISOString();
      const before = this.#integrationStatus(destinationId, timestamp);
      if (!clearConnectivityState(this.#database, destinationId, timestamp, versionId)) return;
      const after = this.#integrationStatus(destinationId, timestamp);
      if (before === undefined || after === undefined || before.state === after.state) return;
      this.#onStatusChanged?.(this.#database, {
        destinationId,
        integrationType: after.transport,
        previousState: before.state,
        state: after.state,
        occurredAt: timestamp,
      });
    });
  }

  /** Add a result to the connection's history. */
  #recordResult(
    destinationId: string,
    kind: keyof typeof RESULT_CODES,
    result: Pick<ReturnType<typeof normalizeResult>, "outcome" | "code">,
    at: string,
    eventType?: EventType,
  ): void {
    const ok = result.outcome === "success";
    recordConnectionResult(this.#database, {
      connectionId: destinationId,
      kind,
      outcome: ok ? "ok" : "problem",
      code: ok ? RESULT_CODES[kind] : result.code,
      ...(eventType === undefined ? {} : { eventType }),
      at,
    });
  }

  /** Whether the result still described the destination and was stored. */
  #recordTransportStatus(
    destinationId: string,
    result: ReturnType<typeof normalizeResult>,
    timestamp: string,
    generation: number,
    expectedRevision?: number,
    expectedVersionId?: string,
    expectedCredentialRevision?: string,
  ): boolean {
    if (!this.#isCurrent(generation)) return false;
    if (
      expectedCredentialRevision !== undefined &&
      expectedCredentialRevision !==
        readDestinationCredentialRevision(this.#database, destinationId)
    ) {
      return false;
    }
    const before = this.#integrationStatus(destinationId, timestamp);
    const applied =
      result.outcome === "success"
        ? recordSuccess(
            this.#database,
            destinationId,
            timestamp,
            expectedRevision,
            expectedVersionId,
          )
        : recordFailure(
            this.#database,
            destinationId,
            result.code,
            result.failureClass,
            timestamp,
            expectedRevision,
            expectedVersionId,
          );
    if (!applied) return false;
    const after = this.#integrationStatus(destinationId, timestamp);
    if (before === undefined || after === undefined || before.state === after.state) return true;
    this.#onStatusChanged?.(this.#database, {
      destinationId,
      integrationType: after.transport,
      previousState: before.state,
      state: after.state,
      ...(after.state === "degraded" ? { reasonCode: result.code } : {}),
      occurredAt: timestamp,
    });
    return true;
  }

  /** Only this destination, so a fault in another one's configuration can't affect it. */
  #readDestination(destinationId: string, timestamp: string): OutboundDestination | undefined {
    return readDestination(this.#database, destinationId, {
      secrets: descriptors(this.#secrets),
      now: new Date(timestamp),
    });
  }

  #integrationStatus(
    destinationId: string,
    timestamp: string,
  ):
    | {
        readonly state: OutboundIntegrationState;
        readonly transport: OutboundDestination["transport"];
      }
    | undefined {
    const destination = this.#readDestination(destinationId, timestamp);
    if (destination === undefined) return undefined;
    const state =
      destination.state === "disabled"
        ? "disabled"
        : destination.state === "healthy" || destination.state === "unknown"
          ? "healthy"
          : "degraded";
    return { state, transport: destination.transport };
  }

  #setInterval(callback: () => void, delayMs: number): unknown {
    return this.#clock?.setInterval?.(callback, delayMs) ?? setInterval(callback, delayMs);
  }

  #isCurrent(generation: number): boolean {
    return !this.#stopRequested && this.#generation === generation;
  }

  #reportError(error: unknown, generation: number): void {
    if (!this.#isCurrent(generation)) return;
    try {
      this.#onError?.(error);
    } catch {
      // Reporting a background failure cannot create an unhandled rejection.
    }
  }

  #clearInterval(handle: unknown): void {
    if (this.#clock?.clearInterval !== undefined) this.#clock.clearInterval(handle);
    else clearInterval(handle as NodeJS.Timeout);
  }
}

export function createOutboundWorker(options: OutboundWorkerOptions): OutboundWorker {
  return new OutboundWorker(options);
}
