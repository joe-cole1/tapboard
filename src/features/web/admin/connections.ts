import { clockTime, minuteOfDay } from "../../../shared/time-zone.ts";
import { redirect, sendHtml } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { ADMIN_THEME_COLORS, displayStylesheetHref } from "../../display/palette.ts";
import { hasMapping, worksBothWays, type ConnectionSummary } from "../../connectors/types.ts";
import type { EventType } from "../../events/types.ts";
import { ownSecret } from "../../outbound/own-secret.ts";
import type { OutboundService } from "../../outbound/service.ts";
import {
  validateHeaderSecretValue,
  validateHomeAssistantToken,
  validateWebhookMethod,
} from "../../outbound/outbound-validation.ts";
import type { MaintenanceKeyDetailDependencies } from "../contracts.ts";
import type {
  CreateOutboundDestinationInput,
  OutboundDestination,
  OutboundHeader,
  OutboundHeadersInput,
  OutboundSecretHeaderInput,
  OutboundSettingsInput,
  OutboundTransport,
} from "../../outbound/types.ts";
import type { SyncResult } from "../../beverages/brewfather/sync.ts";
import { BREWFATHER_BATCH_STATUSES } from "../../beverages/types.ts";
import {
  validateSetBrewfatherAccountInput,
  validateSetBrewfatherDiscoveryStatusesInput,
  validateSetBrewfatherSyncEnabledInput,
} from "../../beverages/beverage-validation.ts";
import { validateCreateTelemetrySourceInput } from "../../telemetry/telemetry-validation.ts";
import { POLL_INTERVALS, type PollingInput } from "../../signals/polling.ts";
import { MAINTENANCE_PATH } from "../../maintenance/routes.ts";
import { STATE_PATH } from "../../read-api/routes.ts";
import { WEBHOOK_PATH } from "../../signals/routes.ts";
import {
  type AdminActionResult,
  type AdminPageRequest,
  autosaveFieldStrings,
  registerAdminAction,
  registerAdminFormPage,
  registerAdminGet,
  validationFieldsFor,
} from "./http.ts";
import { adminBreadcrumbs, adminNav, renderAdmin } from "./layout.ts";
import { requestUrl, actor, type AdminContext } from "./context.ts";
import {
  filterForm,
  relativeTimeLabel,
  timestampLabel,
  type AutosaveForm,
  type PageHeader,
} from "./presentation.ts";
import { invalidForm } from "./forms.ts";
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
import { newReadKeyFields, readKeyDetail, scopeFromForm } from "./connection-read-key.ts";
import {
  CONNECTIONS_PATH,
  connectionPath,
  READING_LABELS,
  readingValue,
  jobLabel,
  SIGNAL_NOUNS,
} from "./connection-presentation.ts";
import { originOf } from "./tag-address.ts";
import { tapPagePath } from "./tap-detail.ts";
import { unitSystemOf } from "./units.ts";
import type {
  BrewfatherPathDependencies,
  ConnectionStateDependencies,
  RegisterConnectionPagesDependencies,
  RegisterConnectionMutationsDependencies,
  RequireOutboundServiceDependencies,
  MachineKeyPageDataDependencies,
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
] as const;

/** The kinds that are added as a destination, whatever else they can do. */
const DESTINATION_KINDS = ["home-assistant", "mqtt", "webhook", "discord"] as const;

/** The newest results are open; the rest of the last 200 sit behind one button. */
const HISTORY_SHOWN = 10;

const pathFromParams = (params: Readonly<Record<string, string>>): string =>
  connectionPath(params.id ?? "");

/** Brewfather's page, or its add form until an account is saved. */
function brewfatherPath({ beverageService }: BrewfatherPathDependencies): string {
  const { account } = beverageService.getBrewfatherStatus();
  return account === undefined ? `${CONNECTIONS_PATH}/new/brewfather` : connectionPath(account.id);
}

function kindLabel(connection: ConnectionSummary): string {
  switch (connection.connectorId) {
    case "tapboard-telemetry":
      return "Scale or sensor";
    case "json-webhook":
      return "JSON webhook";
    case "json-polling":
      return "JSON address";
    case "brewfather":
      return "Brewfather";
    case "home-assistant":
      return "Home Assistant";
    case "webhook":
      return connection.discord ? "Discord" : "Webhook";
    case "mqtt":
      return "MQTT broker";
    case "read-key":
      return "Read key";
    case "maintenance-key":
      return "Maintenance key";
  }
}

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

  registerAdminGet(dependencies, CONNECTIONS_PATH, (request, response, context) => {
    const params = requestUrl(request).searchParams;
    const query = (params.get("q") ?? "").trim().slice(0, 80);
    const show =
      LIST_FILTERS.find((option) => option.value === params.get("status"))?.value ?? "all";
    const { timeZone, ...settings } = dependencies.displayService.getSettings();
    const unitSystem = unitSystemOf(settings);
    const now = new Date();
    const all = connectionService.list();
    const connections = all.filter(
      (connection) =>
        listed(connection, show) &&
        `${connection.name}\n${kindLabel(connection)}`
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase()),
    );
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/connections",
      "Connections",
      CONNECTIONS_PATH,
      {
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
        connections: connections.map((connection) => {
          const [reading] = connection.readings;
          return {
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
      },
    );
  });

  registerAdminGet(dependencies, `${CONNECTIONS_PATH}/new`, (request, response, context) => {
    const { configured } = dependencies.beverageService.getBrewfatherStatus();
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/connections-new",
      "Add connection",
      `${CONNECTIONS_PATH}/new`,
      {
        kinds: CONNECTION_KINDS.filter(
          ({ key }) =>
            (key !== "brewfather" || !configured) &&
            (!DESTINATION_KINDS.some((kind) => kind === key) ||
              dependencies.outboundService !== undefined),
        ).map((kind) => ({ ...kind, href: `${CONNECTIONS_PATH}/new/${kind.key}` })),
      },
    );
  });

  registerAdminGet(
    dependencies,
    `${CONNECTIONS_PATH}/new/:kind`,
    (request, response, context, params) => {
      const kind = CONNECTION_KINDS.find(({ key }) => key === params.kind);
      if (kind === undefined) throw connectionNotFound();
      const status = dependencies.beverageService.getBrewfatherStatus();
      if (kind.key === "brewfather" && status.configured) {
        redirect(response, brewfatherPath(dependencies));
        return;
      }
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/connections-new-kind",
        kind.key === "scale" ? "Add scale or sensor" : `Add ${kind.label}`,
        `${CONNECTIONS_PATH}/new/${kind.key}`,
        {
          breadcrumbParents: [{ label: "Add connection", href: `${CONNECTIONS_PATH}/new` }],
          kind,
          credentialStorage: status.credentialStorage,
          eventFields: EVENT_FIELDS,
          maxHeaderRows: MAX_HEADER_ROWS,
          pollIntervals: POLL_INTERVAL_OPTIONS,
          readKey: kind.key === "read-key" ? newReadKeyFields(dependencies) : null,
        },
      );
    },
  );

  registerAdminGet(
    dependencies,
    `${CONNECTIONS_PATH}/:id`,
    (request, response, context, params) => {
      const connection = connectionService.get(params.id ?? "");
      const { timeZone, ...settings } = dependencies.displayService.getSettings();
      const unitSystem = unitSystemOf(settings);
      const now = new Date();
      const label = kindLabel(connection);
      const time = (value: string) => ({
        datetime: value,
        label: timestampLabel(value, timeZone),
      });
      const history = connectionService.history(connection.id).map((entry) => ({
        ...time(entry.lastAt),
        badge:
          entry.outcome === "ok"
            ? { label: "Worked", tone: "healthy" }
            : { label: "Problem", tone: "degraded" },
        sentence: historySentence(entry, connection.connectorId),
        // Refusals over the rate limit and messages are only sampled, so their count would be wrong.
        repeats:
          entry.repeatCount > 1 &&
          entry.code !== "telemetry.rate_limited" &&
          !/^(?:signal|polling|read)\./u.test(entry.code)
            ? `${entry.repeatCount} times since ${timestampLabel(entry.firstAt, timeZone)}`
            : null,
      }));
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/connection",
        connection.name,
        connectionPath(connection.id),
        {
          documentTitle: `${connection.name} · Connections`,
          header: {
            title: connection.name,
            titleField: "label",
            intro: label,
          } satisfies PageHeader,
          base: connectionPath(connection.id),
          connection: {
            id: connection.id,
            removed: connection.removed,
            canTest: connectionService.canTest(connection),
            ...connectionState(dependencies, connection),
          },
          readings: connection.readings.map((reading) => ({
            label: READING_LABELS[reading.metric] ?? reading.metric,
            value: readingValue(reading, unitSystem),
            goesTo: targetName(reading),
            received: {
              datetime: reading.receivedAt,
              label: relativeTimeLabel(reading.receivedAt, now.toISOString(), timeZone),
            },
          })),
          history: { newest: history.slice(0, HISTORY_SHOWN), older: history.slice(HISTORY_SHOWN) },
          scale:
            connection.connectorId === "tapboard-telemetry"
              ? scaleDetail(dependencies, connection, time)
              : null,
          mapping: hasMapping(connection.connectorId)
            ? mappingDetail(dependencies, connection, now)
            : null,
          webhook:
            connection.connectorId === "json-webhook"
              ? {
                  ...scaleDetail(dependencies, connection, time),
                  ...webhookAddress(dependencies, connection.id),
                }
              : null,
          polling:
            connection.connectorId === "json-polling"
              ? {
                  ...scaleDetail(dependencies, connection, time),
                  ...dependencies.pollingService.getSettings(connection.id),
                }
              : null,
          pollIntervals: POLL_INTERVAL_OPTIONS,
          brewfather:
            connection.connectorId === "brewfather" ? brewfatherDetail(dependencies, time) : null,
          destination:
            worksBothWays(connection.connectorId) || connection.connectorId === "webhook"
              ? destinationDetail(dependencies, connection, time, now)
              : null,
          sensors: worksBothWays(connection.connectorId)
            ? { removeBlockers: removeBlockers(dependencies, connection) }
            : null,
          readKey:
            connection.connectorId === "read-key"
              ? readKeyDetail(
                  dependencies,
                  connection,
                  originOf(dependencies.canonicalOrigin),
                  time,
                )
              : null,
          maintenanceKey:
            connection.connectorId === "maintenance-key"
              ? maintenanceKeyDetail(dependencies, connection.id, time)
              : null,
          eventFields: EVENT_FIELDS,
          maxHeaderRows: MAX_HEADER_ROWS,
        },
      );
    },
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

type TimeLabel = (value: string) => { readonly datetime: string; readonly label: string };

function connectionNotFound(): ApplicationError {
  return new ApplicationError({
    category: "not_found",
    code: "connections.not_found",
    clientMessage: "Connection not found.",
  });
}

/** The status word and sentence, and the switch's value; a live save updates all three. */
function connectionState(
  dependencies: ConnectionStateDependencies,
  connection: ConnectionSummary,
): {
  readonly statusLabel: string;
  readonly statusClass: string;
  readonly statusNote: string;
} {
  const badge = connectionBadge(connection);
  const { timeZone } = dependencies.displayService.getSettings();
  return {
    statusLabel: badge.label,
    statusClass: badge.tone,
    statusNote: statusSentence(connection, new Date(), timeZone),
  };
}

/** The Taps that take readings from a connection, with the page where that is chosen. */
function usedBy(dependencies: RegisterConnectionPagesDependencies, connection: ConnectionSummary) {
  const tapIds = new Map(dependencies.tapService.listTaps().map((tap) => [tap.tapNumber, tap.id]));
  return connection.taps.map(({ tapNumber, roles }) => ({
    tapNumber,
    roles: roles.map(jobLabel).join(" and "),
    firstChoice: Math.min(...roles.map(({ choice }) => choice)),
    sensorsHref: tapPagePath(tapIds.get(tapNumber)!, "sensors"),
  }));
}

const removeBlockers = (
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
) => [
  ...connectionRemoveBlockers(usedBy(dependencies, connection)),
  ...equipmentMappingBlockers(connection.equipment, connection.id),
];

function scaleDetail(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
  time: TimeLabel,
): Record<string, unknown> {
  const source = dependencies.telemetryService
    .listSources()
    .find((candidate) => candidate.id === connection.id)!;
  const taps = usedBy(dependencies, connection);
  return {
    taps,
    keyPublicId: source.currentMachineKey.publicId,
    keyIssued: time(source.currentMachineKey.createdAt),
    added: time(source.createdAt),
    endpointUrl: telemetryEndpointUrl(dependencies.canonicalOrigin).replace(/1$/u, "{tapNumber}"),
    removeBlockers: removeBlockers(dependencies, connection),
  };
}

function brewfatherDetail(
  dependencies: RegisterConnectionPagesDependencies,
  time: TimeLabel,
): Record<string, unknown> {
  const status = dependencies.beverageService.getBrewfatherStatus();
  const { oldestRefreshAt } = status.links;
  return {
    enabled: status.account?.enabled ?? false,
    updatedAt: status.account?.updatedAt ?? "",
    discoveryStatuses: status.account?.discoveryStatuses ?? [],
    apiKeyConfigured: status.apiKeyConfigured,
    linkedBeverages: status.totalLinkedBeverages,
    links: status.links,
    oldestRefresh: oldestRefreshAt === null ? null : time(oldestRefreshAt),
    candidates: status.totalCandidates,
    lastDataUpdate: status.lastDataUpdateAt === null ? null : time(status.lastDataUpdateAt),
    credentialStorage: status.credentialStorage,
    discoveryFields: BREWFATHER_DISCOVERY_FIELDS,
    discoveryForm: {
      action: `${CONNECTIONS_PATH}/brewfather/discovery-statuses`,
      mode: "blur",
      resource: "brewfather-account",
      fields: BREWFATHER_DISCOVERY_FIELD_NAMES.join(","),
    } satisfies AutosaveForm,
  };
}

function destinationDetail(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
  time: TimeLabel,
  now: Date,
): Record<string, unknown> {
  const { id } = connection;
  const service = requireOutboundService(dependencies);
  const destination = outboundDestinationOrNotFound(service, id);
  const base = connectionPath(id);
  const held = service.heldMessages(id);
  const { timeZone } = dependencies.displayService.getSettings();
  const resource = `outbound:${id}`;
  return {
    transport: destination.transport,
    label: destination.label,
    enabled: destination.enabled,
    required: destination.required,
    updatedAt: destination.updatedAt,
    subscriptions: destination.subscriptions,
    events: destination.subscriptions.map(eventLabel),
    outputs: outputRows(dependencies, destination, connection, now),
    config: configPresentation(destination),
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
    forms: {
      required: { action: `${base}/required`, mode: "submit", resource, fields: "required" },
      settings: {
        action: `${base}/settings`,
        mode: "blur",
        resource,
        fields: (destination.transport === "mqtt" ? BROKER_SETTINGS_FIELDS : SETTINGS_FIELDS).join(
          ",",
        ),
      },
    } satisfies Readonly<Record<string, AutosaveForm>>,
  };
}

export function registerConnectionMutations(
  dependencies: RegisterConnectionMutationsDependencies,
): void {
  const { connectionService } = dependencies;
  const destinationFor = (params: Readonly<Record<string, string>>): OutboundDestination =>
    outboundDestinationOrNotFound(requireOutboundService(dependencies), params.id ?? "");

  registerAdminAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/test`,
    pathFromParams,
    async (_form, _context, params) => {
      const result = await connectionService.test(params.id ?? "");
      if (result.outcome === "changed")
        return { notice: "The settings changed during the test, so its result was dropped." };
      if (result.outcome === "problem")
        throw new ApplicationError({
          category: "unavailable",
          code: result.code,
          clientMessage: `Test failed: ${problemSentence(result.code)}.`,
        });
      return { notice: "Test worked." };
    },
  );

  for (const kind of DESTINATION_KINDS)
    registerAdminAction(
      dependencies,
      `${CONNECTIONS_PATH}/new/${kind}`,
      `${CONNECTIONS_PATH}/new/${kind}`,
      (form) => {
        const created = requireOutboundService(dependencies).create(
          destinationFromForm(form, kind),
        );
        return connectionPath(created.id);
      },
      "Connection added.",
      { maxBytes: 16_384, maxFields: 100 },
    );

  /** Reads a JSON address once after it was saved, and says at once if that doesn't work. */
  const readAfterSaving = async (
    id: string,
    saved: string,
    mapNow: boolean,
  ): Promise<AdminActionResult> => {
    const result = await dependencies.pollingService.test(id);
    return result.outcome === "problem"
      ? {
          path: connectionPath(id),
          error: `${saved} Reading it failed: ${problemSentence(result.code)}.`,
        }
      : { path: `${connectionPath(id)}${mapNow ? "/mapping" : ""}`, notice: saved };
  };
  registerAdminAction(
    dependencies,
    `${CONNECTIONS_PATH}/new/json-polling`,
    `${CONNECTIONS_PATH}/new/json-polling`,
    async (form, context) => {
      const { name } = validateCreateTelemetrySourceInput({ name: form.name });
      const { id } = dependencies.pollingService.create(
        { name, ...pollingFromForm(form) },
        actor(context),
      );
      return readAfterSaving(id, "Connection added.", true);
    },
    undefined,
    { maxBytes: 16_384, maxFields: 20 },
  );
  registerAdminAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/polling`,
    pathFromParams,
    async (form, _context, params) => {
      const id = params.id ?? "";
      dependencies.pollingService.change(id, pollingFromForm(form), form.revision ?? "");
      return readAfterSaving(id, "Settings saved.", false);
    },
    undefined,
    { maxBytes: 16_384, maxFields: 20 },
  );

  registerAdminAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/scope`,
    pathFromParams,
    (form, context, params) => {
      dependencies.readKeyService.update(
        params.id ?? "",
        { name: form.name, scope: scopeFromForm(dependencies, form) },
        form.revision ?? "",
        actor(context),
      );
    },
    "Settings saved.",
    { maxBytes: 65_536, maxFields: 400 },
  );

  const saveSettings = (
    form: Readonly<Record<string, string>>,
    params: Readonly<Record<string, string>>,
  ): OutboundDestination => {
    const destination = destinationFor(params);
    return requireOutboundService(dependencies).updateSettings(
      destination.id,
      settingsFromForm(form, destination.transport),
    );
  };
  registerAdminAction(
    dependencies,
    "/admin/connections/:id/settings",
    pathFromParams,
    (form, _context, params) => {
      saveSettings(form, params);
    },
    "Settings saved.",
    {},
    {
      // The service checks no revision, so this answers with the destination's current one.
      handle: (body, _context, params) => {
        const saved = saveSettings(autosaveFieldStrings(body, SETTINGS_FIELDS), params);
        return { resource: settingsResource(saved), revision: saved.updatedAt };
      },
      current: (params) => {
        const destination = destinationFor(params);
        return { current: settingsResource(destination), revision: destination.updatedAt };
      },
      validationFields: validationFieldsFor(SETTINGS_FIELDS),
    },
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/endpoint",
    pathFromParams,
    (form, _context, params) => {
      const url = requiredAddress(form, "Enter the new address.");
      const { id, transport } = destinationFor(params);
      requireOutboundService(dependencies).changeEndpoint(id, {
        url,
        ...(transport === "mqtt" ? signInFromForm(form) : tokenFromForm(form)),
      });
    },
    "Address saved.",
    { maxBytes: 16_384, maxFields: 20 },
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/headers",
    pathFromParams,
    (form, _context, params) => {
      const destination = destinationFor(params);
      requireOutboundService(dependencies).replaceHeaders(destination.id, headersFromForm(form));
    },
    "Headers saved.",
    { maxBytes: 16_384, maxFields: 100 },
  );

  // One-click switches: each posts the value it changes to.
  const isBrewfather = (id: string): boolean =>
    connectionService.get(id).connectorId === "brewfather";
  const enabledState = (id: string) => {
    const connection = connectionService.get(id);
    const { enabled, updatedAt } = isBrewfather(id)
      ? dependencies.beverageService.getBrewfatherStatus().account!
      : outboundDestinationOrNotFound(requireOutboundService(dependencies), id);
    return {
      resource: { enabled, ...connectionState(dependencies, connection) },
      revision: updatedAt,
    };
  };
  const saveEnabled = (
    form: Readonly<Record<string, string>>,
    context: AdminContext,
    params: Readonly<Record<string, string>>,
  ) => {
    const id = params.id ?? "";
    const enabled = switchValue(form, "enabled", "this connection");
    if (isBrewfather(id))
      dependencies.beverageService.setBrewfatherSyncEnabled(
        validateSetBrewfatherSyncEnabledInput(enabled),
        actor(context),
      );
    else requireOutboundService(dependencies).setEnabled(id, enabled);
    return enabledState(id);
  };
  registerAdminAction(
    dependencies,
    "/admin/connections/:id/enabled",
    pathFromParams,
    (form, context, params) => {
      saveEnabled(form, context, params);
      return { notice: form.enabled === "true" ? "Turned on." : "Turned off." };
    },
    "Saved.",
    {},
    {
      handle: (body, context, params) =>
        saveEnabled(autosaveFieldStrings(body, ["enabled"]), context, params),
      current: (params) => {
        const { resource, revision } = enabledState(params.id ?? "");
        return { current: resource, revision };
      },
      validationFields: validationFieldsFor(["enabled"]),
    },
  );

  const saveRequired = (
    form: Readonly<Record<string, string>>,
    params: Readonly<Record<string, string>>,
  ): OutboundDestination =>
    requireOutboundService(dependencies).setRequired(
      params.id ?? "",
      switchValue(form, "required", "Required"),
    );
  registerAdminAction(
    dependencies,
    "/admin/connections/:id/required",
    pathFromParams,
    (form, _context, params) => {
      saveRequired(form, params);
    },
    "Required setting updated.",
    {},
    {
      handle: (body, _context, params) => {
        const saved = saveRequired(autosaveFieldStrings(body, ["required"]), params);
        return { resource: { required: saved.required }, revision: saved.updatedAt };
      },
      current: (params) => {
        const destination = destinationFor(params);
        return { current: { required: destination.required }, revision: destination.updatedAt };
      },
      validationFields: validationFieldsFor(["required"]),
    },
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/token",
    pathFromParams,
    (form, _context, params) => {
      const token = form.token ?? "";
      if (token === "") invalidForm("A replacement Home Assistant token is required.", "token");
      requireOutboundService(dependencies).setToken(params.id ?? "", token);
    },
    "Token replaced.",
    { maxBytes: 16_384, maxFields: 20 },
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/token/remove",
    pathFromParams,
    (_form, _context, params) => {
      requireOutboundService(dependencies).removeToken(params.id ?? "");
    },
    "Token removed. This connection is stopped until you save a new one.",
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/header-secret",
    pathFromParams,
    (form, _context, params) => {
      const slot = (form.slot ?? "").trim();
      const secret = form.secret ?? "";
      if (slot === "" || secret === "") invalidForm("Enter the new value for the secret header.");
      requireOutboundService(dependencies).setHeaderSecret(params.id ?? "", slot, secret);
    },
    "Secret header replaced.",
    { maxBytes: 16_384, maxFields: 20 },
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/header-secret/remove",
    pathFromParams,
    (form, _context, params) => {
      const slot = (form.slot ?? "").trim();
      if (slot === "") invalidForm("Choose a secret header.");
      requireOutboundService(dependencies).removeHeaderSecret(params.id ?? "", slot);
    },
    "Secret header value removed. This connection is stopped until you save a new one.",
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/remove",
    // Refused, it stays on the page that says why.
    pathFromParams,
    (_form, context, params) => {
      const { id, connectorId } = connectionService.get(params.id ?? "");
      if (connectorId === "brewfather")
        invalidForm("Remove the API key to stop Brewfather updates.");
      if (connectorId === "json-polling") dependencies.pollingService.remove(id, actor(context));
      else if (connectorId === "read-key") dependencies.readKeyService.remove(id, actor(context));
      else if (connectorId === "maintenance-key")
        dependencies.maintenanceKeyService.remove(id, actor(context));
      else if (isTelemetrySource({ connectorId }))
        dependencies.telemetryService.disableSource(id, actor(context));
      else requireOutboundService(dependencies).retire(id);
      return CONNECTIONS_PATH;
    },
    "Connection removed.",
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/deliveries/:deliveryId/retry",
    pathFromParams,
    (_form, _context, params) => {
      const service = requireOutboundService(dependencies);
      const destination = outboundDestinationOrNotFound(service, params.id ?? "");
      if (!service.retryDelivery(destination.id, params.deliveryId ?? "")) {
        throw new ApplicationError({
          category: "conflict",
          code: "outbound.delivery_not_retryable",
          clientMessage: "That delivery is no longer waiting for retry.",
        });
      }
    },
    "Sending it again soon.",
  );

  registerAdminAction(
    dependencies,
    "/admin/connections/:id/deliveries/:deliveryId/dismiss",
    pathFromParams,
    (_form, _context, params) => {
      const service = requireOutboundService(dependencies);
      const destination = outboundDestinationOrNotFound(service, params.id ?? "");
      if (!service.dismissDelivery(destination.id, params.deliveryId ?? "")) {
        throw new ApplicationError({
          category: "conflict",
          code: "outbound.delivery_not_dismissible",
          clientMessage: "That delivery is no longer open for dismissal.",
        });
      }
    },
    "Dismissed. It won't be sent.",
  );

  // The User ID and API key identify one account, so they change together; the account keeps
  // its Enabled setting and discovery statuses.
  registerAdminAction(
    dependencies,
    "/admin/connections/brewfather/account",
    // The first save lands back on the add form if it fails; later ones on the account's page.
    () => brewfatherPath(dependencies),
    (form, context) => {
      const input = validateSetBrewfatherAccountInput({
        userId: form.userId,
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
      });
      dependencies.beverageService.setBrewfatherAccount(input, actor(context));
    },
    "Brewfather account saved.",
  );
  registerAdminAction(
    dependencies,
    "/admin/connections/brewfather/discovery-statuses",
    () => brewfatherPath(dependencies),
    (form, context) => {
      dependencies.beverageService.setBrewfatherDiscoveryStatuses(
        brewfatherDiscoveryStatusesFromForm(form),
        actor(context),
      );
    },
    "Batch statuses saved.",
    {},
    {
      handle: (body, context) => {
        const saved = dependencies.beverageService.setBrewfatherDiscoveryStatuses(
          brewfatherDiscoveryStatusesFromForm(
            autosaveFieldStrings(body, BREWFATHER_DISCOVERY_FIELD_NAMES),
          ),
          actor(context),
        );
        return {
          resource: brewfatherDiscoveryResource(saved.discoveryStatuses),
          revision: saved.updatedAt,
        };
      },
      current: () => {
        const account = dependencies.beverageService.getBrewfatherStatus().account;
        return {
          current: brewfatherDiscoveryResource(account?.discoveryStatuses ?? []),
          ...(account === undefined ? {} : { revision: account.updatedAt }),
        };
      },
      validationFields: validationFieldsFor(BREWFATHER_DISCOVERY_FIELD_NAMES),
    },
  );
  registerAdminAction(
    dependencies,
    "/admin/connections/brewfather/sync",
    () => brewfatherPath(dependencies),
    async (_form, _context) => {
      const results = await dependencies.beverageService.syncBrewfather();
      const failed = results.find(
        (result) =>
          result.error !== undefined ||
          result.authenticationFailed ||
          result.linkedErrors > 0 ||
          (result.failures?.length ?? 0) > 0,
      );
      if (failed !== undefined) {
        const failure = failed.failures?.[0];
        throw new ApplicationError({
          category: failure?.category ?? "unavailable",
          code: failure?.code ?? "brewfather.sync_failed",
          clientMessage: `Brewfather refresh incomplete. ${failure?.message ?? "Brewfather did not answer. Try again later."}`,
          ...(failure
            ? {
                details: {
                  providerStatus: failure.providerStatus,
                  retryAfterMs: failure.retryAfterMs,
                },
              }
            : {}),
        });
      }
      const [result] = results;
      if (
        result === undefined ||
        (result.connectionVerified !== true && result.requestLimitReached !== true)
      ) {
        return {
          notice:
            "Brewfather was not verified. Enable a configured account and try the refresh again.",
        };
      }
      return {
        notice: brewfatherRefreshNotice(
          result,
          dependencies.beverageService.getBrewfatherStatus().totalLinkedBeverages,
        ),
      };
    },
    "Brewfather refresh completed.",
  );
  registerAdminAction(
    dependencies,
    "/admin/connections/brewfather/remove-key",
    () => brewfatherPath(dependencies),
    (_form, context) => {
      dependencies.beverageService.removeBrewfatherApiKey(actor(context));
    },
    "Brewfather API key removed.",
  );

  const showKey = (
    { context, response }: AdminPageRequest,
    title: string,
    source: { readonly id: string; readonly name: string },
    machineKey: string,
    use: KeyUse = "telemetry",
  ): void =>
    sendHtml(
      response,
      200,
      dependencies.renderer.render(
        "/admin/machine-key",
        machineKeyPageData(dependencies, context, title, source, machineKey, use),
      ),
    );

  registerAdminFormPage(dependencies, `${CONNECTIONS_PATH}/new/scale`, {
    returnPath: () => `${CONNECTIONS_PATH}/new/scale`,
    failure: "The scale or sensor could not be added.",
    done: {
      path: () => CONNECTIONS_PATH,
      message:
        "Scale or sensor added, but its key could not be shown. Replace the key to get a new one.",
    },
    act: (form, context) =>
      dependencies.telemetryService.createSource(
        validateCreateTelemetrySourceInput({ name: form.name }),
        actor(context),
      ),
    page: (issued, page) =>
      showKey(page, "Scale or sensor added", issued.source, issued.initialToken),
  });
  registerAdminFormPage(dependencies, `${CONNECTIONS_PATH}/new/json-webhook`, {
    returnPath: () => `${CONNECTIONS_PATH}/new/json-webhook`,
    failure: "The JSON webhook could not be added.",
    done: {
      path: () => CONNECTIONS_PATH,
      message:
        "JSON webhook added, but its key could not be shown. Replace the key to get a new one.",
    },
    act: (form, context) => {
      const keyInAddress = keyInAddressFromForm(form);
      const { name } = validateCreateTelemetrySourceInput({ name: form.name });
      return {
        keyInAddress,
        ...dependencies.signalService.createWebhook({ name, keyInAddress }, actor(context)),
      };
    },
    page: ({ source, token, keyInAddress }, page) =>
      showKey(page, "JSON webhook added", source, token, { keyInAddress }),
  });
  registerAdminFormPage(dependencies, `${CONNECTIONS_PATH}/new/read-key`, {
    returnPath: () => `${CONNECTIONS_PATH}/new/read-key`,
    failure: "The read key could not be added.",
    readFormOptions: { maxBytes: 65_536, maxFields: 400 },
    done: {
      path: () => CONNECTIONS_PATH,
      message: "Read key added, but it could not be shown. Replace the key to get a new one.",
    },
    act: (form, context) =>
      dependencies.readKeyService.create(
        { name: form.name, scope: scopeFromForm(dependencies, form) },
        actor(context),
      ),
    page: ({ client, token }, page) => showKey(page, "Read key added", client, token, "read"),
  });
  registerAdminFormPage(dependencies, `${CONNECTIONS_PATH}/new/maintenance-key`, {
    returnPath: () => `${CONNECTIONS_PATH}/new/maintenance-key`,
    failure: "The maintenance key could not be added.",
    done: {
      path: () => CONNECTIONS_PATH,
      message:
        "Maintenance key added, but it could not be shown. Replace the key to get a new one.",
    },
    act: (form, context) =>
      dependencies.maintenanceKeyService.create({ name: form.name }, actor(context)),
    page: ({ client, token }, page) =>
      showKey(page, "Maintenance key added", client, token, "maintenance"),
  });
  registerAdminFormPage(dependencies, `${CONNECTIONS_PATH}/:id/rotate`, {
    returnPath: pathFromParams,
    failure: "The key could not be replaced.",
    done: {
      path: pathFromParams,
      message: "Key replaced, but the new key could not be shown. Replace it again to get another.",
    },
    act: (form, context, params) => {
      const id = params.id ?? "";
      const connection = connectionService.get(id);
      if (connection.connectorId === "read-key") {
        const token = dependencies.readKeyService.replaceKey(id, actor(context));
        return { source: connection, token, use: "read" as const };
      }
      if (connection.connectorId === "maintenance-key") {
        const token = dependencies.maintenanceKeyService.replaceKey(id, actor(context));
        return { source: connection, token, use: "maintenance" as const };
      }
      // Only a JSON webhook's form asks where the device puts the key.
      if (form.keyPlace === undefined) {
        const issued = dependencies.telemetryService.rotateSourceKey(id, actor(context));
        return { source: issued.source, token: issued.replacementToken };
      }
      const keyInAddress = keyInAddressFromForm(form);
      const token = dependencies.signalService.replaceKey(id, keyInAddress, actor(context));
      return { source: connection, token, use: { keyInAddress } };
    },
    page: ({ source, token, use }, page) => showKey(page, "Key replaced", source, token, use),
  });
}

const POLL_INTERVAL_OPTIONS = POLL_INTERVALS.map((seconds) => ({
  value: seconds,
  label:
    seconds < 60 ? `${seconds} seconds` : seconds === 60 ? "1 minute" : `${seconds / 60} minutes`,
}));

/** The settings of a JSON address, on its add form and on its page. */
function pollingFromForm(form: Readonly<Record<string, string>>): PollingInput {
  return {
    url: form.url ?? "",
    intervalSeconds: Number(form.interval ?? ""),
    allowPrivateNetwork: form.allowPrivateNetwork === "on",
    headerName: form.headerName ?? "",
    headerValue: form.headerValue ?? "",
  };
}

/** Where a JSON webhook's device puts its key. */
function keyInAddressFromForm(form: Readonly<Record<string, string>>): boolean {
  if (form.keyPlace !== "header" && form.keyPlace !== "address")
    invalidForm("Choose where the device puts the key.", "keyPlace");
  return form.keyPlace === "address";
}

function maintenanceKeyDetail(
  dependencies: MaintenanceKeyDetailDependencies,
  id: string,
  time: (value: string) => { readonly datetime: string; readonly label: string },
) {
  const key = dependencies.maintenanceKeyService.get(id);
  return {
    endpointUrl: `${originOf(dependencies.canonicalOrigin)}${MAINTENANCE_PATH}`,
    keyPublicId: key.keyPublicId,
    keyIssued: time(key.keyCreatedAt),
    added: time(key.createdAt),
  };
}

function telemetryEndpointUrl(canonicalOrigin: string | undefined): string {
  return `${originOf(canonicalOrigin)}/api/v1/telemetry/taps/1`;
}

/** A JSON webhook's address. With the key in it, only the page that shows the key has it whole. */
function webhookUrl(canonicalOrigin: string | undefined, id: string, key?: string): string {
  return `${originOf(canonicalOrigin)}${WEBHOOK_PATH}/${encodeURIComponent(id)}${key === undefined ? "" : `/${key}`}`;
}

function webhookAddress(
  dependencies: RegisterConnectionPagesDependencies,
  id: string,
): Record<string, unknown> {
  const { keyInAddress } = dependencies.signalService.getInput(id);
  return {
    keyInAddress,
    endpointUrl: webhookUrl(dependencies.canonicalOrigin, id, keyInAddress ? "…" : undefined),
  };
}

const MAX_HEADER_ROWS = 8;

/** The live Settings form on a destination's page. */
const SETTINGS_FIELDS = [
  "label",
  ...EVENT_FIELDS.map((field) => field.name),
  "allowPrivateNetwork",
  "webhookMethod",
];

/** A broker gets no events. */
const BROKER_SETTINGS_FIELDS = ["label", "allowPrivateNetwork"];

/** A one-click switch posts the value it changes to: "true" or "false". */
function switchValue(
  form: Readonly<Record<string, string>>,
  field: string,
  label: string,
): boolean {
  if (form[field] !== "true" && form[field] !== "false") {
    invalidForm(`Choose On or Off for ${label}.`, field);
  }
  return form[field] === "true";
}

/** The Settings form's saved values: never an endpoint, header value or token. */
function settingsResource(destination: OutboundDestination): Record<string, unknown> {
  const config = destination.currentVersion?.config;
  return {
    label: destination.label,
    ...(config?.transport === "webhook" ? { webhookMethod: config.webhookMethod } : {}),
    ...Object.fromEntries(
      EVENT_FIELDS.map((field) => [
        field.name,
        destination.subscriptions.includes(field.eventType),
      ]),
    ),
    ...(config === undefined || config.transport === "home_assistant"
      ? {}
      : { allowPrivateNetwork: config.allowPrivateNetwork }),
  };
}

const BREWFATHER_DISCOVERY_FIELDS = BREWFATHER_BATCH_STATUSES.map((status) => ({
  name: `status_${status.toLowerCase()}`,
  status,
  label: status,
}));

const BREWFATHER_DISCOVERY_FIELD_NAMES = BREWFATHER_DISCOVERY_FIELDS.map((field) => field.name);

function brewfatherDiscoveryStatusesFromForm(
  form: Readonly<Record<string, string>>,
): readonly string[] {
  return validateSetBrewfatherDiscoveryStatusesInput(
    BREWFATHER_DISCOVERY_FIELDS.filter(
      (field) => form[field.name] === "on" || form[field.name] === "true",
    ).map((field) => field.status),
  );
}

function brewfatherDiscoveryResource(
  discoveryStatuses: readonly string[],
): Record<string, boolean> {
  return Object.fromEntries(
    BREWFATHER_DISCOVERY_FIELDS.map((field) => [
      field.name,
      discoveryStatuses.includes(field.status),
    ]),
  );
}

/** What one refresh did, and what is left for later ones. */
export function brewfatherRefreshNotice(result: SyncResult, linkedBeverages: number): string {
  const parts = [
    result.requestLimitReached
      ? "Tapboard reached its hourly request limit for Brewfather."
      : "Brewfather refresh completed.",
  ];
  if (linkedBeverages > 0) {
    parts.push(`Refreshed ${result.linkedSynced} of ${linkedBeverages} linked beverages.`);
    if (result.linkedWaiting > 0)
      parts.push(`${result.linkedWaiting} due for a refresh are waiting for a later sync.`);
    else if (result.linkedSynced < linkedBeverages) parts.push("The others follow in later syncs.");
  }
  return parts.join(" ");
}

function requireOutboundService(dependencies: RequireOutboundServiceDependencies): OutboundService {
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

function outboundDestinationOrNotFound(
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

/** The settings a destination's forms start from: never its address, token or a secret value. */
function configPresentation(destination: OutboundDestination): Record<string, unknown> {
  const config = destination.currentVersion?.config;
  const { configured, available, missingCode } =
    config === undefined
      ? { configured: false, available: false, missingCode: "endpoint_missing" as const }
      : ownSecret(config);
  return {
    credentialConfigured: configured,
    credentialLabel: available
      ? "Saved"
      : configured
        ? "Saved, but can't be read"
        : {
            token_missing: "No token",
            password_missing: "No password",
            endpoint_missing: "No address",
          }[missingCode],
    ...(config === undefined || config.transport === "home_assistant"
      ? {}
      : { allowPrivateNetwork: config.allowPrivateNetwork }),
    broker:
      config?.transport === "mqtt"
        ? {
            url: config.brokerUrl,
            username: config.username,
            passwordSaved: config.passwordConfigured,
          }
        : null,
    webhookMethod: config?.transport === "webhook" ? config.webhookMethod : undefined,
    staticHeaders: config?.staticHeaders ?? [],
    secretHeaders: (config?.secretHeaders ?? []).map((header) => ({
      name: header.name,
      slot: header.slot,
      stateLabel:
        header.available === true
          ? "Saved"
          : header.configured
            ? "Saved, but can't be read"
            : "No value yet",
    })),
  };
}

function subscriptionsFromForm(form: Readonly<Record<string, string>>): readonly EventType[] {
  return EVENT_FIELDS.filter((field) => form[field.name] === "on").map((field) => field.eventType);
}

/** The filled-in static header rows; a row left blank is a header not added, or removed. */
function staticHeadersFromForm(form: Readonly<Record<string, string>>): readonly OutboundHeader[] {
  const rows: OutboundHeader[] = [];
  for (let index = 0; index < MAX_HEADER_ROWS; index += 1) {
    const name = (form[`static_header_${index}_name`] ?? "").trim();
    const value = form[`static_header_${index}_value`] ?? "";
    if (name === "" && value.trim() === "") continue;
    rows.push({ name, value });
  }
  return rows;
}

/** The filled-in secret header rows; a blank value keeps the stored one, a blank name drops it. */
function secretHeadersFromForm(
  form: Readonly<Record<string, string>>,
): readonly OutboundSecretHeaderInput[] {
  const rows: OutboundSecretHeaderInput[] = [];
  for (let index = 0; index < MAX_HEADER_ROWS; index += 1) {
    const name = (form[`secret_header_${index}_name`] ?? "").trim();
    const slot = (form[`secret_header_${index}_slot`] ?? "").trim();
    const value = form[`secret_header_${index}_value`] ?? "";
    if (name === "" && value.trim() === "") continue;
    rows.push({
      name,
      ...(slot === "" ? {} : { slot }),
      ...(value === "" ? {} : { value: validateHeaderSecretValue(value) }),
    });
  }
  return rows;
}

/** A submitted Home Assistant token, checked before it goes anywhere; blank keeps the stored one. */
function tokenFromForm(form: Readonly<Record<string, string>>): {
  readonly token?: string;
} {
  return form.token === undefined || form.token === ""
    ? {}
    : { token: validateHomeAssistantToken(form.token) };
}

function requiredAddress(form: Readonly<Record<string, string>>, message: string): string {
  const url = (form.url ?? "").trim();
  return url === "" ? invalidForm(message, "url") : url;
}

/** A broker's user name and password; a blank password keeps the stored one. */
function signInFromForm(form: Readonly<Record<string, string>>): {
  readonly username: string | null;
  readonly password?: string;
} {
  const username = (form.username ?? "").trim();
  return {
    username: username === "" ? null : username,
    ...(form.password === undefined || form.password === "" ? {} : { password: form.password }),
  };
}

/** The add form of a destination. */
function destinationFromForm(
  form: Readonly<Record<string, string>>,
  kind: (typeof DESTINATION_KINDS)[number],
): CreateOutboundDestinationInput {
  if (kind === "mqtt")
    return {
      label: form.label ?? "",
      transport: "mqtt",
      required: form.required === "on",
      enabled: form.enabled === "on",
      brokerUrl: requiredAddress(form, "Enter the broker's address."),
      allowPrivateNetwork: form.allowPrivateNetwork === "on",
      ...signInFromForm(form),
    };
  const transport = kind === "home-assistant" ? "home_assistant" : "webhook";
  const common = {
    label: form.label ?? "",
    transport,
    required: form.required === "on",
    enabled: form.enabled === "on",
    subscriptions: subscriptionsFromForm(form),
    staticHeaders: staticHeadersFromForm(form),
    secretHeaders: secretHeadersFromForm(form),
  } as const;
  if (transport === "home_assistant") {
    const baseUrl = (form.baseUrl ?? "").trim();
    if (baseUrl === "") invalidForm("Enter the Home Assistant address.", "baseUrl");
    return { ...common, baseUrl, ...tokenFromForm(form) };
  }
  const webhookUrl = (form.webhookUrl ?? "").trim();
  if (webhookUrl === "") invalidForm("Enter the address to send to.", "webhookUrl");
  return {
    ...common,
    webhookUrl,
    ...(kind === "webhook" ? { webhookMethod: validateWebhookMethod(form.webhookMethod) } : {}),
    payloadFormat:
      kind === "discord" ? "discord" : form.payloadFormat === "names" ? "names" : "standard",
    allowPrivateNetwork: form.allowPrivateNetwork === "on",
  };
}

/** A destination page's live Settings form. */
function settingsFromForm(
  form: Readonly<Record<string, string>>,
  transport: OutboundTransport,
): OutboundSettingsInput {
  return {
    label: form.label ?? "",
    ...(transport === "webhook" && form.webhookMethod
      ? { webhookMethod: validateWebhookMethod(form.webhookMethod) }
      : {}),
    ...(transport === "mqtt" ? {} : { subscriptions: subscriptionsFromForm(form) }),
    ...(transport === "home_assistant"
      ? {}
      : { allowPrivateNetwork: form.allowPrivateNetwork === "on" }),
  };
}

/** A destination page's Headers form, which always posts every row. */
function headersFromForm(form: Readonly<Record<string, string>>): OutboundHeadersInput {
  return {
    staticHeaders: staticHeadersFromForm(form),
    secretHeaders: secretHeadersFromForm(form),
  };
}

/** What the page that shows a key explains. */
type KeyUse = "telemetry" | "read" | "maintenance" | { readonly keyInAddress: boolean };

function machineKeyPageData(
  dependencies: MachineKeyPageDataDependencies,
  context: AdminContext,
  title: string,
  source: { readonly id: string; readonly name: string },
  machineKey: string,
  use: KeyUse,
): Readonly<Record<string, unknown>> {
  const display = dependencies.displayService.getSettings();
  const returnPath = connectionPath(source.id);
  const breadcrumbs = adminBreadcrumbs(returnPath, returnPath, title, [
    { label: source.name, href: returnPath },
  ]);
  return {
    page: {
      title,
      documentTitle: `${source.name} · ${title}`,
      path: returnPath,
      breadcrumbs,
      csrfToken: context.csrfToken,
      siteName: display.tapboardName,
      themeColors: ADMIN_THEME_COLORS,
      displayStylesheetHref: displayStylesheetHref(display.theme, display.accent, display.font),
      returnPath,
    },
    nav: adminNav(returnPath, breadcrumbs),
    source: { name: source.name },
    machineKey,
    read: use === "read",
    maintenance: use === "maintenance",
    webhook: typeof use === "string" ? null : use,
    endpointUrl:
      use === "read"
        ? `${originOf(dependencies.canonicalOrigin)}${STATE_PATH}`
        : use === "maintenance"
          ? `${originOf(dependencies.canonicalOrigin)}${MAINTENANCE_PATH}`
          : use === "telemetry"
            ? telemetryEndpointUrl(dependencies.canonicalOrigin)
            : webhookUrl(
                dependencies.canonicalOrigin,
                source.id,
                use.keyInAddress ? machineKey : undefined,
              ),
  };
}
