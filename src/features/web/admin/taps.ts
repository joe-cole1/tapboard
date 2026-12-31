import type { HealthMaintenanceType } from "../../health/types.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { getVesselDescriptor } from "../../story/vessels.ts";
import { type TapService } from "../../taps/service.ts";
import { mergeDetectorConfig } from "../../../shared/telemetry/detector-config.ts";
import { validateCompleteDetectorConfig } from "../../telemetry/detector-validation.ts";
import { adminTapPageQueryFromRequest, adminTapPageHref } from "./list-query.ts";
import { safeTapOverrideResource } from "../presenters/display.ts";
import {
  type AdminPageRequest,
  type RefusedForm,
  registerAdminGet,
  autosaveFieldStrings,
  requiredAutosaveField,
  validationFieldsFor,
  type AdminAutosaveSpec,
  type AutosaveValidationFields,
} from "./http.ts";
import {
  fallbackAdminTapPage,
  safeDashboardTap,
  tapHealth,
  tapRemainingLabel,
  tapStatusBadge,
} from "./tap-presentation.ts";
import { renderAdmin } from "./layout.ts";
import { registerTapFormAction, registerTapView, serveTapShell } from "./tap-views.ts";
import type { IncomingMessage } from "node:http";
import { filterForm, numberedPageNavigation } from "./presentation.ts";
import {
  renderTapDetail,
  TAP_TABS,
  tapDetailView,
  tapFormUnits,
  tapPagePath,
} from "./tap-detail.ts";
import { inputNotes, SENSOR_FIELDS, tapInputsFromForm } from "./tap-sensors.ts";
import { nullable, invalidForm } from "./forms.ts";
import {
  formUnitSystem,
  measurementFromForm,
  refusedUnitSystem,
  unitSystemOf,
  type Measurement,
} from "./units.ts";
import { actor, type AdminContext } from "./context.ts";
import { tapCardOverrideFromForm } from "./presentation-overrides.ts";
import { detectorOverrideFromForm, healthOverrideFromForm } from "./detector-presentation.ts";
import type {
  RegisterTapPagesDependencies,
  RegisterTapMutationsDependencies,
  RenderAdminDependencies,
} from "../contracts.ts";

export function registerTapPages(dependencies: RegisterTapPagesDependencies): void {
  // Keep the static create path ahead of /:id so "new" can never be treated
  // as a Tap identifier by the small path router.
  function list(request: IncomingMessage) {
    const query = adminTapPageQueryFromRequest(request);
    const index = fallbackAdminTapPage(dependencies.tapService, query);
    const previousPage =
      index.page > 1
        ? adminTapPageHref({ q: index.query, state: index.state }, index.page - 1)
        : null;
    const nextPage =
      index.page < index.pageCount
        ? adminTapPageHref({ q: index.query, state: index.state }, index.page + 1)
        : null;
    const rows = index.items.map((item) => {
      const publicCard = safeDashboardTap(
        dependencies.dashboardService,
        item.id,
        dependencies.logger,
      );
      const health = tapHealth(dependencies.healthService, item, dependencies.logger);
      return {
        ...item,
        tastingReminder: (() => {
          const a = item.assignment;
          if (!a?.beverageId || Date.now() - Date.parse(a.assignedAt) < 7 * 86400000) return null;
          const status = dependencies.tastingService.status({ ...a, beverageId: a.beverageId });
          return status.tasted
            ? null
            : status.any
              ? "Last tasted on an earlier keg"
              : "Not tasted yet";
        })(),
        assignmentLabel:
          item.assignment === null ? "Empty" : (item.assignment.beverageName ?? "Filled Keg"),
        kegLabel:
          item.assignment === null || item.assignment.kegNumber === null
            ? null
            : `Keg ${item.assignment.kegNumber}${item.assignment.kegLabel ? ` — ${item.assignment.kegLabel}` : ""}`,
        remaining: tapRemainingLabel(publicCard, item.assignment !== null),
        healthBadge: health.badge,
        statusBadge: tapStatusBadge(item),
        vessel:
          publicCard === null
            ? null
            : {
                id: `tap-${item.id}`,
                graphic: publicCard.graphic ?? getVesselDescriptor(publicCard.graphicId),
                title: publicCard.title ?? publicCard.beverageName ?? `Tap ${item.tapNumber}`,
                accessibleLabel:
                  publicCard.accessibleLabel ??
                  publicCard.beverageName ??
                  `Tap ${item.tapNumber} preview`,
                fillPercent: publicCard.fillPercent,
                displayColor: publicCard.displayColor,
                tapNumber: item.tapNumber,
              },
      };
    });
    return {
      taps: rows,
      filter: filterForm({
        action: "/admin/taps",
        label: "Filter Taps",
        search: { value: index.query, placeholder: "Tap number, name, beverage, or Keg" },
        selects: [
          {
            name: "state",
            label: "Show",
            value: index.state,
            defaultValue: "all",
            options: [
              { value: "all", label: "All" },
              { value: "assigned", label: "With a Filled Keg" },
              { value: "unassigned", label: "Empty" },
              { value: "disabled", label: "Hidden" },
              { value: "retired", label: "Retired" },
            ],
          },
        ],
      }),
      empty:
        index.query || index.state !== "all"
          ? {
              title: "No matching Taps",
              text: "Try a different search or filter.",
            }
          : {
              title: "No Taps yet",
              text: "Add a Tap for each faucet you pour from.",
            },
      pageNavigation: numberedPageNavigation(
        "Tap pages",
        index.page,
        index.pageCount,
        previousPage,
        nextPage,
      ),
      pagination: {
        page: index.page,
        pageCount: index.pageCount,
        total: index.total,
        previousHref: previousPage,
        nextHref: nextPage,
      },
    };
  }
  registerAdminGet(dependencies, "/admin/taps", (request, response, context) => {
    if (!serveTapShell(dependencies, response)) {
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/taps",
        "Taps",
        "/admin/taps",
        list(request),
      );
    }
  });
  registerTapView(dependencies, "/api/admin/taps/views/list", (_params, request) => list(request));

  registerAdminGet(dependencies, "/admin/taps/new", (request, response, context) => {
    if (!serveTapShell(dependencies, response))
      renderNewTap(dependencies, { request, response, context });
  });
  registerTapView(dependencies, "/api/admin/taps/views/new", () => ({
    units: tapFormUnits(unitSystemOf(dependencies.displayService.getSettings())),
    suggestedNumber: suggestedTapNumber(
      dependencies.tapService.listTaps().map((tap) => tap.tapNumber),
    ),
  }));

  for (const tab of TAP_TABS) {
    registerAdminGet(
      dependencies,
      `/admin/taps/:id${tab.path}`,
      (request, response, context, params) => {
        renderTapDetail(dependencies, request, response, context, params, tab.id);
      },
    );
    registerTapView(dependencies, `/api/admin/taps/:id/view${tab.path}`, (params, request) =>
      tapDetailView(dependencies, request, params.id!, tab.id),
    );
  }
}

function suggestedTapNumber(numbers: readonly number[]): number {
  const occupied = new Set(numbers);
  let number = 1;
  while (occupied.has(number)) number += 1;
  return number;
}

function renderNewTap(
  dependencies: RenderAdminDependencies,
  { request, response, context }: Omit<AdminPageRequest, "params">,
  refused?: RefusedForm,
): void {
  const system = refusedUnitSystem(
    refused?.form,
    unitSystemOf(dependencies.displayService.getSettings()),
  );
  renderAdmin(
    dependencies,
    response,
    request,
    context,
    "/admin/tap-new",
    "Add Tap",
    "/admin/taps/new",
    { units: tapFormUnits(system), refused },
  );
}

/** The Tap details form's fields (everything on Identity except the name). */
const TAP_DETAIL_FIELDS = [
  "tapNumber",
  "enabled",
  "gasType",
  "servingPressureKpa",
  "lineLengthMm",
  "lineDiameterMm",
  "units",
  "notes",
  "acknowledgeTelemetryEndpointImpact",
] as const;

/** The posted serving setup, converted from the form's units. Blank clears a value. */
function servingSetupFromForm(
  form: Readonly<Record<string, string>>,
  current?: Readonly<
    Record<"servingPressureKpa" | "lineLengthMm" | "lineDiameterMm", number | null>
  >,
) {
  const system = formUnitSystem(form);
  const read = (
    kind: Measurement,
    field: "servingPressureKpa" | "lineLengthMm" | "lineDiameterMm",
  ): number | null | undefined => {
    const raw = nullable(form[field]);
    return typeof raw === "string" ? measurementFromForm(kind, raw, system, current?.[field]) : raw;
  };
  return {
    servingPressureKpa: read("pressure", "servingPressureKpa"),
    lineLengthMm: read("lineLength", "lineLengthMm"),
    lineDiameterMm: read("lineDiameter", "lineDiameterMm"),
  };
}

/** The JSON body's `units` and string fields whose names start with `prefix` (the override forms). */
function prefixedFieldStrings(
  body: Readonly<Record<string, unknown>>,
  prefix: string,
): Record<string, string> {
  return autosaveFieldStrings(
    body,
    Object.keys(body).filter((key) => key === "units" || key.startsWith(prefix)),
  );
}

export function registerTapMutations(dependencies: RegisterTapMutationsDependencies): void {
  type TapForm = Readonly<Record<string, string>>;
  type TapParams = Readonly<Record<string, string>>;
  const checkRevision = (form: TapForm, params: TapParams): void => {
    const tap = dependencies.tapService.getTap(params.id!);
    if (
      form.updatedAt !== tap.updatedAt ||
      (form.current !== undefined && form.current !== (tap.activeAssignment?.fillId ?? ""))
    ) {
      throw new ApplicationError({
        category: "conflict",
        code: "tap.stale_revision",
        clientMessage: "This Tap changed. Reload it before saving again.",
      });
    }
  };
  /**
   * Live save for a Tap settings form: runs the form post's own `save` on the posted fields,
   * then answers with the Tap's current revision, so every live form on the Tap's page keeps
   * the newest one. `save` may return a message to show instead of "Saved".
   */
  const tapAutosave = (
    fields: (body: Readonly<Record<string, unknown>>) => TapForm,
    save: (form: TapForm, context: AdminContext, params: TapParams) => string | void,
    validationFields: AutosaveValidationFields = validationFieldsFor([]),
    resource: (tapId: string) => Readonly<Record<string, unknown>> = () => ({}),
  ): AdminAutosaveSpec => ({
    handle: (body, context, params) => {
      const message = save(fields(body), context, params);
      const tap = dependencies.tapService.getTap(params.id!);
      return {
        resource: resource(tap.id),
        revision: tap.updatedAt,
        ...(message ? { message } : {}),
      };
    },
    current: (params) => {
      const tap = dependencies.tapService.getTap(params.id!);
      return { current: { updatedAt: tap.updatedAt }, revision: tap.updatedAt };
    },
    validationFields,
  });
  const updateTapDetails = (form: TapForm, context: AdminContext, params: TapParams) => {
    dependencies.tapService.updateTap(
      params.id!,
      {
        tapNumber: Number(form.tapNumber),
        name: nullable(form.name),
        enabled: form.enabled === "true",
        gasType: nullable(form.gasType),
        ...servingSetupFromForm(form, dependencies.tapService.getTap(params.id!)),
        notes: nullable(form.notes),
        acknowledgeTelemetryEndpointImpact: form.acknowledgeTelemetryEndpointImpact === "true",
      },
      actor(context),
    );
  };
  // The details form's live save: the acknowledgement clears after each save, so the next
  // number change needs it again.
  const detailsAutosave = tapAutosave(
    (body) => autosaveFieldStrings(body, TAP_DETAIL_FIELDS),
    updateTapDetails,
    validationFieldsFor([...TAP_DETAIL_FIELDS]),
    () => ({ acknowledgeTelemetryEndpointImpact: false }),
  );
  const saveMystery = (form: TapForm, context: AdminContext, params: TapParams) => {
    dependencies.tapService.updateAssignmentMystery(
      params.id!,
      {
        enabled: form.enabled === "true",
        revealBeverageType: form.revealBeverageType === "true",
        revealStyle: form.revealStyle === "true",
        revealAbv: form.revealAbv === "true",
        revealIbu: form.revealIbu === "true",
        revealOg: form.revealOg === "true",
        revealFg: form.revealFg === "true",
        revealSrm: form.revealSrm === "true",
        revealDescription: form.revealDescription === "true",
        revealRecipe: form.revealRecipe === "true",
        revealSensory: form.revealSensory === "true",
        revealHistory: form.revealHistory === "true",
      },
      actor(context),
    );
  };
  const saveAuthority = (form: TapForm, context: AdminContext, params: TapParams) => {
    const { requiresFreshBaseline } = dependencies.telemetryService.setTapInputs(
      params.id!,
      tapInputsFromForm(form),
      actor(context),
    );
    return requiresFreshBaseline
      ? "Sources saved. The next steady reading sets the new level."
      : "Sources saved.";
  };
  const saveDetector = (form: TapForm, context: AdminContext, params: TapParams) => {
    const override = detectorOverrideFromForm(
      form,
      dependencies.detectorService.getTapOverride(params.id!)?.override ?? {},
    );
    if (Object.keys(override).length === 0) {
      dependencies.detectorService.clearTapOverride(params.id!, actor(context));
      return;
    }
    const effective = mergeDetectorConfig(
      dependencies.detectorService.getGlobalConfig().config,
      override,
    );
    validateCompleteDetectorConfig(effective);
    dependencies.detectorService.setTapOverride(params.id!, override, actor(context));
  };
  const saveHealth = (form: TapForm, context: AdminContext, params: TapParams) => {
    const override = healthOverrideFromForm(
      form,
      dependencies.healthService.getEffectiveConfig(params.id!),
    );
    if (override === null) {
      dependencies.healthService.clearTapOverride(params.id!, actor(context));
      return;
    }
    dependencies.healthService.updateTapOverride(params.id!, override, actor(context));
  };

  registerTapFormAction(
    dependencies,
    "/admin/taps/create",
    "/admin/taps",
    (form, context) => {
      dependencies.tapService.createTap(
        {
          tapNumber: Number(form.tapNumber),
          name: nullable(form.name),
          enabled: form.enabled !== "false",
          gasType: nullable(form.gasType),
          ...servingSetupFromForm(form),
          notes: nullable(form.notes),
        },
        actor(context),
      );
    },
    {
      notice: "Tap added.",
      idempotent: true,
      showAgain: (page, refused) => renderNewTap(dependencies, page, refused),
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/update",
    (params) => tapPagePath(params.id ?? "", "identity"),
    (form, context, params) => {
      if (isTapNameOnlyForm(form)) {
        dependencies.tapService.autosaveName(
          params.id!,
          form.updatedAt!,
          { name: nullable(form.name) },
          actor(context),
        );
        return;
      }
      updateTapDetails(form, context, params);
    },
    {
      notice: "Tap updated.",
      validate: checkRevision,
      autosave: {
        // The name form saves with a revision check; the details form saves its whole form.
        handle: (body, context, params) => {
          if (TAP_DETAIL_FIELDS.some((field) => Object.hasOwn(body, field)))
            return detailsAutosave.handle(body, context, params);
          const fields = autosaveFieldStrings(body, ["updatedAt", "name"]);
          const updated = dependencies.tapService.autosaveName(
            params.id!,
            requiredAutosaveField(fields, "updatedAt"),
            { name: nullable(fields.name) },
            actor(context),
          );
          return {
            resource: { name: updated.name },
            revision: updated.updatedAt,
          };
        },
        current: (params) => {
          const current = dependencies.tapService.getTap(params.id!);
          return {
            current: { name: current.name, updatedAt: current.updatedAt },
            revision: current.updatedAt,
          };
        },
        validationFields: validationFieldsFor(["updatedAt", "name", ...TAP_DETAIL_FIELDS]),
      },
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/assign",
    (params) => tapPagePath(params.id ?? "", "identity"),
    (form, context, params) => {
      dependencies.tapService.assignFill(
        params.id!,
        { fillId: form.fillId, mystery: form.mystery === "true" },
        actor(context),
      );
    },
    { notice: "Filled Keg put on the Tap.", validate: checkRevision },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/mystery",
    (params) => tapPagePath(params.id ?? "", "card"),
    saveMystery,
    {
      notice: "Mystery Tap settings saved.",
      validate: checkRevision,
      autosave: tapAutosave(
        (body) =>
          autosaveFieldStrings(body, [
            "enabled",
            "revealBeverageType",
            "revealStyle",
            "revealAbv",
            "revealIbu",
            "revealOg",
            "revealFg",
            "revealSrm",
            "revealDescription",
            "revealRecipe",
            "revealSensory",
            "revealHistory",
          ]),
        saveMystery,
      ),
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/display",
    (params) => tapPagePath(params.id ?? "", "card"),
    (form, context, params) => {
      dependencies.displayService.setTapCardOverride(
        params.id!,
        tapCardOverrideFromForm(form),
        actor(context),
      );
    },
    {
      notice: "Saved for this Tap.",
      autosave: {
        handle: (body, context, params) => {
          const fields = autosaveFieldStrings(body, [
            "updatedAt",
            "showAbv",
            "showIbu",
            "showOg",
            "showFg",
            "showSrm",
          ]);
          const updated = dependencies.displayService.autosaveTapCardOverride(
            params.id!,
            requiredAutosaveField(fields, "updatedAt"),
            tapCardOverrideFromForm(fields),
            actor(context),
          );
          return {
            resource: safeTapOverrideResource(
              dependencies.displayService.getEffectiveTapCardSettings(params.id!),
            ),
            revision: updated.updatedAt,
          };
        },
        current: (params) => {
          const current = dependencies.tapService.getTap(params.id!);
          return {
            current: {
              tapId: params.id,
              updatedAt: current.updatedAt,
              settings: dependencies.displayService.getEffectiveTapCardSettings(params.id!)
                .settings,
            },
            revision: current.updatedAt,
          };
        },
        validationFields: validationFieldsFor([
          "updatedAt",
          "showAbv",
          "showIbu",
          "showOg",
          "showFg",
          "showSrm",
        ]),
      },
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/unassign",
    (params) => tapPagePath(params.id ?? "", "identity"),
    (_form, context, params) => {
      dependencies.tapService.unassign(params.id!, actor(context));
    },
    { notice: "Filled Keg taken off the Tap.", validate: checkRevision },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/move",
    (params) => tapPagePath(params.id ?? "", "identity"),
    (form, context, params) => {
      const tap = dependencies.tapService.getTap(params.id!);
      if (tap.activeAssignment === undefined || tap.activeAssignment === null) {
        throw new ApplicationError({
          category: "conflict",
          code: "tap.unassigned",
          clientMessage: "This Tap has no Filled Keg to move.",
        });
      }
      dependencies.tapService.moveFill(
        { fillId: tap.activeAssignment.fillId },
        { targetTapId: form.targetTapId },
        actor(context),
      );
    },
    { notice: "Filled Keg moved.", validate: checkRevision },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/authority",
    (params) => tapPagePath(params.id ?? "", "sensors"),
    (form, context, params) => ({ notice: saveAuthority(form, context, params) }),
    {
      notice: "Sources saved.",
      validate: checkRevision,
      autosave: tapAutosave(
        (body) => autosaveFieldStrings(body, SENSOR_FIELDS),
        saveAuthority,
        validationFieldsFor(SENSOR_FIELDS),
        (tapId) => inputNotes(dependencies, tapId),
      ),
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/detector-config",
    (params) => tapPagePath(params.id ?? "", "sensors"),
    saveDetector,
    {
      notice: "Pour detection saved.",
      validate: checkRevision,
      autosave: tapAutosave((body) => prefixedFieldStrings(body, "detector."), saveDetector),
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/health-config",
    (params) => tapPagePath(params.id ?? "", "sensors"),
    saveHealth,
    {
      notice: "Health rules saved.",
      validate: checkRevision,
      autosave: tapAutosave((body) => prefixedFieldStrings(body, "health."), saveHealth),
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/rebaseline",
    (params) => tapPagePath(params.id ?? "", "sensors"),
    (_form, context, params) => {
      dependencies.detectorService.manualRebaseline(params.id!, actor(context));
    },
    {
      notice: "Keg level reset. The next steady reading sets the new level.",
      validate: checkRevision,
    },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/maintenance",
    (params) => tapPagePath(params.id ?? "", "maintenance"),
    (form, context, params) => {
      dependencies.maintenanceService.logLines(
        form.allLines === "true" ? "all" : params.id!,
        (form.maintenanceType ?? "") as HealthMaintenanceType,
        { notes: nullable(form.notes) ?? null, day: form.performedOn },
        actor(context),
      );
    },
    { notice: "Line maintenance recorded.", idempotent: true },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/retire",
    (params) => tapPagePath(params.id ?? "", "identity"),
    (form, context, params) => {
      dependencies.tapService.retireTap(
        params.id!,
        { reason: nullable(form.reason) },
        actor(context),
      );
    },
    { notice: "Tap retired.", validate: checkRevision },
  );
  registerTapFormAction(
    dependencies,
    "/admin/taps/:id/delete",
    "/admin/taps",
    (form, context, params) => {
      const confirmation = form.confirmation ?? "";
      if (confirmation.trim().length === 0) {
        invalidForm("Type the Tap's name exactly as shown to delete it.");
      }
      const service = dependencies.tapService as TapService & {
        readonly deleteTapConfirmed?: (
          tapId: unknown,
          confirmation: unknown,
          input?: { readonly reason?: string | null },
          actor?: { readonly actorType?: "admin"; readonly sessionId?: string },
        ) => void;
      };
      if (typeof service.deleteTapConfirmed === "function") {
        const reason = nullable(form.reason);
        service.deleteTapConfirmed(
          params.id!,
          confirmation,
          reason === undefined ? {} : { reason },
          actor(context),
        );
        return;
      }
      // Compatibility for narrow service doubles; the production service
      // always takes the confirmed transactional path above.
      dependencies.tapService.deleteTap(
        params.id!,
        { confirmation, reason: nullable(form.reason) },
        actor(context),
      );
    },
    { notice: "Tap deleted.", validate: checkRevision },
  );
}

export function isTapNameOnlyForm(form: Readonly<Record<string, string>>): boolean {
  if (form.updatedAt === undefined || form.name === undefined) return false;
  return Object.keys(form).every(
    (field) => field === "_csrf" || field === "updatedAt" || field === "name",
  );
}
