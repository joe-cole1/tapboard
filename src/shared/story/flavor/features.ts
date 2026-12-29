import type {
  BrewingInputs,
  BrewingIngredient,
  BrewingIngredientRole,
} from "../../beverages/brewing-types.ts";
import type { FlavorCoverage } from "../types.ts";
import { CONCENTRATED_HOP, identity, type ResolveIngredient } from "./catalog.ts";
import type { IngredientResolution } from "./catalog-types.ts";
import { finite, defineCurve, interpolateCurve } from "./math.ts";
export type RecipeInputs = Pick<
  BrewingInputs,
  "beverageType" | "scalars" | "ingredients" | "diagnostics"
>;
// A 0-minute addition steeps like a short whirlpool; rolling boil strips volatiles quickly.
const FIXED_CURVE_0 = defineCurve([
  [0, 0.5],
  [5, 0.25],
  [10, 0.15],
  [20, 0.06],
  [30, 0.03],
  [60, 0.02],
]);
export interface ResolvedRow {
  readonly ingredient: BrewingIngredient;
  readonly resolution: IngredientResolution;
  readonly sourcePaths: readonly string[];
  /** Known grams only. A partial sum cannot establish a complete dose. */
  readonly mass: number;
  readonly missingMass: boolean;
  readonly exposure: number | null;
}
export const ROLES = ["fermentables", "hops", "yeasts", "miscs"] as const;
/** Malt and sugar rows; processing aids and flavour adjuncts entered as fermentables are not grist. */
export function inGrist(row: ResolvedRow): boolean {
  return (
    row.resolution.family !== "processing" &&
    !row.resolution.functions.some((fn) => ["nonextract", "fruit", "botanical"].includes(fn))
  );
}
export function hopWeight(item: BrewingIngredient): number | null {
  switch (item.stage) {
    case "boil":
      return finite(item.boilMinutes) && item.boilMinutes >= 0
        ? interpolateCurve(item.boilMinutes, FIXED_CURVE_0)
        : null;
    case "first_wort":
      return 0.02;
    case "whirlpool":
      return 0.6;
    case "dry_hop":
      return 1;
    case "mash":
      return 0;
    default:
      return null;
  }
}
export function conventionalHop(item: BrewingIngredient): boolean {
  const form = item.form?.trim().toLowerCase();
  if (CONCENTRATED_HOP.test(`${item.name ?? ""} ${item.form ?? ""} ${item.type ?? ""}`))
    return false;
  return (
    form == null ||
    form === "" ||
    ["pellet", "pellets", "t-90", "t90", "whole", "leaf", "whole leaf"].includes(form)
  );
}
export function batchLitres(inputs: RecipeInputs): number | null {
  const volume = inputs.scalars.volume.value;
  return finite(volume) && volume > 0 && volume <= 10000 ? volume : null;
}

export type IngredientDose =
  | { state: "absent"; salience: 0 }
  | { state: "ingredient_present"; salience: null; knownGrams: number }
  | { state: "quantified"; salience: number; gramsPerLiter: number };

export function adjunctDose(row: ResolvedRow, litres: number | null): IngredientDose {
  if (!row.missingMass && row.mass === 0) return { state: "absent", salience: 0 };
  const threshold = row.resolution.noticeableGPerL;
  if (row.missingMass || litres === null || !finite(threshold) || threshold <= 0)
    return { state: "ingredient_present", salience: null, knownGrams: row.mass };
  const gramsPerLiter = row.mass / litres;
  return { state: "quantified", gramsPerLiter, salience: (2.5 * gramsPerLiter) / threshold };
}

// Mass and percentage are additive. Package size, unit and row number are not identity.
// Keep unlike preparations separate even when both match the same generic class.
function groupKey(row: ResolvedRow): string {
  const { ingredient: i, resolution: r } = row;
  return JSON.stringify([
    r.id,
    r.family,
    r.bodyClass,
    r.roastClass,
    identity(i.name),
    identity(i.supplier),
    identity(i.productId),
    identity(i.type),
    identity(i.form),
    i.color,
    i.lovibond,
    identity(i.use),
    identity(i.usage),
    i.stage,
    i.time,
    i.timeUnit,
    i.temperatureC,
  ]);
}

// Remove split/convert roundoff before comparing fractions to exact cutoffs.
function sumParts(values: number[]): number {
  return Number(
    values
      .sort((a, b) => a - b)
      .reduce((total, x) => total + x, 0)
      .toPrecision(15),
  );
}

function aggregate(rows: ResolvedRow[]): ResolvedRow[] {
  return [...Map.groupBy(rows, groupKey).values()].map((group) => {
    const first = group[0]!;
    if (group.length === 1) return first;
    const missingMass = group.some((row) => row.missingMass);
    const mass = sumParts(group.map((row) => row.mass));
    const percentage = group.every((row) => finite(row.ingredient.percentage))
      ? sumParts(group.map((row) => row.ingredient.percentage!))
      : null;
    return {
      ...first,
      mass,
      missingMass,
      sourcePaths: group.flatMap((row) => row.sourcePaths),
      ingredient: { ...first.ingredient, grams: missingMass ? null : mass, percentage },
    };
  });
}

export function resolveFeatures(
  inputs: RecipeInputs,
  resolveIngredient: ResolveIngredient,
): {
  rows: Readonly<Record<BrewingIngredientRole, readonly ResolvedRow[]>>;
  coverage: Readonly<Record<BrewingIngredientRole, FlavorCoverage>>;
} {
  const rows = {} as Record<BrewingIngredientRole, ResolvedRow[]>;
  const coverage = {} as Record<BrewingIngredientRole, FlavorCoverage>;
  for (const role of ROLES) {
    const collection = inputs.ingredients[role];
    const resolved = collection.items.map((ingredient) => {
      const resolution = resolveIngredient(role, ingredient);
      const mass = finite(ingredient.grams) && ingredient.grams > 0 ? ingredient.grams : 0;
      const weight = role === "hops" && conventionalHop(ingredient) ? hopWeight(ingredient) : null;
      return {
        ingredient,
        resolution,
        mass,
        missingMass: !finite(ingredient.grams) || ingredient.grams < 0,
        sourcePaths: [ingredient.sourcePath],
        exposure: weight === null ? null : mass * weight,
      };
    });
    // Coverage counts source rows. Hop exposure stays per process step, and yeast
    // safety checks need every original name even when packages share a strain.
    rows[role] =
      role === "fermentables" || role === "miscs"
        ? aggregate(resolved.filter((row) => row.ingredient.grams !== 0))
        : resolved;
    const eligible = rows[role].filter((row) =>
      role === "fermentables"
        ? inGrist(row)
        : !row.resolution.functions.includes("nonextract") &&
          row.resolution.family !== "processing",
    );
    const eligibleMassG = eligible.reduce((total, row) => total + row.mass, 0);
    const resolvedMassG = eligible
      .filter((row) => row.resolution.level !== "unresolved")
      .reduce((total, row) => total + row.mass, 0);
    coverage[role] = {
      present: collection.present,
      complete:
        collection.present &&
        collection.complete &&
        !collection.truncated &&
        collection.rejectedCount === 0 &&
        collection.acceptedCount === collection.items.length &&
        collection.originalCount === collection.acceptedCount,
      acceptedCount: collection.acceptedCount,
      resolvedCount: resolved.filter((row) => row.resolution.level !== "unresolved").length,
      eligibleMassG,
      resolvedMassG,
      classifiedFraction: eligibleMassG > 0 ? resolvedMassG / eligibleMassG : null,
    };
  }
  return { rows, coverage };
}
/** Divisor turning grist rows' Brewfather percentages into grist fractions: 100 when they sum to
 * 100, their own sum when the whole recipe (fruit and processing rows included) sums to 100, and
 * null when the percentages cannot form a grist. */
export function gristPercentScale(
  grist: readonly ResolvedRow[],
  recipe: readonly ResolvedRow[] = grist,
): number | null {
  const total = (rows: readonly ResolvedRow[]) =>
    rows.reduce((sum, row) => sum + (row.ingredient.percentage ?? 0), 0);
  if (!grist.every((row) => finite(row.ingredient.percentage) && row.ingredient.percentage >= 0))
    return null;
  const gristTotal = total(grist);
  if (Math.abs(gristTotal - 100) <= 0.5) return 100;
  const recipeRows = recipe.filter((row) => finite(row.ingredient.percentage));
  return gristTotal > 0 && Math.abs(total(recipeRows) - 100) <= 0.5 ? gristTotal : null;
}
export function composition(
  rows: readonly ResolvedRow[],
  coverage: FlavorCoverage,
): {
  fractions: readonly { row: ResolvedRow; fraction: number }[];
  supported: boolean;
  absentSupported: boolean;
} {
  const eligible = rows.filter(inGrist);
  const massComplete =
    eligible.length > 0 && eligible.every((row) => !row.missingMass && row.mass > 0);
  const scale = eligible.length === 0 ? null : gristPercentScale(eligible, rows);
  const fractions = eligible.map((row) => ({
    row,
    fraction: massComplete
      ? row.mass / coverage.eligibleMassG
      : scale !== null
        ? (row.ingredient.percentage ?? 0) / scale
        : 0,
  }));
  const resolvedFraction = fractions
    .filter(({ row }) => row.resolution.family !== null)
    .reduce((sum, item) => sum + item.fraction, 0);
  const unknown = fractions.filter(({ row }) => row.resolution.family === null);
  const highImpact = [
    ...Map.groupBy(unknown, ({ row: { ingredient: i } }) =>
      JSON.stringify([
        identity(i.name),
        identity(i.supplier),
        identity(i.productId),
        identity(i.form),
      ]),
    ).values(),
  ].some((group) => sumParts(group.map((item) => item.fraction)) > 0.05);
  const denominator = massComplete || scale !== null;
  return {
    fractions,
    supported: coverage.complete && denominator && resolvedFraction >= 0.85 && !highImpact,
    absentSupported: coverage.complete && denominator && resolvedFraction >= 1 - 1e-9,
  };
}
