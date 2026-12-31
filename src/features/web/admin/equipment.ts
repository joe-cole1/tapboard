import { ApplicationError } from "../../../shared/errors.ts";
import {
  EQUIPMENT_CHECKS,
  EQUIPMENT_KINDS,
  EQUIPMENT_METRICS,
  type EquipmentDetail,
  type EquipmentKind,
  type EquipmentMetric,
} from "../../equipment/types.ts";
import type { RegisterEquipmentPagesDependencies } from "../contracts.ts";
import { equipmentRemoveBlockers } from "./blockers.ts";
import { connectionPath, readingValue } from "./connection-presentation.ts";
import { actor } from "./context.ts";
import { healthCheckPresentation } from "./detector-presentation.ts";
import {
  registerAdminAction,
  registerAdminGet,
  type AdminPageRequest,
  type RefusedForm,
} from "./http.ts";
import { adminTabs, renderAdmin } from "./layout.ts";
import {
  relativeTimeLabel,
  timestampLabel,
  type PageHeader,
  type StatusBadge,
} from "./presentation.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  unitLabel,
  unitSystemOf,
  type Measurement,
  type UnitSystem,
} from "./units.ts";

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

export function registerEquipmentPages(dependencies: RegisterEquipmentPagesDependencies): void {
  const { equipmentService, displayService, healthService } = dependencies;

  registerAdminGet(dependencies, EQUIPMENT_PATH, (request, response, context) => {
    const unitSystem = unitSystemOf(displayService.getSettings());
    const now = new Date();
    const { oldAfterMs } = equipmentService.readingAges();
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/equipment",
      "Equipment",
      EQUIPMENT_PATH,
      {
        tabs: adminTabs("equipment", EQUIPMENT_PATH),
        equipment: equipmentService.list().map((equipment) => ({
          name: equipment.name,
          href: equipmentPath(equipment.id),
          // Its name often says what it is already.
          kind:
            equipment.kind === "other" || equipment.name === KIND_LABELS[equipment.kind]
              ? ""
              : KIND_LABELS[equipment.kind],
          values: equipment.readings
            .map((reading) => readingValue(reading, unitSystem))
            .join(" · "),
          badge: statusBadge(equipment, now, oldAfterMs),
          detail: equipment.problems.map(equipmentProblemLabel).join(", "),
        })),
      },
    );
  });

  const renderNew = (
    { request, response, context }: Omit<AdminPageRequest, "params">,
    refused?: RefusedForm,
  ): void =>
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/equipment-new",
      "Add Equipment",
      EQUIPMENT_PATH,
      { kinds: KINDS, refused },
    );
  registerAdminGet(dependencies, `${EQUIPMENT_PATH}/new`, (request, response, context) => {
    renderNew({ request, response, context });
  });

  registerAdminGet(
    dependencies,
    `${EQUIPMENT_PATH}/:id`,
    (request, response, context, { id = "" }) => {
      const equipment = equipmentService.get(id);
      const { timeZone, ...settings } = displayService.getSettings();
      const unitSystem = unitSystemOf(settings);
      const now = new Date();
      const { oldAfterMs } = equipmentService.readingAges();
      const ago = (value: string) => ({
        datetime: value,
        label: relativeTimeLabel(value, now.toISOString(), timeZone),
      });
      const at = (ms: number) => {
        const datetime = new Date(ms).toISOString();
        return { datetime, label: timestampLabel(datetime, timeZone) };
      };
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/equipment-detail",
        equipment.name,
        EQUIPMENT_PATH,
        {
          header: {
            title: equipment.name,
            intro: KIND_LABELS[equipment.kind],
            badge: statusBadge(equipment, now, oldAfterMs),
          } satisfies PageHeader,
          base: equipmentPath(id),
          updatedAt: equipment.updatedAt,
          units: unitSystem,
          kinds: KINDS,
          equipment: { name: equipment.name, kind: equipment.kind },
          problems: equipment.problems.map(equipmentProblemLabel),
          readings: [...equipment.inputs].map(([metric, input]) => {
            const reading = equipment.readings.find((candidate) => candidate.metric === metric);
            return {
              label: metricTitle(metric),
              value: reading === undefined ? null : readingValue(reading, unitSystem),
              measured: reading && ago(new Date(reading.measuredAtMs).toISOString()),
              old: reading !== undefined && isOld(reading, now, oldAfterMs),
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
            seen: incident.acknowledgedAtMs !== null,
          })),
          removeBlockers: equipmentRemoveBlockers(equipment.name, [
            ...new Map(
              [...equipment.inputs.values()].map((input) => [input.connectionId, input]),
            ).values(),
          ]),
        },
      );
    },
  );

  const pageOf = (params: Readonly<Record<string, string>>) => equipmentPath(params.id ?? "");

  registerAdminAction(
    dependencies,
    `${EQUIPMENT_PATH}/create`,
    `${EQUIPMENT_PATH}/new`,
    (form, context) => {
      const { id } = equipmentService.create({ name: form.name, kind: form.kind }, actor(context));
      return equipmentPath(id);
    },
    "Equipment added. Next, map a connection to it.",
    {},
    undefined,
    renderNew,
  );
  registerAdminAction(
    dependencies,
    `${EQUIPMENT_PATH}/:id/update`,
    pageOf,
    (form, context, { id = "" }) =>
      equipmentService.update(
        id,
        { name: form.name, kind: form.kind },
        form.updatedAt ?? "",
        actor(context),
      ),
  );
  registerAdminAction(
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
    },
  );
  registerAdminAction(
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
    "Warning marked as seen.",
  );
  registerAdminAction(
    dependencies,
    `${EQUIPMENT_PATH}/:id/remove`,
    pageOf,
    (_form, context, { id = "" }) => {
      equipmentService.remove(id, actor(context));
      return EQUIPMENT_PATH;
    },
    "Equipment removed.",
  );
}
