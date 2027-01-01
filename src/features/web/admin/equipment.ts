import { ApplicationError } from "../../../shared/errors.ts";
import {
  EQUIPMENT_CHECKS,
  EQUIPMENT_KINDS,
  EQUIPMENT_METRICS,
  type EquipmentDetail,
  type EquipmentKind,
  type EquipmentMetric,
} from "../../equipment/types.ts";
import type {
  EquipmentListView,
  EquipmentView,
  NewEquipmentView,
} from "../../../shared/web/admin-equipment.ts";
import type { RegisterEquipmentPagesDependencies } from "../contracts.ts";
import { equipmentRemoveBlockers } from "./blockers.ts";
import { connectionPath, readingValue } from "./connection-presentation.ts";
import { actor, type AdminContext } from "./context.ts";
import { healthCheckPresentation } from "./detector-presentation.ts";
import { autosaveFieldStrings, registerAdminGet, validationFieldsFor } from "./http.ts";
import { adminTabs } from "./layout.ts";
import { relativeTimeLabel, timestampLabel, type StatusBadge } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  unitLabel,
  unitSystemOf,
  type Measurement,
  type UnitSystem,
} from "./units.ts";
import { registerFormAction, registerView } from "./views.ts";

export const EQUIPMENT_PATH = "/admin/equipment";
export const equipmentPath = (id: string): string => `${EQUIPMENT_PATH}/${encodeURIComponent(id)}`;

const KIND_LABELS: Readonly<Record<EquipmentKind, string>> = {
  co2_tank: "CO₂ tank",
  fridge: "Keezer or fridge",
  other: "Something else",
};
const KINDS = EQUIPMENT_KINDS.map((value) => ({ value, label: KIND_LABELS[value] }));

const MEASURES: Readonly<Record<EquipmentMetric, Measurement>> = {
  total_weight: "weight",
  fill_percentage: "percent",
  temperature: "temperature",
  pressure: "pressure",
};
const DEFAULT_WAIT_MS = 10 * 60_000;

const metricTitle = (metric: EquipmentMetric): string =>
  healthCheckPresentation(EQUIPMENT_CHECKS[metric]).title;

/** "Weight outside its limits", or "No readings". */
export const equipmentProblemLabel = (checkId: string): string =>
  checkId === "equipment_availability"
    ? "No readings"
    : `${healthCheckPresentation(checkId).title} outside its limits`;

type EquipmentState = Pick<EquipmentDetail, "problems" | "inputs" | "readings">;

function isOld(reading: { readonly measuredAtMs: number }, now: Date, oldAfterMs: number) {
  return now.getTime() - reading.measuredAtMs >= oldAfterMs;
}

function statusBadge(equipment: EquipmentState, now: Date, oldAfterMs: number): StatusBadge {
  if (equipment.problems.length > 0) return { label: "Needs attention", tone: "degraded" };
  if (equipment.inputs.size === 0) return { label: "No sensor yet", tone: "muted" };
  if (equipment.readings.length === 0) return { label: "Waiting for first data", tone: "muted" };
  return equipment.readings.some((reading) => isOld(reading, now, oldAfterMs))
    ? { label: "Old reading", tone: "muted" }
    : { label: "Healthy", tone: "healthy" };
}

/** What Overview lists under "Needs attention". */
export function equipmentAttention(equipment: readonly EquipmentDetail[]): readonly {
  readonly title: string;
  readonly href: string;
  readonly badge: StatusBadge;
  readonly checksLabel: string;
}[] {
  return equipment
    .filter(({ problems }) => problems.length > 0)
    .map(({ id, name, problems }) => ({
      title: name,
      href: equipmentPath(id),
      badge: { label: "Needs attention", tone: "degraded" },
      checksLabel: problems.map(equipmentProblemLabel).join(", "),
    }));
}

/** What a warning's first value was, as "0.4 kg". */
function openedAt(
  checkId: string,
  evidence: Readonly<Record<string, unknown>> | undefined,
  unitSystem: UnitSystem,
): string | null {
  const metric = EQUIPMENT_METRICS.find((candidate) => EQUIPMENT_CHECKS[candidate] === checkId);
  const value = evidence?.value;
  return metric === undefined || typeof value !== "number"
    ? null
    : readingValue({ metric, value }, unitSystem);
}

function listView({
  equipmentService,
  displayService,
}: RegisterEquipmentPagesDependencies): EquipmentListView {
  const unitSystem = unitSystemOf(displayService.getSettings());
  const now = new Date();
  const { oldAfterMs } = equipmentService.readingAges();
  return {
    documentTitle: "Equipment",
    tabs: adminTabs("equipment", EQUIPMENT_PATH),
    equipment: equipmentService.list().map((equipment) => ({
      name: equipment.name,
      href: equipmentPath(equipment.id),
      // Its name often says what it is already.
      kind:
        equipment.kind === "other" || equipment.name === KIND_LABELS[equipment.kind]
          ? ""
          : KIND_LABELS[equipment.kind],
      values: equipment.readings.map((reading) => readingValue(reading, unitSystem)).join(" · "),
      badge: statusBadge(equipment, now, oldAfterMs),
      detail: equipment.problems.map(equipmentProblemLabel).join(", "),
    })),
  };
}

function equipmentView(
  { equipmentService, displayService }: RegisterEquipmentPagesDependencies,
  id: string,
): EquipmentView {
  const equipment = equipmentService.get(id);
  const { timeZone, ...settings } = displayService.getSettings();
  const unitSystem = unitSystemOf(settings);
  const now = new Date();
  const { oldAfterMs } = equipmentService.readingAges();
  const at = (ms: number) => {
    const datetime = new Date(ms).toISOString();
    return { datetime, label: timestampLabel(datetime, timeZone) };
  };
  return {
    documentTitle: `${equipment.name} · Equipment`,
    id: equipment.id,
    name: equipment.name,
    kind: equipment.kind,
    kindLabel: KIND_LABELS[equipment.kind],
    kinds: KINDS,
    badge: statusBadge(equipment, now, oldAfterMs),
    updatedAt: equipment.updatedAt,
    units: unitSystem,
    problems: equipment.problems.map(equipmentProblemLabel),
    readings: [...equipment.inputs].map(([metric, input]) => {
      const reading = equipment.readings.find((candidate) => candidate.metric === metric);
      const datetime = reading && new Date(reading.measuredAtMs).toISOString();
      return {
        label: metricTitle(metric),
        value: reading === undefined ? null : readingValue(reading, unitSystem),
        measured:
          datetime === undefined
            ? null
            : { datetime, label: relativeTimeLabel(datetime, now.toISOString(), timeZone) },
        isOld: reading !== undefined && isOld(reading, now, oldAfterMs),
        connection: { label: input.connectionName, href: connectionPath(input.connectionId) },
      };
    }),
    limits: EQUIPMENT_METRICS.filter(
      (metric) => equipment.inputs.has(metric) || equipment.limits.has(metric),
    ).map((metric) => {
      const limits = equipment.limits.get(metric);
      const measure = MEASURES[metric];
      return {
        metric,
        title: metricTitle(metric),
        unit: unitLabel(measure, unitSystem),
        low: measurementInput(measure, limits?.low, unitSystem),
        high: measurementInput(measure, limits?.high, unitSystem),
        wait: measurementInput("minutes", limits?.durationMs ?? DEFAULT_WAIT_MS, unitSystem),
      };
    }),
    warnings: equipmentService.incidents(id).map((incident) => ({
      id: incident.id,
      label: equipmentProblemLabel(incident.checkId),
      value: openedAt(incident.checkId, incident.openEvidence, unitSystem),
      started: at(incident.openedAtMs),
      ended: incident.resolvedAtMs === null ? null : at(incident.resolvedAtMs),
      isSeen: incident.acknowledgedAtMs !== null,
    })),
    removeBlockers: equipmentRemoveBlockers(equipment.name, [
      ...new Map(
        [...equipment.inputs.values()].map((input) => [input.connectionId, input]),
      ).values(),
    ]),
  };
}

const DETAIL_FIELDS = ["updatedAt", "name", "kind"];

export function registerEquipmentPages(dependencies: RegisterEquipmentPagesDependencies): void {
  const { equipmentService, healthService } = dependencies;
  for (const page of [EQUIPMENT_PATH, `${EQUIPMENT_PATH}/new`])
    registerAdminGet(dependencies, page, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  registerAdminGet(
    dependencies,
    `${EQUIPMENT_PATH}/:id`,
    (_request, response, _context, { id = "" }) => {
      equipmentService.get(id);
      sendAdminShell(dependencies, response);
    },
  );
  registerView(dependencies, "/api/admin/equipment/views/list", () => listView(dependencies));
  registerView(dependencies, "/api/admin/equipment/views/new", (): NewEquipmentView => ({
    kinds: KINDS,
  }));
  registerView(dependencies, "/api/admin/equipment/:id/view", ({ id = "" }) =>
    equipmentView(dependencies, id),
  );

  const pageOf = (params: Readonly<Record<string, string>>) => equipmentPath(params.id ?? "");
  const revisionOf = (id: string) => equipmentService.get(id).updatedAt;

  registerFormAction(
    dependencies,
    `${EQUIPMENT_PATH}/create`,
    `${EQUIPMENT_PATH}/new`,
    (form, context) => {
      const { id } = equipmentService.create({ name: form.name, kind: form.kind }, actor(context));
      return {
        path: equipmentPath(id),
        notice: "Equipment added. Next, map a connection to it.",
      };
    },
  );
  const saveDetails = (
    { name, kind, updatedAt = "" }: Readonly<Record<string, string>>,
    context: AdminContext,
    id: string,
  ) => equipmentService.update(id, { name, kind }, updatedAt, actor(context));
  registerFormAction(
    dependencies,
    `${EQUIPMENT_PATH}/:id/update`,
    pageOf,
    (form, context, { id = "" }) => {
      saveDetails(form, context, id);
    },
    {
      autosave: {
        handle: (body, context, { id = "" }) => {
          saveDetails(autosaveFieldStrings(body, DETAIL_FIELDS), context, id);
          return { resource: {}, revision: revisionOf(id) };
        },
        current: ({ id = "" }) => {
          const { name, kind, updatedAt } = equipmentService.get(id);
          return { current: { name, kind }, revision: updatedAt };
        },
        validationFields: validationFieldsFor(DETAIL_FIELDS),
      },
    },
  );
  registerFormAction(
    dependencies,
    `${EQUIPMENT_PATH}/:id/limits/:metric`,
    pageOf,
    (form, context, { id = "", metric: raw = "" }) => {
      const metric = EQUIPMENT_METRICS.find((candidate) => candidate === raw);
      if (metric === undefined)
        throw new ApplicationError({
          category: "not_found",
          code: "equipment.not_found",
          clientMessage: "Equipment not found.",
        });
      const system = formUnitSystem(form);
      const current = equipmentService.get(id).limits.get(metric);
      const limit = (field: "low" | "high") => {
        const typed = (form[field] ?? "").trim();
        return typed === ""
          ? null
          : measurementFromForm(MEASURES[metric], typed, system, current?.[field]);
      };
      const [low, high] = [limit("low"), limit("high")];
      const durationMs = measurementFromForm(
        "minutes",
        form.wait ?? "",
        system,
        current?.durationMs,
      );
      equipmentService.setLimits(
        id,
        metric,
        low === null && high === null ? null : { low, high, durationMs },
        form.updatedAt ?? "",
        actor(context),
      );
      return { notice: `${metricTitle(metric)} limits saved.`, revision: revisionOf(id) };
    },
    {
      record: ({ id = "", metric = "" }) => {
        const { limits, updatedAt } = equipmentService.get(id);
        return {
          current: limits.get(metric as EquipmentMetric) ?? null,
          revision: updatedAt,
        };
      },
    },
  );
  registerFormAction(
    dependencies,
    `${EQUIPMENT_PATH}/:id/warnings/:incidentId/acknowledge`,
    pageOf,
    (_form, context, { id = "", incidentId = "" }) => {
      // Only its own warnings: a Tap's are acknowledged on the Tap's page.
      if (!equipmentService.incidents(id).some((incident) => incident.id === incidentId))
        throw new ApplicationError({
          category: "not_found",
          code: "health.incident_not_found",
          clientMessage: "Warning not found.",
        });
      healthService.acknowledgeIncident(incidentId, actor(context));
    },
    { notice: "Warning marked as seen." },
  );
  registerFormAction(
    dependencies,
    `${EQUIPMENT_PATH}/:id/remove`,
    pageOf,
    (_form, context, { id = "" }) => {
      equipmentService.remove(id, actor(context));
      return { path: EQUIPMENT_PATH, notice: "Equipment removed." };
    },
  );
}
