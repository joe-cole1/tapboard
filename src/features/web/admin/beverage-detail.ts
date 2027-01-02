import type {
  BeverageDetailView,
  BeverageFlavorTab,
  BeverageInfoTab,
  BeveragePresentationTab,
  BeverageRecipeTab,
  BeverageUsageTab,
  BeverageValues,
  StyleChoice,
} from "../../../shared/web/admin-beverages.ts";
import { hasFlavorProfileContent } from "../../../shared/story/profile.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import { axes, otherAxes } from "../../../shared/tasting/answers.ts";
import { BEER_STYLES, matchStyle, type BeerStyle } from "../../../shared/tasting/styles.ts";
import { recipeAmount } from "../../../shared/web/recipe-presentation.ts";
import { BREWING_STAGES, BREWING_STAGE_LABELS } from "../../beverages/brewing-stage.ts";
import { MAX_RECIPE_FILE_BYTES } from "../../beverages/recipe-files/import.ts";
import type { BeverageDetailResult, BeverageService } from "../../beverages/service.ts";
import type { BeverageCurrentFill } from "../../beverages/types.ts";
import { beverageDisplayColor } from "../../story/vessels.ts";
import type { RegisterBeveragePagesDependencies } from "../contracts.ts";
import { ratingsTable } from "../rating-presentation.ts";
import {
  adminBeverageDetailDto,
  BEVERAGE_TYPE_OPTIONS,
  displayColourPicker,
  fillGlassOptions,
  beverageTypeLabel,
  safeColorForDisplay,
  safeVesselForDisplay,
  vesselDisplayName,
} from "./beverage-presentation.ts";
import { deletionImpactSentence } from "./blockers.ts";
import { flavorReason } from "./flavor-reasons.ts";
import { dateLabel, fillStateLabel, timestampLabel } from "./presentation.ts";
import { unitSystemOf } from "./units.ts";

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
  ) => readonly BeverageCurrentFill[];
};

type Dependencies = RegisterBeveragePagesDependencies;

export function beverageDetailView(
  dependencies: Dependencies,
  id: string,
  tab: BeverageTab,
): BeverageDetailView {
  const detail = dependencies.beverageService.getBeverage(id);
  const display = dependencies.displayService.getSettings();
  const linked = detail.beverage.ownershipType === "brewfather";
  const { name } = detail.effectivePresentation;
  const common = {
    documentTitle: `${name} · ${BEVERAGE_TABS.find((item) => item.id === tab)!.label}`,
    header: {
      title: name,
      colourCue: beverageDisplayColor(detail.effectivePresentation),
      badge: { label: linked ? "Brewfather linked" : "Custom beverage" },
    },
    tabs: {
      label: name,
      items: BEVERAGE_TABS.map((item) => ({
        label: item.label,
        href: beveragePagePath(id, item.id),
        current: item.id === tab,
      })),
    },
    beverage: {
      id,
      linked,
      updatedAt: detail.beverage.updatedAt,
      updatedAtLabel: timestampLabel(detail.beverage.updatedAt, display.timeZone),
    },
  };
  switch (tab) {
    case "info":
      return { ...common, tab, ...infoTab(dependencies, detail) };
    case "presentation":
      return { ...common, tab, ...presentationTab(dependencies, detail) };
    case "usage":
      return { ...common, tab, ...usageTab(dependencies, id) };
    case "recipe":
      return { ...common, tab, ...recipeTab(dependencies, detail) };
    case "flavor":
      return { ...common, tab, ...flavorTab(dependencies, detail) };
    case "delete": {
      const { impacts, tastingPartyCount: parties = 0 } =
        dependencies.beverageService.getDeletionImpact(id);
      return {
        ...common,
        tab,
        name,
        impact: [
          deletionImpactSentence(impacts, "beverages"),
          parties > 0
            ? `This also deletes ${parties} ${parties === 1 ? "tasting or judging session" : "tastings or judging sessions"}, with all answers, judge sheets, revisions, recovery links and published scores.`
            : "",
          "Private evaluations for this beverage are also deleted.",
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
  }
}

function values(detail: BeverageDetailResult): BeverageValues {
  const effective = detail.effectivePresentation;
  return {
    name: effective.name,
    beverageType: effective.beverageType,
    style: effective.style,
    abv: effective.abv,
    ibu: effective.ibu,
    og: effective.og,
    fg: effective.fg,
    manualDensityOverride: effective.manualDensityOverride,
    description: effective.description,
    fillGlass: safeVesselForDisplay(effective.fillGlass),
  };
}

/** Usage comes from the production service; small doubles may lack it. */
function usageOf(service: ServiceWithUsage, id: string) {
  return typeof service.getBeverageUsage === "function"
    ? service.getBeverageUsage(id)
    : { current: 0, total: 0 };
}

const styleName = ({ code, name }: BeerStyle) => ({ code, name });

/** A beer's BJCP style for tasting: its own style's name decides, unless Admin picked one. */
export function styleChoice(
  dependencies: Pick<Dependencies, "tastingService">,
  detail: BeverageDetailResult,
): StyleChoice | null {
  const { beverageType, style } = detail.effectivePresentation;
  if (beverageType !== "beer") return null;
  const automatic = matchStyle(style);
  return {
    selected: dependencies.tastingService.styleOverride(detail.beverage.id),
    automatic: automatic ? styleName(automatic) : null,
    options: BEER_STYLES.map(styleName),
  };
}

function infoTab(dependencies: Dependencies, detail: BeverageDetailResult): BeverageInfoTab {
  const { id, ownershipType } = detail.beverage;
  const { choices, revision, status, current } = dependencies.brewingService.get(id);
  const lastSyncedAt = detail.brewfatherLink?.lastSyncedAt ?? null;
  return {
    lastSyncedAtLabel:
      lastSyncedAt === null
        ? null
        : timestampLabel(lastSyncedAt, dependencies.displayService.getSettings().timeZone),
    usage: usageOf(dependencies.beverageService, id),
    values: {
      ...values(detail),
      srm: detail.effectivePresentation.srm,
      beverageTypeLabel: beverageTypeLabel(detail.effectivePresentation.beverageType),
    },
    beverageTypes: BEVERAGE_TYPE_OPTIONS,
    brewing: {
      ...choices,
      revision,
      stages: BREWING_STAGES.map((stage) => ({ value: stage, label: BREWING_STAGE_LABELS[stage] })),
      status: current
        ? [BREWING_STAGE_LABELS[current.stage], current.days].filter(Boolean).join(", ")
        : (status ?? "Not brewing"),
    },
    styleChoice: ownershipType === "custom" ? styleChoice(dependencies, detail) : null,
  };
}

const text = (value: string | null) => value || "—";
const percent = (value: number | null) => (value === null ? "—" : `${value}%`);
const gravity = (value: number | null) => (value === null ? "—" : value.toFixed(3));

/** How a linked beverage shows one value: from the recipe, and as Tapboard uses it. */
function overrideText(field: keyof BeverageValues, profile: Partial<BeverageValues>): string {
  switch (field) {
    case "beverageType":
      return beverageTypeLabel(profile.beverageType ?? "");
    case "abv":
      return percent(profile.abv ?? null);
    case "ibu":
      return String(profile.ibu ?? "—");
    case "og":
    case "fg":
      return gravity(profile[field] ?? null);
    case "fillGlass":
      return profile.fillGlass ? vesselDisplayName(profile.fillGlass) : "Style suggestion";
    case "manualDensityOverride":
      return String(profile.manualDensityOverride ?? "Worked out from final gravity");
    default:
      return text(profile[field] ?? null);
  }
}

/** Each value a linked beverage can override: inherited, cleared, or set here. */
function linkedValues(detail: BeverageDetailResult): BeveragePresentationTab["overrides"] {
  const source = detail.brewfatherSourceProfile;
  if (source === undefined) return null;
  const overrides = detail.presentationOverrides;
  const effective = values(detail);
  return OVERRIDE_FIELDS.map(([field, canClear]) => {
    const present =
      overrides?.[
        `override${field[0]!.toUpperCase()}${field.slice(1)}Present` as "overrideNamePresent"
      ] === true;
    const own = present ? (overrides?.[field] ?? null) : null;
    return {
      field,
      canClear,
      mode: !present ? "inherit" : canClear && own === null ? "clear" : "value",
      source:
        field === "manualDensityOverride"
          ? "Not supplied"
          : field === "fillGlass"
            ? "Style suggestion"
            : overrideText(field, { ...source, beverageType: source.beverageType ?? "" }),
      used: overrideText(field, effective),
      // A glass is offered only once it was picked here, since the recipe has none.
      value: String(own ?? (field === "fillGlass" ? null : effective[field]) ?? ""),
    };
  });
}

/** Presentation: glass and description (or the Brewfather overrides), then the colour picker. */
function presentationTab(
  dependencies: Dependencies,
  detail: BeverageDetailResult,
): BeveragePresentationTab {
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
    values: values(detail),
    overrides: linked ? linkedValues(detail) : null,
    beverageTypes: BEVERAGE_TYPE_OPTIONS,
    glasses: fillGlassOptions(),
    colourPicker,
    colourIntro: colourPicker.showSrm
      ? "Pick the beer's SRM, and a color only if the display should show something else."
      : "SRM describes beer only, so this beverage uses the default color until you pick one.",
    styleChoice: linked ? styleChoice(dependencies, detail) : null,
  };
}

/** Current usage: the Filled Kegs pouring this beverage, and the empty kegs a new Fill can use. */
function usageTab(dependencies: Dependencies, id: string): BeverageUsageTab {
  const service: ServiceWithUsage = dependencies.beverageService;
  const currentFills =
    typeof service.listCurrentFills === "function" ? service.listCurrentFills(id, 25) : [];
  return {
    usage: usageOf(service, id),
    currentFills: currentFills.map((fill) => ({
      id: fill.id,
      kegNumber: fill.kegNumber,
      kegLabel: fill.kegLabel,
      tapId: fill.tapId,
      tapNumber: fill.tapNumber,
      fillDate: dateLabel(fill.fillDate),
      badge: { label: fillStateLabel(fill.state), tone: fill.state },
    })),
    ratings: ratingsTable(dependencies.ratingsService.forBeverage(id)),
    availableKegs: dependencies.kegService
      .listKegs({ isActive: true })
      .filter(
        (keg) =>
          !dependencies.fillService
            .listFills({ kegId: keg.id })
            .some((fill) => fill.state !== "ended"),
      )
      .map((keg) => ({ id: keg.id, kegNumber: keg.kegNumber, label: keg.label })),
  };
}

/** The beverage with the flavor model's guidance, which only two tabs need. */
function guided(dependencies: Dependencies, detail: BeverageDetailResult) {
  const { id } = detail.beverage;
  const guidance =
    typeof dependencies.storyService?.getAdminBeverageGuidance === "function"
      ? dependencies.storyService.getAdminBeverageGuidance(id)
      : undefined;
  const units = unitSystemOf(dependencies.displayService.getSettings());
  return {
    guidance,
    units,
    safe: adminBeverageDetailDto(detail, { current: 0, total: 0 }, [], guidance, units),
  };
}

function recipeTab(dependencies: Dependencies, detail: BeverageDetailResult): BeverageRecipeTab {
  const { units, safe } = guided(dependencies, detail);
  return {
    recipeImport: safe.recipeImport,
    maxFileBytes: MAX_RECIPE_FILE_BYTES,
    sourceRecipes: (safe.guidance?.sourceRecipes ?? []).map((recipe) => ({
      title: recipe.provenance?.label ?? null,
      isPartial: recipe.status === "partial",
      notes: recipe.notes,
      ingredients: recipe.ingredients.map((ingredient) => ({
        name: ingredient.name,
        amount:
          ingredient.amount === null
            ? null
            : recipeAmount({ ...ingredient, grams: null }, units, ingredient.type ?? ""),
      })),
    })),
    customRecipeJson: detail.beverage.ownershipType === "custom" ? safe.customRecipeJson : null,
  };
}

function flavorTab(dependencies: Dependencies, detail: BeverageDetailResult): BeverageFlavorTab {
  const { guidance, units, safe } = guided(dependencies, detail);
  const { timeZone } = dependencies.displayService.getSettings();
  const beer = detail.effectivePresentation.beverageType === "beer";
  const details = safe.guidance?.flavorDetails;
  const profile = guidance?.flavorProfile;
  return {
    beer,
    profile: profile && hasFlavorProfileContent(profile) ? profile : null,
    history: dependencies.tastingService.history(detail.beverage.id).map((tasting) => ({
      id: tasting.id,
      updatedAt: tasting.updatedAt,
      date: timestampLabel(tasting.tastedAt, timeZone),
      kegNumber: tasting.kegNumber,
      isPublic: Boolean(tasting.isPublic),
    })),
    details: details
      ? {
          ...details,
          diagnostics: [...new Set(details.diagnostics)],
          reasons: guidance?.flavorDetails
            ? (beer ? axes : otherAxes).map((key) => ({
                label: TASTING_AXES[key].label,
                text: flavorReason(key, guidance.flavorDetails!.recipe.axes[key], units),
              }))
            : [],
        }
      : null,
  };
}
