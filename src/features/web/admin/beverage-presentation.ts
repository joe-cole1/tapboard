import { BREWING_STAGE_LABELS } from "../../beverages/brewing-stage.ts";
import type { AdminBrewingItem, BrewingStageSwitches } from "../../beverages/brewing-service.ts";
import type { RecipeChoice } from "../../beverages/recipe-files/library.ts";
import type { BottomLineSettings } from "../../display/types.ts";
import { deletionImpactSentence } from "./blockers.ts";
import { SENSORY_LABELS, VESSEL_IDS } from "../../story/index.ts";
import { OFFLINE_RECIPE_ACCOUNT_ID } from "../../beverages/recipe-files/import.ts";
import {
  beverageDisplayColor,
  getVesselDescriptor,
  SAFE_DISPLAY_COLOR,
  SRM_COLOR_PALETTE,
} from "../../story/vessels.ts";
import {
  BEVERAGE_SENSORY_AXES,
  BEVERAGE_SENSORY_CANONICAL_MAX,
  BEVERAGE_SENSORY_CANONICAL_MIN,
  BEVERAGE_TYPES,
  type BeverageListRecord,
  type BeverageType,
  type BrewfatherCandidate,
  type UpdateCustomBeverageInput,
} from "../../beverages/types.ts";
import type { BeverageDetailResult } from "../../beverages/service.ts";
import { invalidForm, nullableNumber } from "./forms.ts";
import { catalogGapLabel, flavorNotes } from "./flavor-notes.ts";
import { volume } from "./presentation.ts";
import type { UnitSystem } from "./units.ts";

const BEVERAGE_TYPE_LABELS: Readonly<Record<BeverageType, string>> = {
  beer: "Beer",
  cider: "Cider",
  mead: "Mead",
  seltzer: "Seltzer",
  soda: "Soda",
  water: "Water",
  cocktail: "Cocktail",
  kombucha: "Kombucha",
  coffee: "Coffee",
  other: "Other",
};

/** The readable name of a stored beverage type; unknown values pass through unchanged. */
export function beverageTypeLabel(value: string): string {
  return (BEVERAGE_TYPE_LABELS as Readonly<Record<string, string>>)[value] ?? value;
}

/** Beverage type choices for a dropdown, in the stored order. */
export const BEVERAGE_TYPE_OPTIONS: readonly {
  readonly value: BeverageType;
  readonly label: string;
}[] = BEVERAGE_TYPES.map((value) => ({ value, label: BEVERAGE_TYPE_LABELS[value] }));

/** The sensory axes in display order, with the names Story and Admin show. */
export const SENSORY_AXIS_OPTIONS = BEVERAGE_SENSORY_AXES.map((key) => ({
  key,
  label: SENSORY_LABELS[key],
}));

export function safeSensoryOverride(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= BEVERAGE_SENSORY_CANONICAL_MIN &&
    value <= BEVERAGE_SENSORY_CANONICAL_MAX
    ? value
    : null;
}

export function recipeFromForm(
  form: Readonly<Record<string, string>>,
): UpdateCustomBeverageInput["recipe"] {
  const serialized = form.recipeJson ?? "";
  // Whitespace-only input is the no-JS delete affordance. Do not trim a
  // non-empty payload: the service owns validation and the JSON values must
  // retain every supported character exactly as entered.
  if (serialized.trim() === "") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized) as unknown;
  } catch {
    invalidForm("The recipe is not valid JSON.");
  }
  if (parsed === null) return null;
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    invalidForm("Recipe must be a JSON object.");
  }
  return parsed;
}

/** Flavor values are stored from 0 to 10 and shown everywhere from 0 to 5. */
const SENSORY_STORED_PER_SHOWN = 2;

/** A stored flavor value as the form shows it; empty when the recipe decides. */
export function sensoryInput(stored: number | null | undefined): string {
  return stored === null || stored === undefined ? "" : String(stored / SENSORY_STORED_PER_SHOWN);
}

export function sensoryOverridesFromForm(
  form: Readonly<Record<string, string>>,
): UpdateCustomBeverageInput["sensoryOverrides"] | undefined {
  if (!BEVERAGE_SENSORY_AXES.some((axis) => form[axis] !== undefined)) return undefined;
  return Object.fromEntries(
    BEVERAGE_SENSORY_AXES.flatMap((axis) => {
      const typed = nullableNumber(form[axis]);
      if (typed === undefined) return [];
      const value = typed === null ? null : typed * SENSORY_STORED_PER_SHOWN;
      if (
        value !== null &&
        !(value >= BEVERAGE_SENSORY_CANONICAL_MIN && value <= BEVERAGE_SENSORY_CANONICAL_MAX)
      )
        invalidForm("Use a number from 0 to 5.", axis);
      return [[axis, value]];
    }),
  );
}

export function vesselFromForm(
  value: string | undefined,
  field = "fillGlass",
): string | null | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!(VESSEL_IDS as readonly string[]).includes(trimmed)) {
    invalidForm("Choose a glass from the list.", field);
  }
  return trimmed;
}

/** The SRM radio a value selects: its palette swatch, or "exact" for any other value. */
export function srmChoice(srm: number | null): string {
  return srm !== null && SRM_COLOR_PALETTE.some((entry) => entry.srm === srm)
    ? String(srm)
    : "exact";
}

/**
 * A colour-picker form's fields with `srm` resolved: a swatch posts its number, and "Exact value"
 * posts the number field, which is read only then (one input per value).
 */
export function withPickedSrm(form: Readonly<Record<string, string>>): Record<string, string> {
  const { srmExact, ...fields }: Record<string, string> = form;
  if (fields.srm === "exact") fields.srm = srmExact ?? "";
  return fields;
}

/**
 * What the display colour picker shows: SRM swatches for a beer, and the colour, which
 * matches SRM (or the Brewfather value) until someone picks one.
 */
export function displayColourPicker(input: {
  readonly beverageType: string | null;
  readonly srm: number | null;
  readonly resolvedColor: string;
  readonly colourOverridden: boolean;
  /** Linked beverages inherit from Brewfather, so their SRM can be reset too. */
  readonly linked: boolean;
  readonly srmOverridden: boolean;
}) {
  const isBeer = (input.beverageType ?? "beer").trim().toLowerCase() === "beer";
  const choice = srmChoice(input.srm);
  const inherited = input.linked ? "From Brewfather" : isBeer ? "Matches SRM" : "Default color";
  const overridden = input.linked ? "This beverage only" : "Custom color";
  return {
    showSrm: isBeer,
    linked: input.linked,
    swatches: SRM_COLOR_PALETTE.map((entry) => ({
      value: String(entry.srm),
      color: entry.color,
      selected: choice === String(entry.srm),
    })),
    exactSelected: input.srm !== null && choice === "exact",
    srmExact: input.srm ?? "",
    srmOverridden: input.linked && input.srmOverridden,
    srmLabels: { inherited: "From Brewfather", overridden: "This beverage only" },
    colour: /^#[0-9A-F]{6}$/iu.test(input.resolvedColor) ? input.resolvedColor : SAFE_DISPLAY_COLOR,
    colourOverridden: input.colourOverridden,
    colourLabels: { inherited, overridden },
    colourResetLabel: input.linked
      ? "Reset display color to the Brewfather value"
      : isBeer
        ? "Reset display color to match SRM"
        : "Reset display color to the default",
  };
}

/** The picker's part of a live-save answer, so the page can redraw it without a reload. */
export function colourPickerResource(detail: BeverageDetailResult): Record<string, unknown> {
  const effective = detail.effectivePresentation;
  const overrides = detail.presentationOverrides;
  const linked = detail.beverage.ownershipType === "brewfather";
  return {
    // No SRM selects nothing, as the page renders it.
    srm: effective.srm === null ? "" : srmChoice(effective.srm),
    srmExact: effective.srm ?? "",
    resolvedColor: beverageDisplayColor(effective),
    colourOverridden: linked
      ? overrides?.overrideDisplayColorPresent === true
      : safeColorForDisplay(effective.displayColor) !== null,
    srmOverridden: linked && overrides?.overrideSrmPresent === true,
  };
}

export function safeVesselForDisplay(value: unknown): string | null {
  return typeof value === "string" && (VESSEL_IDS as readonly string[]).includes(value)
    ? value
    : null;
}

export function safeColorForDisplay(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value) ? value : null;
}

export function vesselDisplayName(value: string): string {
  const names: Readonly<Record<string, string>> = {
    corny_keg: "Corny keg",
    pint_glass: "Pint glass",
    tulip_glass: "Tulip glass",
    wheat_glass: "Wheat glass",
    mug: "Mug",
    stout_glass: "Stout glass",
    snifter: "Snifter",
    nonic_pint: "Nonic pint",
    shaker_pint: "Shaker pint",
    pilsner_flute: "Pilsner flute",
    stange: "Stange",
    goblet: "Goblet",
    teku: "Teku",
    thistle: "Thistle",
    ipa_glass: "IPA glass",
    tasting_glass: "Tasting glass",
    stemmed_lager: "Stemmed lager",
  };
  return names[value] ?? value;
}

export function fillGlassOptions() {
  return VESSEL_IDS.map((id) => ({
    id,
    label: vesselDisplayName(id),
    graphic: getVesselDescriptor(id),
  }));
}

export function boundedAdminString(value: unknown, maxBytes: number): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return value.slice(0, maxBytes);
}

export function boundedAdminNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function safeAdminRecipe(value: unknown): {
  readonly notes: string | null;
  readonly ingredients: readonly {
    readonly name: string;
    readonly amount: number | null;
    readonly unit: string | null;
    readonly note: string | null;
  }[];
  readonly steps: readonly {
    readonly name: string;
    readonly temperatureC: number | null;
    readonly timeMinutes: number | null;
    readonly note: string | null;
  }[];
} | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const rawIngredients = Array.isArray(record.ingredients) ? record.ingredients : [];
  const rawSteps = Array.isArray(record.steps) ? record.steps : [];
  const ingredients = rawIngredients.slice(0, 200).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const ingredient = item as Record<string, unknown>;
    const name = boundedAdminString(ingredient.name, 160);
    if (name === null) return [];
    return [
      {
        name,
        amount: boundedAdminNumber(ingredient.amount),
        unit: boundedAdminString(ingredient.unit, 32),
        note: boundedAdminString(ingredient.note, 255),
      },
    ];
  });
  const steps = rawSteps.slice(0, 100).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const step = item as Record<string, unknown>;
    const name = boundedAdminString(step.name, 160);
    if (name === null) return [];
    return [
      {
        name,
        temperatureC: boundedAdminNumber(step.temperatureC),
        timeMinutes: boundedAdminNumber(step.timeMinutes),
        note: boundedAdminString(step.note, 1000),
      },
    ];
  });
  return {
    notes: boundedAdminString(record.notes, 4000),
    ingredients,
    steps,
  };
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function boundedStrings(value: unknown, limit = 20): string[] {
  return Array.isArray(value)
    ? value.slice(0, limit).flatMap((item) => {
        const text = boundedAdminString(item, 240);
        return text === null ? [] : [text];
      })
    : [];
}

const FLAVOR_SCALARS = [
  ["og", "Original gravity"],
  ["fg", "Final gravity"],
  ["abv", "ABV"],
  ["ibu", "IBU"],
  ["color", "Color"],
  ["volume", "Batch size"],
  ["carbonation", "Carbonation"],
  ["reportedAttenuation", "Attenuation, measured"],
  ["recipeAttenuation", "Attenuation, from the recipe"],
  ["apparentAttenuation", "Attenuation, from the gravities"],
] as const;
const FLAVOR_INGREDIENTS = [
  ["fermentables", "Malts and sugars"],
  ["hops", "Hops"],
  ["yeasts", "Yeast"],
  ["miscs", "Other ingredients"],
] as const;
const FLAVOR_PROVENANCE: Readonly<Record<string, string>> = {
  operator_override: "Entered here",
  batch_reported: "Measured in the batch",
  batch_calculated: "Worked out from the batch",
  batch_estimate: "Estimated for the batch",
  recipe_target: "Recipe target",
  legacy: "Older copy of the recipe",
};
const FLAVOR_SUPPORT: Readonly<Record<string, string>> = {
  supported: "Good estimate",
  limited: "Rough estimate",
  unavailable: "No estimate",
};
const SENSORY_SOURCES: Readonly<Record<string, string>> = {
  manual: "Your value",
  recipe_prediction: "Estimated from the recipe",
  style_baseline: "Typical for the style",
};

function joinNotes(value: unknown): string {
  return [...new Set(flavorNotes(boundedStrings(value, 8)))].join("; ");
}

/** A flavor input with its unit, in the units Admin shows. */
function flavorScalarLabel(value: number | null, unit: string | null, system: UnitSystem): string {
  if (value === null) return "Unknown";
  switch (unit) {
    case "sg":
      return value.toFixed(3);
    case "percent":
      return `${Number(value.toFixed(1))}%`;
    case "l":
      return volume(value * 1_000, system);
    case "vol_co2":
      return `${Number(value.toFixed(1))} volumes of CO₂`;
    case "srm":
      return `${Number(value.toFixed(1))} SRM`;
    default:
      return String(Number(value.toFixed(1)));
  }
}

export function safeAdminFlavorDetails(value: unknown, unitSystem: UnitSystem) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = object(value);
  const scalars = object(raw.scalars);
  const coverage = object(raw.coverage);
  const axes = object(raw.axes);
  return {
    modelVersion: boundedAdminString(raw.modelVersion, 80),
    catalogVersion: boundedAdminString(raw.catalogVersion, 80),
    scalars: FLAVOR_SCALARS.map(([key, label]) => {
      const item = object(scalars[key]);
      const value = boundedAdminNumber(item.value);
      return {
        key,
        label,
        value,
        valueLabel: flavorScalarLabel(value, boundedAdminString(item.unit, 24), unitSystem),
        provenanceLabel:
          FLAVOR_PROVENANCE[boundedAdminString(item.provenance, 40) ?? ""] ?? "Not recorded",
        limitations: flavorNotes(boundedStrings(item.limitations, 5)),
      };
    }),
    coverage: FLAVOR_INGREDIENTS.map(([key, label]) => {
      const item = object(coverage[key]);
      return {
        label,
        present: item.present === true,
        complete: item.complete === true,
        acceptedCount: boundedAdminNumber(item.acceptedCount),
        resolvedCount: boundedAdminNumber(item.resolvedCount),
        classifiedFraction: boundedAdminNumber(item.classifiedFraction),
      };
    }),
    axes: BEVERAGE_SENSORY_AXES.map((key) => {
      const item = object(axes[key]);
      return {
        key,
        value: boundedAdminNumber(item.value),
        supportLabel: FLAVOR_SUPPORT[boundedAdminString(item.support, 24) ?? ""] ?? "No estimate",
        reasonsLabel: joinNotes(item.reasons),
        limitationsLabel: joinNotes(item.limitations),
      };
    }),
    diagnostics: flavorNotes(boundedStrings(raw.diagnostics, 30)),
    catalogGaps: boundedStrings(raw.catalogGaps, 30).map(catalogGapLabel),
  };
}

export function safeAdminGuidance(
  value: unknown,
  unitSystem: UnitSystem,
): {
  readonly sensory: Readonly<
    Record<
      string,
      {
        readonly value: number | null;
        readonly source: string;
        readonly sourceLabel: string;
      }
    >
  >;
  readonly customRecipe: ReturnType<typeof safeAdminRecipe>;
  readonly sourceRecipes: readonly unknown[];
  readonly activeSourceLabel: string | null;
  readonly flavorDetails: ReturnType<typeof safeAdminFlavorDetails>;
  readonly brewingEnrichmentPending: boolean;
} | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const rawSensory =
    typeof record.sensory === "object" && record.sensory !== null
      ? (record.sensory as Record<string, unknown>)
      : {};
  const sensory: Record<
    string,
    {
      readonly value: number | null;
      readonly source: string;
      readonly sourceLabel: string;
    }
  > = {};
  for (const axis of BEVERAGE_SENSORY_AXES) {
    const raw = rawSensory[axis];
    const result = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const source = boundedAdminString(result.source, 64) ?? "unavailable";
    sensory[axis] = {
      value: boundedAdminNumber(result.value),
      source,
      sourceLabel: SENSORY_SOURCES[source] ?? "Not enough recipe data",
    };
  }
  const rawSourceRecipes = Array.isArray(record.sourceRecipes) ? record.sourceRecipes : [];
  const sourceRecipes = rawSourceRecipes.slice(0, 5).flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const recipe = raw as Record<string, unknown>;
    const ingredients = Array.isArray(recipe.ingredients)
      ? recipe.ingredients.slice(0, 200).flatMap((item) => {
          if (typeof item !== "object" || item === null) return [];
          const ingredient = item as Record<string, unknown>;
          const name = boundedAdminString(ingredient.name, 160);
          if (name === null) return [];
          return [
            {
              name,
              amount: boundedAdminNumber(ingredient.amount),
              unit: boundedAdminString(ingredient.unit, 32),
              type: boundedAdminString(ingredient.type, 32),
              note: boundedAdminString(ingredient.note, 255),
            },
          ];
        })
      : [];
    const steps = Array.isArray(recipe.steps)
      ? recipe.steps.slice(0, 100).flatMap((item) => {
          if (typeof item !== "object" || item === null) return [];
          const step = item as Record<string, unknown>;
          return [
            {
              name: boundedAdminString(step.name, 160),
              text: boundedAdminString(step.text, 4000),
              temperatureC: boundedAdminNumber(step.temperatureC),
              timeMinutes: boundedAdminNumber(step.timeMinutes),
              note: boundedAdminString(step.note, 1000),
            },
          ];
        })
      : [];
    return [
      {
        kind: boundedAdminString(recipe.kind, 32),
        status: boundedAdminString(recipe.status, 32),
        notes: boundedAdminString(recipe.notes, 4000),
        ingredients,
        steps,
        provenance:
          typeof recipe.provenance === "object" && recipe.provenance !== null
            ? {
                label: boundedAdminString(
                  (recipe.provenance as Record<string, unknown>).label,
                  120,
                ),
                state: boundedAdminString((recipe.provenance as Record<string, unknown>).state, 32),
                version: boundedAdminNumber((recipe.provenance as Record<string, unknown>).version),
                capturedAt: boundedAdminString(
                  (recipe.provenance as Record<string, unknown>).capturedAt,
                  64,
                ),
              }
            : null,
      },
    ];
  });
  return {
    sensory,
    customRecipe: safeAdminRecipe(record.customRecipe),
    sourceRecipes,
    activeSourceLabel: boundedAdminString(record.activeSourceLabel, 120),
    flavorDetails: safeAdminFlavorDetails(record.flavorDetails, unitSystem),
    brewingEnrichmentPending: record.brewingEnrichmentPending === true,
  };
}

export function adminBeverageListItem(item: BeverageListRecord): Record<string, unknown> {
  const fillGlass = safeVesselForDisplay(item.effectivePresentation.fillGlass);
  const name = item.effectivePresentation.name;
  return {
    vessel: {
      id: `beverage-${item.beverage.id}`,
      graphic: getVesselDescriptor(fillGlass ?? "pint_glass"),
      title: name,
      accessibleLabel: `${name} vessel preview`,
      fillPercent: 100,
      displayColor: beverageDisplayColor(item.effectivePresentation),
      tapNumber: 0,
    },
    id: item.beverage.id,
    name: item.effectivePresentation.name,
    ownershipType: item.beverage.ownershipType,
    source: item.beverage.ownershipType === "brewfather" ? "Brewfather" : "Custom",
    beverageType: item.effectivePresentation.beverageType,
    beverageTypeLabel: beverageTypeLabel(item.effectivePresentation.beverageType),
    style: item.effectivePresentation.style,
    abv: item.effectivePresentation.abv,
    displayColor: beverageDisplayColor(item.effectivePresentation),
    fillGlass: fillGlass === null ? null : vesselDisplayName(fillGlass),
    graphic: getVesselDescriptor(fillGlass ?? "pint_glass"),
    fillPercent: 100,
    currentUsage:
      Number.isFinite(item.currentUsage) && item.currentUsage >= 0 ? item.currentUsage : 0,
    updatedAt: item.beverage.updatedAt,
  };
}

/** Why guests don't see a batch, or null when they do. */
function brewingNote(item: AdminBrewingItem, shown: BrewingStageSwitches): string | null {
  if (item.absence === "hidden") return "Hidden from guests";
  if (item.absence === "deleted") return "Deleted on Brewfather";
  return shown[item.stage]
    ? null
    : `${BREWING_STAGE_LABELS[item.stage]} is switched off on the display`;
}

/** The Beverages page's Brewing list: real names, and whether guests see each batch. */
export function adminBrewingList(
  items: readonly AdminBrewingItem[],
  settings: BottomLineSettings,
): readonly Record<string, unknown>[] {
  const shown = {
    conditioning: settings.showConditioning,
    cold_crashing: settings.showColdCrashing,
    fermenting: settings.showFermenting,
  };
  return items.map((item) => {
    const note = brewingNote(item, shown);
    return {
      id: item.beverageId,
      name: item.name,
      style: item.style,
      stage: BREWING_STAGE_LABELS[item.stage],
      days: item.days ?? "Not known yet",
      display: note ?? (item.mystery ? "Shown as Mystery beer" : "Shown"),
    };
  });
}

/** One recipe of a file: what it is, and why it is left unticked or can't be added. */
export function adminRecipeChoice(choice: RecipeChoice): Record<string, unknown> {
  if ("problem" in choice)
    return {
      row: choice.row,
      name: choice.name ?? `Recipe ${choice.row + 1}`,
      problem: choice.problem,
    };
  const { name, profile } = choice.recipe;
  return {
    row: choice.row,
    name,
    problem: null,
    style: profile.style,
    abv: profile.abv,
    chosen: choice.addedAs === null && !choice.repeated,
    addedAs: choice.addedAs,
    repeated: choice.repeated,
  };
}

export function adminBrewfatherCandidate(candidate: BrewfatherCandidate): Record<string, unknown> {
  return {
    sourceBatchId: boundedAdminString(candidate.sourceBatchId, 256) ?? "",
    name: boundedAdminString(candidate.recipeName ?? candidate.batchName, 160) ?? "Unnamed batch",
    number: boundedAdminString(candidate.batchNumber, 64),
    status: boundedAdminString(candidate.status, 32) ?? "Unknown",
    style: boundedAdminString(candidate.style, 120),
  };
}

export function adminBeverageDetailDto(
  detail: BeverageDetailResult,
  usage: { readonly current: number; readonly total: number },
  deletionImpacts: readonly { readonly code: string; readonly count: number }[],
  guidance: unknown,
  unitSystem: UnitSystem,
): Record<string, unknown> {
  const effective = detail.effectivePresentation;
  const source = detail.brewfatherSourceProfile;
  const overrides = detail.presentationOverrides;
  const customRecipe = safeAdminRecipe(detail.customRecipe);
  const sourceProjection =
    source === undefined
      ? null
      : {
          name: source.name,
          beverageType: source.beverageType,
          beverageTypeLabel:
            source.beverageType === null ? null : beverageTypeLabel(source.beverageType),
          style: source.style,
          abv: source.abv,
          ibu: source.ibu,
          og: source.og,
          fg: source.fg,
          srm: source.srm,
          displayColor: safeColorForDisplay(source.displayColor),
          description: source.description,
          updatedAt: source.updatedAt,
        };
  const overrideProjection = {
    name: overrides?.name ?? null,
    beverageType: overrides?.beverageType ?? null,
    style: overrides?.style ?? null,
    abv: overrides?.abv ?? null,
    ibu: overrides?.ibu ?? null,
    og: overrides?.og ?? null,
    fg: overrides?.fg ?? null,
    srm: overrides?.srm ?? null,
    displayColor: safeColorForDisplay(overrides?.displayColor),
    description: overrides?.description ?? null,
    fillGlass: safeVesselForDisplay(overrides?.fillGlass),
    manualDensityOverride: overrides?.manualDensityOverride ?? null,
    overrideNamePresent: overrides?.overrideNamePresent ?? false,
    overrideBeverageTypePresent: overrides?.overrideBeverageTypePresent ?? false,
    overrideStylePresent: overrides?.overrideStylePresent ?? false,
    overrideAbvPresent: overrides?.overrideAbvPresent ?? false,
    overrideIbuPresent: overrides?.overrideIbuPresent ?? false,
    overrideOgPresent: overrides?.overrideOgPresent ?? false,
    overrideFgPresent: overrides?.overrideFgPresent ?? false,
    overrideSrmPresent: overrides?.overrideSrmPresent ?? false,
    overrideDisplayColorPresent: overrides?.overrideDisplayColorPresent ?? false,
    overrideDescriptionPresent: overrides?.overrideDescriptionPresent ?? false,
    overrideFillGlassPresent: overrides?.overrideFillGlassPresent ?? false,
    overrideManualDensityOverridePresent: overrides?.overrideManualDensityOverridePresent ?? false,
  };
  return {
    id: detail.beverage.id,
    ownershipType: detail.beverage.ownershipType,
    name: effective.name,
    beverageType: effective.beverageType,
    beverageTypeLabel: beverageTypeLabel(effective.beverageType),
    style: effective.style,
    abv: effective.abv,
    ibu: effective.ibu,
    og: effective.og,
    fg: effective.fg,
    srm: effective.srm,
    displayColor: safeColorForDisplay(effective.displayColor),
    resolvedColor: beverageDisplayColor(effective),
    description: effective.description,
    fillGlass: safeVesselForDisplay(effective.fillGlass),
    manualDensityOverride: effective.manualDensityOverride,
    createdAt: detail.beverage.createdAt,
    updatedAt: detail.beverage.updatedAt,
    density: detail.density,
    usage,
    source: sourceProjection,
    overrides: source === undefined ? null : overrideProjection,
    syncState: detail.brewfatherLink?.syncState ?? null,
    lastSyncedAt: detail.brewfatherLink?.lastSyncedAt ?? null,
    sensoryOverrides:
      detail.sensoryOverrides === undefined
        ? null
        : Object.fromEntries(
            BEVERAGE_SENSORY_AXES.map((axis) => [
              axis,
              safeSensoryOverride(detail.sensoryOverrides?.[axis]),
            ]),
          ),
    customRecipe,
    customRecipeJson: customRecipe === null ? "" : JSON.stringify(customRecipe, null, 2),
    // Mirrors attachOfflineRecipeSnapshot: one permanent import into a Custom beverage
    // that has no editable recipe. "source" is a detached snapshot kept after an unlink.
    recipeImport:
      detail.beverage.ownershipType !== "custom"
        ? null
        : detail.recipeSnapshot !== undefined
          ? detail.recipeSnapshot.accountId === OFFLINE_RECIPE_ACCOUNT_ID
            ? "imported"
            : "source"
          : detail.customRecipe != null
            ? "unavailable"
            : "available",
    guidance: safeAdminGuidance(guidance, unitSystem),
    deletionImpact: deletionImpactSentence(
      deletionImpacts.map((impact) => ({
        code: boundedAdminString(impact.code, 80) ?? "related",
        count: Number.isFinite(impact.count) && impact.count >= 0 ? impact.count : 0,
      })),
      "beverages",
    ),
  };
}
