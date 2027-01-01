import { calendarDate } from "../../../shared/time-zone.ts";
import { KEG_PRESETS } from "../../../shared/scales/weighing.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import type { AdminBadge } from "../../../shared/web/admin.ts";
import type {
  KegFormUnits,
  KegListView,
  KegView,
  NewKegView,
} from "../../../shared/web/admin-kegs.ts";
import { kegDeletionConfirmationLabel } from "../../kegs/service.ts";
import { getVesselDescriptor } from "../../story/vessels.ts";
import type {
  RegisterKegMutationsDependencies,
  RegisterKegPagesDependencies,
} from "../contracts.ts";
import { deletionImpactSentence, kegDeletionBlockers } from "./blockers.ts";
import { actor, requestUrl, type AdminContext } from "./context.ts";
import { nullable, invalidForm } from "./forms.ts";
import {
  registerAdminGet,
  autosaveFieldStrings,
  requiredAutosaveField,
  validationFieldsFor,
} from "./http.ts";
import { filledKegSummary } from "./keg-room.ts";
import { adminTabs } from "./layout.ts";
import { adminKegPageHref, adminKegPageQueryFromRequest } from "./list-query.ts";
import {
  filterForm,
  dateLabel,
  fillStateLabel,
  timestampLabel,
  capacityLabel,
  tareLabel,
} from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { tagAddress } from "./tag-address.ts";
import { safePublicTapCards } from "./tap-presentation.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  measurementText,
  unitLabel,
  unitSystemOf,
  type Measurement,
  type UnitSystem,
} from "./units.ts";
import { registerFormAction, registerView } from "./views.ts";

type Form = Readonly<Record<string, string>>;
type Params = Readonly<Record<string, string>>;

const KEGS = "/admin/keg-room/kegs";
/** The Keg settings saved by `updateKeg`; the label saves on its own. */
const KEG_SETTINGS_FIELDS = [
  "kegNumber",
  "capacityMl",
  "isActive",
  "currentTareG",
  "reason",
  "units",
];

const kegPath = (id: string): string => `${KEGS}/${encodeURIComponent(id)}`;
const kegPage = (params: Params): string => kegPath(params.id ?? "");
const filledKegPath = (id: string): string => `/admin/keg-room/fills/${encodeURIComponent(id)}`;

const kegFormUnits = (system: UnitSystem): KegFormUnits => ({
  system,
  capacity: unitLabel("kegVolume", system),
  weight: unitLabel("weight", system),
});

/** Whether a Keg can be filled: one word on the list and on its page. */
const kegStatusBadge = (isActive: boolean): AdminBadge =>
  isActive ? { label: "Active", tone: "active" } : { label: "Inactive", tone: "muted" };

function kegListView(
  dependencies: RegisterKegPagesDependencies,
  requested: ReturnType<typeof adminKegPageQueryFromRequest>,
): KegListView {
  const page = dependencies.kegService.listAdminPage(requested);
  const unitSystem = unitSystemOf(dependencies.displayService.getSettings());
  const publicCards = safePublicTapCards(dependencies.dashboardService, dependencies.logger);
  const uncleaned = dependencies.maintenanceService.uncleanedKegs();
  return {
    documentTitle: "Kegs",
    tabs: adminTabs("equipment", KEGS),
    filter: filterForm({
      action: KEGS,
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
    kegs: page.items.map((keg) => {
      const fills = dependencies.fillService.listFills({ kegId: keg.id });
      const current = fills.find((fill) => fill.state !== "ended");
      const drawn = current && filledKegSummary(current, publicCards).vessel;
      return {
        id: keg.id,
        name: kegDeletionConfirmationLabel(keg),
        // The keg filled to what is left in it, or empty.
        vessel: {
          graphic: getVesselDescriptor("corny_keg"),
          displayColor: drawn?.displayColor ?? "",
          accessibleLabel: `Keg ${keg.kegNumber}`,
          fillPercent: drawn?.fillPercent ?? 0,
        },
        holds: current ? { label: current.beverageName, href: filledKegPath(current.id) } : null,
        uncleaned: uncleaned.get(keg.id)?.beverageName ?? null,
        capacity: capacityLabel(keg.capacityMl, unitSystem),
        emptyWeight: tareLabel(keg.currentTareG, unitSystem),
        badge: kegStatusBadge(keg.isActive),
        history:
          fills[0] === undefined
            ? null
            : {
                label: `Filled ${fills.length === 1 ? "once" : `${fills.length} times`}`,
                href: filledKegPath(fills[0].id),
              },
      };
    }),
    pagination: {
      total: page.total,
      page: page.page,
      pageCount: page.pageCount,
      previousHref: page.page > 1 ? adminKegPageHref(requested, page.page - 1) : null,
      nextHref: page.page < page.pageCount ? adminKegPageHref(requested, page.page + 1) : null,
    },
  };
}

function newKegView(unitSystem: UnitSystem, query: URLSearchParams): NewKegView {
  const requested = query.get("number") ?? "";
  const number = /^[1-9]\d{0,8}$/u.test(requested) ? requested : null;
  const preset = KEG_PRESETS.find(({ id }) => id === query.get("type"));
  return {
    units: kegFormUnits(unitSystem),
    kegNumber: number,
    presets: KEG_PRESETS.map(({ id, label }) => ({
      label,
      href: `${KEGS}/new?type=${id}${number === null ? "" : `&number=${number}`}`,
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
  };
}

function kegView(dependencies: RegisterKegPagesDependencies, id: string): KegView {
  const { keg, tareHistory, maintenanceHistory } = dependencies.kegService.getKeg(id);
  const display = dependencies.displayService.getSettings();
  const { timeZone } = display;
  const unitSystem = unitSystemOf(display);
  const weight = (grams: number) => measurementText("weight", grams, unitSystem);
  const recorded = ({ recordedAt }: { readonly recordedAt: string }) => ({
    recordedAt,
    recordedAtLabel: timestampLabel(recordedAt, timeZone),
  });
  const fills = dependencies.fillService.listFills({ kegId: keg.id });
  const current = fills.find((fill) => fill.state !== "ended");
  return {
    documentTitle: `Keg ${keg.kegNumber} · Kegs`,
    title: kegDeletionConfirmationLabel(keg),
    badge: kegStatusBadge(keg.isActive),
    units: kegFormUnits(unitSystem),
    keg: {
      id: keg.id,
      updatedAt: keg.updatedAt,
      updatedAtLabel: timestampLabel(keg.updatedAt, timeZone),
      kegNumber: keg.kegNumber,
      label: keg.label ?? "",
      capacity: measurementInput("kegVolume", keg.capacityMl, unitSystem),
      isActive: keg.isActive,
      emptyWeight: measurementInput("weight", keg.currentTareG, unitSystem),
      emptyWeightLabel: keg.currentTareG === 0 ? "Not known yet" : weight(keg.currentTareG),
      isEstimate:
        tareHistory.length === 1 &&
        KEG_PRESETS.some(({ tareG }) => Math.abs(tareG - keg.currentTareG) < 5),
    },
    holds: current
      ? {
          label: current.beverageName,
          href: filledKegPath(current.id),
          state: fillStateLabel(current.state),
        }
      : null,
    uncleaned: dependencies.maintenanceService.uncleanedKegs().get(keg.id)?.beverageName ?? null,
    fills: fills.map((fill) => ({
      id: fill.id,
      beverageName: fill.beverageName,
      fillDate: dateLabel(fill.fillDate),
      badge: { label: fillStateLabel(fill.state), tone: fill.state },
      endedAt: fill.endedAt,
      endedAtLabel: fill.endedAt === null ? null : timestampLabel(fill.endedAt, timeZone),
    })),
    maintenance: maintenanceHistory.map((item) => ({
      id: item.id,
      type: item.maintenanceType,
      ...recorded(item),
    })),
    corrections: tareHistory.map((item) => ({
      id: item.id,
      change: `${item.previousTareG === null ? "First weight" : weight(item.previousTareG)} → ${weight(item.newTareG)}`,
      reason: item.reason,
      ...recorded(item),
    })),
    today: calendarDate(new Date(), timeZone),
    tagAddress: tagAddress(dependencies.canonicalOrigin, "keg", keg.kegNumber),
    deletion: {
      blockers: kegDeletionBlockers(
        `Keg ${keg.kegNumber}`,
        current === undefined ? null : filledKegPath(current.id),
      ),
      impact: deletionImpactSentence(
        dependencies.kegService.getDeletionImpact(keg.id).impacts,
        "kegs",
      ),
      confirmationLabel: kegDeletionConfirmationLabel(keg),
    },
  };
}

export function registerKegPages(dependencies: RegisterKegPagesDependencies): void {
  // The static path must be registered before /:id for the small path router.
  for (const path of [KEGS, `${KEGS}/new`]) {
    registerAdminGet(dependencies, path, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  }
  registerAdminGet(dependencies, `${KEGS}/:id`, (_request, response, _context, params) => {
    dependencies.kegService.getKeg(params.id ?? "");
    sendAdminShell(dependencies, response);
  });
  registerView(dependencies, "/api/admin/kegs/views/list", (_params, request) =>
    kegListView(dependencies, adminKegPageQueryFromRequest(request)),
  );
  registerView(dependencies, "/api/admin/kegs/views/new", (_params, request) =>
    newKegView(
      unitSystemOf(dependencies.displayService.getSettings()),
      requestUrl(request).searchParams,
    ),
  );
  registerView(dependencies, "/api/admin/kegs/:id/view", (params) =>
    kegView(dependencies, params.id!),
  );

  // Legacy authenticated GET entry points remain redirects only.
  registerAdminGet(dependencies, "/admin/kegs", (_request, response) => {
    redirect(response, KEGS);
  });
  registerAdminGet(dependencies, "/admin/kegs/:id", (_request, response, _context, params) => {
    redirect(response, kegPage(params));
  });
}

export function registerKegMutations(dependencies: RegisterKegMutationsDependencies): void {
  registerFormAction(
    dependencies,
    "/admin/kegs/create",
    // A refused form post goes back to the form. The page's own form keeps what was typed.
    `${KEGS}/new`,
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
      return { path: KEGS, notice: "Keg added." };
    },
  );
  const checkRevision = (form: Form, params: Params): void => {
    if (form.updatedAt !== dependencies.kegService.getKeg(params.id!).keg.updatedAt)
      throw new ApplicationError({
        category: "conflict",
        code: "keg.changed",
        clientMessage: "This Keg changed on another device. Check it, then try again.",
      });
  };
  /**
   * Saves one Keg form: each posts only its own fields, and the rest of the Keg stays as it is.
   * A correction reason is recorded with a tare change, so a reason alone changes nothing.
   * Returns whether the tare changed.
   */
  const saveKeg = (form: Form, context: AdminContext, params: Params): boolean => {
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
  registerFormAction(
    dependencies,
    "/admin/kegs/:id/update",
    kegPage,
    (form, context, params) => {
      saveKeg(form, context, params);
    },
    {
      notice: "Keg updated.",
      validate: checkRevision,
      autosave: {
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
          const { kegNumber, label, capacityMl, currentTareG, isActive, updatedAt } =
            dependencies.kegService.getKeg(params.id!).keg;
          return {
            current: { kegNumber, label, capacityMl, currentTareG, isActive, updatedAt },
            revision: updatedAt,
          };
        },
        validationFields: validationFieldsFor(["updatedAt", "label", ...KEG_SETTINGS_FIELDS]),
      },
    },
  );
  registerFormAction(
    dependencies,
    "/admin/kegs/:id/maintenance",
    kegPage,
    (form, context, params) => {
      dependencies.maintenanceService.logKeg(
        params.id!,
        form.maintenanceType ?? "",
        { notes: nullable(form.notes) ?? null, day: form.performedOn },
        actor(context),
      );
    },
    { notice: "Maintenance recorded." },
  );
  registerFormAction(
    dependencies,
    "/admin/kegs/:id/delete",
    // A refused deletion stays on the Keg's page; a deleted Keg returns to the list.
    kegPage,
    (form, context, params) => {
      if (form.confirmation === undefined || form.confirmation.trim() === "") {
        invalidForm("Type the Keg's name exactly as shown to delete it.", "confirmation");
      }
      dependencies.kegService.deleteKeg(
        params.id!,
        { reason: nullable(form.reason), confirmation: form.confirmation },
        actor(context),
      );
      return { path: KEGS, notice: "Keg deleted." };
    },
  );
}
