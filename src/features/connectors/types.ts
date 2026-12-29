import type { EventType } from "../events/types.ts";
import type { BoundMappingTarget } from "../signals/mapping.ts";
import type { TelemetryAuthorityRole } from "../telemetry/types.ts";

/** The connection kinds compiled into Tapboard, as stored in `connections.adapter_id`. */
export type ConnectorId =
  | "tapboard-telemetry"
  | "json-webhook"
  | "json-polling"
  | "brewfather"
  | "home-assistant"
  | "webhook"
  | "mqtt"
  | "read-key"
  | "maintenance-key";

/** Whether a mapping says what its values mean: a device's own JSON, Home Assistant's sensors or a broker's
 * topics. */
export const hasMapping = (connectorId: ConnectorId): boolean =>
  connectorId === "json-webhook" || connectorId === "json-polling" || worksBothWays(connectorId);

/** Whether it is sent something, and a mapping can also make it give readings. */
export const worksBothWays = (connectorId: ConnectorId): boolean =>
  connectorId === "home-assistant" || connectorId === "mqtt";

/** What produced a history entry. */
export type ConnectionResultKind =
  "reading" | "sync" | "connect" | "delivery" | "state" | "read" | "maintenance" | "test";

/**
 * One line of a connection's history. It holds codes only, so a payload, an address or a
 * credential has no field to end up in; Admin turns the code into a sentence.
 */
export interface ConnectionLogEntry {
  readonly kind: ConnectionResultKind;
  readonly outcome: "ok" | "problem";
  readonly code: string;
  readonly eventType: string | null;
  readonly tapNumber: number | null;
  readonly equipmentId: string | null;
  /** The Equipment's name now; null for a Tap, and once the Equipment was removed. */
  readonly equipment: string | null;
  readonly repeatCount: number;
  readonly firstAt: string;
  readonly lastAt: string;
}

export type ConnectionStatusWord = "working" | "waiting" | "attention" | "off";

export type ConnectionReading = BoundMappingTarget & {
  readonly metric: string;
  readonly value: number;
  readonly receivedAt: string;
};

export interface ConnectionStatus {
  readonly word: ConnectionStatusWord;
  /** What needs attention: a history or delivery code, and since when if known. */
  readonly problem?: {
    readonly code: string;
    readonly since: string | null;
    readonly tapNumber?: number;
    readonly equipment?: string;
  };
  /** Off because Tapboard stopped it, though nothing is missing any more. */
  readonly stopped?: true;
  /** With a mapping only: messages arrive, but nothing says what they mean yet. */
  readonly unmapped?: true;
  /** When it last worked. */
  readonly lastWorkedAt?: string | null;
}

export interface ConnectionSummary {
  readonly id: string;
  readonly connectorId: ConnectorId;
  readonly name: string;
  /** Removed connections keep their history and never work again. */
  readonly removed: boolean;
  readonly status: ConnectionStatus;
  /** The Taps that have it as a choice, for which roles, and whether they use it now. */
  readonly taps: readonly {
    readonly tapNumber: number;
    readonly roles: readonly {
      readonly role: TelemetryAuthorityRole;
      /** 1 for the first choice. */
      readonly choice: number;
      readonly inUse: boolean;
    }[];
    /** A retired Tap keeps its sensors, but nobody expects readings for it. */
    readonly retired: boolean;
  }[];
  /** The Equipment it is mapped to, and for which readings. */
  readonly equipment: readonly {
    readonly id: string;
    readonly name: string;
    readonly metrics: readonly string[];
  }[];
  /** The events it is sent. */
  readonly events: readonly EventType[];
  /** The newest value of each reading it sends, newest first. */
  readonly readings: readonly ConnectionReading[];
  /** Webhook only: it sends Discord messages. */
  readonly discord: boolean;
  /** With live state on: when it last arrived, since Tapboard started. */
  readonly liveState: { readonly sentAt: string | null } | null;
  /** How many Taps it is only told about, or may only ask about; null for all of them. */
  readonly onlyTaps: number | null;
}

/** `changed`: the settings were edited while the test ran, so its result says nothing about them. */
export type ConnectionTestResult =
  | { readonly outcome: "ok" }
  | { readonly outcome: "problem"; readonly code: string }
  | { readonly outcome: "changed" };

/** One compiled-in kind of connection. */
export interface Connector {
  readonly id: ConnectorId;
  readonly label: string;
  list(): readonly ConnectionSummary[];
  /** Absent when Tapboard can't reach out to this kind. */
  test?(connectionId: string): Promise<ConnectionTestResult>;
}
