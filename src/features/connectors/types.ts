import type { EventType } from "../events/types.ts";
import type { TelemetryAuthorityRole } from "../telemetry/types.ts";

/** The connection kinds compiled into Tapboard, as stored in `connections.adapter_id`. */
export type ConnectorId =
  | "tapboard-telemetry"
  | "json-webhook"
  | "json-polling"
  | "brewfather"
  | "home-assistant"
  | "webhook";

/** Whether a mapping says what its values mean: a device's own JSON, or Home Assistant's sensors. */
export const hasMapping = (connectorId: ConnectorId): boolean =>
  connectorId === "json-webhook" ||
  connectorId === "json-polling" ||
  connectorId === "home-assistant";

/** What produced a history entry. */
export type ConnectionResultKind = "reading" | "sync" | "connect" | "delivery" | "test";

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
  readonly repeatCount: number;
  readonly firstAt: string;
  readonly lastAt: string;
}

export type ConnectionStatusWord = "working" | "waiting" | "attention" | "off";

export interface ConnectionReading {
  readonly tapNumber: number;
  readonly metric: string;
  readonly value: number;
  readonly receivedAt: string;
}

export interface ConnectionStatus {
  readonly word: ConnectionStatusWord;
  /** What needs attention: a history or delivery code, and since when if known. */
  readonly problem?: {
    readonly code: string;
    readonly since: string | null;
    readonly tapNumber?: number;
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
  /** The Taps whose readings come from it, by role. */
  readonly taps: readonly {
    readonly tapNumber: number;
    readonly roles: readonly TelemetryAuthorityRole[];
    /** A retired Tap keeps its sensors, but nobody expects readings for it. */
    readonly retired: boolean;
  }[];
  /** The events it is sent. */
  readonly events: readonly EventType[];
  /** The newest value of each reading it sends, newest first. */
  readonly readings: readonly ConnectionReading[];
  /** Webhook only: it sends Discord messages. */
  readonly discord: boolean;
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
