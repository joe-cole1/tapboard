import { ApplicationError } from "../../../shared/errors.ts";
import { clockTime } from "../../../shared/time-zone.ts";
import type {
  FilterView,
  FormatCheck,
  FormatPreview,
  FormatView,
  LiveStateView,
} from "../../../shared/web/admin-connections.ts";
import type { ConnectionSummary } from "../../connectors/types.ts";
import { NO_FILTER, type DestinationFilter } from "../../outbound/filter.ts";
import { homeAssistantYaml, PHONE_AUTOMATION_YAML } from "../../outbound/home-assistant-yaml.ts";
import { stateTopic, statusTopic } from "../../outbound/mqtt-topics.ts";
import { shownMetrics } from "../../outbound/state-sensors.ts";
import {
  DEFAULT_LIVE_STATE,
  LIVE_STATE_LIMITS,
  validatePayloadFormat,
} from "../../outbound/outbound-validation.ts";
import { SUGGESTED_QUIET_HOURS, type QuietHours } from "../../outbound/quiet-hours.ts";
import { sampleFor, type SampleName } from "../../outbound/samples.ts";
import {
  MAX_TEMPLATE_BYTES,
  NO_TEMPLATES,
  parseTemplate,
  STARTING_TEMPLATES,
  TEMPLATE_FIELDS,
  TemplateProblem,
  type TemplateKind,
} from "../../outbound/template.ts";
import { formatEvent, formatState } from "../../outbound/transports/formatters.ts";
import type {
  OutboundConfig,
  OutboundDestination,
  OutboundSettingsInput,
  PayloadFormat,
} from "../../outbound/types.ts";
import type {
  ConnectionOutputsDependencies,
  RegisterConnectionOutputsDependencies,
} from "../contracts.ts";
import { actor } from "./context.ts";
import { CONNECTIONS_PATH, connectionNotFound, connectionPath } from "./connection-presentation.ts";
import { eventLabel } from "./connection-sentences.ts";
import { targets, targetTicks, ticked } from "./connection-targets.ts";
import { isOn } from "./forms.ts";
import { registerAdminGet } from "./http.ts";
import { relativeTimeLabel } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  measurementText,
  unitLabel,
  unitSystemOf,
} from "./units.ts";
import { registerFormAction, registerQuestion, registerView, requireRevision } from "./views.ts";

type Form = Readonly<Record<string, string>>;

export const PAYLOAD_FORMAT_LABELS: Readonly<Record<PayloadFormat, string>> = {
  standard: "Standard Tapboard JSON",
  names: "Standard JSON with names",
  discord: "Discord message",
  template: "My own JSON",
};
const SEVERITIES = [
  { value: "", label: "All" },
  { value: "warning", label: "Warnings and critical ones" },
  { value: "critical", label: "Critical ones only" },
] as const;

const EVENT_SAMPLES = [
  { value: "pour", label: eventLabel("pour.completed") },
  { value: "mysteryPour", label: "Pour from a Mystery Tap" },
  { value: "assigned", label: eventLabel("fill.assigned") },
  { value: "ended", label: eventLabel("fill.ended") },
  { value: "low", label: eventLabel("keg.low") },
  { value: "emptySoon", label: eventLabel("keg.empty_soon") },
  { value: "slowLeak", label: "Health warning for a slow leak" },
  { value: "health", label: "Health warning for Equipment" },
  { value: "connection", label: eventLabel("integration.status_changed") },
] as const satisfies readonly { readonly value: SampleName; readonly label: string }[];
const STATE_SAMPLES = [
  { value: "tap", label: "A Tap" },
  { value: "mystery", label: "A Mystery Tap" },
  { value: "empty", label: "An empty Tap" },
  { value: "old", label: "A Tap with an old reading" },
  { value: "equipment", label: "Equipment" },
] as const satisfies readonly { readonly value: SampleName; readonly label: string }[];

const FORM = { maxBytes: 65_536, maxFields: 400 } as const;

// --- What a connection's page says about them ---

function filterSummary(
  { tapIds, equipmentIds, minSeverity }: DestinationFilter,
  available: ReturnType<typeof targets>,
): string {
  const chosen = (
    ids: readonly string[] | null,
    all: readonly { readonly id: string }[],
    one: string,
    many: string,
  ): readonly string[] => {
    if (ids === null) return [];
    const count = all.filter(({ id }) => ids.includes(id)).length;
    return [count === 0 ? `no ${one}` : `${count} ${count === 1 ? one : many}`];
  };
  const only = [
    ...chosen(tapIds, available.taps, "Tap", "Taps"),
    ...chosen(equipmentIds, available.equipment, "piece of Equipment", "pieces of Equipment"),
    ...(minSeverity === null
      ? []
      : [
          minSeverity === "critical" ? "critical warnings only" : "warnings and critical ones only",
        ]),
  ].join(", ");
  return only === "" ? "Everything" : `${only[0]!.toUpperCase()}${only.slice(1)}`;
}

/** Minutes after midnight, as a time field has them. */
const timeInput = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

function minuteFromForm(value: string | undefined, what: string): number {
  const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(value ?? "") ?? [];
  if (hour === undefined || minute === undefined) return invalid(`Choose when quiet hours ${what}`);
  return Number(hour) * 60 + Number(minute);
}

function quietSummary(quiet: QuietHours | null): string {
  if (quiet === null) return "Off";
  const hours = `${clockTime(quiet.from)} to ${clockTime(quiet.until)}`;
  return quiet.urgent ? `${hours}, but real problems are sent anyway` : `${hours}, for everything`;
}

function liveStateSummary(
  config: OutboundConfig,
  connection: ConnectionSummary,
  now: Date,
  timeZone: string,
): string {
  if (config.liveState === null) return "Off";
  if (config.transport === "webhook" && noStateTemplate(config))
    return "On, but your own JSON has no template for it";
  const sentAt = connection.liveState?.sentAt;
  return sentAt === null || sentAt === undefined
    ? "On, nothing sent yet"
    : `On, last sent ${relativeTimeLabel(sentAt, now.toISOString(), timeZone)}`;
}

const noStateTemplate = (config: Extract<OutboundConfig, { transport: "webhook" }>): boolean =>
  config.payloadFormat === "template" && config.templates.state === null;

/** One row for each page here: what it is set to, and where to change it. */
export function outputRows(
  dependencies: ConnectionOutputsDependencies,
  destination: OutboundDestination,
  connection: ConnectionSummary,
  now: Date,
): readonly { readonly label: string; readonly value: string; readonly href: string }[] {
  const config = destination.currentVersion?.config;
  if (config === undefined) return [];
  const { timeZone } = dependencies.displayService.getSettings();
  const base = connectionPath(destination.id);
  const names = config.showMysteryNames ? ", with Mystery Taps' real names" : "";
  return [
    {
      label: "Filter",
      value: filterSummary(config.filter, targets(dependencies)),
      href: `${base}/filter`,
    },
    ...(config.transport === "mqtt"
      ? []
      : [
          {
            label: "Quiet hours",
            value: quietSummary(config.quietHours),
            href: `${base}/filter#quiet-hours`,
          },
        ]),
    ...(config.transport === "webhook"
      ? [
          {
            label: "Message format",
            value: `${PAYLOAD_FORMAT_LABELS[config.payloadFormat]}${names}`,
            href: `${base}/format`,
          },
        ]
      : []),
    {
      label: "Live state",
      value: `${liveStateSummary(config, connection, now, timeZone)}${config.transport === "webhook" ? "" : names}`,
      href: `${base}/live-state`,
    },
    ...(config.transport === "home_assistant"
      ? [
          {
            label: "Messages on your phone",
            value: "An automation to copy",
            href: `${base}/live-state#phone-messages`,
          },
        ]
      : []),
  ];
}

// --- The pages ---

interface OutputPage {
  readonly path: string;
  readonly title: string;
  readonly view: (
    config: OutboundConfig,
  ) => Omit<FilterView | FormatView | LiveStateView, "documentTitle" | "id" | "name" | "revision">;
  /** Throws a validation error for what can't be saved. */
  readonly settings: (form: Form, config: OutboundConfig) => OutboundSettingsInput;
}

/** A destination that can still be changed; the add form's address is not one. */
function findOutput(
  { connectionService, outboundService }: RegisterConnectionOutputsDependencies,
  id: string,
) {
  const connection = connectionService.get(id);
  const destination = outboundService?.get(id);
  const config = destination?.currentVersion?.config;
  if (connection.removed || destination === undefined || config === undefined)
    throw connectionNotFound();
  return { name: connection.name, config, revision: destination.currentVersion!.id };
}

function register(dependencies: RegisterConnectionOutputsDependencies, page: OutputPage): void {
  const path = `${CONNECTIONS_PATH}/:id/${page.path}`;
  const view = (id: string) => {
    const { name, config, revision } = findOutput(dependencies, id);
    return {
      documentTitle: `${name} · ${page.title}`,
      id,
      name,
      revision,
      ...page.view(config),
    };
  };
  registerAdminGet(dependencies, path, (_request, response, _context, { id = "" }) => {
    view(id);
    sendAdminShell(dependencies, response);
  });
  registerView(dependencies, `/api${path}/view`, ({ id = "" }) => view(id));
  registerFormAction(
    dependencies,
    path,
    ({ id = "" }) => `${connectionPath(id)}/${page.path}`,
    (form, context, { id = "" }) => {
      const { config, revision } = findOutput(dependencies, id);
      requireRevision(form, revision);
      dependencies.outboundService!.updateSettings(id, page.settings(form, config), actor(context));
      return { path: connectionPath(id), notice: `${page.title} saved.` };
    },
    {
      ...FORM,
      record: ({ id = "" }) => {
        const { revision, ...current } = view(id);
        return { current, revision };
      },
    },
  );
}

const invalid = (message: string): never => {
  throw new ApplicationError({
    category: "validation",
    code: "outbound.invalid_input",
    clientMessage: message,
  });
};

export function registerConnectionOutputs(
  dependencies: RegisterConnectionOutputsDependencies,
): void {
  const unitSystemNow = () => unitSystemOf(dependencies.displayService.getSettings());
  register(dependencies, {
    path: "filter",
    title: "Filter",
    view: ({ transport, filter: { tapIds, equipmentIds, minSeverity }, quietHours }) => {
      const { taps, equipment } = targetTicks(dependencies, tapIds, equipmentIds);
      // While they are off, the form suggests a night.
      const { from, until, urgent } = quietHours ?? SUGGESTED_QUIET_HOURS;
      return {
        taps,
        events:
          transport === "mqtt"
            ? null
            : {
                equipment,
                severities: SEVERITIES,
                minSeverity: minSeverity ?? "",
                quiet: {
                  isOn: quietHours !== null,
                  from: timeInput(from),
                  until: timeInput(until),
                  isUrgentSent: urgent,
                },
                timeZone: dependencies.displayService.getSettings().timeZone,
              },
      };
    },
    settings: (form, { transport }) => {
      const { taps, equipment } = targets(dependencies);
      const chosen = (field: "taps" | "equipment"): boolean => {
        if (form[field] !== "all" && form[field] !== "chosen")
          invalid(`Choose which ${field === "taps" ? "Taps" : "Equipment"} it gets.`);
        return form[field] === "chosen";
      };
      const tapIds = chosen("taps") ? ticked(form, "tap", taps) : null;
      // Equipment is chosen under Live state, and nothing else is sent to a broker.
      if (transport === "mqtt") return { filter: { ...NO_FILTER, tapIds } };
      const severity = SEVERITIES.find(({ value }) => value === (form.minSeverity ?? ""));
      return {
        filter: {
          tapIds,
          equipmentIds: chosen("equipment") ? ticked(form, "equipment", equipment) : null,
          minSeverity: (severity ?? invalid("Choose which warnings it gets.")).value || null,
        },
        quietHours: isOn(form.quiet)
          ? {
              from: minuteFromForm(form.quietFrom, "start"),
              until: minuteFromForm(form.quietUntil, "end"),
              urgent: isOn(form.quietUrgent),
            }
          : null,
      };
    },
  });

  register(dependencies, {
    path: "format",
    title: "Message format",
    view: formatView,
    settings: (form, config) => {
      requireWebhook(config);
      const payloadFormat = validatePayloadFormat(form.payloadFormat);
      const event = readTemplate(form, "event");
      const state = readTemplate(form, "state");
      const problem = event.problem ?? state.problem;
      if (problem !== undefined) invalid(problem);
      if (payloadFormat === "template" && event.template === null && state.template === null)
        invalid("Write a template for events, for live state or for both");
      return {
        payloadFormat,
        templates: {
          event: event.template ?? null,
          state: state.template ?? null,
          omitEmpty: isOn(form.omitEmpty),
        },
        showMysteryNames: isOn(form.showMysteryNames),
      };
    },
  });
  registerQuestion(
    dependencies,
    `/api${CONNECTIONS_PATH}/:id/format/actions/preview`,
    (form, { id = "" }) => {
      requireWebhook(findOutput(dependencies, id).config);
      return formatCheck(form);
    },
    FORM,
  );

  register(dependencies, {
    path: "live-state",
    title: "Live state",
    view: (config) => {
      const { filter, liveState, showMysteryNames, transport } = config;
      const values = liveState ?? DEFAULT_LIVE_STATE;
      const units = unitSystemNow();
      return {
        isOn: liveState !== null,
        blocked:
          transport !== "webhook"
            ? null
            : config.payloadFormat === "discord"
              ? "discord"
              : noStateTemplate(config)
                ? "no-template"
                : null,
        isFiltered: filter.tapIds !== null,
        equipment: targetTicks(dependencies, null, values.equipmentIds).equipment.boxes,
        units,
        temperatureUnit: unitLabel("temperatureChange", units),
        minPercent: measurementInput("percent", values.minPercent, units),
        minTemperature: measurementInput("temperatureChange", values.minTemperatureC, units),
        minGap: String(values.minGapSeconds),
        repeat: measurementInput("minutes", values.repeatSeconds * 1_000, units),
        showMysteryNames: transport === "webhook" ? null : showMysteryNames,
        broker:
          transport === "mqtt"
            ? {
                topicWord: config.topicWord,
                discovery: config.discovery,
                topics: liveState === null ? [] : topicsOf(dependencies, config),
              }
            : null,
        homeAssistant:
          transport === "home_assistant"
            ? {
                automation: PHONE_AUTOMATION_YAML,
                yaml: liveState === null ? null : yamlFor(dependencies, config),
              }
            : null,
      };
    },
    settings: (form, config) => {
      const others = {
        ...(config.transport === "webhook"
          ? {}
          : { showMysteryNames: isOn(form.showMysteryNames) }),
        ...(config.transport === "mqtt"
          ? { topicWord: (form.topicWord ?? "").trim(), discovery: isOn(form.discovery) }
          : {}),
      };
      if (!isOn(form.enabled)) return { liveState: null, ...others };
      const units = formUnitSystem(form);
      const current = config.liveState ?? DEFAULT_LIVE_STATE;
      const within = (
        field: keyof typeof LIVE_STATE_LIMITS,
        value: number,
        what: string,
        text: (limit: number) => string,
      ): number => {
        const [low, high] = LIVE_STATE_LIMITS[field];
        return value >= low && value <= high
          ? value
          : invalid(`${what} must be between ${text(low)} and ${text(high)}`);
      };
      const seconds = (value: number) => measurementText("seconds", value * 1_000, units);
      const minutes = (value: number) => measurementText("minutes", value * 1_000, units);
      return {
        ...others,
        liveState: {
          equipmentIds: ticked(form, "equipment", targets(dependencies).equipment),
          minPercent: within(
            "minPercent",
            measurementFromForm("percent", form.minPercent ?? "", units, current.minPercent),
            "The level change",
            (limit) => `${limit}%`,
          ),
          minTemperatureC: within(
            "minTemperatureC",
            measurementFromForm(
              "temperatureChange",
              form.minTemperature ?? "",
              units,
              current.minTemperatureC,
            ),
            "The temperature change",
            (limit) => measurementText("temperatureChange", limit, units),
          ),
          minGapSeconds: within(
            "minGapSeconds",
            (form.minGap ?? "").trim() === "" ? Number.NaN : Number(form.minGap),
            "The shortest gap",
            seconds,
          ),
          repeatSeconds: within(
            "repeatSeconds",
            measurementFromForm("minutes", form.repeat ?? "", units) / 1_000,
            "The time to repeat after",
            minutes,
          ),
        },
      };
    },
  });
}

/** Where a broker gets each state. */
function topicsOf(
  dependencies: ConnectionOutputsDependencies,
  { filter, liveState, topicWord }: Extract<OutboundConfig, { transport: "mqtt" }>,
): readonly { readonly label: string; readonly topic: string }[] {
  const { taps, equipment } = targets(dependencies);
  return [
    ...taps
      .filter(({ id, enabled }) => enabled && filter.tapIds?.includes(id) !== false)
      .map(({ id, label }) => ({ label, topic: stateTopic(topicWord, { kind: "tap", id }) })),
    ...equipment
      .filter(({ id }) => liveState?.equipmentIds.includes(id))
      .map(({ id, name }) => ({
        label: name,
        topic: stateTopic(topicWord, { kind: "equipment", id }),
      })),
    { label: "Whether Tapboard is connected", topic: statusTopic(topicWord) },
  ];
}

/** Sensors for the Taps and Equipment this Home Assistant is sent. */
function yamlFor(
  dependencies: ConnectionOutputsDependencies,
  { filter, liveState }: OutboundConfig,
): string {
  const { taps, equipment } = targets(dependencies);
  return homeAssistantYaml(
    taps.filter(({ id, enabled }) => enabled && filter.tapIds?.includes(id) !== false),
    equipment
      .filter(({ id }) => liveState?.equipmentIds.includes(id))
      .map(({ id, name, readings, inputs }) => ({
        id,
        name,
        metrics: shownMetrics({ inputs, readings }),
      })),
  );
}

function readTemplate(
  form: Form,
  kind: TemplateKind,
): { readonly template?: string | null; readonly problem?: string } {
  try {
    return { template: parseTemplate(form[`${kind}Template`] ?? "", kind) };
  } catch (error) {
    if (!(error instanceof TemplateProblem)) throw error;
    const name = kind === "event" ? "events" : "live state";
    return { problem: `The template for ${name} ${error.message}.` };
  }
}

function requireWebhook(config: OutboundConfig) {
  if (config.transport !== "webhook") throw connectionNotFound();
  return config;
}

const pretty = (template: object | null): string =>
  template === null ? "" : JSON.stringify(template, null, 2);
const savedTemplate = (template: string | null): string =>
  template === null ? "" : pretty(JSON.parse(template) as object);

function formatView(config: OutboundConfig): ReturnType<OutputPage["view"]> {
  const { payloadFormat, templates, showMysteryNames, liveState } = requireWebhook(config);
  const saved = {
    payloadFormat,
    showMysteryNames,
    eventTemplate: savedTemplate(templates.event),
    stateTemplate: savedTemplate(templates.state),
    omitEmpty: templates.omitEmpty,
  };
  return {
    ...saved,
    formats: Object.entries(PAYLOAD_FORMAT_LABELS).map(([value, label]) => ({ value, label })),
    starts: STARTING_TEMPLATES.map(({ key, label, note, event, state, omitEmpty }) => ({
      key,
      label,
      note,
      eventTemplate: pretty(event),
      stateTemplate: pretty(state),
      omitEmpty,
    })),
    maxTemplateKb: MAX_TEMPLATE_BYTES / 1_024,
    fields: TEMPLATE_FIELDS.map((field) => ({
      name: `{{${field.name}}}`,
      meaning: field.meaning,
      where:
        field.in.length === 2
          ? "Both"
          : (field.in as readonly string[])[0] === "event"
            ? "Events"
            : "Live state",
    })),
    eventSamples: EVENT_SAMPLES,
    stateSamples: STATE_SAMPLES,
    isLiveStateOn: liveState !== null,
    check: formatCheck({
      ...saved,
      showMysteryNames: String(showMysteryNames),
      omitEmpty: String(templates.omitEmpty),
    }),
  };
}

/** What the form's format makes of made-up data. Nothing is sent. */
function formatCheck(form: Form): FormatCheck {
  const payloadFormat = validatePayloadFormat(form.payloadFormat);
  const showMystery = isOn(form.showMysteryNames);
  const own = payloadFormat === "template";
  const read = { event: readTemplate(form, "event"), state: readTemplate(form, "state") };
  const templates = {
    ...NO_TEMPLATES,
    event: read.event.template ?? null,
    state: read.state.template ?? null,
    omitEmpty: isOn(form.omitEmpty),
  };
  const chosen = <Name extends SampleName>(
    options: readonly { readonly value: Name }[],
    name: string | undefined,
  ): Name => options.find(({ value }) => value === name)?.value ?? options[0]!.value;
  const samples = {
    event: chosen(EVENT_SAMPLES, form.eventSample),
    state: chosen(STATE_SAMPLES, form.stateSample),
  };
  const message = (kind: TemplateKind): string | null => {
    if (own && templates[kind] === null) return null;
    if (kind === "state" && payloadFormat === "discord") return null;
    const sample = sampleFor(samples[kind], showMystery);
    try {
      const body =
        "state" in sample
          ? formatState(sample.state, own ? templates : undefined)
          : formatEvent(sample.envelope, {
              payloadFormat,
              templates,
              showMystery,
              namesResolver: () => sample.names,
              sentence: {
                eventTypes: [],
                timeZone: "UTC",
                now: new Date(sample.envelope.occurred_at),
              },
            });
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return "This message would be too long to send.";
    }
  };
  const preview = (kind: TemplateKind, nothing: string): FormatPreview => ({
    problem: read[kind].problem ?? null,
    message: message(kind),
    nothing,
  });
  return {
    event: preview(
      "event",
      "This connection gets no events, because the template is empty or has a mistake.",
    ),
    state: preview(
      "state",
      payloadFormat === "discord"
        ? "Discord gets no live state."
        : "This connection gets no live state, because the template is empty or has a mistake.",
    ),
  };
}
