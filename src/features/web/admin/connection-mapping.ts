import { ApplicationError } from "../../../shared/errors.ts";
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
  type MessageField,
  type MessageFields,
  type MessageFieldType,
} from "../../signals/message.ts";
import type { MappingChoices } from "../../signals/service.ts";
import { MAX_TAP_INPUTS } from "../../telemetry/types.ts";
import type { HomeAssistantEntity } from "../../outbound/transports/home-assistant.ts";
import type {
  LatestView,
  LoadedMapping,
  MappingCheck,
  MappingFormRow,
  MappingView,
  ReceivedField,
} from "../../../shared/web/admin-connections.ts";
import type {
  RegisterConnectionMappingDependencies,
  RegisterConnectionPagesDependencies,
} from "../contracts.ts";
import {
  choiceList,
  CONNECTIONS_PATH,
  connectionNotFound,
  connectionPath,
  ORDINALS,
  READING_LABELS,
  readingValue,
  ROLE_LABELS,
  SIGNAL_NOUNS,
} from "./connection-presentation.ts";
import { problemSentence } from "./connection-sentences.ts";
import { actor } from "./context.ts";
import { invalidForm } from "./forms.ts";
import { registerAdminGet } from "./http.ts";
import { relativeTimeLabel, timestampLabel } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { unitSystemOf, type UnitSystem } from "./units.ts";
import { registerFormAction, registerQuestion, registerView, requireRevision } from "./views.ts";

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

/** What a field is and its unit are one choice, so they always match. */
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
  nothing: "Send one message from the device to pick from its fields, or type them.",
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
): LatestView {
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
    noun: words.noun,
    mapping: {
      label: input.rows.length === 0 ? words.first : "Edit mapping",
      href: `${connectionPath(connection.id)}/mapping`,
    },
    nothingYet: mqtt
      ? "No topics chosen yet. A broker can give a Tap or Equipment its weight, temperature or pressure, and a Tap its flow."
      : homeAssistant
        ? "No sensors chosen yet. Home Assistant can give a Tap or Equipment its weight, temperature or pressure, and a Tap its flow."
        : connection.connectorId === "json-polling"
          ? "No answer yet."
          : "No messages yet.",
    isMapped: input.rows.length > 0,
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

const byLabel = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Five fields and an answer a row, plus the ones around them; escaping can triple a field name. */
const MAPPING_FORM = {
  form: { maxBytes: 65_536, maxFields: 6 * MAX_MAPPING_ROWS + 10 },
  maxBytes: 65_536,
};

function rowsFromForm(form: Readonly<Record<string, string>>): readonly MappingFormRow[] {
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

const draftRow = ({ is, belongs, ...row }: MappingFormRow) => {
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
}: MappingDraft["rows"][number]): MappingFormRow => ({
  ...row,
  is: `${metric}:${unit}`,
  belongs:
    equipment !== ""
      ? `${EQUIPMENT}${equipment}`
      : tap.startsWith("line:") || tap === "unbound"
        ? tap
        : `${TAP}${tap}`,
});

/** The mapping as the form has it, saved or not. */
interface MappingForm {
  readonly timeField: string;
  readonly rows: readonly MappingFormRow[];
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
    row.metric === "pulses_delta" ||
    row.scale !== 1 ||
    HOME_ASSISTANT_UNITS[unit] === row.unit
    ? ""
    : ` Home Assistant gives this in ${unit}.`;
}

function rowPreview(
  row: MappingFormRow,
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
    if (!hasMapping(connection.connectorId) || connection.removed) throw connectionNotFound();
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
    const { timeField, rows } = homeAssistantSensors.getInput(id);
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
    };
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
  const checked = (id: string, { timeField, rows }: MappingForm) => {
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

  /** What the form would do, with what the last message says. */
  const check = (id: string, form: MappingForm, offer: Offered): MappingCheck => {
    const { fields } = offer;
    const { timeZone, ...settings } = dependencies.displayService.getSettings();
    const unitSystem = unitSystemOf(settings);
    const targets = targetsNow();
    const { mapping, problems } = checked(id, form);
    const problemsFor = (row: number | null) =>
      problems.filter((problem) => problem.row === row).map((problem) => problem.message);
    const timePath = canonicalPath(form.timeField);
    const time = timePath === null ? undefined : fields?.get(timePath);
    return {
      rows: form.rows.map((row, index) => {
        const found = problemsFor(index);
        return {
          problems: found,
          preview: found.length > 0 ? "" : rowPreview(row, offer, targets, unitSystem),
        };
      }),
      time: {
        problems: problemsFor(null),
        preview:
          timePath === null || fields === undefined
            ? ""
            : time === undefined || time.type === "empty"
              ? "Not in the last message. Tapboard then uses the time it arrived."
              : time.timeMs === null
                ? "Tapboard can't read this as a time, so it would refuse the message."
                : `Reads as ${timestampLabel(new Date(time.timeMs).toISOString(), timeZone)}`,
      },
      taken: (mapping === undefined ? [] : signalService.takenRoles(id, mapping)).map(
        ({ key, tapNumber, role, sourceNames }) => ({
          name: `taken_${key}`,
          text: `Tap ${tapNumber} gets its ${ROLE_LABELS[role]} from ${choiceList(sourceNames)} now.`,
          answers: [
            ...(sourceNames.length < MAX_TAP_INPUTS
              ? [{ value: "add", label: `Add this as ${ORDINALS[sourceNames.length]!} choice` }]
              : []),
            { value: "instead", label: "Use this one instead" },
          ],
        }),
      ),
      json: mapping === undefined ? "" : mappingFile(mapping),
    };
  };

  /** Names, types, numbers and times. Text could be private, and nothing here uses it. */
  const receivedFields = (id: string, timeZone: string): MappingView["received"] => {
    const shown = (
      name: string,
      { type, number, timeMs }: MessageField,
      note: string | null,
    ): ReceivedField => ({
      field: name,
      type: TYPE_LABELS[type],
      value:
        type === "number"
          ? String(number)
          : type === "time" && timeMs !== null
            ? timestampLabel(new Date(timeMs).toISOString(), timeZone)
            : "",
      note,
      use: type === "time" ? "time" : type === "text" ? null : "value",
    });
    if (isMqtt(id))
      return {
        at: null,
        fields: heard(id).flatMap(({ topic, stored, fields }) => {
          const note = stored ? "Stored by the broker, not counted" : null;
          return fields.size === 0
            ? [{ field: topic, type: "Nothing in it", value: "", note, use: null }]
            : [...fields].map(([field, said]) => shown(shortField(field), said, note));
        }),
      };
    const message = signalService.lastMessage(id);
    return {
      at:
        message === undefined
          ? null
          : {
              datetime: message.at,
              label: relativeTimeLabel(message.at, new Date().toISOString(), timeZone),
            },
      fields: [...(message?.fields ?? [])].map(([field, said]) => shown(field, said, null)),
    };
  };

  const mappingView = async (id: string): Promise<MappingView> => {
    mappable(id);
    const offer = await offered(id);
    // It may have been removed while Home Assistant answered.
    const { name, connectorId } = mappable(id);
    const { fields, entities } = offer;
    const { first, ...words } = wordsFor(connectorId);
    const targets = targetsNow();
    const taps = [...targets.tapNumbers];
    const form = savedForm(id);
    const title = form.rows.length === 0 ? first : "Edit mapping";
    return {
      documentTitle: `${name} · ${title}`,
      id,
      name,
      title,
      words,
      revision: homeAssistantSensors.getInput(id).revision,
      rows: form.rows,
      maxRows: MAX_MAPPING_ROWS,
      firstTarget: firstTarget(targets),
      choices: METRIC_CHOICES,
      belongs: [
        {
          label: "Taps",
          options: taps.map((tap) => ({ value: `${TAP}${tap}`, label: `Tap ${tap}` })),
        },
        {
          label: "Lines",
          options: taps.map((tap) => ({ value: `line:${tap}`, label: `Tap ${tap} line` })),
        },
        {
          label: "Equipment",
          options: [...targets.equipmentNames].map((equipment) => ({
            value: `${EQUIPMENT}${equipment}`,
            label: equipment,
          })),
        },
        { label: "Discovery", options: [{ value: "unbound", label: "Unbound" }] },
      ].filter(({ options }) => options.length > 0),
      timeField: entities === undefined ? form.timeField : null,
      fieldNames:
        entities === undefined
          ? [...(fields?.keys() ?? [])].map((field) => ({
              value: isMqtt(id) ? shortField(field) : field,
              label: "",
            }))
          : [...entities.values()]
              .filter(canGiveNumbers)
              .map((entity) => ({ value: entity.id, label: entityLabel(entity) }))
              .sort((left, right) => byLabel.compare(left.label, right.label)),
      hasMessage: fields !== undefined,
      received:
        entities === undefined
          ? receivedFields(id, dependencies.displayService.getSettings().timeZone)
          : null,
      canFindTopics: isMqtt(id),
      check: check(id, form, offer),
    };
  };

  registerAdminGet(dependencies, mappingPath, (_request, response, _context, { id = "" }) => {
    mappable(id);
    sendAdminShell(dependencies, response);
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

  const api = `/api${mappingPath}`;
  registerView(dependencies, `${api}/view`, ({ id = "" }) => mappingView(id));

  const posted = (form: Readonly<Record<string, string>>): MappingForm => ({
    timeField: form.timeField ?? "",
    rows: rowsFromForm(form),
  });
  registerQuestion(
    dependencies,
    `${api}/actions/preview`,
    async (form, { id = "" }) => {
      mappable(id);
      const offer = await offered(id);
      mappable(id);
      return check(id, posted(form), offer);
    },
    MAPPING_FORM,
  );
  registerQuestion(dependencies, `${api}/actions/find`, async (form, { id = "" }) => {
    if (mappable(id).connectorId !== "mqtt") throw connectionNotFound();
    const result = await mqttSensors.findTopics(id, (form.topicFilter ?? "").trim());
    switch (result.outcome) {
      case "changed":
        return { error: "The settings changed meanwhile. Try again." };
      case "problem":
        return { error: `Nothing found. ${problemSentence(result.code)}.` };
      default:
        return mqttSensors.found(id)?.length
          ? { notice: "Choose a field above to map it." }
          : {
              error:
                "Nothing arrived. Check the topic, or try again when the device sends something.",
            };
    }
  });
  registerQuestion(
    dependencies,
    `${api}/actions/load`,
    (form, { id = "" }): LoadedMapping => {
      mappable(id);
      const { timeField, rows } = parseMappingFile(form.mapping ?? "");
      if (timeField !== "" && isHomeAssistant(id))
        throw new ApplicationError({
          category: "validation",
          code: "signals.time_not_supported",
          clientMessage:
            "Home Assistant's values are always the current ones, so leave out time_field.",
        });
      return { timeField, rows: rows.map(formRow) };
    },
    MAPPING_FORM,
  );

  registerFormAction(
    dependencies,
    mappingPath,
    ({ id = "" }) => `${connectionPath(id)}/mapping`,
    (form, context, { id = "" }) => {
      const connection = mappable(id);
      requireRevision(form, homeAssistantSensors.getInput(id).revision);
      const { mapping } = checked(id, posted(form));
      if (mapping === undefined)
        return invalidForm("Not saved. Fix what is marked and save again.");
      const taken: MappingChoices["taken"] = Object.fromEntries(
        Object.entries(form).flatMap(([name, answer]) =>
          name.startsWith("taken_") && (answer === "add" || answer === "instead")
            ? [[name.slice("taken_".length), answer]]
            : [],
        ),
      );
      const choices = { revision: form.updatedAt ?? "", taken };
      if (connection.connectorId === "home-assistant")
        homeAssistantSensors.saveMapping(connection, mapping, choices, actor(context));
      else if (connection.connectorId === "mqtt")
        mqttSensors.saveMapping(connection, mapping, choices, actor(context));
      else signalService.saveMapping(id, mapping, choices, actor(context));
      return { path: connectionPath(id), notice: "Mapping saved." };
    },
    {
      ...MAPPING_FORM,
      record: ({ id = "" }) => ({
        current: savedForm(id),
        revision: homeAssistantSensors.getInput(id).revision,
      }),
    },
  );
}
