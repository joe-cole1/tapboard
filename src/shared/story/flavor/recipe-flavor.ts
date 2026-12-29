import type { BrewingIngredientRole, HopStage } from "../../beverages/brewing-types.ts";
import { CATALOG_VERSION, type ResolveIngredient } from "./catalog.ts";
import {
  recipeMetrics,
  recipeDiagnostics,
  catalogGaps,
  rankedDescriptors,
  roastShare,
} from "./engine.ts";
import { resolveFeatures, type RecipeInputs, type ResolvedRow } from "./features.ts";
import { defineCurve, interpolateCurve } from "./math.ts";

export const TASTING_AXES = {
  bitterness: { label: "Bitterness", stops: ["Very low", "Low", "Moderate", "High", "Assertive"] },
  body: { label: "Body", stops: ["Very light", "Light", "Medium", "Medium-full", "Full"] },
  finish: { label: "Finish", stops: ["Bone dry", "Dry", "Balanced", "Off-dry", "Sweet"] },
  hopAroma: {
    label: "Hop aroma",
    stops: ["None", "Subtle", "Moderate", "Pronounced", "Saturated"],
  },
  roast: { label: "Roast", stops: ["None", "Hint", "Moderate", "Strong", "Intense"] },
  tartness: { label: "Tartness", stops: ["None", "Crisp", "Moderate", "Tart", "Puckering"] },
} as const;
export type TastingAxis = keyof typeof TASTING_AXES;
export type Stop = 0 | 1 | 2 | 3 | 4;
type Basis =
  { kind: "gravity"; fg: number; measured: boolean } | { kind: "attenuation"; percent: number };
type BodyGrain = NonNullable<ResolvedRow["resolution"]["bodyClass"]>;
type Portion<T> = { grain: T; percent: number };
type Addition = { stage: HopStage; minutes: number | null; grams: number };
export type EstimateReason =
  | { kind: "missing"; fact: "ibu" | "gravity" | "volume" | "hops" | "grist" | "extract" | "beer" }
  | { kind: "ibu"; ibu: number }
  | { kind: "balance"; ibu: number; og: number; balanceStop: Stop }
  | { kind: "body"; basis: Basis; grain: Portion<BodyGrain> | null; abv: number | null }
  | { kind: "finish"; basis: Basis; beforeHops: Stop; hops: boolean; lactose: boolean }
  | { kind: "hopAroma"; litres: number; additions: readonly Addition[] }
  | { kind: "roast"; grains: readonly Portion<string>[] }
  | { kind: "tartness"; ingredient: string | null };
export interface RecipeEstimate {
  readonly stop: Stop | null;
  readonly reason: EstimateReason;
}
export interface RecipeFlavor {
  readonly modelVersion: "recipe-flavor-5";
  readonly catalogVersion: string;
  readonly axes: Readonly<Record<TastingAxis, RecipeEstimate>>;
  readonly words: readonly {
    readonly word: string;
    readonly role: BrewingIngredientRole;
    readonly ingredients: readonly string[];
  }[];
  readonly unknownDoseWords: readonly string[];
  readonly souring: boolean;
  readonly diagnostics: readonly string[];
  readonly catalogGaps: readonly string[];
}
type Metrics = ReturnType<typeof recipeMetrics>;
type Features = ReturnType<typeof resolveFeatures>;
const tolerance = 1e-9;
const boundaries = {
  body: [1, 1.6, 2.3, 3.3],
  finish: [0.3, 1, 1.9, 2.8],
  hopAroma: [0.25, 1.5, 4, 12],
  roast: [0.5, 2, 5, 10],
} as const;
export function recipeStop(axis: keyof typeof boundaries, value: number): Stop {
  const first = boundaries[axis].findIndex((limit) => value + tolerance < limit);
  return first < 0 ? 4 : (first as Stop);
}
const missing = (fact: Extract<EstimateReason, { kind: "missing" }>["fact"]): RecipeEstimate => ({
  stop: null,
  reason: { kind: "missing", fact },
});
const ibuScale = defineCurve([
  [0, 0],
  [10, 1],
  [20, 2],
  [40, 3],
  [65, 4],
  [90, 5],
]);
const balanceScale = defineCurve([
  [0, 0],
  [0.25, 1],
  [0.45, 2],
  [0.7, 3],
  [1, 4],
  [1.3, 5],
]);
const position = (value: number, scale: typeof ibuScale) =>
  Math.min(4.99, interpolateCurve(value, scale)!);
const roundDown = (value: number) => Math.floor(value + tolerance) as Stop;

/** Positions are continuous until the final mean, even across a stop boundary. */
export function bitternessPositions(ibu: number, og: number | null, fg: number | null) {
  const ibuPosition = position(ibu, ibuScale);
  if (og === null || 1000 * (og - 1) < 10)
    return { ibuPosition, balance: null, balancePosition: null, mean: ibuPosition };
  const ratio = ibu / (1000 * (og - 1));
  const adf = fg === null ? null : (og - fg) / (og - 1);
  const balance = adf !== null && adf >= 0 && adf <= 1.5 ? ratio * (1 + adf - 0.7655) : ratio;
  const balancePosition = position(balance, balanceScale);
  return { ibuPosition, balance, balancePosition, mean: (ibuPosition + balancePosition) / 2 };
}
function bitterness({ validIbu: ibu, validOg: og, validFg: fg }: Metrics): RecipeEstimate {
  if (ibu === null) return missing("ibu");
  const { balancePosition, mean } = bitternessPositions(ibu, og, fg);
  return {
    stop: roundDown(mean),
    reason:
      og === null || balancePosition === null || ibu === 0
        ? { kind: "ibu", ibu }
        : { kind: "balance", ibu, og, balanceStop: roundDown(balancePosition) },
  };
}
function portions<T extends string>(
  m: Metrics,
  select: (row: ResolvedRow) => T | null,
): Portion<T>[] {
  const totals = new Map<T, number>();
  for (const { row, fraction } of m.grist.fractions) {
    const grain = select(row);
    if (grain !== null && fraction > 0)
      totals.set(grain, (totals.get(grain) ?? 0) + 100 * fraction);
  }
  return [...totals]
    .map(([grain, percent]) => ({ grain, percent }))
    .sort((a, b) => b.percent - a.percent || a.grain.localeCompare(b.grain, "en"));
}
function body(m: Metrics, basis: Basis | null): RecipeEstimate {
  if (!basis || m.body === null || m.withoutAlcohol === null) return missing("gravity");
  const stop = recipeStop("body", m.body);
  const grain = m.adjunctPercent > 0 ? portions(m, (r) => r.resolution.bodyClass)[0] : null;
  const abv = recipeStop("body", m.withoutAlcohol) === stop ? null : m.validAbv;
  return {
    stop,
    reason: {
      kind: "body",
      basis,
      grain: grain && grain.percent + tolerance >= 5 ? grain : null,
      abv,
    },
  };
}
function finish({ sweetness, beforeHops, floor }: Metrics, basis: Basis | null): RecipeEstimate {
  if (!basis || sweetness === null || beforeHops === null) return missing("gravity");
  const value = Math.max(sweetness, floor ?? 0);
  const stop = recipeStop("finish", value);
  const withoutHops = Math.max(beforeHops, floor ?? 0);
  return {
    stop,
    reason: {
      kind: "finish",
      beforeHops: recipeStop("finish", beforeHops),
      basis,
      hops: recipeStop("finish", withoutHops) !== stop || withoutHops - value + tolerance >= 0.2,
      lactose: value > sweetness,
    },
  };
}
function hopAroma({ volume, hopRows, hopsComplete }: Metrics): RecipeEstimate {
  if (!hopsComplete) return missing("hops");
  if (volume === null) return missing("volume");
  // Combine the same stage and timing before selecting the two largest contributions.
  const groups = new Map<string, Addition & { exposure: number }>();
  for (const row of hopRows) {
    if (!row.mass) continue;
    const { stage, boilMinutes: minutes } = row.ingredient;
    const key = stage + String(minutes);
    const item = groups.get(key) ?? { stage, minutes, grams: 0, exposure: 0 };
    item.grams += row.mass;
    item.exposure += row.exposure!;
    groups.set(key, item);
  }
  const ranked = [...groups.values()].sort((a, b) => b.exposure - a.exposure);
  const dose = ranked.reduce((sum, item) => sum + item.exposure, 0) / volume;
  const stop = recipeStop("hopAroma", dose);
  // At None even a small late addition rules out a long-boil explanation.
  const additions = (stop === 0 ? ranked : ranked.slice(0, 2)).map(({ stage, minutes, grams }) => ({
    stage,
    minutes,
    grams: Number(grams.toPrecision(15)),
  }));
  return {
    stop,
    reason: { kind: "hopAroma", litres: volume, additions },
  };
}
function roast(m: Metrics): RecipeEstimate {
  if (m.unsupportedExtract) return missing("extract");
  if (
    !m.grist.absentSupported ||
    m.grist.fractions.some(({ row }) => row.resolution.roastClass === "unknown")
  )
    return missing("grist");
  const grains = portions(m, (r) => {
    const kind = r.resolution.roastClass;
    return kind === "unknown" || kind === "none" ? null : (r.ingredient.name ?? "roasted malt");
  });
  return { stop: recipeStop("roast", roastShare(m.grist)), reason: { kind: "roast", grains } };
}
function souringIngredient({ rows }: Features, ingredients: RecipeInputs["ingredients"]) {
  const culture = rows.yeasts.find(
    (r) =>
      r.ingredient.amount !== 0 &&
      (r.resolution.souring === true ||
        /\b(lactobacillus|pediococcus|lachancea|philly sour)\b/i.test(r.ingredient.name ?? "")),
  );
  // A grouped liquid addition keeps the first row's amount. Check all physical doses.
  const zeroAmounts = new Set(
    [...ingredients.miscs.items, ...ingredients.fermentables.items]
      .filter((item) => item.amount === 0)
      .map((item) => item.sourcePath),
  );
  const acid = [...rows.miscs, ...rows.fermentables].find(
    (r) =>
      r.sourcePaths.some((path) => !zeroAmounts.has(path)) &&
      (r.resolution.functions.includes("finished_acid") ||
        (/^(secondary|bottling|packaging|finished beer)$/i.test(r.ingredient.use ?? "") &&
          /\b(lactic|phosphoric|citric|malic|tartaric) acid\b/i.test(r.ingredient.name ?? ""))),
  );
  return culture ?? acid;
}

export function recipeFlavor(
  inputs: RecipeInputs,
  resolveIngredient: ResolveIngredient,
): RecipeFlavor {
  const beer = inputs.beverageType.toLowerCase() === "beer";
  const features = resolveFeatures(inputs, resolveIngredient);
  const m = recipeMetrics(inputs, features);
  const basis: Basis | null =
    m.validFg !== null
      ? {
          kind: "gravity",
          fg: m.validFg,
          measured: ["batch_reported", "operator_override"].includes(inputs.scalars.fg.provenance),
        }
      : m.validAttenuation !== null
        ? { kind: "attenuation", percent: m.validAttenuation }
        : null;
  const sour = beer ? souringIngredient(features, inputs.ingredients) : undefined;
  const { ranked, unknownDoseWords, diagnostics } = rankedDescriptors(inputs, features);
  const words = ranked.map(({ label, role, ingredients }) => ({ word: label, role, ingredients }));
  for (const { word } of words) unknownDoseWords.delete(word);
  return {
    modelVersion: "recipe-flavor-5",
    catalogVersion: CATALOG_VERSION,
    axes: {
      bitterness: beer ? bitterness(m) : missing("beer"),
      body: beer ? body(m, basis) : missing("beer"),
      finish: beer ? finish(m, basis) : missing("beer"),
      hopAroma: beer ? hopAroma(m) : missing("beer"),
      roast: beer ? roast(m) : missing("beer"),
      tartness: {
        stop: null,
        reason: {
          kind: "tartness",
          ingredient: sour?.ingredient.name ?? sour?.ingredient.productId ?? null,
        },
      },
    },
    souring: sour !== undefined,
    words,
    unknownDoseWords: [...unknownDoseWords],
    diagnostics: [...new Set(recipeDiagnostics(inputs, features, diagnostics))],
    catalogGaps: catalogGaps(features),
  };
}
