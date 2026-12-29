import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { EventEnvelope, EventType } from "../events/types.ts";
import type { EquipmentCheckId, HealthCheckId, HealthIncidentTarget } from "../health/types.ts";
import type { QuietHours } from "./quiet-hours.ts";
import type { DestinationFilter, EventSeverity } from "./filter.ts";
import type { LiveStateReader } from "./live-state.ts";
import type { StateMessage } from "./messages.ts";
import type { MessageTemplates } from "./template.ts";
import type { TransportAttemptResult } from "./transport-types.ts";
import type { MqttReceived } from "./transports/mqtt.ts";

/** The provider-neutral outbound transports. */
export type OutboundTransport = "home_assistant" | "webhook" | "mqtt";

export type OutboundFailureClass = "authentication" | "connectivity" | "unknown";
export type OutboundDestinationState =
  "healthy" | "degraded" | "disabled" | "unknown" | "failing" | "needs_attention";
export type OutboundIntegrationState = "healthy" | "degraded" | "disabled";

export interface OutboundHeader {
  readonly name: string;
  readonly value: string;
}

export interface OutboundSecretHeader {
  readonly name: string;
  /** Stable logical slot. The slot, not the secret value, is persisted in config. */
  readonly slot: string;
  readonly configured: boolean;
  readonly available?: boolean;
}

export interface OutboundUrlSummary {
  readonly scheme: "http" | "https" | "mqtt" | "mqtts";
  readonly host: string;
  readonly port: number | null;
}

export const WEBHOOK_METHODS = ["POST", "PUT", "PATCH"] as const;
export type WebhookMethod = (typeof WEBHOOK_METHODS)[number];

/** The body of a webhook message. `template` uses the operator's own JSON. */
export const PAYLOAD_FORMATS = ["standard", "names", "discord", "template"] as const;
export type PayloadFormat = (typeof PAYLOAD_FORMATS)[number];

/** When a destination gets the current state, rather than only what happened. */
export interface LiveStateSettings {
  /** Taps follow the destination's filter; Equipment is only sent when it is chosen here. */
  readonly equipmentIds: readonly string[];
  /** The smallest changes worth a message. */
  readonly minPercent: number;
  readonly minTemperatureC: number;
  /** For one Tap, not sooner after the last message than this. */
  readonly minGapSeconds: number;
  /** Repeated this often when nothing changes. */
  readonly repeatSeconds: number;
}

/** What a destination gets, for either transport. */
export interface SendingSettings {
  readonly filter: DestinationFilter;
  /** Off by default: names a Mystery Tap hides are sent to this destination all the same. */
  readonly showMysteryNames: boolean;
  /** `null` while live state is off. */
  readonly liveState: LiveStateSettings | null;
  /** `null` while there are none. Live state ignores them. */
  readonly quietHours: QuietHours | null;
}

export interface HomeAssistantConfig extends SendingSettings {
  readonly transport: "home_assistant";
  readonly baseUrl: string;
  readonly urlSummary: OutboundUrlSummary;
  readonly authConfigured: boolean;
  readonly authAvailable: boolean;
  readonly staticHeaders: readonly OutboundHeader[];
  readonly secretHeaders: readonly OutboundSecretHeader[];
}

export interface WebhookConfig extends SendingSettings {
  readonly transport: "webhook";
  readonly webhookMethod: WebhookMethod;
  readonly pathTemplate: boolean;
  readonly payloadFormat: PayloadFormat;
  readonly templates: MessageTemplates;
  /** Opt-in: also deliver to RFC 1918, 100.64.0.0/10, and fc00::/7 addresses. */
  readonly allowPrivateNetwork: boolean;
  readonly urlSummary: OutboundUrlSummary;
  readonly endpointConfigured: boolean;
  readonly endpointAvailable: boolean;
  readonly staticHeaders: readonly OutboundHeader[];
  readonly secretHeaders: readonly OutboundSecretHeader[];
}

/** A broker gets live state only, never events, and has no headers. */
export interface MqttConfig extends SendingSettings {
  readonly transport: "mqtt";
  readonly brokerUrl: string;
  readonly urlSummary: OutboundUrlSummary;
  /** Null for a broker that lets everyone in. */
  readonly username: string | null;
  readonly passwordConfigured: boolean;
  readonly passwordAvailable: boolean;
  /** Opt-in: also connect to RFC 1918, 100.64.0.0/10, and fc00::/7 addresses. */
  readonly allowPrivateNetwork: boolean;
  /** The first level of every topic it is sent to. */
  readonly topicWord: string;
  /** Whether Home Assistant is told about the Taps and Equipment as devices. */
  readonly discovery: boolean;
  readonly staticHeaders: readonly OutboundHeader[];
  readonly secretHeaders: readonly OutboundSecretHeader[];
}

export type OutboundConfig = HomeAssistantConfig | WebhookConfig | MqttConfig;

export interface OutboundDestination {
  readonly id: string;
  readonly label: string;
  readonly transport: OutboundTransport;
  readonly enabled: boolean;
  readonly required: boolean;
  readonly retiredAt: string | null;
  readonly disabledAt: string | null;
  readonly disabledReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly currentVersion: OutboundDestinationVersion | null;
  readonly state: OutboundDestinationState;
  readonly failure: OutboundFailureSummary | null;
  readonly lastSuccessAt: string | null;
  readonly subscriptions: readonly EventType[];
}

export interface OutboundDestinationVersion {
  readonly id: string;
  readonly destinationId: string;
  readonly versionNumber: number;
  readonly createdAt: string;
  readonly config: OutboundConfig;
}

export interface OutboundFailureSummary {
  readonly code: string;
  readonly failureClass: OutboundFailureClass;
  /** When the current run of failures began. */
  readonly startedAt: string;
  readonly occurredAt: string;
  readonly ageMs: number;
}

export interface OutboundDeliveryHistoryItem {
  readonly id: string;
  readonly eventId: string;
  readonly eventType: EventType;
  readonly destinationId: string;
  readonly destinationVersionId: string;
  readonly state: "pending" | "leased" | "retry" | "terminal" | "succeeded" | "dismissed";
  readonly attemptCount: number;
  readonly lastAttemptAt: string | null;
  readonly nextAttemptAt: string;
  readonly revision: number;
  readonly lastErrorCode: string | null;
  readonly envelopeBytes: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly terminalAt: string | null;
}

/** A secret header row. `value` is write-only; leaving it out keeps the stored value. */
export interface OutboundSecretHeaderInput {
  readonly name: string;
  readonly slot?: string;
  readonly value?: string;
}

/** A new destination with its token and secret header values, created in one step. */
export interface CreateOutboundDestinationInput {
  readonly id?: string;
  readonly label: string;
  readonly transport: OutboundTransport;
  readonly required?: boolean;
  readonly enabled?: boolean;
  readonly subscriptions?: readonly EventType[];
  readonly baseUrl?: string;
  readonly webhookUrl?: string;
  readonly webhookMethod?: WebhookMethod;
  readonly brokerUrl?: string;
  /** MQTT only: null or empty for a broker that lets everyone in. */
  readonly username?: string | null;
  /** MQTT only. */
  readonly password?: string;
  /** MQTT only. */
  readonly topicWord?: string;
  /** MQTT only. */
  readonly discovery?: boolean;
  readonly payloadFormat?: PayloadFormat;
  readonly allowPrivateNetwork?: boolean;
  readonly staticHeaders?: readonly OutboundHeader[];
  readonly secretHeaders?: readonly OutboundSecretHeaderInput[];
  /** Home Assistant only. */
  readonly token?: string;
}

/** What a destination sends. None of these change where it sends. */
export interface OutboundSettingsInput {
  /** Webhook only. */
  readonly webhookMethod?: WebhookMethod;
  readonly label?: string;
  readonly subscriptions?: readonly EventType[];
  /** Webhook only. */
  readonly payloadFormat?: PayloadFormat;
  /** Webhook only. */
  readonly templates?: MessageTemplates;
  /** Webhook and MQTT only. */
  readonly allowPrivateNetwork?: boolean;
  /** MQTT only. */
  readonly topicWord?: string;
  /** MQTT only. */
  readonly discovery?: boolean;
  readonly filter?: DestinationFilter;
  readonly showMysteryNames?: boolean;
  readonly liveState?: LiveStateSettings | null;
  /** Not for MQTT, which gets no events. */
  readonly quietHours?: QuietHours | null;
}

/** Where a destination sends. A new origin discards its stored credentials. */
export interface OutboundEndpointInput {
  /** The Home Assistant base URL, the webhook endpoint or the broker's address. */
  readonly url: string;
  /** Home Assistant only: the token for the new address, stored with it. */
  readonly token?: string;
  /** MQTT only: null or empty for a broker that lets everyone in. */
  readonly username?: string | null;
  /** MQTT only: absent to keep the stored one, if the broker is still the same. */
  readonly password?: string;
}

/** The complete static and secret header lists, replacing the current ones. */
export interface OutboundHeadersInput {
  readonly staticHeaders: readonly OutboundHeader[];
  readonly secretHeaders: readonly OutboundSecretHeaderInput[];
}

export interface OutboundAdmissionPort {
  /** `severities`: a warning's severity now and before, for destinations that filter on it. */
  admit(
    database: DatabaseExecutor,
    event: EventEnvelope,
    severities?: readonly EventSeverity[],
  ): OutboundAdmissionResult;
  assignmentOpened(
    database: DatabaseExecutor,
    context: AssignmentOpenedEventContext,
  ): OutboundAdmissionResult;
  assignmentClosed(
    database: DatabaseExecutor,
    context: AssignmentClosedEventContext,
    mappedReason?: "kicked" | "manual" | "deleted" | "other",
  ): OutboundAdmissionResult;
  pourCompleted(
    database: DatabaseExecutor,
    pour: CompletedPourEventContext,
  ): OutboundAdmissionResult;
  healthTransitioned(
    database: DatabaseExecutor,
    context: HealthTransitionEventContext,
  ): OutboundAdmissionResult;
  integrationStatusChanged(
    database: DatabaseExecutor,
    context: IntegrationStatusEventContext,
  ): OutboundAdmissionResult;
}

export interface AssignmentOpenedEventContext {
  readonly assignmentId: string;
  readonly tapId: string;
  readonly fillId: string;
  readonly occurredAt: string;
  readonly reason: "assigned" | "moved";
}

export interface AssignmentClosedEventContext {
  readonly assignmentId: string;
  readonly tapId: string;
  readonly fillId: string;
  readonly occurredAt: string;
  readonly reason: "unassigned" | "moved" | "fill_ended";
}

export interface CompletedPourEventContext {
  readonly id?: string;
  readonly effectKey?: string;
  readonly fillId: string;
  readonly tapId: string;
  readonly assignmentId?: string | null;
  readonly epochId?: string | null;
  readonly canonicalVolumeMl: number;
  readonly completedAt: string;
}

export interface HealthEvaluationLike {
  readonly state: string;
  readonly severity: string;
  readonly evidence?: unknown;
  readonly reason?: string;
}

export type HealthTransitionEventContext = HealthIncidentTarget & {
  readonly checkId: HealthCheckId | EquipmentCheckId;
  readonly previousState?: string | null;
  readonly previousSeverity?: string | null;
  readonly current: HealthEvaluationLike;
  readonly occurredAt: string;
};

export interface IntegrationStatusEventContext {
  readonly destinationId?: string | null;
  readonly integrationType: string;
  readonly previousState?: OutboundIntegrationState | null;
  readonly state: OutboundIntegrationState;
  readonly reasonCode?: string | null;
  readonly occurredAt: string;
  readonly coalescingKey?: string;
}

export type OutboundAdmissionResult =
  | { readonly status: "no_targets" }
  | {
      readonly status: "queued";
      readonly eventId: string;
      readonly pruned: number;
      readonly coalesced: boolean;
    }
  | {
      readonly status: "not_queued_capacity";
      readonly pruned: number;
      readonly coalesced: boolean;
    };

export interface OutboundSecretStore {
  list?(): readonly {
    readonly integrationType: string;
    readonly recordId: string;
    readonly fieldName: string;
    readonly configured: boolean;
    readonly available: boolean;
  }[];
  upsert(
    integrationType: string,
    recordId: string,
    fieldName: string,
    plaintext: string,
    options?: { readonly now?: () => Date },
  ): unknown;
  remove(
    integrationType: string,
    recordId: string,
    fieldName: string,
    options?: { readonly now?: () => Date },
  ): boolean;
  revealPrivileged(integrationType: string, recordId: string, fieldName: string): string;
}

export interface OutboundLifecycleCallbacks {
  readonly onDisabled?: (destinationId: string) => void;
  readonly onEnabled?: (destinationId: string) => void;
  /** Close/re-authenticate a destination after a credential replacement. */
  readonly onCredentialsChanged?: (destinationId: string) => void;
  readonly onRetired?: (destinationId: string) => void;
}

export interface OutboundServiceOptions {
  /** The household's time zone, for quiet hours. */
  readonly timeZone?: () => string;
  readonly now?: () => Date;
  readonly idFactory?: () => string;
  readonly secrets?: OutboundSecretStore;
  readonly lifecycle?: OutboundLifecycleCallbacks;
  /** For a connection that also gives readings; all run in the transaction of the change. */
  readonly readings?: {
    readonly renamed: (destinationId: string, label: string) => void;
    /** Throws while a Tap uses its readings. */
    readonly removed: (destinationId: string) => void;
    /** The topics it reads from a broker. */
    readonly topics: (destinationId: string) => readonly string[];
  };
}

export interface OutboundTransportSendInput {
  readonly destination: OutboundDestination;
  readonly version: OutboundDestinationVersion;
  readonly envelope: EventEnvelope;
  /** Every configured header, secret values included. */
  readonly headers: Readonly<Record<string, string>>;
  readonly token?: string;
  readonly password?: string;
  /** Logical credential revision for persistent connection evidence. Contains no secret values. */
  readonly bindingGeneration?: string;
  readonly endpoint?: string;
  readonly payloadFormat?: PayloadFormat;
  readonly templates?: MessageTemplates;
  /** Both the claimed and the current version allow the names a Mystery Tap hides. */
  readonly showMysteryNames?: boolean;
  /** Webhook only: both the claimed and the current version allow private-network targets. */
  readonly allowPrivateNetwork?: boolean;
}

export interface OutboundTransportRouter {
  send(
    input: OutboundTransportSendInput,
  ): TransportAttemptResult | PromiseLike<TransportAttemptResult>;
  /**
   * Opens a connection that stays open; never used for webhooks. Undefined: nothing is read or
   * sent over it, so there is none.
   */
  ensureHealthy?(
    input: Omit<OutboundTransportSendInput, "envelope">,
  ): TransportAttemptResult | PromiseLike<TransportAttemptResult | undefined>;
  /** The Test button: a fresh sign-in, or one `connection.test` message to a webhook. */
  test?(
    input: Omit<OutboundTransportSendInput, "envelope">,
  ): TransportAttemptResult | PromiseLike<TransportAttemptResult>;
  /** What a broker's topics say for a while, over a connection of its own. MQTT only. */
  listen?(
    input: Omit<OutboundTransportSendInput, "envelope">,
    filter: string,
    forMs: number,
    onMessage: (message: MqttReceived) => void,
  ): PromiseLike<TransportAttemptResult>;
  /** A Tap's or Equipment's current state, for destinations with live state on. */
  sendState?(
    input: Omit<OutboundTransportSendInput, "envelope">,
    state: StateMessage,
  ): TransportAttemptResult | PromiseLike<TransportAttemptResult>;
  /** `destination` is what it is now; undefined when it can't be read. */
  closeDestination?(destinationId: string, destination?: OutboundDestination): void;
  stop?(): void;
}

export interface OutboundWorkerClock {
  now(): Date;
  setInterval?(callback: () => void, delayMs: number): unknown;
  clearInterval?(handle: unknown): void;
}

export interface OutboundWorkerOptions {
  readonly database: DatabaseExecutor;
  readonly transports: OutboundTransportRouter;
  readonly secrets?: OutboundSecretStore;
  readonly owner?: string;
  readonly leaseTtlMs?: number;
  readonly concurrency?: number;
  readonly pollIntervalMs?: number;
  readonly clock?: OutboundWorkerClock;
  readonly onError?: (error: unknown) => void;
  /** The household's time zone, for quiet hours. */
  readonly timeZone?: () => string;
  /** What live state reads. Without it only events are sent. */
  readonly liveState?: LiveStateReader;
  /** Called inside the short SQLite status transaction; it must not perform network I/O. */
  readonly onStatusChanged?: (
    database: DatabaseExecutor,
    context: IntegrationStatusEventContext,
  ) => void;
}
