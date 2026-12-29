import { resolveRecipeFeatures } from "../../../src/features/story/flavor/server-catalog.ts";
// Historical comparison for the archived v4 corpus and integrity tests only.
import {
  recipeMetrics,
  rankedDescriptors,
  roastShare,
  catalogGaps,
  recipeDiagnostics,
  saturate,
} from "../../../src/shared/story/flavor/engine.ts";
import { createHash } from "node:crypto";
import type {
  BrewingInputs,
  BrewingIngredientRole,
} from "../../../src/shared/beverages/brewing-types.ts";
import { BEVERAGE_SENSORY_AXES } from "../../../src/shared/beverages/types.ts";
import type {
  SensoryAxis,
  FlavorCoverage,
  FlavorSupport,
  SensoryPredictionMap,
  SensoryProfile,
  SensorySource,
  SensoryAxisResult,
} from "../../../src/shared/story/types.ts";
import {
  ACID_MALT,
  CATALOG_VERSION,
  SOURING_CULTURE,
} from "../../../src/shared/story/flavor/catalog.ts";
import { inGrist, ROLES, type ResolvedRow } from "../../../src/shared/story/flavor/features.ts";
import {
  clamp,
  finite,
  defineCurve,
  interpolateCurve,
  stableSerialize,
} from "../../../src/shared/story/flavor/math.ts";

/**
 * Inputs accepted by the pure profile resolver. The index signature lets a
 * caller pass a provider-independent DTO while runtime code remains strictly
 * defensive about every value it consumes.
 */
export interface SensoryProfileInput {
  readonly brewingInputs?: BrewingInputs | null;
  /** Canonical persisted/manual overrides use 0..10; resolver maps them to public 0..5. */
  readonly manual?: SensoryPredictionMap | null;
  /** Canonical persisted/manual overrides use 0..10; resolver maps them to public 0..5. */
  readonly manualOverrides?: SensoryPredictionMap | null;
  /** Canonical persisted/manual overrides use 0..10; resolver maps them to public 0..5. */
  readonly sensoryOverrides?: SensoryPredictionMap | null;
  /** Canonical persisted/manual overrides use 0..10; resolver maps them to public 0..5. */
  readonly overrides?: SensoryPredictionMap | null;
  readonly recipePrediction?: SensoryPredictionMap | null;
  readonly predictions?: SensoryPredictionMap | null;
  readonly recipe?: unknown;
  readonly recipeData?: unknown;
  readonly ingredients?: readonly unknown[] | null;
  readonly grist?: readonly unknown[] | null;
  readonly style?: unknown;
  readonly beverageStyle?: unknown;
  readonly styleName?: unknown;
  readonly strength?: unknown;
  readonly perceived_strength?: unknown;
  readonly perceivedStrength?: unknown;
  readonly beverageType?: unknown;
  readonly ibu?: unknown;
  readonly og?: unknown;
  readonly fg?: unknown;
  readonly abv?: unknown;
  readonly srm?: unknown;
  readonly attenuation?: unknown;
  readonly finalPh?: unknown;
  readonly finalPH?: unknown;
  readonly measuredFinalPh?: unknown;
  readonly ph?: unknown;
  readonly pH?: unknown;
  readonly lactoseGPerL?: unknown;
  readonly lactose_g_per_l?: unknown;
  readonly batchVolumeL?: unknown;
  readonly batchVolumeLiters?: unknown;
  readonly [key: string]: unknown;
}

export interface FlavorAxisResult {
  /** Admin evidence only. A minimum alone cannot set a public point or finish band. */
  readonly bound?: {
    readonly kind: "lower_bound";
    readonly minimum: number;
    readonly unit: "proxy_0_5";
  };
  readonly value: number | null;
  readonly source: SensorySource;
  readonly support: FlavorSupport;
  readonly reasons: readonly string[];
  readonly evidenceReferences: readonly string[];
  readonly limitations: readonly string[];
  readonly modelVersion: string;
}
export interface FlavorDescriptor {
  readonly label: string;
  readonly role: BrewingIngredientRole;
  readonly evidenceReferences: readonly string[];
}

export interface FlavorCalculation {
  readonly profile: SensoryProfile;
  readonly processFacts: BrewingInputs["processFacts"];
  readonly axes: Readonly<Record<SensoryAxis, FlavorAxisResult>>;
  readonly descriptors: readonly FlavorDescriptor[];
  readonly processTags: readonly string[];
  readonly coverage: Readonly<Record<BrewingIngredientRole, FlavorCoverage>>;
  readonly scalars: BrewingInputs["scalars"] | null;
  readonly diagnostics: readonly string[];
  /** Admin only: named ingredients without a reviewed catalog entry, and how each was treated. */
  readonly catalogGaps: readonly string[];
  readonly modelVersion: string;
  readonly catalogVersion: string;
  readonly fingerprint: string;
}

const FIXED_CURVE_1 = defineCurve([
  [1.01, 0],
  [1.02, 0.25],
  [1.03, 0.5],
]);
const FIXED_CURVE_2 = defineCurve([
  [0, 0],
  [0.5, 0.4],
  [2, 1.3],
  [5, 2.8],
  [10, 4.2],
  [15, 5],
]);
export function sensoryBand(key: SensoryAxis, value: number | null, manual = false): string {
  if (value === null) return "Unknown";
  if (value === 0)
    return manual
      ? "Manual zero"
      : key === "sweetness"
        ? "Very dry expected finish"
        : "None expected";
  if (key === "body")
    return value < 1
      ? "Very light"
      : value < 2
        ? "Light"
        : value < 3
          ? "Medium"
          : value < 4
            ? "Full"
            : "Very full";
  if (key === "sweetness" && value < 1) return "Dry expected finish";
  return value < 1
    ? "Very low"
    : value < 2
      ? "Low"
      : value < 3
        ? "Moderate"
        : value < 4
          ? "High"
          : "Very high";
}

export const MODEL_VERSION = "recipe-flavor-4";
/** Shared saturating dose→intensity map on the 0–5 scale. */
const PROVIDER_AROMA = [
  "floral",
  "grassy",
  "herbal",
  "earthy",
  "woody",
  "onion",
  "citrus",
  "fruity",
];
const MALT = {
  pilsner: 1.6,
  pale: 1.8,
  wheat: 1.4,
  vienna: 2.8,
  munich: 3.6,
  biscuit: 4,
  aromatic: 4.4,
  crystal_light: 3.6,
  crystal_dark: 4,
  roasted: 1.8,
  chocolate: 1.8,
  dehusked_roast: 1.8,
  flaked: 0.7,
  rye: 1.4,
  carapils: 0.2,
  sugar: 0,
  lactose: 0,
  processing: 0,
  extract_pale: 0,
  extract_dark: 0,
  smoked: 1.8,
  peated: 1.8,
} as const;
export const STYLE_BASELINES: Readonly<Record<string, Partial<Record<SensoryAxis, number>>>> = {
  "west coast ipa": { bitterness: 4, body: 2.5 },
  "american ipa": { bitterness: 4, body: 2.5 },
  ipa: { bitterness: 3.5, body: 3 },
  "india pale ale": { bitterness: 3.5, body: 3 },
  "hazy ipa": { bitterness: 2, body: 4 },
  "new england ipa": { bitterness: 2, body: 4 },
  tripel: { sweetness: 1.5, body: 2, alcohol: 4.5 },
  "belgian tripel": { sweetness: 1.5, body: 2, alcohol: 4.5 },
  saison: { body: 1.5 },
  hefeweizen: { body: 3 },
  weissbier: { body: 3 },
  witbier: { body: 3 },
  "vienna lager": { sweetness: 2, body: 3 },
  märzen: { sweetness: 2, body: 3 },
  marzen: { sweetness: 2, body: 3 },
  "munich helles": { bitterness: 2, body: 2 },
  "american pale ale": { bitterness: 2, body: 2 },
  pilsner: { bitterness: 2, body: 2 },
  kölsch: { bitterness: 2, body: 2 },
  kolsch: { bitterness: 2, body: 2 },
  "baltic porter": { sweetness: 3, body: 4, roast: 2.5, alcohol: 4 },
  doppelbock: { sweetness: 3, body: 4, alcohol: 4 },
};
export function styleBaseline(style: unknown): Partial<Record<SensoryAxis, number>> {
  return typeof style === "string"
    ? (STYLE_BASELINES[style.normalize("NFC").trim().toLowerCase()] ?? {})
    : {};
}
function result(
  value: number | null,
  reasons: readonly string[],
  refs: readonly string[] = [],
  limitations: readonly string[] = [],
  limited = false,
): FlavorAxisResult {
  return {
    value: finite(value) ? clamp(value) : null,
    source: !finite(value) ? "unavailable" : "recipe_prediction",
    support: !finite(value) ? "unavailable" : limited ? "limited" : "supported",
    reasons,
    evidenceReferences: refs,
    limitations,
    modelVersion: MODEL_VERSION,
  };
}
function refs(rows: readonly ResolvedRow[]): string[] {
  return rows.flatMap((row) => row.sourcePaths);
}
function predictions(
  inputs: BrewingInputs,
  features: ReturnType<typeof resolveRecipeFeatures>,
): Record<SensoryAxis, FlavorAxisResult> {
  const axes = Object.fromEntries(
    BEVERAGE_SENSORY_AXES.map((axis) => [axis, result(null, ["missing_relevant_inputs"])]),
  ) as Record<SensoryAxis, FlavorAxisResult>;
  if (inputs.beverageType.toLowerCase() !== "beer")
    return Object.fromEntries(
      BEVERAGE_SENSORY_AXES.map((axis) => [axis, result(null, ["non_beer_model_not_applicable"])]),
    ) as Record<SensoryAxis, FlavorAxisResult>;
  const {
    validFg,
    validOg,
    validAbv,
    volume,
    bitterBase,
    grist,
    unsupportedExtract,
    hopRows,
    hopsComplete,
    attenuationKey,
    validAttenuation,
    sweetness,
    lactose,
    knownLactose,
    floor,
    incompleteLactose,
    body,
    adjunctPercent,
  } = recipeMetrics(inputs, features);
  const selected = (key: keyof BrewingInputs["scalars"]) =>
    inputs.scalars[key].sourcePath ? [inputs.scalars[key].sourcePath] : [];
  const limitations = (...keys: (keyof BrewingInputs["scalars"])[]) =>
    keys.flatMap((key) => [
      ...inputs.scalars[key].limitations,
      ...(inputs.scalars[key].provenance === "batch_estimate" ||
      inputs.scalars[key].provenance === "recipe_target"
        ? ["target_or_estimated_input"]
        : []),
    ]);
  if (bitterBase !== null)
    axes.bitterness = result(
      bitterBase - (validFg === null ? 0 : interpolateCurve(validFg, FIXED_CURVE_1)!),
      ["ibu_intensity_proxy"],
      [...selected("ibu"), ...(validFg === null ? [] : selected("fg"))],
      [
        ...limitations("ibu"),
        ...(validFg !== null ? limitations("fg") : []),
        "ibu_is_not_sensory_measurement",
      ],
    );
  if (validAbv !== null)
    axes.alcohol = result((validAbv - 3) / 2, ["abv_warmth_proxy"], selected("abv"), [
      ...limitations("abv"),
      "does_not_model_fusel_aging_or_temperature",
    ]);
  if (!grist.supported) {
    const reason = features.coverage.fermentables.complete
      ? "unclassified_or_invalid_grist_denominator"
      : "incomplete_grist_collection";
    axes.malt = result(null, [reason]);
    axes.roast = result(null, [reason]);
  }
  if (unsupportedExtract) {
    axes.malt = result(null, ["extract_not_grist_equivalent"], refs(features.rows.fermentables));
    axes.roast = result(null, ["extract_not_grist_equivalent"], refs(features.rows.fermentables));
  }
  if (grist.supported && !unsupportedExtract) {
    const malt = grist.fractions.reduce(
      (sum, { row, fraction }) =>
        sum + fraction * (row.resolution.family === null ? 0 : MALT[row.resolution.family]),
      0,
    );
    axes.malt = result(
      malt * (validOg === null ? 1 : clamp((validOg - 1) / 0.05, 0.65, 1.35)),
      ["classified_grist_flavor_proxy"],
      [
        ...refs(features.rows.fermentables.filter(inGrist)),
        ...(validOg !== null ? selected("og") : []),
      ],
      validOg === null ? ["missing_strength_context"] : limitations("og"),
      validOg === null || !grist.absentSupported,
    );
    const roastPercent = roastShare(grist);
    const roastComplete =
      grist.absentSupported &&
      grist.fractions.every(({ row }) => row.resolution.roastClass !== "unknown");
    if (roastPercent > 0 || roastComplete)
      axes.roast = result(
        interpolateCurve(roastPercent, FIXED_CURVE_2),
        [
          roastPercent === 0
            ? "complete_grist_no_roasted_contributors"
            : "identified_roasted_grain_proxy",
        ],
        refs(features.rows.fermentables),
        [],
        !roastComplete,
      );
  }
  if (hopsComplete && volume !== null) {
    const exposure = hopRows.reduce((sum, row) => sum + (row.exposure ?? 0), 0) / volume;
    axes.hops = result(
      saturate(exposure),
      [
        exposure === 0
          ? "complete_schedule_no_conventional_hop_exposure"
          : "process_weighted_hop_dose_proxy",
      ],
      [...refs(hopRows), ...selected("volume")],
      [
        ...limitations("volume"),
        "volume_proxy_not_exact_addition_volume",
        ...hopRows.flatMap((row) => row.ingredient.limitations),
        "stage_weights_are_heuristic",
      ],
      hopRows.some((row) => row.resolution.level === "unresolved"),
    );
  } else
    axes.hops = result(
      null,
      [!hopsComplete ? "incomplete_or_unsupported_hop_schedule" : "missing_defensible_volume"],
      refs(hopRows),
    );
  const finishReferences =
    validFg !== null
      ? selected("fg")
      : attenuationKey === undefined
        ? []
        : selected(attenuationKey);
  const finishLimitations =
    validFg !== null
      ? limitations("fg")
      : attenuationKey === undefined
        ? []
        : limitations(attenuationKey);
  const attenuationLimited = validFg === null && validAttenuation !== null;
  if (sweetness !== null || floor !== null) {
    const reasons =
      sweetness === null
        ? []
        : [attenuationLimited ? "limited_attenuation_finish_proxy" : "fg_residual_extract_proxy"];
    if (floor !== null) reasons.push("lactose_floor");
    axes.sweetness = {
      ...result(
        sweetness === null ? null : Math.max(sweetness, floor ?? 0),
        reasons,
        [
          ...finishReferences,
          ...(sweetness !== null && bitterBase !== null ? selected("ibu") : []),
          ...(floor === null ? [] : [...refs(knownLactose), ...selected("volume")]),
        ],
        [
          ...finishLimitations,
          ...(bitterBase !== null && sweetness !== null ? limitations("ibu") : []),
          ...(floor === null ? [] : limitations("volume")),
          "not_sugar_concentration",
          ...(attenuationLimited ? ["attenuation_fallback"] : []),
          ...(incompleteLactose ? ["adjunct_dose_unknown"] : []),
        ],
        attenuationLimited || validFg === null || incompleteLactose,
      ),
      ...(floor === null
        ? {}
        : { bound: { kind: "lower_bound", minimum: floor, unit: "proxy_0_5" } }),
    };
  }
  if (sweetness === null && floor === null && incompleteLactose)
    axes.sweetness = result(null, ["adjunct_dose_unknown"], refs(lactose));
  if (body !== null) {
    axes.body = result(
      body,
      [attenuationLimited ? "limited_attenuation_body_proxy" : "fg_fullness_proxy"],
      [
        ...finishReferences,
        ...(validAbv === null ? [] : selected("abv")),
        ...(adjunctPercent > 0 ? refs(features.rows.fermentables) : []),
      ],
      [
        ...finishLimitations,
        ...limitations("abv"),
        "polymer_composition_not_measured",
        ...(!grist.supported ? ["grist_context_unavailable"] : []),
      ],
      attenuationLimited,
    );
  }
  // Tartness needs positive evidence: grain and hop identity gaps cannot make a beer sour, but
  // yeast, misc, acidulated-malt and process gaps can hide souring.
  const yeasts = features.rows.yeasts;
  const yeastIdentity = (row: ResolvedRow) =>
    `${row.ingredient.name ?? ""} ${row.ingredient.productId ?? ""}`;
  const yeastKnown =
    features.coverage.yeasts.complete &&
    yeasts.length > 0 &&
    yeasts.every(
      (row) =>
        row.resolution.souring === false ||
        (row.resolution.level === "unresolved" &&
          yeastIdentity(row).trim() !== "" &&
          ["ale", "lager", "wheat"].includes(row.ingredient.type?.trim().toLowerCase() ?? "") &&
          !SOURING_CULTURE.test(yeastIdentity(row))),
    );
  // A non-souring yeast whose maker says it gives tartness or acidity (Whiteout's "significant
  // amount of acidity") does not support "none expected" either.
  const yeastAcidity = yeasts.some((row) =>
    row.resolution.descriptors.some((word) => ["tart", "sour", "acidic"].includes(word)),
  );
  const gristShared = grist.fractions.some(({ fraction }) => fraction > 0);
  const acidRows = grist.fractions.filter(({ row }) => ACID_MALT.test(row.ingredient.name ?? ""));
  const acidulated =
    acidRows.length > 0 &&
    (!gristShared || acidRows.reduce((sum, item) => sum + item.fraction, 0) > 0.03 + 1e-12);
  // Unknown grains, adjuncts, sugars and extracts cannot sour a beer; unknown other material
  // (fruit entered as a fermentable, for example) can.
  const unknownMaterial = features.rows.fermentables.some((row) => {
    const type = row.ingredient.type?.trim().toLowerCase() ?? "";
    return (
      row.resolution.level === "unresolved" &&
      !["", "grain", "adjunct", "sugar"].includes(type) &&
      !type.includes("extract")
    );
  });
  const unresolvedAcidStage = features.rows.miscs.some(
    (row) =>
      row.resolution.functions.includes("mash_acid") &&
      !["mash", "sparge"].includes(row.ingredient.use?.trim().toLowerCase() ?? ""),
  );
  const miscsKnown =
    !unresolvedAcidStage &&
    features.coverage.miscs.complete &&
    features.rows.miscs.every(
      (row) =>
        row.resolution.level !== "unresolved" &&
        !row.resolution.functions.some((fn) => ["finished_acid", "fruit"].includes(fn)),
    );
  const souring =
    yeasts.some(
      (row) => row.resolution.souring === true || SOURING_CULTURE.test(yeastIdentity(row)),
    ) ||
    [...features.rows.miscs, ...features.rows.fermentables].some((row) =>
      row.resolution.functions.some((fn) => ["finished_acid", "fruit"].includes(fn)),
    );
  if (
    yeastKnown &&
    !yeastAcidity &&
    miscsKnown &&
    !acidulated &&
    !unknownMaterial &&
    features.coverage.fermentables.complete &&
    inputs.processComplete &&
    !souring
  )
    axes.tartness = result(
      0,
      ["identified_nonsouring_yeast_and_no_souring_evidence"],
      [...refs(yeasts), ...refs(features.rows.miscs)],
      ["none_expected_is_not_measured_zero_acidity"],
    );
  else
    axes.tartness = result(null, [
      souring
        ? "souring_or_finished_acid_requires_separate_model"
        : !yeastKnown
          ? "missing_or_ambiguous_yeast"
          : yeastAcidity
            ? "yeast_maker_describes_acidity"
            : acidulated
              ? "acidulated_malt_requires_review"
              : "incomplete_absence_support",
    ]);
  return axes;
}
function descriptorSelection(
  inputs: BrewingInputs,
  features: ReturnType<typeof resolveRecipeFeatures>,
) {
  const { ranked, diagnostics } = rankedDescriptors(inputs, {
    ...features,
    rows: {
      ...features.rows,
      hops: features.rows.hops.map((row) => ({
        ...row,
        resolution: {
          ...row.resolution,
          descriptors: [...new Set([...row.resolution.descriptors, ...providerAroma(row)])],
        },
      })),
    },
  });
  const perRole = new Map<BrewingIngredientRole, number>();
  const selected: FlavorDescriptor[] = [];
  for (const { label, role, evidenceReferences } of ranked) {
    if (selected.length === 6) break;
    const count = perRole.get(role) ?? 0;
    if (count === 3) continue;
    perRole.set(role, count + 1);
    selected.push({ label, role, evidenceReferences });
  }
  return { descriptors: selected, diagnostics: [...diagnostics] };
}
function providerAroma(row: ResolvedRow): string[] {
  return row.ingredient.aroma
    ? Object.entries(row.ingredient.aroma)
        .filter(
          ([key, value]) =>
            PROVIDER_AROMA.includes(key) && finite(value) && value > 0 && value <= 100,
        )
        .map(([key]) => key)
    : [];
}
/** Version changes invalidate derived guidance even when provider inputs are unchanged. */
export function flavorInputFingerprint(
  inputs: BrewingInputs | null,
  manualMaps: readonly unknown[],
  versions: { readonly modelVersion: string; readonly catalogVersion: string },
): string {
  return createHash("sha256")
    .update(
      stableSerialize({
        inputs,
        manual: manualMaps,
        model: versions.modelVersion,
        catalog: versions.catalogVersion,
      }),
    )
    .digest("hex");
}
export function resolveFlavorProfile(input: SensoryProfileInput): FlavorCalculation {
  const inputs = input.brewingInputs ?? null;
  const features = inputs === null ? null : resolveRecipeFeatures(inputs);
  const axes =
    inputs === null || features === null
      ? (Object.fromEntries(
          BEVERAGE_SENSORY_AXES.map((axis) => [axis, result(null, ["missing_normalized_inputs"])]),
        ) as Record<SensoryAxis, FlavorAxisResult>)
      : predictions(inputs, features);
  const beer = inputs?.beverageType.toLowerCase() === "beer";
  const baseline = beer ? styleBaseline(inputs.style.name) : {};
  for (const axis of BEVERAGE_SENSORY_AXES) {
    let manual: unknown = null;
    let present = false;
    for (const map of [
      input.manual,
      input.manualOverrides,
      input.sensoryOverrides,
      input.overrides,
    ])
      if (map && Object.hasOwn(map, axis) && map[axis] !== null && map[axis] !== undefined) {
        manual = map[axis];
        present = true;
        break;
      }
    if (present) {
      axes[axis] =
        finite(manual) && manual >= 0 && manual <= 10
          ? { ...result(manual / 2, ["manual_canonical_scale"]), source: "manual" }
          : result(null, ["invalid_manual_override"]);
    } else if (axes[axis].value === null && !axes[axis].bound && baseline[axis] !== undefined)
      axes[axis] = {
        ...result(
          baseline[axis],
          ["reviewed_exact_style_alias"],
          [],
          ["style_is_not_ingredient_evidence"],
          true,
        ),
        source: "style_baseline",
      };
  }
  const emptyCoverage = {
    present: false,
    complete: false,
    acceptedCount: 0,
    resolvedCount: 0,
    eligibleMassG: 0,
    resolvedMassG: 0,
    classifiedFraction: null,
  };
  const coverage =
    features?.coverage ??
    (Object.fromEntries(
      ROLES.map((role) => [role, emptyCoverage]),
    ) as FlavorCalculation["coverage"]);
  const processLabels = {
    bourbon_barrel_recorded: "Bourbon barrel-aged",
    oak_barrel_recorded: "Oak barrel-aged",
    oak_contact_recorded: "Oak contact recorded",
    spirit_addition_recorded: "Spirit addition recorded",
    vanilla_addition_recorded: "Vanilla addition recorded",
  };
  const profile = Object.fromEntries(
    BEVERAGE_SENSORY_AXES.map((axis) => {
      const item = axes[axis];
      const band = sensoryBand(axis, item.value, item.source === "manual");
      const publicAxis: SensoryAxisResult = {
        value: item.value,
        source: item.source,
        confidence: null,
        support: item.support,
        band,
        evidence:
          item.source === "manual"
            ? "Manual override"
            : item.source === "recipe_prediction"
              ? "Estimated from recipe and batch data"
              : item.source === "style_baseline"
                ? "Style baseline"
                : "No usable input",
      };
      return [axis, publicAxis];
    }),
  ) as FlavorCalculation["profile"];
  const { descriptors, diagnostics: doseDiagnostics } =
    inputs && features
      ? descriptorSelection(inputs, features)
      : { descriptors: [], diagnostics: [] };
  return {
    profile,
    processFacts: inputs?.processFacts ?? [],
    axes,
    descriptors,
    processTags: inputs
      ? [...new Set(inputs.processFacts.map((fact) => processLabels[fact.kind]))]
      : [],
    coverage,
    scalars: inputs?.scalars ?? null,
    diagnostics: recipeDiagnostics(inputs, features, doseDiagnostics),
    catalogGaps: features ? catalogGaps(features) : [],
    modelVersion: MODEL_VERSION,
    catalogVersion: CATALOG_VERSION,
    fingerprint: flavorInputFingerprint(
      inputs,
      [input.manual, input.manualOverrides, input.sensoryOverrides, input.overrides],
      { modelVersion: MODEL_VERSION, catalogVersion: CATALOG_VERSION },
    ),
  };
}
