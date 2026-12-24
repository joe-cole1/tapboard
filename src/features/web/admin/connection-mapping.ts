import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { hasMapping, type ConnectionSummary } from "../../connectors/types.ts";
import {
  checkMapping,
  evaluateRow,
  MAPPED_METRICS,
  mappedInput,
  mappingFile,
  MAX_MAPPING_ROWS,
  parseMappingFile,
  type MappingDraft,
  type MappingRow,
} from "../../signals/mapping.ts";
import { canonicalPath, type MessageFields, type MessageFieldType } from "../../signals/message.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import type {
  RegisterConnectionMappingDependencies,
  RegisterConnectionPagesDependencies,
} from "../contracts.ts";
import {
  CONNECTIONS_PATH,
  connectionPath,
  READING_LABELS,
  readingValue,
  ROLE_LABELS,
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

const goesTo = (row: MappingRow) => `Tap ${row.tapNumber} ${mappedInput(row.metric)}`;

const shapeOf = (fields: MessageFields) =>
  [...fields].map(([field, { type }]) => ({ field, type: TYPE_LABELS[type] }));

// --- The connection's page ---

/** What the messages say and become. Values come from memory; nothing here is stored. */
export function mappingDetail(
  dependencies: RegisterConnectionPagesDependencies,
  connection: ConnectionSummary,
  now: Date,
): Record<string, unknown> {
  const { signalService } = dependencies;
  const { timeZone, ...settings } = dependencies.displayService.getSettings();
  const unitSystem = unitSystemOf(settings);
  const input = signalService.getInput(connection.id);
  const message = signalService.lastMessage(connection.id);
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
    mapped: input.rows.length > 0,
    received: message === undefined ? null : time(message.at),
    missing:
      message === undefined || missing === 0 || unmatched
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
    shape: message !== undefined && unmatched ? shapeOf(message.fields) : null,
  };
}

// --- Edit mapping ---

interface FormRow {
  readonly field: string;
  readonly is: string;
  readonly scale: string;
  readonly offset: string;
  readonly tap: string;
}

const EMPTY_ROWS = 2;
/** Five fields a row, plus the ones around them; a long field name may be escaped to thrice. */
const MAPPING_FORM = { maxBytes: 65_536, maxFields: 5 * MAX_MAPPING_ROWS + 10 };

function rowsFromForm(form: Readonly<Record<string, string>>): readonly FormRow[] {
  return Array.from({ length: MAX_MAPPING_ROWS }, (_, index) => index)
    .filter((index) => form[`row_${index}_field`] !== undefined)
    .map((index) => ({
      field: form[`row_${index}_field`]!,
      is: form[`row_${index}_is`] ?? "",
      scale: form[`row_${index}_scale`] ?? "",
      offset: form[`row_${index}_offset`] ?? "",
      tap: form[`row_${index}_tap`] ?? "",
    }));
}

const draftRow = ({ is, ...row }: FormRow) => {
  const [metric = "", unit = ""] = is.split(":");
  return { ...row, metric, unit };
};

const formRow = ({ metric, unit, ...row }: MappingDraft["rows"][number]): FormRow => ({
  ...row,
  is: `${metric}:${unit}`,
});

interface MappingForm {
  readonly timeField: string;
  readonly rows: readonly FormRow[];
  readonly revision: string;
  /** The JSON view's text, when it isn't simply the mapping in the form. */
  readonly json?: string;
  /** The jobs the operator agreed to take from other connections. */
  readonly replace?: readonly string[];
  /** Why the last thing asked for wasn't done. */
  readonly error?: string;
}

function rowPreview(
  row: FormRow,
  fields: MessageFields | undefined,
  tapNumbers: ReadonlySet<number>,
  unitSystem: UnitSystem,
): string {
  const { mapping } = checkMapping({ timeField: "", rows: [draftRow(row)] }, tapNumbers);
  const [checked] = mapping?.rows ?? [];
  if (checked === undefined || fields === undefined) return "";
  const result = evaluateRow(checked, fields);
  switch (result.state) {
    case "missing":
      return "Not in the last message.";
    case "not_a_number":
      return "Not a number in the last message.";
    case "out_of_bounds":
      return `${result.input} is higher or lower than Tapboard accepts for this.`;
    case "ok":
      return `${result.input} → ${readingValue({ metric: checked.metric, value: result.value }, unitSystem)} → ${goesTo(checked)}`;
  }
}

export function registerConnectionMapping(
  dependencies: RegisterConnectionMappingDependencies,
): void {
  const { signalService, connectionService, tapService } = dependencies;
  const mappingPath = `${CONNECTIONS_PATH}/:id/mapping`;
  const pathOf = (params: Readonly<Record<string, string>>) =>
    `${connectionPath(params.id ?? "")}/mapping`;

  const activeTaps = () =>
    tapService
      .listTaps()
      .filter((tap) => tap.retiredAt === null)
      .map((tap) => tap.tapNumber)
      .sort((left, right) => left - right);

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
    const { timeField, rows, revision } = signalService.getInput(id);
    return {
      timeField: timeField ?? "",
      rows: rows.map((row) => ({
        field: row.field,
        is: `${row.metric}:${row.unit}`,
        scale: String(row.scale),
        offset: String(row.offset),
        tap: String(row.tapNumber),
      })),
      revision,
    };
  };

  /** Adds ready rows for the numbers the last message has and the mapping doesn't use yet. */
  const withSuggestions = (id: string, form: MappingForm): MappingForm => {
    const used = new Set(
      [form.timeField, ...form.rows.map((row) => row.field)].map((field) => canonicalPath(field)),
    );
    const tap = String(activeTaps()[0] ?? "");
    const ready = [...(signalService.lastMessage(id)?.fields ?? [])]
      .filter(([field, { type }]) => type === "number" && !used.has(field))
      .slice(0, Math.max(0, MAX_MAPPING_ROWS - EMPTY_ROWS - form.rows.length))
      .map(([field]) => ({ field, is: "", scale: "", offset: "", tap }));
    return { ...form, rows: [...form.rows, ...ready] };
  };

  /** Unused rows are dropped, so a problem is moved back to the row the operator sees. */
  const check = ({ timeField, rows }: Pick<MappingForm, "timeField" | "rows">) => {
    const used = [...rows.entries()].filter(([, row]) => row.is !== "");
    const { mapping, problems } = checkMapping(
      { timeField, rows: used.map(([, row]) => draftRow(row)) },
      new Set(activeTaps()),
    );
    return {
      mapping,
      problems: problems.map((problem) => ({
        ...problem,
        row: problem.row === null ? null : used[problem.row]![0],
      })),
    };
  };

  const render = (page: Omit<AdminPageRequest, "params">, id: string, form: MappingForm): void => {
    const connection = mappable(id);
    const { timeZone, ...settings } = dependencies.displayService.getSettings();
    const unitSystem = unitSystemOf(settings);
    const taps = activeTaps();
    const tapNumbers = new Set(taps);
    const fields = signalService.lastMessage(id)?.fields;
    const { mapping, problems } = check(form);
    const empty = { field: "", is: "", scale: "", offset: "", tap: String(taps[0] ?? "") };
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
    renderAdmin(
      dependencies,
      page.response,
      page.request,
      page.context,
      "/admin/connection-mapping",
      "Edit mapping",
      connectionPath(id),
      {
        documentTitle: `${connection.name} · Edit mapping`,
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
          preview:
            problemsFor(index).length > 0 ? "" : rowPreview(row, fields, tapNumbers, unitSystem),
        })),
        choices: METRIC_CHOICES,
        taps,
        fieldNames: [...(fields?.keys() ?? [])],
        hasMessage: fields !== undefined,
        taken: taken.map(
          ({ tapNumber, role, sourceName }) =>
            `Tap ${tapNumber} gets its ${ROLE_LABELS[role]} from ${sourceName} now.`,
        ),
        replaceKeys: taken.map(({ key }) => key).join(" "),
        replace: taken.every(({ key }) => form.replace?.includes(key)),
        jsonOpen: form.json !== undefined,
        json: form.json ?? (mapping === undefined ? "" : mappingFile(mapping)),
      },
    );
  };

  registerAdminGet(dependencies, mappingPath, (request, response, context, params) => {
    const id = params.id ?? "";
    mappable(id);
    render({ request, response, context }, id, withSuggestions(id, savedForm(id)));
  });

  registerAdminGet(dependencies, `${mappingPath}.json`, (_request, response, _context, params) => {
    mappable(params.id ?? "");
    const { timeField, rows } = signalService.getInput(params.id ?? "");
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-disposition": 'attachment; filename="mapping.json"',
    });
    response.end(mappingFile({ timeField, rows: rows.map(({ tapId: _tapId, ...row }) => row) }));
  });

  const posted = (form: Readonly<Record<string, string>>): MappingForm => ({
    timeField: form.timeField ?? "",
    rows: rowsFromForm(form),
    revision: form.revision ?? "",
    replace: (form.replace ?? "").split(" "),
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
        return withSuggestions(id, {
          timeField: draft.timeField,
          rows: draft.rows.map(formRow),
          revision: signalService.getInput(id).revision,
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
      const { mapping } = check(form);
      if (mapping === undefined)
        return { ...form, error: "Not saved. Fix what is marked below and save again." };
      try {
        signalService.saveMapping(
          id,
          mapping,
          { revision: form.revision, replace: form.replace ?? [] },
          actor(context),
        );
        return null;
      } catch (error) {
        if (!isApplicationError(error) || error.category !== "conflict") throw error;
        return {
          ...form,
          // The next save is made knowing about the change this one ran into.
          revision: signalService.getInput(id).revision,
          error: `Not saved. ${error.clientMessage}`,
        };
      }
    },
    page: (form, page) => {
      const id = page.params.id ?? "";
      if (form === null)
        redirect(page.response, messageLocation(connectionPath(id), "notice", "Mapping saved."));
      else render(page, id, form);
    },
  });
}
