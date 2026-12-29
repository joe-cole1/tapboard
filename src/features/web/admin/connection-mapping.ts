import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { hasMapping, type ConnectionSummary, type ConnectorId } from "../../connectors/types.ts";
import {
  checkMapping,
  evaluateRow,
  MAPPED_METRICS,
  mappedInput,
  mappingFile,
  targetName,
  MAX_MAPPING_ROWS,
  parseMappingFile,
  type MappingDraft,
  type MappingRow,
  type MappingTargets,
} from "../../signals/mapping.ts";
import { canGiveNumbers, isEntityId } from "../../signals/home-assistant.ts";
import { fieldTopic, shortField, type TopicMessage } from "../../signals/mqtt.ts";
import {
  canonicalPath,
  readField,
  type MessageFields,
  type MessageFieldType,
} from "../../signals/message.ts";
import type { MappingChoices } from "../../signals/service.ts";
import { MAX_TAP_INPUTS } from "../../telemetry/types.ts";
import type { HomeAssistantEntity } from "../../outbound/transports/home-assistant.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import type {
  RegisterConnectionMappingDependencies,
  RegisterConnectionPagesDependencies,
} from "../contracts.ts";
import {
  choiceList,
  CONNECTIONS_PATH,
  connectionPath,
  ORDINALS,
  READING_LABELS,
  readingValue,
  ROLE_LABELS,
  SIGNAL_NOUNS,
} from "./connection-presentation.ts";
import { problemSentence } from "./connection-sentences.ts";
import { actor, messageLocation } from "./context.ts";
import { type AdminPageRequest, registerAdminFormPage, registerAdminGet } from "./http.ts";
import { renderAdmin } from "./layout.ts";
import { relativeTimeLabel, timestampLabel } from "./presentation.ts";
import { unitSystemOf, type UnitSystem } from "./units.ts";

const METRIC_LABELS: Readonly<Record<string, string>> = {
  total_weight: READING_LABELS.total_weight!,
  remaining_volume: "Volume left",
  fill_percentage: "Percent left",
  temperature: "Temperature",
  pressure: "Pressure",
  dispensed_volume: "Volume poured so far",
  pulses: "Pulses so far",
  pulses_delta: "Pulses per packet",
  flow_rate: "Flow rate",
};

const UNIT_LABELS: Readonly<Record<string, string>> = {
  g: "g",
  kg: "kg",
  oz: "oz",
  lb: "lb",
  ml: "mL",
  l: "L",
  us_fl_oz: "fl oz",
  us_gal: "gal",
  percent: "%",
  c: "°C",
  f: "°F",
  kpa: "kPa",
  psi: "psi",
  bar: "bar",
  l_min: "L a minute",
  ml_min: "mL a minute",
  ml_s: "mL a second",
  us_gal_min: "gal a minute",
  us_fl_oz_s: "fl oz a second",
};

/** Home Assistant's name for each unit a mapping knows. */
const HOME_ASSISTANT_UNITS: Readonly<Record<string, string>> = {
  g: "g",
  kg: "kg",
  oz: "oz",
  lb: "lb",
  mL: "ml",
  L: "l",
  "fl. oz.": "us_fl_oz",
  gal: "us_gal",
  "%": "percent",
  "°C": "c",
  "°F": "f",
  kPa: "kpa",
  psi: "psi",
  bar: "bar",
  "L/min": "l_min",
  "mL/min": "ml_min",
  "mL/s": "ml_s",
  "gal/min": "us_gal_min",
};

const TYPE_LABELS: Readonly<Record<MessageFieldType, string>> = {
  number: "Number",
  text: "Text",
  time: "Time",
  true_false: "True or false",
  empty: "Empty",
};

/** What a field is and its unit are one choice, so the page needs no script to match them. */
const METRIC_CHOICES = Object.entries(MAPPED_METRICS).map(([metric, { units }]) => ({
  label: METRIC_LABELS[metric]!,
  options: Object.keys(units).map((unit) => ({
    value: `${metric}:${unit}`,
    label:
      metric === "pulses" || metric === "pulses_delta"
        ? `${METRIC_LABELS[metric]!}, scale is ${UNIT_LABELS[unit]!} per pulse`
        : `${METRIC_LABELS[metric]!}, ${UNIT_LABELS[unit]!}`,
  })),
}));

/** What the mapping page says for each kind of connection. */
interface MappingWords {
  readonly noun: string;
  readonly list: string;
  /** The page's name before anything is mapped. */
  readonly first: string;
  readonly intro: string;
  /** What the previews use, and what to do when there is nothing yet. */
  readonly previews: string;
  readonly nothing: string;
}
const DEVICE_WORDS: MappingWords = {
  noun: "Field",
  list: "Fields",
  first: "Edit mapping",
  intro:
    "Choose what each field of the device's message is, and which Tap or Equipment it belongs to.",
  previews: "The previews use the last message. Fields left as Not used are ignored.",
  nothing:
    "Send one message from the device and reload this page to pick from its fields, or type them.",
};
const HOME_ASSISTANT_WORDS: MappingWords = {
  noun: "Sensor",
  list: "Sensors",
  first: "Choose sensors",
  intro:
    "Type part of a sensor's name and pick it, then choose what it is and which Tap or Equipment it belongs to.",
  previews: "The previews use what Home Assistant shows now.",
  nothing:
    "Tapboard isn't connected to Home Assistant now, so it can't list the sensors. You can still type an entity ID.",
};
const MQTT_WORDS: MappingWords = {
  noun: "Topic",
  list: "Topics",
  first: "Choose topics",
  intro: "Choose what each topic says, and which Tap or Equipment it belongs to.",
  previews: "The previews use the last messages. Topics left as Not used are ignored.",
  nothing:
    "Use Find topics below, or type a topic: scale/keg-1 if it sends only a number, or scale/keg-1.weight for a field of its JSON.",
};
const wordsFor = (connectorId: ConnectorId): MappingWords =>
  connectorId === "home-assistant"
    ? HOME_ASSISTANT_WORDS
    : connectorId === "mqtt"
      ? MQTT_WORDS
      : DEVICE_WORDS;

const goesTo = (row: MappingRow) =>
  `${targetName(row)} ${"equipment" in row ? SIGNAL_NOUNS[row.metric]! : mappedInput(row.metric)}`;

const shapeOf = (fields: MessageFields) =>
  [...fields].map(([field, { type }]) => ({ field, type: TYPE_LABELS[type] }));

// --- The connection's page ---

/** What the messages say and become. Values come from memory; nothing here is stored. */
export function mappingDetail(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
  now: Date,
): Record<string, unknown> {
  const { signalService, homeAssistantSensors, mqttSensors } = dependencies;
  const homeAssistant = connection.connectorId === "home-assistant";
  const mqtt = connection.connectorId === "mqtt";
  const words = wordsFor(connection.connectorId);
  const { timeZone, ...settings } = dependencies.displayService.getSettings();
  const unitSystem = unitSystemOf(settings);
  const input = homeAssistantSensors.getInput(connection.id);
  // Home Assistant's sensors arrive one by one, so what it shows now stands in for a message.
  const current = homeAssistant ? homeAssistantSensors.current(connection.id) : undefined;
  const message = homeAssistant
    ? current && { at: now.toISOString(), fields: current }
    : mqtt
      ? undefined
      : signalService.lastMessage(connection.id);
  // Each topic has a last message of its own.
  const topics = new Map(mqttSensors.latest(connection.id).map((topic) => [topic.topic, topic]));
  const messageFor = ({ field }: MappingRow): { at: string; fields: MessageFields } | undefined =>
    mqtt ? topics.get(fieldTopic(field)) : message;
  const lastValues = signalService.lastValues(connection.id);
  const time = (value: string) => ({
    datetime: value,
    label: relativeTimeLabel(value, now.toISOString(), timeZone),
  });
  const results = input.rows.map((row) => {
    const said = messageFor(row);
    return said === undefined ? undefined : evaluateRow(row, said.fields);
  });
  const missing = results.filter((result) => result?.state === "missing").length;
  const unmatched = message !== undefined && missing === input.rows.length;
  return {
    mappingHref: `${connectionPath(connection.id)}/mapping`,
    noun: words.noun,
    mappingLabel: input.rows.length === 0 ? words.first : "Edit mapping",
    nothingYet: mqtt
      ? "No topics chosen yet. A broker can give a Tap or Equipment its weight, temperature or pressure, and a Tap its flow."
      : homeAssistant
        ? "No sensors chosen yet. Home Assistant can give a Tap or Equipment its weight, temperature or pressure, and a Tap its flow."
        : connection.connectorId === "json-polling"
          ? "No answer yet."
          : "No messages yet.",
    mapped: input.rows.length > 0,
    received: message === undefined || homeAssistant ? null : time(message.at),
    missing:
      message === undefined || missing === 0 || unmatched || homeAssistant
        ? null
        : `${missing} of ${input.rows.length} mapped fields ${missing === 1 ? "wasn't" : "weren't"} in the last message.`,
    rows: input.rows.map((row, position) => {
      const result = results[position];
      const last = lastValues.get(position);
      const stored = mqtt && topics.get(fieldTopic(row.field))?.stored === true;
      const shown =
        result?.state === "ok" && !stored
          ? { input: result.input, value: result.value, at: messageFor(row)!.at }
          : result === undefined || result.state === "missing" || stored
            ? last
            : undefined;
      return {
        field: mqtt ? shortField(row.field) : row.field,
        received:
          shown !== undefined
            ? String(shown.input)
            : stored
              ? `${result?.state === "ok" ? `${result.input}, stored` : "Stored"} by the broker, not counted`
              : result?.state === "not_a_number"
                ? "Not a number"
                : result?.state === "out_of_bounds"
                  ? `${result.input}, too high or low`
                  : result === undefined
                    ? "Nothing since Tapboard started"
                    : homeAssistant
                      ? "Not in Home Assistant now"
                      : "Not in the last message",
        at: shown === undefined ? null : time(shown.at),
        becomes:
          shown === undefined
            ? null
            : readingValue({ metric: row.metric, value: shown.value }, unitSystem),
        goesTo: goesTo(row),
      };
    }),
    // Names and types only: with nothing mapped to them, the values mean nothing yet.
    shape: message !== undefined && unmatched && !homeAssistant ? shapeOf(message.fields) : null,
  };
}

// --- Edit mapping ---

interface FormRow {
  readonly field: string;
  readonly is: string;
  readonly scale: string;
  readonly offset: string;
  /** `tap:1`, or `equipment:` and its name. */
  readonly belongs: string;
}

const byLabel = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const EMPTY_ROWS = 2;
/** Five fields and an answer a row, plus the ones around them; escaping can triple a field name. */
const MAPPING_FORM = { maxBytes: 65_536, maxFields: 6 * MAX_MAPPING_ROWS + 10 };

function rowsFromForm(form: Readonly<Record<string, string>>): readonly FormRow[] {
  return Array.from({ length: MAX_MAPPING_ROWS }, (_, index) => index)
    .filter((index) => form[`row_${index}_field`] !== undefined)
    .map((index) => ({
      field: form[`row_${index}_field`]!,
      is: form[`row_${index}_is`] ?? "",
      scale: form[`row_${index}_scale`] ?? "",
      offset: form[`row_${index}_offset`] ?? "",
      belongs: form[`row_${index}_belongs`] ?? "",
    }));
}

const TAP = "tap:";
const EQUIPMENT = "equipment:";

const draftRow = ({ is, belongs, ...row }: FormRow) => {
  const [metric = "", unit = ""] = is.split(":");
  return {
    ...row,
    metric,
    unit,
    tap: belongs.startsWith(TAP)
      ? belongs.slice(TAP.length)
      : belongs.startsWith("line:") || belongs === "unbound"
        ? belongs
        : "",
    equipment: belongs.startsWith(EQUIPMENT) ? belongs.slice(EQUIPMENT.length) : "",
  };
};

const formRow = ({
  metric,
  unit,
  tap,
  equipment,
  ...row
}: MappingDraft["rows"][number]): FormRow => ({
  ...row,
  is: `${metric}:${unit}`,
  belongs:
    equipment !== ""
      ? `${EQUIPMENT}${equipment}`
      : tap.startsWith("line:") || tap === "unbound"
        ? tap
        : `${TAP}${tap}`,
});

interface MappingForm {
  readonly timeField: string;
  readonly rows: readonly FormRow[];
  readonly revision: string;
  /** The JSON view's text, when it isn't simply the mapping in the form. */
  readonly json?: string;
  /** What the operator chose for each job another connection has, by its key. */
  readonly taken?: MappingChoices["taken"];
  /** Why the last thing asked for wasn't done. */
  readonly error?: string;
  /** The filter to find topics with. */
  readonly topicFilter?: string;
}

/** What a mapping can choose from, and what each field says now. */
interface Offered {
  readonly fields: MessageFields | undefined;
  /** Topics whose last message the broker had stored; undefined for any other connection. */
  readonly storedTopics?: ReadonlySet<string>;
  /** Home Assistant's own words for its entities; undefined for any other connection. */
  readonly entities?: ReadonlyMap<string, HomeAssistantEntity>;
}

const entityLabel = ({ id, name, state, unit }: HomeAssistantEntity): string =>
  `${name || id}, ${unit === "" ? state : `${state} ${unit}`}`;

/** Says so when Home Assistant's unit isn't the one chosen and no scale converts it. */
function unitWarning(row: MappingRow, unit: string | undefined): string {
  return unit === undefined ||
    unit === "" ||
    row.metric === "pulses" ||
    row.scale !== 1 ||
    HOME_ASSISTANT_UNITS[unit] === row.unit
    ? ""
    : ` Home Assistant gives this in ${unit}.`;
}

function rowPreview(
  row: FormRow,
  { fields, entities, storedTopics }: Offered,
  targets: MappingTargets,
  unitSystem: UnitSystem,
): string {
  const { mapping } = checkMapping({ timeField: "", rows: [draftRow(row)] }, targets);
  const [checked] = mapping?.rows ?? [];
  if (checked === undefined || fields === undefined) return "";
  if (entities?.get(checked.field)?.fromTapboard)
    return "This shows what Tapboard itself sends to Home Assistant, so it can't be used.";
  const warning = unitWarning(checked, entities?.get(checked.field)?.unit);
  const result = evaluateRow(checked, fields);
  switch (result.state) {
    case "missing":
      if (storedTopics !== undefined) return "Nothing heard from it yet.";
      return entities === undefined ? "Not in the last message." : "Not in Home Assistant.";
    case "not_a_number":
      return entities === undefined
        ? "Not a number in the last message."
        : `Home Assistant has no number for it now.${warning}`;
    case "out_of_bounds":
      return `${result.input} is higher or lower than Tapboard accepts for this.`;
    case "ok":
      return `${result.input} → ${readingValue({ metric: checked.metric, value: result.value }, unitSystem)} → ${goesTo(checked)}${storedTopics?.has(fieldTopic(checked.field)) ? ". The broker had stored this message, so Tapboard waits for the next one." : warning === "" ? "" : `.${warning}`}`;
  }
}

export function registerConnectionMapping(
  dependencies: RegisterConnectionMappingDependencies,
): void {
  const {
    signalService,
    homeAssistantSensors,
    mqttSensors,
    connectionService,
    equipmentService,
    tapService,
  } = dependencies;
  const mappingPath = `${CONNECTIONS_PATH}/:id/mapping`;
  const pathOf = (params: Readonly<Record<string, string>>) =>
    `${connectionPath(params.id ?? "")}/mapping`;

  const activeTaps = () =>
    tapService
      .listTaps()
      .filter((tap) => tap.retiredAt === null)
      .map((tap) => tap.tapNumber)
      .sort((left, right) => left - right);

  const targetsNow = (): MappingTargets => ({
    tapNumbers: new Set(activeTaps()),
    equipmentNames: new Set(equipmentService.list().map(({ name }) => name)),
  });

  /** What a new row belongs to until someone chooses. */
  const firstTarget = ({ tapNumbers, equipmentNames }: MappingTargets): string => {
    const [tap] = tapNumbers;
    const [name] = equipmentNames;
    return tap !== undefined ? `${TAP}${tap}` : name === undefined ? "" : `${EQUIPMENT}${name}`;
  };

  /** The connection, if it can still be mapped. */
  const mappable = (id: string): ConnectionSummary => {
    const connection = connectionService.get(id);
    if (!hasMapping(connection.connectorId) || connection.removed)
      throw new ApplicationError({
        category: "not_found",
        code: "connections.not_found",
        clientMessage: "Connection not found.",
      });
    return connection;
  };

  const isHomeAssistant = (id: string) =>
    connectionService.get(id).connectorId === "home-assistant";
  const isMqtt = (id: string) => connectionService.get(id).connectorId === "mqtt";

  /** What each topic last said: the ones just found, then the ones that are read. */
  const heard = (id: string): readonly TopicMessage[] => [
    ...new Map(
      [...(mqttSensors.found(id) ?? []), ...mqttSensors.latest(id)].map((message) => [
        message.topic,
        message,
      ]),
    ).values(),
  ];
  const topicFields = (id: string): MessageFields =>
    new Map(heard(id).flatMap(({ fields }) => [...fields]));

  const savedForm = (id: string): MappingForm => {
    const { timeField, rows, revision } = homeAssistantSensors.getInput(id);
    return {
      timeField: timeField ?? "",
      rows: rows.map((row) => ({
        field: isMqtt(id) ? shortField(row.field) : row.field,
        is: `${row.metric}:${row.unit}`,
        scale: String(row.scale),
        offset: String(row.offset),
        belongs:
          "equipment" in row
            ? `${EQUIPMENT}${row.equipment}`
            : "unbound" in row
              ? "unbound"
              : `${row.line ? "line:" : TAP}${row.tapNumber}`,
      })),
      revision,
    };
  };

  /** Adds ready rows for the numbers the last message has and the mapping doesn't use yet. */
  const withSuggestions = (id: string, form: MappingForm): MappingForm => {
    const used = new Set(
      [form.timeField, ...form.rows.map((row) => row.field)].map((field) => canonicalPath(field)),
    );
    const belongs = firstTarget(targetsNow());
    const ready = [
      ...(isMqtt(id) ? topicFields(id) : (signalService.lastMessage(id)?.fields ?? [])),
    ]
      .filter(([field, { type }]) => type === "number" && !used.has(field))
      .slice(0, Math.max(0, MAX_MAPPING_ROWS - EMPTY_ROWS - form.rows.length))
      .map(([field]) => ({
        field: isMqtt(id) ? shortField(field) : field,
        is: "",
        scale: "",
        offset: "",
        belongs,
      }));
    return { ...form, rows: [...form.rows, ...ready] };
  };

  const offered = async (id: string): Promise<Offered> => {
    if (isMqtt(id)) {
      const fields = topicFields(id);
      const stored = heard(id).filter((message) => message.stored);
      return {
        fields: fields.size === 0 ? undefined : fields,
        storedTopics: new Set(stored.map(({ topic }) => topic)),
      };
    }
    if (!isHomeAssistant(id)) return { fields: signalService.lastMessage(id)?.fields };
    const entities = await homeAssistantSensors.entities(id);
    return {
      entities: entities ?? new Map(),
      fields: entities && new Map([...entities].map(([key, { state }]) => [key, readField(state)])),
    };
  };

  /** Unused rows are dropped, so a problem is moved back to the row the operator sees. */
  const check = (id: string, { timeField, rows }: Pick<MappingForm, "timeField" | "rows">) => {
    const used = [...rows.entries()].filter(([, row]) => row.is !== "");
    const { mapping, problems } = checkMapping(
      { timeField, rows: used.map(([, row]) => draftRow(row)) },
      targetsNow(),
    );
    const notEntities = isHomeAssistant(id)
      ? used.flatMap(([, { field }], row) =>
          field.trim() === "" || isEntityId(field.trim())
            ? []
            : [
                {
                  row,
                  setting: "field" as const,
                  message: "Enter an entity ID, such as sensor.keg_1_weight.",
                },
              ],
        )
      : [];
    return {
      mapping: notEntities.length > 0 ? undefined : mapping,
      problems: [...problems, ...notEntities].map((problem) => ({
        ...problem,
        row: problem.row === null ? null : used[problem.row]![0],
      })),
    };
  };

  const render = async (
    page: Omit<AdminPageRequest, "params">,
    id: string,
    form: MappingForm,
  ): Promise<void> => {
    mappable(id);
    const offer = await offered(id);
    // It may have been removed while Home Assistant answered.
    const connection = mappable(id);
    const { fields, entities } = offer;
    const words = wordsFor(connection.connectorId);
    const mqtt = connection.connectorId === "mqtt";
    const found = mqtt ? mqttSensors.found(id) : undefined;
    const { timeZone, ...settings } = dependencies.displayService.getSettings();
    const unitSystem = unitSystemOf(settings);
    const targets = targetsNow();
    const { mapping, problems } = check(id, form);
    const empty = { field: "", is: "", scale: "", offset: "", belongs: firstTarget(targets) };
    const rows = [
      ...form.rows,
      ...Array.from(
        {
          length: Math.min(
            Math.max(0, EMPTY_ROWS - form.rows.filter((row) => row.field.trim() === "").length),
            MAX_MAPPING_ROWS - form.rows.length,
          ),
        },
        () => empty,
      ),
    ];
    const timePath = canonicalPath(form.timeField);
    const time = timePath === null ? undefined : fields?.get(timePath);
    const taken = mapping === undefined ? [] : signalService.takenRoles(id, mapping);
    const problemsFor = (row: number | null) =>
      problems.filter((problem) => problem.row === row).map((problem) => problem.message);
    const title =
      homeAssistantSensors.getInput(id).rows.length === 0 ? words.first : "Edit mapping";
    renderAdmin(
      dependencies,
      page.response,
      page.request,
      page.context,
      "/admin/connection-mapping",
      title,
      connectionPath(id),
      {
        documentTitle: `${connection.name} · ${title}`,
        breadcrumbParents: [{ label: connection.name, href: connectionPath(id) }],
        action: `${connectionPath(id)}/mapping`,
        back: connectionPath(id),
        error: form.error ?? null,
        revision: form.revision,
        timeField: form.timeField,
        timeProblems: problemsFor(null),
        timePreview:
          timePath === null || fields === undefined
            ? ""
            : time === undefined || time.type === "empty"
              ? "Not in the last message. Tapboard then uses the time it arrived."
              : time.timeMs === null
                ? "Tapboard can't read this as a time, so it would refuse the message."
                : `Reads as ${timestampLabel(new Date(time.timeMs).toISOString(), timeZone)}`,
        rows: rows.map((row, index) => ({
          ...row,
          index,
          problems: problemsFor(index),
          preview: problemsFor(index).length > 0 ? "" : rowPreview(row, offer, targets, unitSystem),
        })),
        choices: METRIC_CHOICES,
        belongs: [
          {
            label: "Taps",
            options: [...targets.tapNumbers].map((tap) => ({
              value: `${TAP}${tap}`,
              label: `Tap ${tap}`,
            })),
          },
          {
            label: "Lines",
            options: [...targets.tapNumbers].map((tap) => ({
              value: `line:${tap}`,
              label: `Tap ${tap} line`,
            })),
          },
          {
            label: "Equipment",
            options: [...targets.equipmentNames].map((name) => ({
              value: `${EQUIPMENT}${name}`,
              label: name,
            })),
          },
          { label: "Discovery", options: [{ value: "unbound", label: "Unbound" }] },
        ].filter(({ options }) => options.length > 0),
        homeAssistant: entities !== undefined,
        words,
        finder: mqtt
          ? {
              filter: form.topicFilter ?? "",
              found:
                found?.map(({ topic, stored, fields: said }) => ({
                  topic,
                  stored,
                  fields: [...said].map(([field, { type, number }]) => ({
                    field: shortField(field),
                    // Text could be private; numbers are what the page is for.
                    says: type === "number" ? String(number) : TYPE_LABELS[type],
                  })),
                })) ?? null,
            }
          : null,
        fieldNames:
          entities === undefined
            ? [...(fields?.keys() ?? [])].map((field) => ({
                value: mqtt ? shortField(field) : field,
                label: "",
              }))
            : [...entities.values()]
                .filter(canGiveNumbers)
                .map((entity) => ({ value: entity.id, label: entityLabel(entity) }))
                .sort((left, right) => byLabel.compare(left.label, right.label)),
        hasMessage: fields !== undefined,
        taken: taken.map(({ key, tapNumber, role, sourceNames }) => ({
          name: `taken_${key}`,
          text: `Tap ${tapNumber} gets its ${ROLE_LABELS[role]} from ${choiceList(sourceNames)} now.`,
          answer: form.taken?.[key] ?? "",
          answers: [
            ...(sourceNames.length < MAX_TAP_INPUTS
              ? [{ value: "add", label: `Add this as ${ORDINALS[sourceNames.length]!} choice` }]
              : []),
            { value: "instead", label: "Use this one instead" },
          ],
        })),
        jsonOpen: form.json !== undefined,
        json: form.json ?? (mapping === undefined ? "" : mappingFile(mapping)),
      },
    );
  };

  registerAdminGet(dependencies, mappingPath, async (request, response, context, params) => {
    const id = params.id ?? "";
    mappable(id);
    await render({ request, response, context }, id, withSuggestions(id, savedForm(id)));
  });

  registerAdminGet(dependencies, `${mappingPath}.json`, (_request, response, _context, params) => {
    mappable(params.id ?? "");
    const { timeField, rows } = homeAssistantSensors.getInput(params.id ?? "");
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-disposition": 'attachment; filename="mapping.json"',
    });
    response.end(mappingFile({ timeField, rows }));
  });

  const posted = (form: Readonly<Record<string, string>>): MappingForm => ({
    timeField: form.timeField ?? "",
    rows: rowsFromForm(form),
    revision: form.revision ?? "",
    topicFilter: form.topicFilter ?? "",
    taken: Object.fromEntries(
      Object.entries(form).flatMap(([name, answer]) =>
        name.startsWith("taken_") && (answer === "add" || answer === "instead")
          ? [[name.slice("taken_".length), answer]]
          : [],
      ),
    ),
  });

  registerAdminFormPage(dependencies, `${mappingPath}/preview`, {
    returnPath: pathOf,
    failure: "The mapping could not be previewed.",
    readFormOptions: MAPPING_FORM,
    act: posted,
    page: (form, page) => render(page, page.params.id ?? "", form),
  });

  registerAdminFormPage(dependencies, `${mappingPath}/find`, {
    returnPath: pathOf,
    failure: "The topics could not be found.",
    readFormOptions: MAPPING_FORM,
    act: (values, _context, params): MappingForm => {
      if (mappable(params.id ?? "").connectorId !== "mqtt")
        throw new ApplicationError({
          category: "not_found",
          code: "connections.not_found",
          clientMessage: "Connection not found.",
        });
      return posted(values);
    },
    page: async (form, page) => {
      const id = page.params.id ?? "";
      // What was found takes the place of the empty rows.
      const usedRows = form.rows.filter(({ field, is }) => field.trim() !== "" || is !== "");
      let error: string | undefined;
      try {
        const result = await mqttSensors.findTopics(id, (form.topicFilter ?? "").trim());
        if (result.outcome === "changed") error = "The settings changed meanwhile. Try again.";
        if (result.outcome === "problem") error = `Nothing found. ${problemSentence(result.code)}.`;
      } catch (thrown) {
        if (!isApplicationError(thrown)) throw thrown;
        error = thrown.clientMessage;
      }
      const next =
        error === undefined ? withSuggestions(id, { ...form, rows: usedRows }) : { ...form, error };
      await render(page, id, next);
    },
  });

  registerAdminFormPage(dependencies, `${mappingPath}/load`, {
    returnPath: pathOf,
    failure: "The mapping could not be loaded.",
    readFormOptions: MAPPING_FORM,
    act: (form, _context, params): MappingForm => {
      const id = params.id ?? "";
      const json = form.mapping ?? "";
      try {
        const draft = parseMappingFile(json);
        if (draft.timeField !== "" && isHomeAssistant(id))
          throw new ApplicationError({
            category: "validation",
            code: "signals.time_not_supported",
            clientMessage:
              "Home Assistant's values are always the current ones, so leave out time_field.",
          });
        return withSuggestions(id, {
          timeField: draft.timeField,
          rows: draft.rows.map(formRow),
          revision: homeAssistantSensors.getInput(id).revision,
          json,
        });
      } catch (error) {
        if (!isApplicationError(error) || error.category !== "validation") throw error;
        return {
          ...savedForm(id),
          json,
          error: `Not loaded. ${error.clientMessage}`,
        };
      }
    },
    page: (form, page) => render(page, page.params.id ?? "", form),
  });

  registerAdminFormPage(dependencies, mappingPath, {
    returnPath: pathOf,
    failure: "The mapping could not be saved.",
    readFormOptions: MAPPING_FORM,
    act: (values, context, params): MappingForm | null => {
      const id = params.id ?? "";
      const form = posted(values);
      const connection = mappable(id);
      const { mapping } = check(id, form);
      if (mapping === undefined)
        return { ...form, error: "Not saved. Fix what is marked below and save again." };
      try {
        const choices = { revision: form.revision, taken: form.taken ?? {} };
        if (connection.connectorId === "home-assistant")
          homeAssistantSensors.saveMapping(connection, mapping, choices, actor(context));
        else if (connection.connectorId === "mqtt")
          mqttSensors.saveMapping(connection, mapping, choices, actor(context));
        else signalService.saveMapping(id, mapping, choices, actor(context));
        return null;
      } catch (error) {
        if (!isApplicationError(error) || error.category !== "conflict") throw error;
        return {
          ...form,
          // The next save is made knowing about the change this one ran into.
          revision: homeAssistantSensors.getInput(id).revision,
          error: `Not saved. ${error.clientMessage}`,
        };
      }
    },
    page: async (form, page) => {
      const id = page.params.id ?? "";
      if (form === null)
        redirect(page.response, messageLocation(connectionPath(id), "notice", "Mapping saved."));
      else await render(page, id, form);
    },
  });
}
