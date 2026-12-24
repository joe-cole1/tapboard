import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import type { ConnectionSummary } from "../../connectors/types.ts";
import { EQUIPMENT_METRICS } from "../../equipment/types.ts";
import type { DestinationFilter } from "../../outbound/filter.ts";
import { homeAssistantYaml } from "../../outbound/home-assistant-yaml.ts";
import {
  DEFAULT_LIVE_STATE,
  LIVE_STATE_LIMITS,
  validatePayloadFormat,
} from "../../outbound/outbound-validation.ts";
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
import { CONNECTIONS_PATH, connectionPath } from "./connection-presentation.ts";
import { eventLabel } from "./connection-sentences.ts";
import { messageLocation } from "./context.ts";
import { type AdminPageRequest, registerAdminFormPage, registerAdminGet } from "./http.ts";
import { renderAdmin } from "./layout.ts";
import { relativeTimeLabel } from "./presentation.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  measurementText,
  unitLabel,
  unitSystemOf,
} from "./units.ts";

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

function outputNotFound(): ApplicationError {
  return new ApplicationError({
    category: "not_found",
    code: "connections.not_found",
    clientMessage: "Connection not found.",
  });
}

/** Taps and Equipment that can be chosen, in the order Admin shows them. */
function targets({
  tapService,
  equipmentService,
}: Pick<ConnectionOutputsDependencies, "tapService" | "equipmentService">) {
  return {
    taps: tapService
      .listTaps()
      .filter((tap) => !tap.isRetired)
      .sort((left, right) => left.tapNumber - right.tapNumber)
      .map(({ id, tapNumber, name, enabled }) => ({
        id,
        tapNumber,
        enabled,
        label: name === null || name === "" ? `Tap ${tapNumber}` : `Tap ${tapNumber}: ${name}`,
      })),
    equipment: equipmentService.list(),
  };
}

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
  ];
}

// --- The pages ---

interface OutputPage {
  readonly path: string;
  readonly title: string;
  readonly view: string;
  /** What the page shows for these fields. */
  readonly data: (
    destination: OutboundDestination,
    config: OutboundConfig,
    form: Form,
  ) => Readonly<Record<string, unknown>>;
  /** The saved settings as form fields. */
  readonly saved: (config: OutboundConfig) => Form;
  /** Throws a validation error for what can't be saved. */
  readonly settings: (form: Form, config: OutboundConfig) => OutboundSettingsInput;
  /** For a page with a preview: fields a button fills in. */
  readonly preview?: (form: Form) => Form;
}

function register(dependencies: RegisterConnectionOutputsDependencies, page: OutputPage): void {
  const { connectionService, outboundService } = dependencies;
  const path = `${CONNECTIONS_PATH}/:id/${page.path}`;
  const pathOf = (params: Form) => `${connectionPath(params.id ?? "")}/${page.path}`;
  /** A destination that can still be changed; the add form's address is not one. */
  const find = (id: string) => {
    const connection = connectionService.get(id);
    const destination = outboundService?.get(id);
    const config = destination?.currentVersion?.config;
    if (connection.removed || destination === undefined || config === undefined)
      throw outputNotFound();
    if (page.path === "format" && config.transport !== "webhook") throw outputNotFound();
    return { connection, destination, config, revision: destination.currentVersion!.id };
  };
  const render = (
    { request, response, context }: Omit<AdminPageRequest, "params">,
    id: string,
    form: Form | undefined,
    error: string | null,
  ): void => {
    const { connection, destination, config, revision } = find(id);
    const base = connectionPath(id);
    const fields = form ?? page.saved(config);
    renderAdmin(dependencies, response, request, context, page.view, page.title, base, {
      documentTitle: `${connection.name} · ${page.title}`,
      breadcrumbParents: [{ label: connection.name, href: base }],
      action: `${base}/${page.path}`,
      back: base,
      error,
      revision: form?.revision ?? revision,
      form: fields,
      ...page.data(destination, config, fields),
    });
  };

  registerAdminGet(dependencies, path, (request, response, context, params) =>
    render({ request, response, context }, params.id ?? "", undefined, null),
  );
  registerAdminFormPage(dependencies, path, {
    returnPath: pathOf,
    failure: "The settings could not be saved.",
    readFormOptions: FORM,
    act: (form, _context, params): { readonly form: Form; readonly error: string } | null => {
      const { destination, config, revision } = find(params.id ?? "");
      if (form.revision !== revision)
        return {
          // The next save is made knowing about the change this one ran into.
          form: { ...form, revision },
          error:
            "Not saved. The settings of this connection changed since you opened this page. Check them and save again.",
        };
      try {
        outboundService!.updateSettings(destination.id, page.settings(form, config));
        return null;
      } catch (error) {
        if (!isApplicationError(error) || error.category !== "validation") throw error;
        return { form, error: `Not saved. ${error.clientMessage.replace(/\.?$/u, ".")}` };
      }
    },
    page: (failed, request) => {
      const id = request.params.id ?? "";
      if (failed === null)
        redirect(
          request.response,
          messageLocation(connectionPath(id), "notice", `${page.title} saved.`),
        );
      else render(request, id, failed.form, failed.error);
    },
  });
  const { preview } = page;
  if (preview !== undefined)
    registerAdminFormPage(dependencies, `${path}/preview`, {
      returnPath: pathOf,
      failure: "The preview could not be made.",
      readFormOptions: FORM,
      act: preview,
      page: (form, request) => render(request, request.params.id ?? "", form, null),
    });
}

const invalid = (message: string): never => {
  throw new ApplicationError({
    category: "validation",
    code: "outbound.invalid_input",
    clientMessage: message,
  });
};

/** The ticked boxes of a list: their fields are named after what they stand for. */
const ticked = (form: Form, prefix: string, all: readonly { readonly id: string }[]) =>
  all.filter(({ id }) => form[`${prefix}_${id}`] === "on").map(({ id }) => id);
const ticks = (prefix: string, ids: readonly string[]): Form =>
  Object.fromEntries(ids.map((id) => [`${prefix}_${id}`, "on"]));

export function registerConnectionOutputs(
  dependencies: RegisterConnectionOutputsDependencies,
): void {
  const unitSystemNow = () => unitSystemOf(dependencies.displayService.getSettings());
  const boxes = () => {
    const { taps, equipment } = targets(dependencies);
    return {
      taps: taps.map(({ id, label }) => ({ name: `tap_${id}`, label })),
      equipment: equipment.map(({ id, name }) => ({ name: `equipment_${id}`, label: name })),
    };
  };

  register(dependencies, {
    path: "filter",
    title: "Filter",
    view: "/admin/connection-filter",
    data: () => ({ ...boxes(), severities: SEVERITIES }),
    saved: ({ filter: { tapIds, equipmentIds, minSeverity } }) => ({
      taps: tapIds === null ? "all" : "chosen",
      ...ticks("tap", tapIds ?? []),
      equipment: equipmentIds === null ? "all" : "chosen",
      ...ticks("equipment", equipmentIds ?? []),
      minSeverity: minSeverity ?? "",
    }),
    settings: (form) => {
      const { taps, equipment } = targets(dependencies);
      const chosen = (field: "taps" | "equipment"): boolean => {
        if (form[field] !== "all" && form[field] !== "chosen")
          invalid(`Choose which ${field === "taps" ? "Taps" : "Equipment"} it gets.`);
        return form[field] === "chosen";
      };
      const severity = SEVERITIES.find(({ value }) => value === (form.minSeverity ?? ""));
      return {
        filter: {
          tapIds: chosen("taps") ? ticked(form, "tap", taps) : null,
          equipmentIds: chosen("equipment") ? ticked(form, "equipment", equipment) : null,
          minSeverity: (severity ?? invalid("Choose which warnings it gets.")).value || null,
        },
      };
    },
  });

  register(dependencies, {
    path: "format",
    title: "Message format",
    view: "/admin/connection-format",
    data: formatData,
    saved: (config) => {
      if (config.transport !== "webhook") throw outputNotFound();
      const { payloadFormat, templates, showMysteryNames } = config;
      const pretty = (template: string | null) =>
        template === null ? "" : JSON.stringify(JSON.parse(template), null, 2);
      return {
        payloadFormat,
        eventTemplate: pretty(templates.event),
        stateTemplate: pretty(templates.state),
        ...(templates.omitEmpty ? { omitEmpty: "on" } : {}),
        ...(showMysteryNames ? { showMysteryNames: "on" } : {}),
      };
    },
    settings: (form) => {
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
          omitEmpty: form.omitEmpty === "on",
        },
        showMysteryNames: form.showMysteryNames === "on",
      };
    },
    preview: (form) => {
      const start = STARTING_TEMPLATES.find(({ key }) => key === form.start);
      if (start === undefined) return form;
      const pretty = (template: object | null) =>
        template === null ? "" : JSON.stringify(template, null, 2);
      const { omitEmpty: _omitEmpty, ...rest } = form;
      return {
        ...rest,
        payloadFormat: "template",
        eventTemplate: pretty(start.event),
        stateTemplate: pretty(start.state),
        ...(start.omitEmpty ? { omitEmpty: "on" } : {}),
      };
    },
  });

  register(dependencies, {
    path: "live-state",
    title: "Live state",
    view: "/admin/connection-live-state",
    data: (_destination, config, form) => {
      const system = form.units === "us" || form.units === "metric" ? form.units : unitSystemNow();
      const homeAssistant = config.transport === "home_assistant";
      return {
        equipment: boxes().equipment,
        homeAssistant,
        units: system,
        temperatureUnit: unitLabel("temperatureChange", system),
        discord: !homeAssistant && config.payloadFormat === "discord",
        noTemplate: !homeAssistant && noStateTemplate(config),
        filtered: config.filter.tapIds !== null,
        yaml: homeAssistant && config.liveState !== null ? yamlFor(dependencies, config) : null,
      };
    },
    saved: ({ liveState, showMysteryNames }) => {
      const values = liveState ?? DEFAULT_LIVE_STATE;
      const units = unitSystemNow();
      return {
        ...(liveState === null ? {} : { enabled: "on" }),
        ...ticks("equipment", values.equipmentIds),
        units,
        minPercent: measurementInput("percent", values.minPercent, units),
        minTemperature: measurementInput("temperatureChange", values.minTemperatureC, units),
        minGap: String(values.minGapSeconds),
        repeat: measurementInput("minutes", values.repeatSeconds * 1_000, units),
        ...(showMysteryNames ? { showMysteryNames: "on" } : {}),
      };
    },
    settings: (form, config) => {
      const mystery =
        config.transport === "home_assistant"
          ? { showMysteryNames: form.showMysteryNames === "on" }
          : {};
      if (form.enabled !== "on") return { liveState: null, ...mystery };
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
        ...mystery,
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
        metrics: EQUIPMENT_METRICS.filter(
          (metric) => inputs.has(metric) || readings.some((reading) => reading.metric === metric),
        ),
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

function formatData(
  _destination: OutboundDestination,
  config: OutboundConfig,
  form: Form,
): Readonly<Record<string, unknown>> {
  const payloadFormat = validatePayloadFormat(form.payloadFormat);
  const showMystery = form.showMysteryNames === "on";
  const omitEmpty = form.omitEmpty === "on";
  const own = payloadFormat === "template";
  const read = { event: readTemplate(form, "event"), state: readTemplate(form, "state") };
  const templates = {
    ...NO_TEMPLATES,
    event: read.event.template ?? null,
    state: read.state.template ?? null,
    omitEmpty,
  };
  const chosen = <Name extends SampleName>(
    options: readonly { readonly value: Name; readonly label: string }[],
    name: string | undefined,
  ): Name => options.find(({ value }) => value === name)?.value ?? options[0]!.value;
  const eventSample = chosen(EVENT_SAMPLES, form.eventSample);
  const stateSample = chosen(STATE_SAMPLES, form.stateSample);
  const preview = (kind: TemplateKind): string | null => {
    if (own && templates[kind] === null) return null;
    if (kind === "state" && payloadFormat === "discord") return null;
    const sample = sampleFor(kind === "event" ? eventSample : stateSample, showMystery);
    try {
      const body =
        "state" in sample
          ? formatState(sample.state, own ? templates : undefined)
          : formatEvent(sample.envelope, {
              payloadFormat,
              templates,
              showMystery,
              namesResolver: () => sample.names,
              contextResolver: () => {
                const { tap, beverage, equipment } = sample.names;
                const title = equipment?.name ?? beverage?.name;
                return {
                  ...(tap === null ? {} : { tapNumber: tap.number }),
                  ...(title === undefined ? {} : { title }),
                };
              },
            });
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return "This message would be too long to send.";
    }
  };
  return {
    formats: Object.entries(PAYLOAD_FORMAT_LABELS).map(([value, label]) => ({ value, label })),
    payloadFormat,
    problems: { event: read.event.problem ?? null, state: read.state.problem ?? null },
    previews: { event: preview("event"), state: preview("state") },
    eventSamples: EVENT_SAMPLES,
    stateSamples: STATE_SAMPLES,
    samples: { event: eventSample, state: stateSample },
    liveStateOn: config.liveState !== null,
    starts: STARTING_TEMPLATES.map(({ key, label, note }) => ({ key, label, note })),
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
  };
}
