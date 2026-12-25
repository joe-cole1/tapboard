import type { IncomingMessage } from "node:http";
import { BEVERAGE_SENSORY_AXES, type UpdateCustomBeverageInput } from "../../beverages/types.ts";
import {
  validateCreateCustomBeverageInput,
  validateDeleteBeverageInput,
  validateExpectedUpdatedAt,
  validateLinkBrewfatherCandidateInput,
  validateUpdateBeverageSensoryOverridesInput,
  validateUpdateCustomBeverageInput,
  validateUpdatePresentationOverridesInput,
} from "../../beverages/beverage-validation.ts";
import { BREWING_STAGES } from "../../beverages/brewing-stage.ts";
import type { BrewingView } from "../../beverages/brewing-service.ts";
import type { BeverageDetailResult } from "../../beverages/service.ts";
import { SAFE_DISPLAY_COLOR } from "../../story/vessels.ts";
import { MAX_BATCH_JSON_BODY_BYTES } from "../../../infrastructure/http/security/body.ts";
import {
  type AdminPageRequest,
  type RefusedForm,
  registerAdminGet,
  registerAdminAction,
  autosaveFieldStrings,
  validationFieldsFor,
  type AdminAutosaveSpec,
} from "./http.ts";
import { renderAdmin } from "./layout.ts";
import { filterForm, numberedPageNavigation } from "./presentation.ts";
import {
  adminBeverageListItem,
  adminBrewfatherCandidate,
  adminBrewingList,
  adminRecipeChoice,
  BEVERAGE_TYPE_OPTIONS,
  colourPickerResource,
  displayColourPicker,
  fillGlassOptions,
  sensoryOverridesFromForm,
  vesselFromForm,
  recipeFromForm,
  SENSORY_AXIS_OPTIONS,
  withPickedSrm,
} from "./beverage-presentation.ts";
import {
  BEVERAGE_TABS,
  PRESENTATION_TAB_FIELDS,
  beveragePagePath,
  renderBeverageDetail,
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
  RenderAdminDependencies,
} from "../contracts.ts";

/** Rows in the import list; the newest come first. */
const MAX_CANDIDATES_SHOWN = 500;
/** Completed batches come back every year, so the list stays short. */
const READY_TO_KEG_SHOWN = 10;

/** What is on its way, above the list of all beverages: brewing, ready to keg, and to import. */
function brewingSections(dependencies: RegisterBeveragePagesDependencies) {
  const { brewing, readyToKeg } = dependencies.brewingService.getOverview();
  const account = dependencies.beverageService.getBrewfatherStatus().account;
  return {
    brewing: adminBrewingList(brewing, dependencies.displayService.getBottomLineSettings()),
    readyToKeg: readyToKeg.slice(0, READY_TO_KEG_SHOWN),
    readyToKegMore: Math.max(0, readyToKeg.length - READY_TO_KEG_SHOWN),
    brewfatherCandidates: dependencies.beverageService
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

export function registerBeveragePages(dependencies: RegisterBeveragePagesDependencies): void {
  registerAdminGet(dependencies, "/admin/beverages", (request, response, context) => {
    const query = listQueryFromRequest(request);
    const index = dependencies.beverageService.listBeveragePage(query);
    const previousPage = index.page > 1 ? beveragePageHref(index.query, index.page - 1) : null;
    const nextPage =
      index.page < index.pageCount ? beveragePageHref(index.query, index.page + 1) : null;
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/beverages",
      "Beverages",
      "/admin/beverages",
      {
        beverages: index.items.map(adminBeverageListItem),
        ...(index.query === "" && index.page === 1 ? brewingSections(dependencies) : {}),
        filter: filterForm({
          action: "/admin/beverages",
          label: "Search beverages",
          search: { value: index.query, placeholder: "Name, style, type, or source" },
        }),
        empty: index.query
          ? {
              title: "No matching beverages",
              text: "Try a different search.",
            }
          : {
              title: "No beverages yet",
              text: "Add one here, or add Brewfather in Connections.",
            },
        pageNavigation: numberedPageNavigation(
          "Beverage pages",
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
      },
    );
  });

  // Like "new", ahead of /:id.
  registerAdminGet(dependencies, "/admin/beverages/from-file", (request, response, context) => {
    const id = requestUrl(request).searchParams.get("file");
    const file =
      id === null ? undefined : dependencies.recipeLibraryService.list(id, context.session.id);
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/beverage-from-file",
      "Add from a file",
      "/admin/beverages/from-file",
      {
        maxFileBytes: MAX_RECIPE_FILE_BYTES,
        gone: id !== null && file === undefined,
        file:
          file === undefined
            ? null
            : {
                id,
                format: RECIPE_FILE_FORMAT_NAMES[file.format],
                rows: file.choices.map(adminRecipeChoice),
              },
      },
    );
  });

  // Keep the static create path ahead of /:id so "new" can never be treated
  // as a beverage identifier by the small path router.
  registerAdminGet(dependencies, "/admin/beverages/new", (request, response, context) => {
    renderNewBeverage(dependencies, { request, response, context });
  });

  for (const tab of BEVERAGE_TABS) {
    registerAdminGet(
      dependencies,
      `/admin/beverages/:id${tab.path}`,
      (request, response, context, params) => {
        renderBeverageDetail(dependencies, request, response, context, params, tab.id);
      },
    );
  }
}

function renderNewBeverage(
  dependencies: RenderAdminDependencies,
  { request, response, context }: Omit<AdminPageRequest, "params">,
  refused?: RefusedForm,
): void {
  const typed = refused?.form ?? {};
  const srm = optionalNumber(withPickedSrm(typed).srm) ?? null;
  renderAdmin(
    dependencies,
    response,
    request,
    context,
    "/admin/beverage-new",
    "Add beverage",
    "/admin/beverages/new",
    {
      refused,
      beverageTypes: BEVERAGE_TYPE_OPTIONS,
      sensoryAxes: SENSORY_AXIS_OPTIONS,
      fillGlassOptions: fillGlassOptions(),
      // SRM and color start unset: a new beer's color matches its SRM.
      colourPicker: displayColourPicker({
        beverageType: "beer",
        srm: Number.isFinite(srm) ? srm : null,
        resolvedColor: typed.displayColor ?? SAFE_DISPLAY_COLOR,
        colourOverridden: typed.displayColorCustom === "true",
        linked: false,
        srmOverridden: false,
      }),
    },
  );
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
    current: (params) => {
      const detail = dependencies.beverageService.getBeverage(params.id!);
      return { current: safeBeverageCurrent(detail), revision: detail.beverage.updatedAt };
    },
    validationFields: validationFieldsFor(fields),
    ...(maxBytes === undefined ? {} : { maxBytes }),
  });
  const saveSensory = (form: BeverageForm, context: AdminContext, params: BeverageParams) => {
    dependencies.beverageService.updateSensoryOverrides(
      params.id!,
      validateUpdateBeverageSensoryOverridesInput(sensoryOverridesFromForm(form) ?? {}),
      actor(context),
    );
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

  registerAdminAction(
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
    "Saved for this beverage.",
    {},
    {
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
      current: (params) => {
        const detail = dependencies.beverageService.getBeverage(params.id!);
        return { current: safeBeverageCurrent(detail), revision: detail.beverage.updatedAt };
      },
      validationFields: validationFieldsFor(AUTOSAVE_OVERRIDE_FIELDS),
    },
  );

  registerAdminAction(
    dependencies,
    "/admin/beverages/create",
    "/admin/beverages",
    (posted, context) => {
      const form = withPickedSrm(posted);
      const sensoryOverrides = sensoryOverridesFromForm(form);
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
        ...(sensoryOverrides !== undefined ? { sensoryOverrides } : {}),
      });
      const created = dependencies.beverageService.createCustomBeverage(input, actor(context));
      return `/admin/beverages/${created.beverage.id}`;
    },
    "Beverage added.",
    {},
    undefined,
    (page, refused) => renderNewBeverage(dependencies, page, refused),
  );
  registerAdminAction(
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
    "Filled Keg added.",
  );
  registerAdminAction(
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
      const sensoryOverrides = sensoryOverridesFromForm(form);
      const expectedUpdatedAt = validateExpectedUpdatedAt(form.updatedAt, "updatedAt");
      const input = validateUpdateCustomBeverageInput({
        ...customBeverageAutosaveInput(form),
        ...(form.recipeJson !== undefined ? { recipe: recipeFromForm(form) } : {}),
        ...(sensoryOverrides !== undefined ? { sensoryOverrides } : {}),
      });
      dependencies.beverageService.updateCustomBeverage(
        params.id!,
        expectedUpdatedAt,
        input,
        actor(context),
      );
    },
    "Beverage updated.",
    {},
    {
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
      current: (params) => {
        const detail = dependencies.beverageService.getBeverage(params.id!);
        return { current: safeBeverageCurrent(detail), revision: detail.beverage.updatedAt };
      },
      validationFields: validationFieldsFor(["updatedAt", ...AUTOSAVE_BEVERAGE_FIELDS, "srmExact"]),
    },
  );
  registerAdminAction(
    dependencies,
    "/admin/beverages/:id/delete",
    // A refused deletion stays on the Delete tab; a deleted Beverage returns to the list.
    tabPath("delete"),
    (form, context, params) => {
      if (form.confirmationName === undefined || form.confirmationName.trim() === "") {
        invalidForm("Type the beverage's name exactly as shown to delete it.");
      }
      const reason = nullable(form.reason);
      const input = validateDeleteBeverageInput({
        confirmationName: form.confirmationName,
        ...(reason === undefined ? {} : { reason }),
      });
      dependencies.beverageService.deleteBeverage(params.id!, input, actor(context));
      return "/admin/beverages";
    },
    "Beverage deleted.",
  );
  registerAdminAction(
    dependencies,
    "/admin/beverages/:id/sensory",
    tabPath("sensory"),
    saveSensory,
    "Flavor values saved.",
    {},
    beverageAutosave(BEVERAGE_SENSORY_AXES, saveSensory),
  );
  registerAdminAction(
    dependencies,
    "/admin/beverages/:id/recipe",
    tabPath("recipe"),
    saveRecipe,
    "Custom recipe saved.",
    { maxFields: 3, maxBytes: 3_000_000 },
    // JSON escaping grows the recipe text, so its live save takes the largest JSON body.
    beverageAutosave(["updatedAt", "recipeJson"], saveRecipe, MAX_BATCH_JSON_BODY_BYTES),
  );
  // URL-encoding can triple the file text, so the body allows that plus the CSRF field.
  const recipeFileForm = { maxFields: 2, maxBytes: 3 * MAX_RECIPE_FILE_BYTES + 1_024 };
  registerAdminAction(
    dependencies,
    "/admin/beverages/from-file",
    "/admin/beverages/from-file",
    (form, context) => {
      const id = dependencies.recipeLibraryService.open(form.recipeFile ?? "", context.session.id);
      return { path: `/admin/beverages/from-file?file=${id}`, notice: "File read." };
    },
    "File read.",
    recipeFileForm,
  );
  registerAdminAction(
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
    "Beverages added.",
    { maxFields: MAX_RECIPES_PER_FILE + 2 },
  );
  registerAdminAction(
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
    "Recipe imported.",
    recipeFileForm,
  );
  registerAdminAction(
    dependencies,
    "/admin/beverages/:id/unlink",
    tabPath("info"),
    (_form, context, params) => {
      dependencies.beverageService.unlinkBeverage(params.id!, actor(context));
    },
    "Beverage unlinked. Brewfather no longer updates it.",
  );
  registerAdminAction(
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
    "Batches added.",
    { maxFields: 2 * MAX_CANDIDATES_SHOWN + 1, maxBytes: 512 * 1_024 },
  );
  const brewingFields = ["brewingRevision", "hidden", "mystery", "stage", "since"];
  const saveBrewing = (form: BeverageForm, context: AdminContext, params: BeverageParams) => {
    const stage = BREWING_STAGES.find((candidate) => candidate === form.stage) ?? null;
    if (stage === null && ![undefined, "", "none"].includes(form.stage))
      invalidForm("Choose a stage from the list.", "stage");
    return dependencies.brewingService.save(
      params.id!,
      form.brewingRevision ?? "",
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
  registerAdminAction(
    dependencies,
    "/admin/beverages/:id/brewing",
    tabPath("info"),
    (form, context, params) => {
      saveBrewing(form, context, params);
    },
    "Brewing saved.",
    {},
    {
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
  );
}

export function listQueryFromRequest(request: IncomingMessage): {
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

export function beveragePageHref(query: string, page: number): string {
  const params = new URLSearchParams();
  if (query.length > 0) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  const encoded = params.toString();
  return encoded.length === 0 ? "/admin/beverages" : `/admin/beverages?${encoded}`;
}

export const AUTOSAVE_BEVERAGE_FIELDS = [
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

export function customBeverageAutosaveInput(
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

export function safeBeverageCurrent(
  detail: BeverageDetailResult,
): Readonly<Record<string, unknown>> {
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

export function safeCustomBeverageResource(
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

export function safeBrewfatherResource(
  detail: BeverageDetailResult,
): Readonly<Record<string, unknown>> {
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
