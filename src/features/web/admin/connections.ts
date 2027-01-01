import { clockTime, minuteOfDay } from "../../../shared/time-zone.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import type {
  BrewfatherView,
  ConnectionHistoryEntry,
  ConnectionKind,
  ConnectionKindsView,
  ConnectionTap,
  ConnectionView,
  ConnectionsView,
  DestinationView,
  MachineAccess,
  NewConnectionView,
  PollingView,
} from "../../../shared/web/admin-connections.ts";
import { hasMapping, worksBothWays, type ConnectionSummary } from "../../connectors/types.ts";
import { ownSecret } from "../../outbound/own-secret.ts";
import type { OutboundService } from "../../outbound/service.ts";
import type { OutboundDestination } from "../../outbound/types.ts";
import { BREWFATHER_BATCH_STATUSES } from "../../beverages/types.ts";
import { POLL_INTERVALS } from "../../signals/polling.ts";
import { MAINTENANCE_PATH } from "../../maintenance/routes.ts";
import { STATE_PATH } from "../../read-api/routes.ts";
import { WEBHOOK_PATH } from "../../signals/routes.ts";
import { registerAdminGet } from "./http.ts";
import { requestUrl } from "./context.ts";
import { filterForm, relativeTimeLabel, timestampLabel } from "./presentation.ts";
import { connectionRemoveBlockers, equipmentMappingBlockers } from "./blockers.ts";
import {
  connectionBadge,
  EVENT_FIELDS,
  eventLabel,
  historySentence,
  isTelemetrySource,
  problemSentence,
  statusSentence,
} from "./connection-sentences.ts";
import { targetName } from "../../signals/mapping.ts";
import { mappingDetail } from "./connection-mapping.ts";
import { outputRows } from "./connection-outputs.ts";
import { newReadKeyFields, readKeyFields } from "./connection-read-key.ts";
import {
  CONNECTIONS_PATH,
  connectionNotFound,
  connectionPath,
  READING_LABELS,
  readingValue,
  jobLabel,
  SIGNAL_NOUNS,
} from "./connection-presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { originOf } from "./tag-address.ts";
import { tapPagePath } from "./tap-detail.ts";
import { sensorJobs } from "./tap-sensors.ts";
import { unitSystemOf } from "./units.ts";
import { registerView, revisionOfValues } from "./views.ts";
import type {
  BrewfatherPathDependencies,
  RegisterConnectionPagesDependencies,
  RequireOutboundServiceDependencies,
} from "../contracts.ts";

/** What Add connection offers, in its order. Discord is a webhook with a set message format. */
const CONNECTION_KINDS = [
  {
    key: "scale",
    label: "Scale or sensor",
    text: "Any device that can send readings over your network. Tapboard gives it its own key.",
  },
  {
    key: "json-webhook",
    label: "JSON webhook",
    text: "Any device that posts its own JSON. You choose what each field means.",
  },
  {
    key: "json-polling",
    label: "JSON address",
    text: "Tapboard reads JSON from a device on your network.",
  },
  {
    key: "brewfather",
    label: "Brewfather",
    text: "Brings in your beers and their recipes.",
  },
  {
    key: "home-assistant",
    label: "Home Assistant",
    text: "Gives Taps and Equipment readings from its sensors, and gets pours, kicked kegs and warnings.",
  },
  {
    key: "mqtt",
    label: "MQTT broker",
    text: "Reads sensors from a broker you run, sends live state to it, or both.",
  },
  {
    key: "webhook",
    label: "Webhook",
    text: "Gets the same events at a web address, such as n8n or Node-RED.",
  },
  {
    key: "discord",
    label: "Discord",
    text: "Posts the same events as messages in a Discord channel.",
  },
  {
    key: "read-key",
    label: "Read key",
    text: "Lets your own program or device ask for the current state.",
  },
  {
    key: "maintenance-key",
    label: "Maintenance key",
    text: "Lets a button or Home Assistant log that a line or a keg was cleaned.",
  },
] as const satisfies readonly {
  readonly key: ConnectionKind;
  readonly label: string;
  readonly text: string;
}[];

/** The kinds that are added as a destination, whatever else they can do. */
export const DESTINATION_KINDS = ["home-assistant", "mqtt", "webhook", "discord"] as const;

export const pathFromParams = (params: Readonly<Record<string, string>>): string =>
  connectionPath(params.id ?? "");

/** Brewfather's page, or its add form until an account is saved. */
export function brewfatherPath({ beverageService }: BrewfatherPathDependencies): string {
  const { account } = beverageService.getBrewfatherStatus();
  return account === undefined ? `${CONNECTIONS_PATH}/new/brewfather` : connectionPath(account.id);
}

function kindOf(connection: ConnectionSummary): ConnectionKind {
  switch (connection.connectorId) {
    case "tapboard-telemetry":
      return "scale";
    case "webhook":
      return connection.discord ? "discord" : "webhook";
    default:
      return connection.connectorId;
  }
}

const kindLabel = (connection: ConnectionSummary): string =>
  CONNECTION_KINDS.find(({ key }) => key === kindOf(connection))!.label;

/** What a connection gives Tapboard or gets from it, in a few words for the list. */
function exchangeLabel(connection: ConnectionSummary): string {
  if (connection.connectorId === "brewfather") return "Gives beers";
  const gives = givesLabel(connection);
  if (isTelemetrySource(connection)) return gives;
  if (connection.connectorId === "maintenance-key") return "Logs maintenance";
  if (connection.connectorId === "read-key")
    return `Reads the current state${onlyTapsLabel(connection)}`;
  // Home Assistant and a broker can do both, and one is enough.
  const gets = getsLabel(connection);
  const getsNothing = connection.events.length === 0 && connection.liveState === null;
  return gives === "" ? gets : getsNothing ? gives : `${gives} · ${gets}`;
}

function givesLabel({ taps: all, equipment }: ConnectionSummary): string {
  const taps = all.filter((tap) => !tap.retired);
  const given = [
    ...(taps.length > 2
      ? [`readings for ${taps.length} Taps`]
      : taps.map((tap) => `Tap ${tap.tapNumber} ${tap.roles.map(jobLabel).join(" and ")}`)),
    ...(equipment.length > 2
      ? [`readings for ${equipment.length} pieces of Equipment`]
      : equipment.map(
          ({ name, metrics }) =>
            `${name} ${metrics.map((metric) => SIGNAL_NOUNS[metric]!).join(" and ")}`,
        )),
  ];
  return given.length === 0 ? "" : `Gives ${given.join(", ")}`;
}

function onlyTapsLabel({ onlyTaps }: ConnectionSummary): string {
  if (onlyTaps === null) return "";
  return onlyTaps === 0 ? ", for no Tap" : `, for ${onlyTaps} ${onlyTaps === 1 ? "Tap" : "Taps"}`;
}

function getsLabel(connection: ConnectionSummary): string {
  const { events, liveState } = connection;
  const what = [
    ...(events.length === 0
      ? []
      : [
          events.length === EVENT_FIELDS.length
            ? "every event"
            : events.length > 2
              ? `${events.length} kinds of event`
              : events.map(eventLabel).join(", "),
        ]),
    ...(liveState === null ? [] : ["live state"]),
  ];
  if (what.length === 0) return "Gets nothing";
  return `Gets ${what.join(" and ")}${onlyTapsLabel(connection)}`;
}

const LIST_FILTERS = [
  { value: "all", label: "All" },
  { value: "working", label: "Working" },
  { value: "waiting", label: "Waiting for first data" },
  { value: "attention", label: "Needs attention" },
  { value: "off", label: "Off" },
  { value: "removed", label: "Removed" },
] as const;

function listed(connection: ConnectionSummary, show: string): boolean {
  if (show === "removed") return connection.removed;
  return !connection.removed && (show === "all" || connection.status.word === show);
}

export function registerConnectionPages(dependencies: RegisterConnectionPagesDependencies): void {
  const { connectionService } = dependencies;
  for (const page of [CONNECTIONS_PATH, `${CONNECTIONS_PATH}/new`])
    registerAdminGet(dependencies, page, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  registerAdminGet(
    dependencies,
    `${CONNECTIONS_PATH}/new/:kind`,
    (_request, response, _context, { kind = "" }) => {
      if (kindToAdd(kind).key === "brewfather" && isBrewfatherConfigured(dependencies))
        redirect(response, brewfatherPath(dependencies));
      else sendAdminShell(dependencies, response);
    },
  );
  registerAdminGet(
    dependencies,
    `${CONNECTIONS_PATH}/:id`,
    (_request, response, _context, { id = "" }) => {
      connectionService.get(id);
      sendAdminShell(dependencies, response);
    },
  );

  registerView(dependencies, "/api/admin/connections/views/list", (_params, request) =>
    listView(dependencies, requestUrl(request).searchParams),
  );
  registerView(dependencies, "/api/admin/connections/views/new", (): ConnectionKindsView => ({
    kinds: CONNECTION_KINDS.filter(
      ({ key }) =>
        (key !== "brewfather" || !isBrewfatherConfigured(dependencies)) &&
        (!DESTINATION_KINDS.some((kind) => kind === key) ||
          dependencies.outboundService !== undefined),
    ).map(({ key, label, text }) => ({ label, text, href: `${CONNECTIONS_PATH}/new/${key}` })),
  }));
  registerView(dependencies, "/api/admin/connections/views/new/:kind", ({ kind = "" }) =>
    kindToAdd(kind).key === "brewfather" && isBrewfatherConfigured(dependencies)
      ? { moved: brewfatherPath(dependencies) }
      : newConnectionView(dependencies, kind),
  );
  registerView(dependencies, "/api/admin/connections/:id/view", ({ id = "" }) =>
    connectionView(dependencies, connectionService.get(id)),
  );

  // Addresses from before Connections: bookmarks and links in other tools still arrive somewhere.
  const moved = (
    path: string,
    target: string | ((params: Readonly<Record<string, string>>, url: URL) => string),
  ): void =>
    registerAdminGet(dependencies, path, (request, response, _context, params) =>
      redirect(response, typeof target === "string" ? target : target(params, requestUrl(request))),
    );
  moved("/admin/integrations", CONNECTIONS_PATH);
  moved("/admin/integrations/telemetry", CONNECTIONS_PATH);
  moved("/admin/integrations/outbound", CONNECTIONS_PATH);
  moved("/admin/integrations/brewfather", () => brewfatherPath(dependencies));
  moved("/admin/integrations/telemetry/new", `${CONNECTIONS_PATH}/new/scale`);
  moved("/admin/integrations/outbound/new", (_params, url) =>
    url.searchParams.get("transport") === "webhook"
      ? `${CONNECTIONS_PATH}/new/webhook`
      : `${CONNECTIONS_PATH}/new/home-assistant`,
  );
  moved("/admin/integrations/telemetry-sources/:id", pathFromParams);
  moved("/admin/integrations/outbound/:id", pathFromParams);
}

const isBrewfatherConfigured = ({ beverageService }: BrewfatherPathDependencies): boolean =>
  beverageService.getBrewfatherStatus().configured;

function kindToAdd(key: string): (typeof CONNECTION_KINDS)[number] {
  const kind = CONNECTION_KINDS.find((candidate) => candidate.key === key);
  if (kind === undefined) throw connectionNotFound();
  return kind;
}

function listView(
  { connectionService, displayService }: RegisterConnectionPagesDependencies,
  params: URLSearchParams,
): ConnectionsView {
  const query = (params.get("q") ?? "").trim().slice(0, 80);
  const show = LIST_FILTERS.find((option) => option.value === params.get("status"))?.value ?? "all";
  const { timeZone, ...settings } = displayService.getSettings();
  const unitSystem = unitSystemOf(settings);
  const now = new Date();
  const all = connectionService.list();
  return {
    documentTitle: "Connections",
    filter: filterForm({
      action: CONNECTIONS_PATH,
      label: "Find a connection",
      search: { value: query, placeholder: "Name or kind" },
      selects: [
        {
          name: "status",
          label: "Show",
          value: show,
          defaultValue: "all",
          options: LIST_FILTERS,
        },
      ],
    }),
    hasAny: all.some(({ removed }) => !removed),
    connections: all
      .filter(
        (connection) =>
          listed(connection, show) &&
          `${connection.name}\n${kindLabel(connection)}`
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase()),
      )
      .map((connection) => {
        const [reading] = connection.readings;
        return {
          id: connection.id,
          name: connection.name,
          href: connectionPath(connection.id),
          badge: connectionBadge(connection),
          detail:
            connection.status.word === "working" && reading !== undefined
              ? `${readingValue(reading, unitSystem)}, ${relativeTimeLabel(reading.receivedAt, now.toISOString(), timeZone)}`
              : statusSentence(connection, now, timeZone).replace(/\.$/u, ""),
          about: [kindLabel(connection), exchangeLabel(connection)]
            .filter((part) => part !== "")
            .join(" · "),
        };
      }),
  };
}

const eventTicks = (subscriptions?: readonly string[]) =>
  EVENT_FIELDS.map(({ name, label, eventType }) => ({
    name,
    label,
    checked: subscriptions?.includes(eventType) ?? true,
  }));

function newConnectionView(
  dependencies: RegisterConnectionPagesDependencies,
  key: string,
): NewConnectionView {
  const kind = kindToAdd(key);
  const title = kind.key === "scale" ? "Add scale or sensor" : `Add ${kind.label}`;
  return {
    documentTitle: `${title} · Connections`,
    kind: kind.key,
    title,
    text: kind.text,
    canStoreSecrets: canStoreSecrets(dependencies),
    events: eventTicks(),
    maxHeaders: MAX_HEADER_ROWS,
    pollIntervals: POLL_INTERVAL_OPTIONS,
    readKey: kind.key === "read-key" ? newReadKeyFields(dependencies) : null,
  };
}

const canStoreSecrets = ({ beverageService }: BrewfatherPathDependencies): boolean =>
  beverageService.getBrewfatherStatus().credentialStorage?.available !== false;

/**
 * What a destination's saves are based on. Its own `updatedAt` also moves with every delivery, which
 * would refuse a save for nothing.
 */
export const destinationRevision = ({
  currentVersion,
  enabled,
  required,
  subscriptions,
  label,
}: OutboundDestination): string =>
  revisionOfValues({ version: currentVersion?.id ?? "", enabled, required, subscriptions, label });

function connectionView(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
): ConnectionView {
  const { connectionService, displayService } = dependencies;
  const { timeZone, ...settings } = displayService.getSettings();
  const unitSystem = unitSystemOf(settings);
  const now = new Date();
  const kind = kindOf(connection);
  const time = (value: string) => ({ datetime: value, label: timestampLabel(value, timeZone) });
  const { id, connectorId, removed: isRemoved } = connection;
  const destination =
    worksBothWays(connectorId) || connectorId === "webhook"
      ? outboundDestinationOrNotFound(requireOutboundService(dependencies), id)
      : null;
  const account = dependencies.beverageService.getBrewfatherStatus().account;
  return {
    documentTitle: `${connection.name} · Connections`,
    id,
    name: connection.name,
    kind,
    kindLabel: kindLabel(connection),
    badge: connectionBadge(connection),
    statusNote: statusSentence(connection, now, timeZone),
    isRemoved,
    canTest: !isRemoved && connectionService.canTest(connection),
    power: isRemoved
      ? null
      : destination
        ? { isOn: destination.enabled, revision: destinationRevision(destination) }
        : kind === "brewfather" && account
          ? { isOn: account.enabled, revision: account.updatedAt }
          : null,
    access: isRemoved ? null : accessView(dependencies, connection, time),
    polling: kind === "json-polling" && !isRemoved ? pollingView(dependencies, id) : null,
    brewfather: kind === "brewfather" ? brewfatherView(dependencies, time) : null,
    destination: destination && destinationView(dependencies, destination, connection, time, now),
    readKey: kind === "read-key" && !isRemoved ? readKeyFields(dependencies, id) : null,
    readings:
      kind === "scale"
        ? connection.readings.map((reading) => ({
            label: READING_LABELS[reading.metric] ?? reading.metric,
            value: readingValue(reading, unitSystem),
            goesTo: targetName(reading),
            received: {
              datetime: reading.receivedAt,
              label: relativeTimeLabel(reading.receivedAt, now.toISOString(), timeZone),
            },
          }))
        : [],
    latest: hasMapping(connectorId) ? mappingDetail(dependencies, connection, now) : null,
    taps:
      !isRemoved && (isTelemetrySource(connection) || worksBothWays(connectorId))
        ? tapChoices(dependencies, connection)
        : null,
    history: historyView(dependencies, connection, time),
    remove:
      isRemoved || kind === "brewfather"
        ? null
        : { blockers: removeBlockers(dependencies, connection), impact: removeImpact(connection) },
  };
}

function historyView(
  { connectionService }: RegisterConnectionPagesDependencies,
  { id, connectorId }: ConnectionSummary,
  time: TimeLabelOf,
): readonly ConnectionHistoryEntry[] {
  return connectionService.history(id).map((entry) => ({
    ...time(entry.lastAt),
    badge:
      entry.outcome === "ok"
        ? { label: "Worked", tone: "healthy" }
        : { label: "Problem", tone: "degraded" },
    sentence: historySentence(entry, connectorId),
    // Refusals over the rate limit and messages are only sampled, so their count would be wrong.
    repeats:
      entry.repeatCount > 1 &&
      entry.code !== "telemetry.rate_limited" &&
      !/^(?:signal|polling|read)\./u.test(entry.code)
        ? `${entry.repeatCount} times since ${time(entry.firstAt).label}`
        : null,
  }));
}

function removeImpact(connection: ConnectionSummary): string {
  switch (connection.connectorId) {
    case "json-polling":
      return "Tapboard stops reading it, and it can't be turned on again. Its history stays.";
    case "mqtt":
      return "Tapboard stops reading its topics and deletes what it stored on the broker. If the broker can't be reached now, or the connection is off, those messages stay there. It can't be turned on again. Its history stays.";
    case "home-assistant":
      return "Tapboard stops reading its sensors and sends it nothing more. Waiting events are dropped, and it can't be turned on again. Its history stays.";
    case "webhook":
      return "It gets nothing more, waiting events are dropped, and it can't be turned on again. Its history stays.";
    default:
      return "Its key stops working for good, and it can't be turned on again. Its history stays.";
  }
}

type TimeLabelOf = (value: string) => { readonly datetime: string; readonly label: string };

const rolesLabel = (roles: ConnectionSummary["taps"][number]["roles"]): string =>
  roles.map(jobLabel).join(" and ");

/** Every active Tap with its devices, the ones that use this connection first. */
function tapChoices(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
): readonly ConnectionTap[] {
  const uses = new Map(connection.taps.map(({ tapNumber, roles }) => [tapNumber, roles]));
  return dependencies.tapService
    .listTaps()
    .filter((tap) => !tap.isRetired || uses.has(tap.tapNumber))
    .sort(
      (left, right) =>
        Number(uses.has(right.tapNumber)) - Number(uses.has(left.tapNumber)) ||
        left.tapNumber - right.tapNumber,
    )
    .map((tap) => ({
      id: tap.id,
      label: `Tap ${tap.tapNumber}`,
      href: tapPagePath(tap.id, "sensors"),
      roles: rolesLabel(uses.get(tap.tapNumber) ?? []),
      updatedAt: tap.updatedAt,
      jobs: sensorJobs(dependencies, tap.id),
    }));
}

function removeBlockers(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
) {
  const tapIds = new Map(dependencies.tapService.listTaps().map((tap) => [tap.tapNumber, tap.id]));
  return [
    ...connectionRemoveBlockers(
      connection.taps.map(({ tapNumber, roles }) => ({
        tapNumber,
        roles: rolesLabel(roles),
        firstChoice: Math.min(...roles.map(({ choice }) => choice)),
        sensorsHref: tapPagePath(tapIds.get(tapNumber)!, "sensors"),
      })),
    ),
    ...equipmentMappingBlockers(connection.equipment, connection.id),
  ];
}

/** Where a device or a program reaches Tapboard. Its key is only ever shown when it is made. */
function accessView(
  dependencies: RegisterConnectionPagesDependencies,
  { id, connectorId }: ConnectionSummary,
  time: TimeLabelOf,
): MachineAccess | null {
  const origin = originOf(dependencies.canonicalOrigin);
  if (connectorId === "read-key" || connectorId === "maintenance-key") {
    const isRead = connectorId === "read-key";
    const key = (isRead ? dependencies.readKeyService : dependencies.maintenanceKeyService).get(id);
    return {
      method: isRead ? "GET" : "POST",
      endpointUrl: `${origin}${isRead ? STATE_PATH : MAINTENANCE_PATH}`,
      isKeyInAddress: null,
      keyId: key.keyPublicId,
      keyIssued: time(key.keyCreatedAt),
      added: time(key.createdAt),
    };
  }
  if (connectorId !== "tapboard-telemetry" && connectorId !== "json-webhook") return null;
  const source = dependencies.telemetryService
    .listSources()
    .find((candidate) => candidate.id === id)!;
  const isKeyInAddress =
    connectorId === "json-webhook" ? dependencies.signalService.getInput(id).keyInAddress : null;
  return {
    method: "POST",
    endpointUrl:
      isKeyInAddress === null
        ? telemetryUrl(dependencies.canonicalOrigin, "{tapNumber}")
        : webhookUrl(dependencies.canonicalOrigin, id, isKeyInAddress ? "…" : undefined),
    isKeyInAddress,
    keyId: source.currentMachineKey.publicId,
    keyIssued: time(source.currentMachineKey.createdAt),
    added: time(source.createdAt),
  };
}

function pollingView(
  { pollingService }: RegisterConnectionPagesDependencies,
  id: string,
): PollingView {
  const { revision, url, intervalSeconds, allowPrivateNetwork, headerName, headerValueSaved } =
    pollingService.getSettings(id);
  return {
    revision,
    url,
    intervalSeconds,
    allowPrivateNetwork,
    headerName: headerName ?? "",
    isHeaderSaved: headerValueSaved,
    intervals: POLL_INTERVAL_OPTIONS,
  };
}

function brewfatherView(
  dependencies: RegisterConnectionPagesDependencies,
  time: TimeLabelOf,
): BrewfatherView {
  const status = dependencies.beverageService.getBrewfatherStatus();
  const { oldestRefreshAt, refreshed, waiting, failed } = status.links;
  return {
    revision: status.account?.updatedAt ?? "",
    canStoreSecrets: canStoreSecrets(dependencies),
    isKeySaved: status.apiKeyConfigured,
    statuses: BREWFATHER_DISCOVERY_FIELDS.map(({ name, status: value }) => ({
      name,
      label: value,
      checked: status.account?.discoveryStatuses.includes(value) === true,
    })),
    lastDataUpdate: status.lastDataUpdateAt === null ? null : time(status.lastDataUpdateAt),
    linkedBeverages: status.totalLinkedBeverages,
    links: { refreshed, waiting, failed },
    oldestRefresh: oldestRefreshAt === null ? null : time(oldestRefreshAt),
    candidates: status.totalCandidates,
  };
}

function destinationView(
  dependencies: RegisterConnectionPagesDependencies,
  destination: OutboundDestination,
  connection: ConnectionSummary,
  time: TimeLabelOf,
  now: Date,
): DestinationView {
  const service = requireOutboundService(dependencies);
  const { id } = destination;
  const held = service.heldMessages(id);
  const { timeZone } = dependencies.displayService.getSettings();
  const config = destination.currentVersion?.config;
  return {
    revision: destinationRevision(destination),
    isRequired: destination.required,
    events: destination.transport === "mqtt" ? [] : eventTicks(destination.subscriptions),
    allowPrivateNetwork:
      config === undefined || config.transport === "home_assistant"
        ? null
        : config.allowPrivateNetwork,
    webhookMethod: config?.transport === "webhook" ? config.webhookMethod : null,
    outputs: outputRows(dependencies, destination, connection, now),
    credential: credentialView(config),
    broker:
      config?.transport === "mqtt"
        ? {
            url: config.brokerUrl,
            username: config.username ?? "",
            isPasswordSaved: config.passwordConfigured,
          }
        : null,
    maxHeaders: MAX_HEADER_ROWS,
    staticHeaders: config?.staticHeaders ?? [],
    secretHeaders: (config?.secretHeaders ?? []).map((header) => ({
      name: header.name,
      slot: header.slot,
      label:
        header.available === true
          ? "Saved"
          : header.configured
            ? "Saved, but can't be read"
            : "No value yet",
    })),
    held:
      held === null
        ? null
        : { count: held.count, until: clockTime(minuteOfDay(held.until, timeZone)) },
    waiting: service.countWaiting(id) - (held?.count ?? 0),
    undelivered: service.listDeliveries(id, 100, "terminal").map((item) => ({
      id: item.id,
      event: eventLabel(item.eventType),
      created: time(item.createdAt),
      problem: problemSentence(item.lastErrorCode ?? "delivery_failed"),
    })),
  };
}

type Config = NonNullable<OutboundDestination["currentVersion"]>["config"];

/** Whether the address, token or password is there. Never what it is. */
function credentialView(config: Config | undefined): DestinationView["credential"] {
  const { configured, available, missingCode } =
    config === undefined
      ? { configured: false, available: false, missingCode: "endpoint_missing" as const }
      : ownSecret(config);
  const missing = {
    token_missing: "No token",
    password_missing: "No password",
    endpoint_missing: "No address",
  };
  return {
    isSaved: configured,
    label: available ? "Saved" : configured ? "Saved, but can't be read" : missing[missingCode],
  };
}

const POLL_INTERVAL_OPTIONS = POLL_INTERVALS.map((seconds) => ({
  value: seconds,
  label:
    seconds < 60 ? `${seconds} seconds` : seconds === 60 ? "1 minute" : `${seconds / 60} minutes`,
}));

export const telemetryUrl = (canonicalOrigin: string | undefined, tap: string): string =>
  `${originOf(canonicalOrigin)}/api/v1/telemetry/taps/${tap}`;

/** A JSON webhook's address. With the key in it, only the page that shows the key has it whole. */
export function webhookUrl(canonicalOrigin: string | undefined, id: string, key?: string): string {
  return `${originOf(canonicalOrigin)}${WEBHOOK_PATH}/${encodeURIComponent(id)}${key === undefined ? "" : `/${key}`}`;
}

export const MAX_HEADER_ROWS = 8;

export const BREWFATHER_DISCOVERY_FIELDS = BREWFATHER_BATCH_STATUSES.map((status) => ({
  name: `status_${status.toLowerCase()}`,
  status,
}));

export function requireOutboundService(
  dependencies: RequireOutboundServiceDependencies,
): OutboundService {
  const service = dependencies.outboundService;
  if (service === undefined) {
    throw new ApplicationError({
      category: "unavailable",
      code: "outbound.unavailable",
      clientMessage: "Outbound delivery is not available.",
    });
  }
  return service;
}

export function outboundDestinationOrNotFound(
  service: OutboundService,
  destinationId: string,
): OutboundDestination {
  const destination = service.get(destinationId);
  if (destination === undefined) {
    throw new ApplicationError({
      category: "not_found",
      code: "outbound.destination_not_found",
      clientMessage: "Outbound destination not found.",
    });
  }
  return destination;
}
