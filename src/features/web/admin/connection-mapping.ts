import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { hasMapping, type ConnectionSummary } from "../../connectors/types.ts";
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
  pulses: "Pulses counted so far",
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
      metric === "pulses"
        ? `Pulses so far, scale is ${UNIT_LABELS[unit]!} per pulse`
        : `${METRIC_LABELS[metric]!}, ${UNIT_LABELS[unit]!}`,
  })),
}));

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
  const { signalService, homeAssistantSensors } = dependencies;
  const homeAssistant = connection.connectorId === "home-assistant";
  const { timeZone, ...settings } = dependencies.displayService.getSettings();
  const unitSystem = unitSystemOf(settings);
  const input = homeAssistantSensors.getInput(connection.id);
  // Home Assistant's sensors arrive one by one, so what it shows now stands in for a message.
  const current = homeAssistant ? homeAssistantSensors.current(connection.id) : undefined;
  const message = homeAssistant
    ? current && { at: now.toISOString(), fields: current }
    : signalService.lastMessage(connection.id);
  const lastValues = signalService.lastValues(connection.id);
  const time = (value: string) => ({
    datetime: value,
    label: relativeTimeLabel(value, now.toISOString(), timeZone),
  });
  const results = input.rows.map((row) =>
    message === undefined ? undefined : evaluateRow(row, message.fields),
  );
  const missing = results.filter((result) => result?.state === "missing").length;
  const unmatched = message !== undefined && missing === input.rows.length;
  return {
    mappingHref: `${connectionPath(connection.id)}/mapping`,
    mappingLabel: homeAssistant && input.rows.length === 0 ? "Choose sensors" : "Edit mapping",
    nothingYet: homeAssistant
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
      const shown =
        result?.state === "ok"
          ? { input: result.input, value: result.value, at: message!.at }
          : result === undefined || result.state === "missing"
            ? last
            : undefined;
      return {
        field: row.field,
        received:
          shown !== undefined
            ? String(shown.input)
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
    tap: belongs.startsWith(TAP) ? belongs.slice(TAP.length) : "",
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
  belongs: equipment === "" ? `${TAP}${tap}` : `${EQUIPMENT}${equipment}`,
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
}

/** What a mapping can choose from, and what each field says now. */
interface Offered {
  readonly fields: MessageFields | undefined;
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
  { fields, entities }: Offered,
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
      return entities === undefined ? "Not in the last message." : "Not in Home Assistant.";
    case "not_a_number":
      return entities === undefined
        ? "Not a number in the last message."
        : `Home Assistant has no number for it now.${warning}`;
    case "out_of_bounds":
      return `${result.input} is higher or lower than Tapboard accepts for this.`;
    case "ok":
      return `${result.input} → ${readingValue({ metric: checked.metric, value: result.value }, unitSystem)} → ${goesTo(checked)}${warning === "" ? "" : `.${warning}`}`;
  }
}

export function registerConnectionMapping(
  dependencies: RegisterConnectionMappingDependencies,
): void {
  const { signalService, homeAssistantSensors, connectionService, equipmentService, tapService } =
    dependencies;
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

  const savedForm = (id: string): MappingForm => {
    const { timeField, rows, revision } = homeAssistantSensors.getInput(id);
    return {
      timeField: timeField ?? "",
      rows: rows.map((row) => ({
        field: row.field,
        is: `${row.metric}:${row.unit}`,
        scale: String(row.scale),
        offset: String(row.offset),
        belongs: "equipment" in row ? `${EQUIPMENT}${row.equipment}` : `${TAP}${row.tapNumber}`,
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
    const ready = [...(signalService.lastMessage(id)?.fields ?? [])]
      .filter(([field, { type }]) => type === "number" && !used.has(field))
      .slice(0, Math.max(0, MAX_MAPPING_ROWS - EMPTY_ROWS - form.rows.length))
      .map(([field]) => ({ field, is: "", scale: "", offset: "", belongs }));
    return { ...form, rows: [...form.rows, ...ready] };
  };

  const isHomeAssistant = (id: string) =>
    connectionService.get(id).connectorId === "home-assistant";

  const offered = async (id: string): Promise<Offered> => {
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
      entities !== undefined && homeAssistantSensors.getInput(id).rows.length === 0
        ? "Choose sensors"
        : "Edit mapping";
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
            label: "Equipment",
            options: [...targets.equipmentNames].map((name) => ({
              value: `${EQUIPMENT}${name}`,
              label: name,
            })),
          },
        ].filter(({ options }) => options.length > 0),
        homeAssistant: entities !== undefined,
        fieldNames:
          entities === undefined
            ? [...(fields?.keys() ?? [])].map((value) => ({ value, label: "" }))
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
