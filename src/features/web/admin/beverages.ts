import type { IncomingMessage } from "node:http";
import { type UpdateCustomBeverageInput } from "../../beverages/types.ts";
import {
  validateCreateCustomBeverageInput,
  validateDeleteBeverageInput,
  validateExpectedUpdatedAt,
  validateLinkBrewfatherCandidateInput,
  validateUpdateCustomBeverageInput,
  validateUpdatePresentationOverridesInput,
} from "../../beverages/beverage-validation.ts";
import { BREWING_STAGES } from "../../beverages/brewing-stage.ts";
import type { BrewingView } from "../../beverages/brewing-service.ts";
import type { BeverageDetailResult, BeverageService } from "../../beverages/service.ts";
import { SAFE_DISPLAY_COLOR } from "../../story/vessels.ts";
import { MAX_BATCH_JSON_BODY_BYTES } from "../../../infrastructure/http/security/body.ts";
import type {
  BeverageListView,
  CalibrationView,
  NewBeverageView,
  RecipeFileView,
} from "../../../shared/web/admin-beverages.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import {
  registerAdminGet,
  autosaveFieldStrings,
  validationFieldsFor,
  type AdminAutosaveSpec,
} from "./http.ts";
import { sendAdminShell } from "./shell.ts";
import { registerFormAction, registerView } from "./views.ts";
import { filterForm } from "./presentation.ts";
import {
  adminBeverageListItem,
  adminBrewfatherCandidate,
  adminBrewingList,
  adminRecipeChoice,
  BEVERAGE_TYPE_OPTIONS,
  colourPickerResource,
  displayColourPicker,
  fillGlassOptions,
  vesselFromForm,
  recipeFromForm,
  withPickedSrm,
} from "./beverage-presentation.ts";
import {
  BEVERAGE_TABS,
  PRESENTATION_TAB_FIELDS,
  beveragePagePath,
  beverageDetailView,
  type BeverageTab,
} from "./beverage-detail.ts";
import { presentationOverridesFromForm } from "./presentation-overrides.ts";
import {
  MAX_RECIPE_FILE_BYTES,
  MAX_RECIPES_PER_FILE,
  RECIPE_FILE_FORMAT_NAMES,
} from "../../beverages/recipe-files/import.ts";
import { actor, requestUrl, type AdminContext } from "./context.ts";
import { nullable, optionalNumber, invalidForm } from "./forms.ts";
import type {
  RegisterBeveragePagesDependencies,
  RegisterBeverageMutationsDependencies,
} from "../contracts.ts";

/** Rows in the import list; the newest come first. */
const MAX_CANDIDATES_SHOWN = 500;
/** Completed batches come back every year, so the list stays short. */
const READY_TO_KEG_SHOWN = 10;

/** What is on its way, above the list of all beverages: brewing, ready to keg, and to import. */
function comingBeverages(
  dependencies: RegisterBeveragePagesDependencies,
): NonNullable<BeverageListView["coming"]> {
  const { brewing, readyToKeg } = dependencies.brewingService.getOverview();
  const account = dependencies.beverageService.getBrewfatherStatus().account;
  return {
    brewing: adminBrewingList(brewing, dependencies.displayService.getBottomLineSettings()),
    readyToKeg: readyToKeg
      .slice(0, READY_TO_KEG_SHOWN)
      .map(({ beverageId, name }) => ({ beverageId, name })),
    readyToKegMore: Math.max(0, readyToKeg.length - READY_TO_KEG_SHOWN),
    candidates: dependencies.beverageService
      .listAddableCandidates()
      .slice(0, MAX_CANDIDATES_SHOWN)
      .map(adminBrewfatherCandidate),
    // Batches of these stages never appear in the import list.
    notOffered: account?.enabled
      ? (["Fermenting", "Conditioning"] as const).filter(
          (status) => !account.discoveryStatuses.includes(status),
        )
      : [],
  };
}

function beverageListView(
  dependencies: RegisterBeveragePagesDependencies,
  request: IncomingMessage,
): BeverageListView {
  const index = dependencies.beverageService.listBeveragePage(listQueryFromRequest(request));
  return {
    beverages: index.items.map(adminBeverageListItem),
    ...(index.query === "" && index.page === 1 ? { coming: comingBeverages(dependencies) } : {}),
    filter: filterForm({
      action: "/admin/beverages",
      label: "Search beverages",
      search: { value: index.query, placeholder: "Name, style, type, or source" },
    }),
    empty: index.query
      ? { title: "No matching beverages", text: "Try a different search." }
      : {
          title: "No beverages yet",
          text: "Add one here, or add Brewfather in Connections.",
        },
    pagination: {
      page: index.page,
      pageCount: index.pageCount,
      total: index.total,
      previousHref: index.page > 1 ? beveragePageHref(index.query, index.page - 1) : null,
      nextHref: index.page < index.pageCount ? beveragePageHref(index.query, index.page + 1) : null,
    },
  };
}

export function registerBeveragePages(dependencies: RegisterBeveragePagesDependencies): void {
  // Keep the static paths ahead of /:id so "new" can never be treated
  // as a beverage identifier by the small path router.
  for (const path of ["", "/calibration", "/from-file", "/new"]) {
    registerAdminGet(dependencies, `/admin/beverages${path}`, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  }
  const views = "/api/admin/beverages/views";
  registerView(dependencies, `${views}/list`, (_params, request) =>
    beverageListView(dependencies, request),
  );
  registerView(dependencies, `${views}/calibration`, (): CalibrationView =>
    dependencies.readCalibration(),
  );
  registerView(dependencies, `${views}/from-file`, (_params, request, sessionId) =>
    recipeFileView(dependencies, requestUrl(request).searchParams.get("file"), sessionId),
  );
  registerView(dependencies, `${views}/new`, (): NewBeverageView => ({
    beverageTypes: BEVERAGE_TYPE_OPTIONS,
    glasses: fillGlassOptions(),
    // SRM and color start unset: a new beer's color matches its SRM.
    colourPicker: displayColourPicker({
      beverageType: "beer",
      srm: null,
      resolvedColor: SAFE_DISPLAY_COLOR,
      colourOverridden: false,
      linked: false,
      srmOverridden: false,
    }),
  }));
  for (const tab of BEVERAGE_TABS) {
    registerAdminGet(
      dependencies,
      `/admin/beverages/:id${tab.path}`,
      (_request, response, _context, params) => {
        dependencies.beverageService.getBeverage(params.id ?? "");
        sendAdminShell(dependencies, response);
      },
    );
    registerView(dependencies, `/api/admin/beverages/:id/view${tab.path}`, (params) =>
      beverageDetailView(dependencies, params.id!, tab.id),
    );
  }
}

function recipeFileView(
  dependencies: RegisterBeveragePagesDependencies,
  id: string | null,
  sessionId: string,
): RecipeFileView {
  const file = id === null ? undefined : dependencies.recipeLibraryService.list(id, sessionId);
  return {
    maxFileBytes: MAX_RECIPE_FILE_BYTES,
    gone: id !== null && file === undefined,
    file:
      id === null || file === undefined
        ? null
        : {
            id,
            format: RECIPE_FILE_FORMAT_NAMES[file.format],
            rows: file.choices.map(adminRecipeChoice),
          },
  };
}

/** The Beverage pages' forms save only what they were read from. */
export function checkBeverageRevision(
  service: Pick<BeverageService, "getBeverage">,
  id: string,
  form: Readonly<Record<string, string>>,
): BeverageDetailResult {
  const detail = service.getBeverage(id);
  if (validateExpectedUpdatedAt(form.updatedAt, "updatedAt") !== detail.beverage.updatedAt)
    throw new ApplicationError({
      category: "conflict",
      code: "beverage.settings_changed",
      clientMessage: "This Beverage changed elsewhere. Reload before saving again.",
    });
  return detail;
}

/**
 * The picker posts SRM and colour without a mode: a value overrides Brewfather's, and an empty
 * SRM clears it. Its reset buttons post the mode ("inherit") alone.
 */
function withPickerModes(form: Readonly<Record<string, string>>): Record<string, string> {
  const fields = withPickedSrm(form);
  for (const field of ["srm", "displayColor"]) {
    if (fields[field] !== undefined && fields[`${field}Mode`] === undefined)
      fields[`${field}Mode`] = fields[field] === "" ? "clear" : "value";
  }
  return fields;
}

export function registerBeverageMutations(
  dependencies: RegisterBeverageMutationsDependencies,
): void {
  type BeverageForm = Readonly<Record<string, string>>;
  type BeverageParams = Readonly<Record<string, string>>;
  const tabPath = (tab: BeverageTab) => (params: BeverageParams) =>
    beveragePagePath(params.id ?? "", tab);
  /**
   * Live save for a Beverage form whose service checks no revision: runs the form post's own
   * `save` on the posted fields, then answers with the Beverage's current revision, so every
   * live form on the page keeps the newest one.
   */
  const beverageAutosave = (
    fields: readonly string[],
    save: (form: BeverageForm, context: AdminContext, params: BeverageParams) => void,
    maxBytes?: number,
  ): AdminAutosaveSpec => ({
    handle: (body, context, params) => {
      save(autosaveFieldStrings(body, fields), context, params);
      return {
        resource: {},
        revision: dependencies.beverageService.getBeverage(params.id!).beverage.updatedAt,
      };
    },
    current: record,
    validationFields: validationFieldsFor(fields),
    ...(maxBytes === undefined ? {} : { maxBytes }),
  });
  const record = (params: BeverageParams) => {
    const detail = dependencies.beverageService.getBeverage(params.id!);
    return { current: safeBeverageCurrent(detail), revision: detail.beverage.updatedAt };
  };
  const saveRecipe = (form: BeverageForm, context: AdminContext, params: BeverageParams) => {
    const expectedUpdatedAt = validateExpectedUpdatedAt(form.updatedAt, "updatedAt");
    const input = validateUpdateCustomBeverageInput({ recipe: recipeFromForm(form) });
    dependencies.beverageService.updateCustomBeverage(
      params.id!,
      expectedUpdatedAt,
      input,
      actor(context),
    );
  };

  registerFormAction(
    dependencies,
    "/admin/beverages/:id/presentation",
    tabPath("presentation"),
    (form, context, params) => {
      const fields = withPickerModes(form);
      const expectedUpdatedAt = validateExpectedUpdatedAt(fields.updatedAt, "updatedAt");
      const input = validateUpdatePresentationOverridesInput(presentationOverridesFromForm(fields));
      dependencies.beverageService.updatePresentation(
        params.id!,
        expectedUpdatedAt,
        input,
        actor(context),
      );
    },
    {
      notice: "Saved for this beverage.",
      autosave: {
        handle: (body, context, params) => {
          const fields = withPickerModes(
            autosaveFieldStrings(body, [...AUTOSAVE_OVERRIDE_FIELDS, "srmExact"]),
          );
          const expectedUpdatedAt = validateExpectedUpdatedAt(fields.updatedAt, "updatedAt");
          const input = validateUpdatePresentationOverridesInput(
            presentationOverridesFromForm(fields),
          );
          const updated = dependencies.beverageService.updatePresentation(
            params.id!,
            expectedUpdatedAt,
            input,
            actor(context),
          );
          return {
            resource: { ...safeBrewfatherResource(updated), ...colourPickerResource(updated) },
            revision: updated.beverage.updatedAt,
          };
        },
        current: record,
        validationFields: validationFieldsFor(AUTOSAVE_OVERRIDE_FIELDS),
      },
    },
  );

  registerFormAction(
    dependencies,
    "/admin/beverages/create",
    // A refused form post goes back to the form. The page's own form keeps what was typed.
    "/admin/beverages/new",
    (posted, context) => {
      const form = withPickedSrm(posted);
      const input = validateCreateCustomBeverageInput({
        name: form.name,
        beverageType: form.beverageType || "beer",
        style: nullable(form.style),
        abv: optionalNumber(form.abv),
        ibu: optionalNumber(form.ibu),
        og: optionalNumber(form.og),
        fg: optionalNumber(form.fg),
        srm: optionalNumber(form.srm),
        // A colour input always has a value, so it counts only once its switch is on.
        displayColor: form.displayColorCustom === "true" ? nullable(form.displayColor) : undefined,
        description: nullable(form.description),
        fillGlass: vesselFromForm(form.fillGlass),
        manualDensityOverride: optionalNumber(form.manualDensityOverride),
        ...(form.recipeJson !== undefined ? { recipe: recipeFromForm(form) } : {}),
      });
      const created = dependencies.beverageService.createCustomBeverage(input, actor(context));
      return { path: beveragePagePath(created.beverage.id, "info"), notice: "Beverage added." };
    },
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/:id/create-fill",
    tabPath("usage"),
    (form, context, params) => {
      dependencies.fillService.createFill(
        {
          beverageId: params.id!,
          kegId: form.kegId,
          ...(form.fillDate ? { fillDate: form.fillDate } : {}),
        },
        actor(context),
      );
    },
    { notice: "Filled Keg added." },
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/:id/update",
    // Info and Presentation both post here; each form returns to its own tab.
    (params, form) =>
      beveragePagePath(
        params.id ?? "",
        PRESENTATION_TAB_FIELDS.some((field) => form[field] !== undefined)
          ? "presentation"
          : "info",
      ),
    (posted, context, params) => {
      // Each form posts only its own fields; the rest of the Beverage stays as it is.
      const form = withPickedSrm(posted);
      const expectedUpdatedAt = validateExpectedUpdatedAt(form.updatedAt, "updatedAt");
      const input = validateUpdateCustomBeverageInput({
        ...customBeverageAutosaveInput(form),
        ...(form.recipeJson !== undefined ? { recipe: recipeFromForm(form) } : {}),
      });
      dependencies.beverageService.updateCustomBeverage(
        params.id!,
        expectedUpdatedAt,
        input,
        actor(context),
      );
    },
    {
      notice: "Beverage updated.",
      autosave: {
        handle: (body, context, params) => {
          const fields = withPickedSrm(
            autosaveFieldStrings(body, ["updatedAt", ...AUTOSAVE_BEVERAGE_FIELDS, "srmExact"]),
          );
          const expectedUpdatedAt = validateExpectedUpdatedAt(fields.updatedAt, "updatedAt");
          const input = validateUpdateCustomBeverageInput(customBeverageAutosaveInput(fields));
          const updated = dependencies.beverageService.updateCustomBeverage(
            params.id!,
            expectedUpdatedAt,
            input,
            actor(context),
          );
          return {
            resource: { ...safeCustomBeverageResource(updated), ...colourPickerResource(updated) },
            revision: updated.beverage.updatedAt,
          };
        },
        current: record,
        validationFields: validationFieldsFor([
          "updatedAt",
          ...AUTOSAVE_BEVERAGE_FIELDS,
          "srmExact",
        ]),
      },
    },
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/:id/delete",
    // A refused deletion stays on the Delete tab; a deleted Beverage returns to the list.
    tabPath("delete"),
    (form, context, params) => {
      if (form.confirmationName === undefined || form.confirmationName.trim() === "") {
        invalidForm("Type the beverage's name exactly as shown to delete it.", "confirmationName");
      }
      checkBeverageRevision(dependencies.beverageService, params.id!, form);
      const reason = nullable(form.reason);
      const input = validateDeleteBeverageInput({
        confirmationName: form.confirmationName,
        ...(reason === undefined ? {} : { reason }),
      });
      dependencies.beverageService.deleteBeverage(params.id!, input, actor(context));
      return { path: "/admin/beverages", notice: "Beverage deleted." };
    },
    { record },
  );
  registerFormAction(dependencies, "/admin/beverages/:id/recipe", tabPath("recipe"), saveRecipe, {
    notice: "Custom recipe saved.",
    form: { maxFields: 3, maxBytes: 3_000_000 },
    // JSON escaping grows the recipe text, so its live save takes the largest JSON body.
    autosave: beverageAutosave(["updatedAt", "recipeJson"], saveRecipe, MAX_BATCH_JSON_BODY_BYTES),
  });
  // Encoding grows the file text: a form post can triple it, and JSON can double it.
  const recipeFileLimits = {
    form: { maxFields: 2, maxBytes: 3 * MAX_RECIPE_FILE_BYTES + 1_024 },
    maxBytes: 2 * MAX_RECIPE_FILE_BYTES + 1_024,
  };
  registerFormAction(
    dependencies,
    "/admin/beverages/from-file",
    "/admin/beverages/from-file",
    (form, context) => {
      const id = dependencies.recipeLibraryService.open(form.recipeFile ?? "", context.session.id);
      return { path: `/admin/beverages/from-file?file=${id}`, notice: "File read." };
    },
    recipeFileLimits,
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/from-file/add",
    // A refused choice goes back to the same list.
    (_params, form) =>
      form.file === undefined
        ? "/admin/beverages/from-file"
        : `/admin/beverages/from-file?file=${encodeURIComponent(form.file)}`,
    (form, context) => {
      const rows = Object.keys(form).flatMap((field) => {
        const row = /^recipe(\d{1,3})$/u.exec(field)?.[1];
        return row === undefined ? [] : [Number(row)];
      });
      const added = dependencies.recipeLibraryService.add(
        form.file ?? "",
        context.session.id,
        rows,
        actor(context),
      );
      return added.length === 1
        ? { path: beveragePagePath(added[0]!, "info"), notice: "Beverage added." }
        : { path: "/admin/beverages", notice: `${added.length} beverages added.` };
    },
    { form: { maxFields: MAX_RECIPES_PER_FILE + 2 } },
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/:id/recipe-import",
    tabPath("recipe"),
    (form, context, params) => {
      const { format } = dependencies.beverageService.importRecipeFile(
        params.id!,
        form.recipeFile ?? "",
        actor(context),
      );
      return { notice: `Recipe imported (${RECIPE_FILE_FORMAT_NAMES[format]}).` };
    },
    {
      ...recipeFileLimits,
      validate: (form, params) => {
        checkBeverageRevision(dependencies.beverageService, params.id!, form);
      },
      record,
    },
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/:id/unlink",
    tabPath("info"),
    (form, context, params) => {
      checkBeverageRevision(dependencies.beverageService, params.id!, form);
      dependencies.beverageService.unlinkBeverage(params.id!, actor(context));
    },
    { notice: "Beverage unlinked. Brewfather no longer updates it.", record },
  );
  registerFormAction(
    dependencies,
    "/admin/beverages/brewfather/link",
    "/admin/beverages",
    (form, context) => {
      // Each row of the list posts its batch and its Mystery tick under its own number.
      const chosen = Object.entries(form).flatMap(([field, sourceBatchId]) => {
        const row = /^batch(\d+)$/u.exec(field)?.[1];
        return row === undefined
          ? []
          : [
              {
                ...validateLinkBrewfatherCandidateInput({ sourceBatchId }),
                mystery: form[`mystery${row}`] === "true",
              },
            ];
      });
      const added = dependencies.beverageService.linkBrewfatherCandidates(chosen, actor(context));
      return added.length === 1
        ? { path: beveragePagePath(added[0]!.beverage.id, "info"), notice: "Batch added." }
        : { notice: `${added.length} batches added.` };
    },
    {
      form: { maxFields: 2 * MAX_CANDIDATES_SHOWN + 1, maxBytes: 512 * 1_024 },
      maxBytes: MAX_BATCH_JSON_BODY_BYTES,
    },
  );
  // The stage form keeps its own revision, apart from the Beverage's. Every form of the pages names
  // its record's revision `updatedAt`; older pages still send `brewingRevision`.
  const brewingFields = ["updatedAt", "brewingRevision", "hidden", "mystery", "stage", "since"];
  const saveBrewing = (form: BeverageForm, context: AdminContext, params: BeverageParams) => {
    const stage = BREWING_STAGES.find((candidate) => candidate === form.stage) ?? null;
    if (stage === null && ![undefined, "", "none"].includes(form.stage))
      invalidForm("Choose a stage from the list.", "stage");
    return dependencies.brewingService.save(
      params.id!,
      form.brewingRevision ?? form.updatedAt ?? "",
      {
        hidden: form.hidden === "true",
        mystery: form.mystery === "true",
        stage,
        since: nullable(form.since) ?? null,
      },
      actor(context),
    );
  };
  const brewingResource = ({ choices }: BrewingView) => ({
    hidden: choices.hidden,
    mystery: choices.mystery,
    stage: choices.stage ?? "none",
    since: choices.since ?? "",
  });
  registerFormAction(
    dependencies,
    "/admin/beverages/:id/brewing",
    tabPath("info"),
    (form, context, params) => {
      saveBrewing(form, context, params);
    },
    {
      notice: "Brewing saved.",
      autosave: {
        handle: (body, context, params) => {
          const saved = saveBrewing(autosaveFieldStrings(body, brewingFields), context, params);
          return { resource: brewingResource(saved), revision: saved.revision };
        },
        current: (params) => {
          const view = dependencies.brewingService.get(params.id!);
          return { current: brewingResource(view), revision: view.revision };
        },
        validationFields: validationFieldsFor(brewingFields),
      },
    },
  );
}

function listQueryFromRequest(request: IncomingMessage): {
  readonly q: string;
  readonly page: number;
} {
  const params = requestUrl(request).searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 80);
  const parsedPage = Number(params.get("page") ?? "1");
  return {
    q,
    page:
      Number.isInteger(parsedPage) && Number.isFinite(parsedPage)
        ? Math.min(10_000, Math.max(1, parsedPage))
        : 1,
  };
}

function beveragePageHref(query: string, page: number): string {
  const params = new URLSearchParams();
  if (query.length > 0) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  const encoded = params.toString();
  return encoded.length === 0 ? "/admin/beverages" : `/admin/beverages?${encoded}`;
}

const AUTOSAVE_BEVERAGE_FIELDS = [
  "name",
  "beverageType",
  "style",
  "abv",
  "ibu",
  "og",
  "fg",
  "srm",
  "displayColor",
  "description",
  "fillGlass",
  "manualDensityOverride",
] as const;

/** The Brewfather override form's autosave fields: a mode and a value per field. */
const AUTOSAVE_OVERRIDE_FIELDS = [
  "updatedAt",
  ...AUTOSAVE_BEVERAGE_FIELDS.flatMap((field) => [`${field}Mode`, field]),
];

function customBeverageAutosaveInput(
  body: Readonly<Record<string, unknown>>,
): UpdateCustomBeverageInput {
  const values = autosaveFieldStrings(body, AUTOSAVE_BEVERAGE_FIELDS);
  return {
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values.beverageType === undefined
      ? {}
      : {
          beverageType: values.beverageType as NonNullable<
            UpdateCustomBeverageInput["beverageType"]
          >,
        }),
    ...(values.style === undefined ? {} : { style: nullable(values.style)! }),
    ...(values.abv === undefined ? {} : { abv: optionalNumber(values.abv) ?? null }),
    ...(values.ibu === undefined ? {} : { ibu: optionalNumber(values.ibu) ?? null }),
    ...(values.og === undefined ? {} : { og: optionalNumber(values.og) ?? null }),
    ...(values.fg === undefined ? {} : { fg: optionalNumber(values.fg) ?? null }),
    ...(values.srm === undefined ? {} : { srm: optionalNumber(values.srm) ?? null }),
    ...(values.displayColor === undefined ? {} : { displayColor: nullable(values.displayColor)! }),
    ...(values.description === undefined ? {} : { description: nullable(values.description)! }),
    ...(values.fillGlass === undefined ? {} : { fillGlass: vesselFromForm(values.fillGlass)! }),
    ...(values.manualDensityOverride === undefined
      ? {}
      : { manualDensityOverride: optionalNumber(values.manualDensityOverride) ?? null }),
  };
}

function safeBeverageCurrent(detail: BeverageDetailResult): Readonly<Record<string, unknown>> {
  return {
    name: detail.effectivePresentation.name,
    beverageType: detail.effectivePresentation.beverageType,
    style: detail.effectivePresentation.style,
    abv: detail.effectivePresentation.abv,
    ibu: detail.effectivePresentation.ibu,
    og: detail.effectivePresentation.og,
    fg: detail.effectivePresentation.fg,
    srm: detail.effectivePresentation.srm,
    displayColor: detail.effectivePresentation.displayColor,
    description: detail.effectivePresentation.description,
    fillGlass: detail.effectivePresentation.fillGlass,
    manualDensityOverride: detail.effectivePresentation.manualDensityOverride,
    updatedAt: detail.beverage.updatedAt,
  };
}

function safeCustomBeverageResource(
  detail: BeverageDetailResult,
): Readonly<Record<string, unknown>> {
  return {
    name: detail.effectivePresentation.name,
    beverageType: detail.effectivePresentation.beverageType,
    style: detail.effectivePresentation.style ?? "",
    abv: detail.effectivePresentation.abv ?? "",
    ibu: detail.effectivePresentation.ibu ?? "",
    og: detail.effectivePresentation.og ?? "",
    fg: detail.effectivePresentation.fg ?? "",
    srm: detail.effectivePresentation.srm ?? "",
    displayColor: detail.effectivePresentation.displayColor ?? "",
    description: detail.effectivePresentation.description ?? "",
    fillGlass: detail.effectivePresentation.fillGlass ?? "",
    manualDensityOverride: detail.effectivePresentation.manualDensityOverride ?? "",
  };
}

function safeBrewfatherResource(detail: BeverageDetailResult): Readonly<Record<string, unknown>> {
  const overrides = detail.presentationOverrides;
  const effective = detail.effectivePresentation;
  const result: Record<string, unknown> = {};
  for (const field of AUTOSAVE_BEVERAGE_FIELDS) {
    const capitalized = `${field[0]!.toUpperCase()}${field.slice(1)}`;
    const present = Boolean(overrides?.[`override${capitalized}Present` as keyof typeof overrides]);
    const overrideValue = overrides?.[field as keyof typeof overrides];
    const canClear = field !== "name" && field !== "beverageType";
    const value = effective[field];
    result[`${field}Mode`] = !present
      ? "inherit"
      : canClear && overrideValue === null
        ? "clear"
        : "value";
    result[field] = value ?? "";
  }
  return result;
}
