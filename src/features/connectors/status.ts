import type { BrewfatherStatus } from "../beverages/service.ts";
import type { OutboundDestination } from "../outbound/types.ts";
import type { SignalStatus } from "../signals/service.ts";
import type { ConnectionLogEntry, ConnectionStatus } from "./types.ts";

/** A refused reading matters until a newer one is accepted, or for this long. */
const REFUSAL_MATTERS_MS = 60 * 60_000;

export interface TelemetryStatusInput {
  readonly removed: boolean;
  readonly now: Date;
  /** The Taps that use this source, and how old their readings may get. */
  readonly taps: readonly { readonly tapNumber: number; readonly freshnessMs: number }[];
  /** The Equipment it is mapped to. */
  readonly equipment: readonly {
    readonly id: string;
    readonly name: string;
    readonly freshnessMs: number;
  }[];
  /** When it was last heard for each Tap number, whether or not the Tap uses it, or Equipment ID. */
  readonly lastReceivedAt: ReadonlyMap<number | string, string>;
  readonly history: readonly ConnectionLogEntry[];
  /** With a mapping only: what its messages themselves say. */
  readonly signal?: SignalStatus;
}

export function telemetryStatus(input: TelemetryStatusInput): ConnectionStatus {
  if (input.removed) return { word: "off" };
  if (input.signal?.problem !== undefined)
    return { word: "attention", problem: input.signal.problem };
  if (input.signal?.unmapped) return { word: "waiting", unmapped: true };
  const now = input.now.getTime();
  const refused = input.history.find((entry) => {
    const target = entry.tapNumber ?? entry.equipmentId;
    return (
      entry.kind === "reading" &&
      entry.outcome === "problem" &&
      target !== null &&
      now - Date.parse(entry.lastAt) < REFUSAL_MATTERS_MS &&
      entry.lastAt > (input.lastReceivedAt.get(target) ?? "")
    );
  });
  if (refused !== undefined)
    return {
      word: "attention",
      problem: {
        code: refused.code,
        since: refused.firstAt,
        ...(refused.tapNumber === null
          ? { equipment: refused.equipment! }
          : { tapNumber: refused.tapNumber }),
      },
    };
  const targets = [
    ...input.taps
      .toSorted((left, right) => left.tapNumber - right.tapNumber)
      .map(({ tapNumber, freshnessMs }) => ({ key: tapNumber, freshnessMs, name: { tapNumber } })),
    ...input.equipment.map(({ id, name, freshnessMs }) => ({
      key: id,
      freshnessMs,
      name: { equipment: name },
    })),
  ].map((target) => ({ ...target, since: input.lastReceivedAt.get(target.key) }));
  const silent = targets.find(
    ({ since, freshnessMs }) => since !== undefined && now - Date.parse(since) >= freshnessMs,
  );
  if (silent !== undefined)
    return {
      word: "attention",
      problem: { code: "telemetry.silent", since: silent.since!, ...silent.name },
    };
  const lastWorkedAt = [...input.lastReceivedAt.values()].sort().at(-1) ?? null;
  const received = targets.some(({ since }) => since !== undefined);
  return { word: received ? "working" : "waiting", lastWorkedAt };
}

/** Why Tapboard itself stops a destination; any other reason was the operator's choice. */
const SOMETHING_MISSING = new Set([
  "token_missing",
  "secret_missing",
  "endpoint_missing",
  "header_secret_missing",
]);

/** What a destination can't send without: first a secret that can't be read, then one not saved. */
function missingSecret({ currentVersion }: OutboundDestination): string | undefined {
  const config = currentVersion?.config;
  if (config === undefined) return undefined;
  const { secretHeaders } = config;
  const homeAssistant = config.transport === "home_assistant";
  const configured = homeAssistant ? config.authConfigured : config.endpointConfigured;
  const available = homeAssistant ? config.authAvailable : config.endpointAvailable;
  if (
    (configured && !available) ||
    secretHeaders.some((header) => header.configured && header.available === false)
  )
    return "secrets.key_unusable";
  if (!configured) return homeAssistant ? "token_missing" : "endpoint_missing";
  return secretHeaders.some((header) => !header.configured) ? "secret_missing" : undefined;
}

/** One status for what a destination is sent: events, live state or both. */
export function destinationStatus(
  destination: OutboundDestination,
  history: readonly ConnectionLogEntry[],
  /** The last live state that arrived; the history holds only the first after a problem. */
  liveStateSentAt: string | null = null,
): ConnectionStatus {
  const events = eventStatus(destination);
  const { currentVersion } = destination;
  if (events.word === "off" || events.word === "attention" || !currentVersion?.config.liveState)
    return events;
  const last = history.find(
    ({ kind, lastAt }) => kind === "state" && lastAt >= currentVersion.createdAt,
  );
  if (last === undefined) return events;
  if (last.outcome === "problem")
    return { word: "attention", problem: { code: last.code, since: last.firstAt } };
  const lastWorkedAt = [events.lastWorkedAt ?? "", last.lastAt, liveStateSentAt ?? ""]
    .sort()
    .at(-1)!;
  return { word: "working", lastWorkedAt };
}

function eventStatus(destination: OutboundDestination): ConnectionStatus {
  if (destination.retiredAt !== null) return { word: "off" };
  if (!destination.enabled && !SOMETHING_MISSING.has(destination.disabledReason ?? ""))
    return { word: "off" };
  // Why it was stopped can be out of date, or name the wrong secret; what is saved now can't.
  const missing = missingSecret(destination);
  if (missing !== undefined)
    return { word: "attention", problem: { code: missing, since: destination.disabledAt } };
  if (!destination.enabled) return { word: "off", stopped: true };
  if (destination.state === "healthy")
    return { word: "working", lastWorkedAt: destination.lastSuccessAt };
  // Turned on again after something was missing, and nothing sent since.
  if (destination.state === "unknown" || SOMETHING_MISSING.has(destination.failure?.code ?? ""))
    return { word: "waiting" };
  return {
    word: "attention",
    problem: {
      code: destination.failure?.code ?? "delivery_failed",
      since: destination.failure?.startedAt ?? null,
    },
  };
}

/** One status for a connection that is sent events and also gives readings. */
export function bothWaysStatus(
  destination: ConnectionStatus,
  readings: ConnectionStatus | undefined,
): ConnectionStatus {
  if (readings === undefined || destination.word === "off" || destination.word === "attention")
    return destination;
  return readings.word === "attention" || readings.word === "working" ? readings : destination;
}

/**
 * Brewfather's live state is kept in memory, so right after a restart the last recorded result
 * stands in for it, unless another account or key was saved since.
 */
export function brewfatherStatus(
  status: BrewfatherStatus,
  history: readonly ConnectionLogEntry[],
): ConnectionStatus {
  const { account, credentialStorage } = status;
  if (account === undefined || !account.enabled) return { word: "off" };
  if (!status.apiKeyConfigured)
    return { word: "attention", problem: { code: "brewfather.key_missing", since: null } };
  if (credentialStorage !== undefined && !credentialStorage.available)
    return { word: "attention", problem: { code: "secrets.key_unusable", since: null } };
  const last = history[0]?.code === "account_saved" ? undefined : history[0];
  const fallback = status.hasFailedLinks ? "brewfather.beers_failed" : "brewfather.unexpected";
  const attention: ConnectionStatus = {
    word: "attention",
    problem:
      last?.outcome === "problem"
        ? { code: last.code, since: last.firstAt }
        : { code: fallback, since: null },
  };
  if (status.connectionState === "unknown") {
    if (last === undefined) return { word: "waiting" };
    return last.outcome === "ok" ? { word: "working", lastWorkedAt: last.lastAt } : attention;
  }
  if (status.hasFailedLinks || status.connectionState !== "healthy") return attention;
  return { word: "working", lastWorkedAt: last?.lastAt ?? null };
}
