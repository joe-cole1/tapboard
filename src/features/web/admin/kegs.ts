import { tagAddress } from "./tag-address.ts";
import { calendarDate } from "../../../shared/time-zone.ts";
import { KEG_PRESETS } from "../../../shared/scales/weighing.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import { kegDeletionConfirmationLabel } from "../../kegs/service.ts";
import { getVesselDescriptor } from "../../story/vessels.ts";
import { adminKegPageHref, adminKegPageQueryFromRequest } from "./list-query.ts";
import {
  type AdminPageRequest,
  type RefusedForm,
  registerAdminGet,
  registerAdminAction,
  autosaveFieldStrings,
  requiredAutosaveField,
  validationFieldsFor,
} from "./http.ts";
import { filledKegSummary } from "./keg-room.ts";
import { safePublicTapCards } from "./tap-presentation.ts";
import { adminTabs, renderAdmin } from "./layout.ts";
import {
  filterForm,
  dateLabel,
  fillStateLabel,
  timestampLabel,
  capacityLabel,
  numberedPageNavigation,
  tareLabel,
  type AutosaveForm,
  type PageHeader,
  type StatusBadge,
} from "./presentation.ts";
import { deletionImpactSentence, kegDeletionBlockers } from "./blockers.ts";
import { nullable, invalidForm } from "./forms.ts";
import {
  formUnitSystem,
  measurementFromForm,
  refusedUnitSystem,
  measurementInput,
  measurementText,
  unitLabel,
  unitSystemOf,
  type Measurement,
  type UnitSystem,
} from "./units.ts";
import { actor, requestUrl, type AdminContext } from "./context.ts";
import type {
  RegisterKegMutationsDependencies,
  RegisterKegPagesDependencies,
  RenderAdminDependencies,
} from "../contracts.ts";

const PHYSICAL_KEGS_CRUMB = { label: "Kegs", href: "/admin/keg-room/kegs" } as const;
/** The Keg settings saved by `updateKeg`; the label saves on its own. */
const KEG_SETTINGS_FIELDS = [
  "kegNumber",
  "capacityMl",
  "isActive",
  "currentTareG",
  "reason",
  "units",
];

/** The units a Keg form asks for: the system it posts back, and each field's unit. */
function kegFormUnits(system: UnitSystem) {
  return { system, capacity: unitLabel("kegVolume", system), weight: unitLabel("weight", system) };
}

/** A Physical Keg's page, where each of its forms returns. */
function kegPagePath(params: Readonly<Record<string, string>>): string {
  return `${PHYSICAL_KEGS_CRUMB.href}/${encodeURIComponent(params.id ?? "")}`;
}

/** Whether a Keg can be filled: one word on the list and on its page. */
function kegStatusBadge(isActive: boolean): StatusBadge {
  return isActive ? { label: "Active", tone: "active" } : { label: "Inactive", tone: "muted" };
}

/** A live-saving part of a Physical Keg's page. */
function kegForm(id: string, fields: string): AutosaveForm {
  return { action: `/admin/kegs/${id}/update`, mode: "blur", resource: `keg:${id}`, fields };
}

function renderNewKeg(
  dependencies: RenderAdminDependencies,
  { request, response, context }: Omit<AdminPageRequest, "params">,
  refused?: RefusedForm,
): void {
  const unitSystem = refusedUnitSystem(
    refused?.form,
    unitSystemOf(dependencies.displayService.getSettings()),
  );
  const query = requestUrl(request).searchParams;
  const type = query.get("type");
  // From a keg's tag that has no keg yet.
  const number = /^[1-9]\d{0,8}$/u.test(query.get("number") ?? "") ? query.get("number") : null;
  const preset = KEG_PRESETS.find(({ id }) => id === type);
  renderAdmin(
    dependencies,
    response,
    request,
    context,
    "/admin/keg-room-keg-new",
    "Add Keg",
    "/admin/keg-room/kegs/new",
    {
      breadcrumbParents: [PHYSICAL_KEGS_CRUMB],
      refused,
      kegNumber: number,
      units: kegFormUnits(unitSystem),
      presets: KEG_PRESETS.map(({ id, label }) => ({
        label,
        href: `/admin/keg-room/kegs/new?type=${id}${number === null ? "" : `&number=${number}`}`,
        current: id === preset?.id,
      })),
      preset:
        preset === undefined
          ? null
          : {
              label: preset.label,
              capacity: measurementInput("kegVolume", preset.capacityMl, unitSystem),
              emptyWeight: measurementInput("weight", preset.tareG, unitSystem),
            },
    },
  );
}

export function registerKegPages(dependencies: RegisterKegPagesDependencies): void {
  // Secondary physical inventory tab. The repository owns search/filter/page
  // SQL; the bounded per-keg history is an explicitly requested detail rail.
  registerAdminGet(dependencies, "/admin/keg-room/kegs", (request, response, context) => {
    const requested = adminKegPageQueryFromRequest(request);
    const page = dependencies.kegService.listAdminPage(requested);
    const displaySettings = dependencies.displayService.getSettings();
    const unitSystem = displaySettings.unitSystem === "metric" ? "metric" : "us";
    const fillsFor = (kegId: string) => dependencies.fillService.listFills({ kegId });
    const publicCards = safePublicTapCards(dependencies.dashboardService, dependencies.logger);
    const cornyKeg = getVesselDescriptor("corny_keg");
    const uncleaned = dependencies.maintenanceService.uncleanedKegs();
    const kegs = page.items.map((keg) => {
      const detail = dependencies.kegService.getKeg(keg.id);
      const detailRecord = detail as unknown as {
        readonly keg?: typeof keg;
        readonly tareHistory?: readonly {
          readonly previousTareG: number | null;
          readonly newTareG: number;
          readonly recordedAt: string;
          readonly reason: string | null;
        }[];
        readonly maintenanceHistory?: readonly {
          readonly maintenanceType: string;
          readonly recordedAt: string;
        }[];
      };
      const fills = fillsFor(keg.id);
      const currentFillView = fills.find((fill) => fill.state !== "ended");
      // The row icon: the keg filled to its current Fill, or empty.
      const currentCard =
        currentFillView === undefined
          ? null
          : filledKegSummary(currentFillView, publicCards).vessel;
      const fillHistory = fills.map((fill) => ({
        id: fill.id,
        beverageName: fill.beverageName,
        fillDate: fill.fillDate,
        state: fill.state,
        endedAt: fill.endedAt,
      }));
      const currentFill = fillHistory.find((fill) => fill.state !== "ended") ?? null;
      const recentFill = fillHistory[0] ?? null;
      return {
        id: keg.id,
        kegNumber: keg.kegNumber,
        label: keg.label,
        capacityMl: keg.capacityMl,
        currentTareG: keg.currentTareG,
        capacityLabel: capacityLabel(keg.capacityMl, unitSystem),
        tareLabel: tareLabel(keg.currentTareG, unitSystem),
        isActive: keg.isActive,
        badge: kegStatusBadge(keg.isActive),
        updatedAt: keg.updatedAt,
        uncleaned: uncleaned.get(keg.id)?.beverageName ?? null,
        currentFill: currentFill?.beverageName ?? null,
        currentFillId: currentFill?.id ?? null,
        currentFillRecord: currentFill,
        recentFillRecord: recentFill,
        vessel: {
          id: `keg-${keg.id}`,
          title: `Keg ${keg.kegNumber}`,
          graphic: cornyKeg,
          fillPercent: currentCard?.fillPercent ?? 0,
          displayColor: currentCard?.displayColor ?? null,
          tapNumber: 0,
        },
        fillCountLabel: `Filled ${fillHistory.length === 1 ? "once" : `${fillHistory.length} times`}`,
        fillHistory,
        tareHistory: (detailRecord.tareHistory ?? []).map((item) => ({
          previousTareG: item.previousTareG,
          newTareG: item.newTareG,
          recordedAt: item.recordedAt,
          reason: item.reason,
        })),
        maintenanceHistory: (detailRecord.maintenanceHistory ?? []).map((item) => ({
          maintenanceType: item.maintenanceType,
          recordedAt: item.recordedAt,
        })),
      };
    });
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/keg-room-kegs",
      "Kegs",
      "/admin/keg-room/kegs",
      {
        kegs,
        filter: filterForm({
          action: "/admin/keg-room/kegs",
          label: "Find a Keg",
          search: { value: requested.q, placeholder: "Keg number or label" },
          selects: [
            {
              name: "status",
              label: "Show",
              value: requested.status,
              defaultValue: "active",
              options: [
                { value: "active", label: "Active" },
                { value: "inactive", label: "Inactive" },
                { value: "all", label: "All" },
              ],
            },
            {
              name: "sort",
              label: "Sort",
              value: requested.sort,
              defaultValue: "number",
              options: [
                { value: "number", label: "Keg number" },
                { value: "label", label: "Label" },
                { value: "updated", label: "Recently updated" },
              ],
            },
          ],
        }),
        pagination: { total: page.total },
        pageNavigation: numberedPageNavigation(
          "Keg pages",
          page.page,
          page.pageCount,
          page.page > 1 ? adminKegPageHref(requested, page.page - 1) : null,
          page.page < page.pageCount ? adminKegPageHref(requested, page.page + 1) : null,
        ),
        newKegHref: "/admin/keg-room/kegs/new",
        tabs: adminTabs("keg-room", "/admin/keg-room/kegs"),
      },
    );
  });

  // Static create path must be registered before /:id for the small path router.
  registerAdminGet(dependencies, "/admin/keg-room/kegs/new", (request, response, context) => {
    renderNewKeg(dependencies, { request, response, context });
  });

  registerAdminGet(
    dependencies,
    "/admin/keg-room/kegs/:id",
    (request, response, context, params) => {
      const detail = dependencies.kegService.getKeg(params.id ?? "");
      const detailRecord = detail as unknown as {
        readonly keg?: typeof detail.keg;
        readonly tareHistory?: typeof detail.tareHistory;
        readonly maintenanceHistory?: typeof detail.maintenanceHistory;
      };
      const physical = detailRecord.keg ?? (detail as unknown as typeof detail.keg);
      const tareHistory = detailRecord.tareHistory ?? [];
      const maintenanceHistory = detailRecord.maintenanceHistory ?? [];
      const impact = dependencies.kegService.getDeletionImpact(params.id ?? "");
      const display = dependencies.displayService.getSettings();
      const { timeZone } = display;
      const unitSystem = unitSystemOf(display);
      const fillHistory = dependencies.fillService
        .listFills({ kegId: physical.id })
        .map((fill) => ({
          id: fill.id,
          beverageName: fill.beverageName,
          fillDate: dateLabel(fill.fillDate),
          state: fill.state,
          stateLabel: fillStateLabel(fill.state),
          endedAt: fill.endedAt,
          endedAtLabel: fill.endedAt === null ? null : timestampLabel(fill.endedAt, timeZone),
        }));
      const currentFill = fillHistory.find((fill) => fill.state !== "ended") ?? null;
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/keg-room-keg-detail",
        `Keg ${physical.kegNumber}`,
        "/admin/keg-room/kegs",
        {
          header: {
            title: `Keg ${physical.kegNumber}${physical.label ? ` — ${physical.label}` : ""}`,
            badge: kegStatusBadge(physical.isActive),
          } satisfies PageHeader,
          keg: {
            ...physical,
            capacity: measurementInput("kegVolume", physical.capacityMl, unitSystem),
            emptyWeight: measurementInput("weight", physical.currentTareG, unitSystem),
            emptyWeightLabel:
              physical.currentTareG === 0
                ? "Not known yet"
                : measurementText("weight", physical.currentTareG, unitSystem),
            emptyWeightIsEstimate:
              tareHistory.length === 1 &&
              KEG_PRESETS.some(({ tareG }) => Math.abs(tareG - physical.currentTareG) < 5),
            updatedAtLabel: timestampLabel(physical.updatedAt, timeZone),
            confirmationLabel: kegDeletionConfirmationLabel(physical),
            tareHistory: tareHistory.map((item) => ({
              ...item,
              changeLabel: `${item.previousTareG === null ? "First weight" : measurementText("weight", item.previousTareG, unitSystem)} → ${measurementText("weight", item.newTareG, unitSystem)}`,
              recordedAtLabel: timestampLabel(item.recordedAt, timeZone),
            })),
            maintenanceHistory: maintenanceHistory.map((item) => ({
              ...item,
              recordedAtLabel: timestampLabel(item.recordedAt, timeZone),
            })),
            deletionImpact: deletionImpactSentence(impact.impacts, "kegs"),
            deleteBlockers: kegDeletionBlockers(
              `Keg ${physical.kegNumber}`,
              currentFill === null
                ? null
                : `/admin/keg-room/fills/${encodeURIComponent(currentFill.id)}`,
            ),
            fillHistory,
            currentFill,
          },
          uncleaned: dependencies.maintenanceService.uncleanedKegs().get(physical.id) ?? null,
          today: calendarDate(new Date(), timeZone),
          tagAddress: tagAddress(dependencies.canonicalOrigin, "keg", physical.kegNumber),
          breadcrumbParents: [PHYSICAL_KEGS_CRUMB],
          units: kegFormUnits(unitSystem),
          forms: {
            label: kegForm(physical.id, "label"),
            details: kegForm(physical.id, "units,kegNumber,capacityMl,isActive"),
            tare: kegForm(physical.id, "units,currentTareG,reason"),
          },
        },
      );
    },
  );

  // Legacy authenticated GET entry points remain redirects only.
  registerAdminGet(dependencies, "/admin/kegs", (_request, response) => {
    redirect(response, "/admin/keg-room/kegs");
  });
  registerAdminGet(dependencies, "/admin/kegs/:id", (_request, response, _context, params) => {
    redirect(response, `/admin/keg-room/kegs/${encodeURIComponent(params.id ?? "")}`);
  });
}

export function registerKegMutations(dependencies: RegisterKegMutationsDependencies): void {
  registerAdminAction(
    dependencies,
    "/admin/kegs/create",
    "/admin/keg-room/kegs",
    (form, context) => {
      dependencies.kegService.createKeg(
        {
          kegNumber: Number(form.kegNumber),
          label: nullable(form.label),
          capacityMl: measurementFromForm("kegVolume", form.capacityMl ?? "", formUnitSystem(form)),
          ...(form.currentTareG
            ? {
                currentTareG: measurementFromForm(
                  "weight",
                  form.currentTareG,
                  formUnitSystem(form),
                ),
              }
            : {}),
          isActive: form.isActive !== "false",
        },
        actor(context),
      );
    },
    "Keg added.",
    {},
    undefined,
    (page, refused) => renderNewKeg(dependencies, page, refused),
  );
  /**
   * Saves one Keg form: each posts only its own fields, and the rest of the Keg stays as it is.
   * A correction reason is recorded with a tare change, so a reason alone changes nothing.
   * Returns whether the tare changed.
   */
  const saveKeg = (
    form: Readonly<Record<string, string>>,
    context: AdminContext,
    params: Readonly<Record<string, string>>,
  ): boolean => {
    const existing = dependencies.kegService.getKeg(params.id!).keg;
    const measured = (kind: Measurement, raw: string, current: number): number =>
      measurementFromForm(kind, raw, formUnitSystem(form), current);
    const input = {
      ...(form.kegNumber === undefined ? {} : { kegNumber: Number(form.kegNumber) }),
      ...(form.label === undefined ? {} : { label: nullable(form.label) ?? null }),
      ...(form.capacityMl === undefined
        ? {}
        : { capacityMl: measured("kegVolume", form.capacityMl, existing.capacityMl) }),
      ...(form.currentTareG === undefined
        ? {}
        : { currentTareG: measured("weight", form.currentTareG, existing.currentTareG) }),
      ...(form.isActive === undefined ? {} : { isActive: form.isActive === "true" }),
    };
    if (
      Object.entries(input).every(
        ([field, value]) => existing[field as keyof typeof existing] === value,
      )
    )
      return false;
    dependencies.kegService.updateKeg(
      params.id!,
      { ...input, reason: nullable(form.reason) },
      actor(context),
    );
    return input.currentTareG !== undefined && input.currentTareG !== existing.currentTareG;
  };
  registerAdminAction(
    dependencies,
    "/admin/kegs/:id/update",
    kegPagePath,
    (form, context, params) => {
      saveKeg(form, context, params);
    },
    "Keg updated.",
    {},
    {
      handle: (body, context, params) => {
        if (KEG_SETTINGS_FIELDS.some((field) => Object.hasOwn(body, field))) {
          // Number, capacity, status and tare save their whole form. The reason clears once
          // it is recorded with a tare change, so the next correction needs its own.
          const tareChanged = saveKeg(
            autosaveFieldStrings(body, KEG_SETTINGS_FIELDS),
            context,
            params,
          );
          return {
            resource: tareChanged ? { reason: "" } : {},
            revision: dependencies.kegService.getKeg(params.id!).keg.updatedAt,
          };
        }
        // The label saves on its own, with its revision check.
        const fields = autosaveFieldStrings(body, ["updatedAt", "label"]);
        const updated = dependencies.kegService.autosaveLabel(
          params.id!,
          requiredAutosaveField(fields, "updatedAt"),
          { label: nullable(fields.label) },
          actor(context),
        );
        return {
          resource: { label: updated.label },
          revision: updated.updatedAt,
        };
      },
      current: (params) => {
        const current = dependencies.kegService.getKeg(params.id!).keg;
        return {
          current: { label: current.label, updatedAt: current.updatedAt },
          revision: current.updatedAt,
        };
      },
      validationFields: validationFieldsFor(["updatedAt", "label", ...KEG_SETTINGS_FIELDS]),
    },
  );
  registerAdminAction(
    dependencies,
    "/admin/kegs/:id/maintenance",
    kegPagePath,
    (form, context, params) => {
      dependencies.maintenanceService.logKeg(
        params.id!,
        form.maintenanceType ?? "",
        { notes: nullable(form.notes) ?? null, day: form.performedOn },
        actor(context),
      );
    },
    "Maintenance recorded.",
  );
  registerAdminAction(
    dependencies,
    "/admin/kegs/:id/delete",
    // A refused deletion stays on the Keg's page; a deleted Keg returns to the list.
    kegPagePath,
    (form, context, params) => {
      if (form.confirmation === undefined || form.confirmation.trim() === "") {
        invalidForm("Type the Keg's name exactly as shown to delete it.");
      }
      dependencies.kegService.deleteKeg(
        params.id!,
        { reason: nullable(form.reason), confirmation: form.confirmation },
        actor(context),
      );
      return PHYSICAL_KEGS_CRUMB.href;
    },
    "Keg deleted.",
  );
}
