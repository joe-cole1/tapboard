import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { BeverageService } from "../beverages/service.ts";
import type { EquipmentService } from "../equipment/service.ts";
import type { HealthService } from "../health/service.ts";
import type { OutboundService } from "../outbound/service.ts";
import type { OutboundTransport } from "../outbound/types.ts";
import type { ClientKeyService } from "../read-api/service.ts";
import type { SignalService } from "../signals/service.ts";
import type { TapService } from "../taps/service.ts";
import { TELEMETRY_AUTHORITY_ROLES } from "../telemetry/types.ts";
import type { SourceConnectorId, TelemetryService } from "../telemetry/service.ts";
import { listConnectionLog, readConnectorId } from "./repository.ts";
import { brewfatherStatus, bothWaysStatus, destinationStatus, telemetryStatus } from "./status.ts";
import {
  hasMapping,
  worksBothWays,
  type ConnectionSummary,
  type ConnectionTestResult,
  type Connector,
  type ConnectorId,
} from "./types.ts";

export interface ConnectorDependencies {
  readonly database: DatabaseExecutor;
  readonly telemetryService: Pick<
    TelemetryService,
    "listSources" | "listTapInputs" | "getTapInputs" | "listLatestReadings"
  >;
  readonly signalService: Pick<SignalService, "status">;
  readonly equipmentService: Pick<EquipmentService, "listForConnection" | "readingAges">;
  readonly tapService: Pick<TapService, "listTaps">;
  readonly healthService: Pick<HealthService, "readingFreshnessMs">;
  readonly beverageService: Pick<BeverageService, "getBrewfatherStatus" | "testBrewfather">;
  readonly outboundService: Pick<OutboundService, "list">;
  readonly readKeyService: Pick<ClientKeyService, "list">;
  readonly maintenanceKeyService: Pick<ClientKeyService, "list">;
  /** Sends a destination's test. The Simulation has no destinations, so it has none. */
  readonly testDestination?: (destinationId: string) => Promise<ConnectionTestResult>;
  /** When a destination last took a state, since Tapboard started. */
  readonly liveStateSentAt?: (destinationId: string) => Date | undefined;
  /** Reads a JSON address once. The Simulation never uses the network, so it has none. */
  readonly testPolling?: (connectionId: string) => Promise<ConnectionTestResult>;
  readonly now?: () => Date;
}

/** What stands for a connection that only gives. */
const SENT_NOTHING = { events: [], discord: false, liveState: null, onlyTaps: null } as const;

/** What every source of readings of one kind gives, and how that goes. */
function listSources(
  dependencies: ConnectorDependencies,
  id: SourceConnectorId,
): readonly Omit<ConnectionSummary, keyof typeof SENT_NOTHING>[] {
  const { database, telemetryService, signalService, equipmentService, tapService, healthService } =
    dependencies;
  const now = (dependencies.now ?? (() => new Date()))();
  const tapsById = new Map(tapService.listTaps().map((tap) => [tap.id, tap]));
  const choices = [...telemetryService.listTapInputs().keys()].map((tapId) => ({
    tapId,
    inputs: telemetryService.getTapInputs(tapId),
  }));
  const sources = telemetryService
    .listSources()
    .filter((source) => (readConnectorId(database, source.id) ?? "tapboard-telemetry") === id);
  return sources.map((source) => {
    const lastReceivedAt = new Map<number | string, string>();
    const taps = choices.flatMap(({ tapId, inputs }) => {
      const roles = TELEMETRY_AUTHORITY_ROLES.flatMap((role) =>
        inputs[role].flatMap(({ sourceId, inUse }, index) =>
          sourceId === source.id ? [{ role, choice: index + 1, inUse }] : [],
        ),
      );
      const tap = tapsById.get(tapId);
      if (roles.length === 0 || tap === undefined) return [];
      // A waiting choice stores nothing, but it was heard.
      const heardAt = roles
        .flatMap(({ role, choice }) => inputs[role][choice - 1]!.heardAt ?? [])
        .sort()
        .at(-1);
      if (heardAt !== undefined) lastReceivedAt.set(tap.tapNumber, heardAt);
      return [{ tapId: tap.id, tapNumber: tap.tapNumber, roles, retired: tap.isRetired }];
    });
    const tapReadings = telemetryService.listLatestReadings(source.id);
    for (const { tapNumber, receivedAt } of tapReadings)
      if (receivedAt > (lastReceivedAt.get(tapNumber) ?? ""))
        lastReceivedAt.set(tapNumber, receivedAt);
    const mapped = equipmentService.listForConnection(source.id);
    const equipment = [...new Map(mapped.map((row) => [row.equipmentId, row.equipmentName]))].map(
      ([equipmentId, name]) => {
        const rows = mapped.filter((row) => row.equipmentId === equipmentId);
        const heardAt = rows
          .flatMap((row) => row.receivedAt ?? [])
          .sort()
          .at(-1);
        if (heardAt !== undefined) lastReceivedAt.set(equipmentId, heardAt);
        return { id: equipmentId, name, metrics: rows.map((row) => row.metric) };
      },
    );
    const readings = [
      ...tapReadings,
      ...mapped.flatMap(({ equipmentName, metric, value, receivedAt }) =>
        value === null || receivedAt === null
          ? []
          : [{ equipment: equipmentName, metric, value, receivedAt }],
      ),
    ].sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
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
        equipment: equipment.map(({ id: equipmentId, name }) => ({
          id: equipmentId,
          name,
          freshnessMs: equipmentService.readingAges().oldAfterMs,
        })),
        lastReceivedAt,
        history: listConnectionLog(database, source.id),
        ...(hasMapping(id) ? { signal: signalService.status(source.id) } : {}),
      }),
      taps: taps
        .map(({ tapNumber, roles, retired }) => ({ tapNumber, roles, retired }))
        .sort((left, right) => left.tapNumber - right.tapNumber),
      equipment,
      readings,
    };
  });
}

/** A device that sends readings: in Tapboard's own format, or as its own JSON with a mapping. */
function telemetryConnector(
  dependencies: ConnectorDependencies,
  id: SourceConnectorId,
  label: string,
  test?: Connector["test"],
): Connector {
  return {
    id,
    label,
    list: () =>
      listSources(dependencies, id).map((source) => ({
        ...source,
        ...SENT_NOTHING,
      })),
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
          equipment: [],
          readings: [],
          ...SENT_NOTHING,
        },
      ];
    },
    test: () => beverageService.testBrewfather(),
  };
}

/** How many of the chosen Taps are still there; null when all of them are chosen. */
const countTaps = (
  { tapService }: Pick<ConnectorDependencies, "tapService">,
  tapIds: readonly string[] | null,
): number | null =>
  tapIds &&
  tapService.listTaps().filter(({ id, isRetired }) => !isRetired && tapIds.includes(id)).length;

/** A key with which the operator's own program asks for the current state, or logs maintenance. */
function clientKeyConnector(
  dependencies: ConnectorDependencies,
  connectorId: "read-key" | "maintenance-key",
  label: string,
  keys: Pick<ClientKeyService, "list">,
): Connector {
  return {
    id: connectorId,
    label,
    list: () =>
      keys.list().map(({ id, name, scope, lastUsedAt, removedAt }) => ({
        id,
        connectorId,
        name,
        removed: removedAt !== null,
        status:
          removedAt !== null
            ? { word: "off" }
            : lastUsedAt === null
              ? { word: "waiting" }
              : { word: "working", lastWorkedAt: lastUsedAt },
        taps: [],
        equipment: [],
        readings: [],
        ...SENT_NOTHING,
        onlyTaps: connectorId === "read-key" ? countTaps(dependencies, scope.tapIds) : null,
      })),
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
    list: () => {
      // Some give readings too, over the same connection.
      const sources = worksBothWays(id) ? listSources(dependencies, id as SourceConnectorId) : [];
      return dependencies.outboundService
        .list()
        .filter((destination) => destination.transport === transport)
        .map((destination) => {
          const config = destination.currentVersion?.config;
          const source = sources.find((candidate) => candidate.id === destination.id);
          const sentAt = dependencies.liveStateSentAt?.(destination.id)?.toISOString() ?? null;
          const { taps = [], equipment = [], readings = [] } = source ?? {};
          return {
            id: destination.id,
            connectorId: id,
            name: destination.label,
            removed: destination.retiredAt !== null,
            status: bothWaysStatus(
              destinationStatus(
                destination,
                listConnectionLog(dependencies.database, destination.id),
                sentAt,
              ),
              taps.length + equipment.length === 0 ? undefined : source?.status,
              destination.subscriptions.length > 0 || Boolean(config?.liveState),
            ),
            taps,
            equipment,
            events: destination.subscriptions,
            readings,
            discord: config?.transport === "webhook" && config.payloadFormat === "discord",
            liveState: config === undefined || config.liveState === null ? null : { sentAt },
            onlyTaps: config === undefined ? null : countTaps(dependencies, config.filter.tapIds),
          };
        });
    },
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
    destinationConnector(dependencies, "mqtt", "MQTT broker", "mqtt"),
    clientKeyConnector(dependencies, "read-key", "Read key", dependencies.readKeyService),
    clientKeyConnector(
      dependencies,
      "maintenance-key",
      "Maintenance key",
      dependencies.maintenanceKeyService,
    ),
  ];
}
