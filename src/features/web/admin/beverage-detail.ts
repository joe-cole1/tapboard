import { hasFlavorProfileContent } from "../../../shared/story/profile.ts";
import { ratingsTable } from "../rating-presentation.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { BREWING_STAGES, BREWING_STAGE_LABELS } from "../../beverages/brewing-stage.ts";
import { MAX_RECIPE_FILE_BYTES } from "../../beverages/recipe-files/import.ts";
import type { BeverageService, BeverageDetailResult } from "../../beverages/service.ts";
import { beverageDisplayColor } from "../../story/vessels.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import { flavorReason } from "./flavor-reasons.ts";
import { axes, otherAxes } from "../../../shared/tasting/answers.ts";
import { BEER_STYLES, matchStyle } from "../../../shared/tasting/styles.ts";
import { type AdminContext } from "./context.ts";
import { renderAdmin } from "./layout.ts";
import {
  adminBeverageDetailDto,
  BEVERAGE_TYPE_OPTIONS,
  displayColourPicker,
  fillGlassOptions,
  safeColorForDisplay,
} from "./beverage-presentation.ts";
import { recipeAmount } from "../../../shared/web/recipe-presentation.ts";
import { unitSystemOf } from "./units.ts";
import {
  dateLabel,
  fillStateLabel,
  timestampLabel,
  type AutosaveForm,
  type PageHeader,
} from "./presentation.ts";
import type { RegisterBeveragePagesDependencies } from "../contracts.ts";

/** The Beverage page's tabs, in order; the first is the Beverage's own URL. */
export const BEVERAGE_TABS = [
  { id: "info", label: "Info", path: "" },
  { id: "presentation", label: "Presentation", path: "/presentation" },
  { id: "usage", label: "Current usage", path: "/usage" },
  { id: "recipe", label: "Recipe", path: "/recipe" },
  { id: "flavor", label: "Flavor", path: "/flavor" },
  { id: "delete", label: "Delete", path: "/delete" },
] as const;

export type BeverageTab = (typeof BEVERAGE_TABS)[number]["id"];

/** The fields a linked beverage can override, and whether each can be cleared. */
const OVERRIDE_FIELDS = [
  ["name", false],
  ["beverageType", false],
  ["style", true],
  ["abv", true],
  ["ibu", true],
  ["og", true],
  ["fg", true],
  ["description", true],
  ["fillGlass", true],
  ["manualDensityOverride", true],
] as const;

/** The live-saving forms on a Beverage's tabs. */
function beverageForms(id: string): Readonly<Record<string, AutosaveForm>> {
  const form = (action: string, fields: string): AutosaveForm => ({
    action: `/admin/beverages/${id}/${action}`,
    mode: "blur",
    resource: `beverage:${id}`,
    fields,
  });
  return {
    identity: form("update", "name,beverageType,style,abv,ibu,og,fg,manualDensityOverride"),
    presentation: form("update", "fillGlass,description"),
    overrides: form(
      "presentation",
      OVERRIDE_FIELDS.flatMap(([field]) => [`${field}Mode`, field]).join(","),
    ),
    recipe: form("recipe", "recipeJson"),
  };
}

/** Each override's mode select: inherited, cleared, or set to a value. */
function overrideModes(
  overrides: BeverageDetailResult["presentationOverrides"],
): readonly { readonly field: string; readonly mode: string; readonly canClear: boolean }[] {
  return OVERRIDE_FIELDS.map(([field, canClear]) => {
    const present =
      overrides?.[
        `override${field[0]!.toUpperCase()}${field.slice(1)}Present` as keyof NonNullable<
          typeof overrides
        >
      ] === true;
    const cleared = canClear && overrides?.[field as keyof NonNullable<typeof overrides>] === null;
    return { field, mode: !present ? "inherit" : cleared ? "clear" : "value", canClear };
  });
}

/** The URL of one tab of a Beverage's page. */
export function beveragePagePath(beverageId: string, tab: BeverageTab): string {
  const path = BEVERAGE_TABS.find((item) => item.id === tab)!.path;
  return `/admin/beverages/${encodeURIComponent(beverageId)}${path}`;
}

/** The fields a Custom Beverage's Presentation tab posts to `/update`; the rest are on Info. */
export const PRESENTATION_TAB_FIELDS = [
  "srm",
  "srmExact",
  "displayColor",
  "description",
  "fillGlass",
] as const;

/** Usage and the current Fills come from the production service; small doubles may lack them. */
type ServiceWithUsage = BeverageService & {
  readonly getBeverageUsage?: (beverageId: string) => {
    readonly current: number;
    readonly total: number;
  };
  readonly listCurrentFills?: (
    beverageId: string,
    limit?: number,
  ) => readonly Record<string, unknown>[];
};

export function renderBeverageDetail(
  dependencies: RegisterBeveragePagesDependencies,
  request: IncomingMessage,
  response: ServerResponse,
  context: AdminContext,
  params: Readonly<Record<string, string>>,
  tab: BeverageTab,
) {
  const id = params.id ?? "";
  const detail = dependencies.beverageService.getBeverage(id);
  const service = dependencies.beverageService as ServiceWithUsage;
  const usage =
    typeof service.getBeverageUsage === "function"
      ? service.getBeverageUsage(id)
      : { current: 0, total: 0 };
  // Guidance runs the flavor model, so only the tabs that show it ask for it.
  const guidance =
    (tab === "flavor" || tab === "recipe") &&
    typeof dependencies.storyService?.getAdminBeverageGuidance === "function"
      ? dependencies.storyService.getAdminBeverageGuidance(id)
      : undefined;
  const deletion = tab === "delete" ? dependencies.beverageService.getDeletionImpact(id) : null;
  const name = detail.effectivePresentation.name;
  const current = BEVERAGE_TABS.find((item) => item.id === tab)!;
  const display = dependencies.displayService.getSettings();
  const { timeZone } = display;
  const beverage = adminBeverageDetailDto(
    detail,
    usage,
    deletion?.impacts ?? [],
    guidance,
    unitSystemOf(display),
  );
  const linked = detail.beverage.ownershipType === "brewfather";
  const beer = detail.effectivePresentation.beverageType === "beer";
  const styleChoice =
    beer && tab === (linked ? "presentation" : "info")
      ? {
          selected: dependencies.tastingService.styleOverride(id),
          automatic: matchStyle(detail.effectivePresentation.style),
          options: BEER_STYLES,
        }
      : null;

  renderAdmin(
    dependencies,
    response,
    request,
    context,
    "/admin/beverage-detail",
    tab === "info" ? name : current.label,
    "/admin/beverages",
    {
      tab,
      header: {
        title: name,
        colourCue: beverageDisplayColor(detail.effectivePresentation),
        badge: {
          label:
            detail.beverage.ownershipType === "brewfather"
              ? "Brewfather linked"
              : "Custom beverage",
        },
        updated: {
          datetime: detail.beverage.updatedAt,
          label: timestampLabel(detail.beverage.updatedAt, timeZone),
        },
      } satisfies PageHeader,
      tabs: {
        label: name,
        items: BEVERAGE_TABS.map((item) => ({
          label: item.label,
          href: beveragePagePath(id, item.id),
          current: item.id === tab,
        })),
      },
      documentTitle: `${name} · ${current.label}`,
      ...(tab === "info"
        ? {}
        : { breadcrumbParents: [{ label: name, href: beveragePagePath(id, "info") }] }),
      beverage: {
        ...beverage,
        updatedAtLabel: timestampLabel(detail.beverage.updatedAt, timeZone),
        lastSyncedAtLabel:
          detail.brewfatherLink?.lastSyncedAt == null
            ? null
            : timestampLabel(detail.brewfatherLink.lastSyncedAt, timeZone),
      },
      beverageTypes: BEVERAGE_TYPE_OPTIONS,
      linked,
      styleChoice,
      forms: beverageForms(id),
      recipeAmount: (row: Parameters<typeof recipeAmount>[0] & { readonly type: string | null }) =>
        recipeAmount(row, unitSystemOf(display), row.type ?? ""),
      registry: TASTING_AXES,
      profile: guidance?.flavorProfile,
      showFlavorProfile: hasFlavorProfileContent(guidance?.flavorProfile),
      base: "/admin/beverages/" + id,
      partyHref: "/admin/tasting-parties?beverage=" + encodeURIComponent(id),
      deletedPartyCount: deletion?.tastingPartyCount ?? 0,
      beer,
      history:
        tab === "flavor"
          ? dependencies.tastingService
              .history(id)
              .map((t) => ({ ...t, date: timestampLabel(t.tastedAt, timeZone) }))
          : [],
      reasons: guidance?.flavorDetails
        ? (detail.effectivePresentation.beverageType === "beer" ? axes : otherAxes).map((key) => ({
            label: TASTING_AXES[key].label,
            text: flavorReason(
              key,
              guidance.flavorDetails!.recipe.axes[key],
              unitSystemOf(display),
            ),
          }))
        : [],
      maxFileBytes: MAX_RECIPE_FILE_BYTES,
      recipeImportHeading:
        beverage.recipeImport === "imported"
          ? {
              title: "Imported recipe",
              intro:
                "Read-only and permanent. To use a different recipe, add another beverage and import it there.",
            }
          : {
              title: "Brewfather recipe",
              intro: "Read-only recipe kept from the beverage's earlier Brewfather link.",
            },
      ...(tab === "info" ? { brewing: brewingSection(dependencies, id) } : {}),
      ...(tab === "presentation" ? presentationTab(detail) : {}),
      ...(tab === "usage" ? usageTab(dependencies, service, id) : {}),
    },
  );
}

/** Info: where the beverage is before it is in a keg, and what guests see of it. */
function brewingSection(dependencies: RegisterBeveragePagesDependencies, id: string) {
  const { choices, revision, status, current } = dependencies.brewingService.get(id);
  return {
    ...choices,
    revision,
    stages: BREWING_STAGES.map((stage) => ({ value: stage, label: BREWING_STAGE_LABELS[stage] })),
    status: current
      ? [BREWING_STAGE_LABELS[current.stage], current.days].filter(Boolean).join(", ")
      : (status ?? "Not brewing"),
  };
}

/** Presentation: glass and description (or the Brewfather overrides), then the colour picker. */
function presentationTab(detail: BeverageDetailResult) {
  const effective = detail.effectivePresentation;
  const overrides = detail.presentationOverrides;
  const linked = detail.beverage.ownershipType === "brewfather";
  const colourPicker = displayColourPicker({
    beverageType: effective.beverageType,
    srm: effective.srm,
    resolvedColor: beverageDisplayColor(effective),
    colourOverridden: linked
      ? overrides?.overrideDisplayColorPresent === true
      : safeColorForDisplay(effective.displayColor) !== null,
    linked,
    srmOverridden: overrides?.overrideSrmPresent === true,
  });
  return {
    fillGlassOptions: fillGlassOptions(),
    colourPicker,
    colourIntro: colourPicker.showSrm
      ? "Pick the beer's SRM, and a color only if the display should show something else."
      : "SRM describes beer only, so this beverage uses the default color until you pick one.",
    overrideModes: Object.fromEntries(overrideModes(overrides).map((item) => [item.field, item])),
  };
}

/** Current usage: the Filled Kegs pouring this beverage, and the empty kegs a new Fill can use. */
function usageTab(
  dependencies: RegisterBeveragePagesDependencies,
  service: ServiceWithUsage,
  id: string,
) {
  const currentFills =
    typeof service.listCurrentFills === "function" ? service.listCurrentFills(id, 25) : [];
  const availableKegs = dependencies.kegService
    .listKegs({ isActive: true })
    .filter(
      (keg) =>
        !dependencies.fillService
          .listFills({ kegId: keg.id })
          .some((fill) => fill.state !== "ended"),
    )
    .map((keg) => ({ id: keg.id, kegNumber: keg.kegNumber, label: keg.label }));
  return {
    currentFills: currentFills.map((fill) => ({
      ...fill,
      fillDate: dateLabel(String(fill.fillDate)),
      badge: { label: fillStateLabel(fill.state), tone: fill.state },
    })),
    availableKegs,
    ratings: ratingsTable(dependencies.ratingsService.forBeverage(id)),
  };
}
