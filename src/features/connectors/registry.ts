import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { BeverageService } from "../beverages/service.ts";
import type { HealthService } from "../health/service.ts";
import type { OutboundService } from "../outbound/service.ts";
import type { OutboundTransport } from "../outbound/types.ts";
import type { SignalService } from "../signals/service.ts";
import type { TapService } from "../taps/service.ts";
import { TELEMETRY_AUTHORITY_ROLES } from "../telemetry/types.ts";
import type { SourceConnectorId, TelemetryService } from "../telemetry/service.ts";
import { listConnectionLog, readConnectorId } from "./repository.ts";
import { brewfatherStatus, destinationStatus, telemetryStatus } from "./status.ts";
import {
  hasMapping,
  type ConnectionSummary,
  type ConnectionTestResult,
  type Connector,
  type ConnectorId,
} from "./types.ts";

export interface ConnectorDependencies {
  readonly database: DatabaseExecutor;
  readonly telemetryService: Pick<
    TelemetryService,
    "listSources" | "listAuthorities" | "listLatestReadings"
  >;
  readonly signalService: Pick<SignalService, "status">;
  readonly tapService: Pick<TapService, "listTaps">;
  readonly healthService: Pick<HealthService, "readingFreshnessMs">;
  readonly beverageService: Pick<BeverageService, "getBrewfatherStatus" | "testBrewfather">;
  readonly outboundService: Pick<OutboundService, "list">;
  /** Sends a destination's test. The Simulation has no destinations, so it has none. */
  readonly testDestination?: (destinationId: string) => Promise<ConnectionTestResult>;
  /** Reads a JSON address once. The Simulation never uses the network, so it has none. */
  readonly testPolling?: (connectionId: string) => Promise<ConnectionTestResult>;
  readonly now?: () => Date;
}

/** A device that sends readings: in Tapboard's own format, or as its own JSON with a mapping. */
function telemetryConnector(
  dependencies: ConnectorDependencies,
  id: SourceConnectorId,
  label: string,
  test?: Connector["test"],
): Connector {
  const { database, telemetryService, signalService, tapService, healthService } = dependencies;
  return {
    id,
    label,
    list() {
      const now = (dependencies.now ?? (() => new Date()))();
      const tapsById = new Map(tapService.listTaps().map((tap) => [tap.id, tap]));
      const authorities = telemetryService.listAuthorities();
      const sources = telemetryService
        .listSources()
        .filter((source) => (readConnectorId(database, source.id) ?? "tapboard-telemetry") === id);
      return sources.map((source): ConnectionSummary => {
        const taps = authorities.flatMap((authority) => {
          const roles = TELEMETRY_AUTHORITY_ROLES.filter(
            (role) => authority[role]?.sourceId === source.id,
          );
          const tap = tapsById.get(authority.tapId);
          return roles.length === 0 || tap === undefined
            ? []
            : [{ tapId: tap.id, tapNumber: tap.tapNumber, roles, retired: tap.isRetired }];
        });
        const readings = telemetryService.listLatestReadings(source.id);
        const lastReceivedAt = new Map<number, string>();
        // Newest first, so the first reading of each Tap is its newest.
        for (const reading of readings)
          if (!lastReceivedAt.has(reading.tapNumber))
            lastReceivedAt.set(reading.tapNumber, reading.receivedAt);
        const removed = source.disabledAt !== null;
        return {
          id: source.id,
          connectorId: id,
          name: source.name,
          removed,
          status: telemetryStatus({
            removed,
            now,
            taps: taps
              .filter((tap) => !tap.retired)
              .map(({ tapId, tapNumber }) => ({
                tapNumber,
                freshnessMs: healthService.readingFreshnessMs(tapId),
              })),
            lastReceivedAt,
            history: listConnectionLog(database, source.id),
            ...(hasMapping(id) ? { signal: signalService.status(source.id) } : {}),
          }),
          taps: taps
            .map(({ tapNumber, roles, retired }) => ({ tapNumber, roles, retired }))
            .sort((left, right) => left.tapNumber - right.tapNumber),
          events: [],
          readings,
          discord: false,
        };
      });
    },
    ...(test === undefined ? {} : { test }),
  };
}

function brewfatherConnector(dependencies: ConnectorDependencies): Connector {
  const { database, beverageService } = dependencies;
  return {
    id: "brewfather",
    label: "Brewfather",
    list() {
      const status = beverageService.getBrewfatherStatus();
      if (status.account === undefined) return [];
      const id = status.account.id;
      return [
        {
          id,
          connectorId: "brewfather",
          name: "Brewfather",
          removed: false,
          status: brewfatherStatus(status, listConnectionLog(database, id)),
          taps: [],
          events: [],
          readings: [],
          discord: false,
        },
      ];
    },
    test: () => beverageService.testBrewfather(),
  };
}

function destinationConnector(
  dependencies: ConnectorDependencies,
  id: ConnectorId,
  label: string,
  transport: OutboundTransport,
): Connector {
  const { testDestination } = dependencies;
  return {
    id,
    label,
    list: () =>
      dependencies.outboundService
        .list()
        .filter((destination) => destination.transport === transport)
        .map((destination) => {
          const config = destination.currentVersion?.config;
          return {
            id: destination.id,
            connectorId: id,
            name: destination.label,
            removed: destination.retiredAt !== null,
            status: destinationStatus(destination),
            taps: [],
            events: destination.subscriptions,
            readings: [],
            discord: config?.transport === "webhook" && config.payloadFormat === "discord",
          };
        }),
    ...(testDestination === undefined ? {} : { test: testDestination }),
  };
}

/**
 * Every kind of connection Tapboard knows, compiled in. This is the one place a new kind is
 * added; Tapboard never loads third-party code at runtime.
 */
export function createConnectorRegistry(dependencies: ConnectorDependencies): readonly Connector[] {
  return [
    telemetryConnector(dependencies, "tapboard-telemetry", "Scale or sensor"),
    telemetryConnector(dependencies, "json-webhook", "JSON webhook"),
    telemetryConnector(dependencies, "json-polling", "JSON address", dependencies.testPolling),
    brewfatherConnector(dependencies),
    destinationConnector(dependencies, "home-assistant", "Home Assistant", "home_assistant"),
    destinationConnector(dependencies, "webhook", "Webhook", "webhook"),
  ];
}
