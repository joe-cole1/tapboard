import type { BrewingInputs, BrewingIngredientRole } from "../../beverages/brewing-types.ts";
import { lovibondOf } from "./catalog.ts";
import { FAMILY_CHARACTER, SUGAR_CHARACTER } from "./catalog-data.ts";
import type { FermentableFamily } from "./catalog-types.ts";
import {
  adjunctDose,
  batchLitres,
  composition,
  gristPercentScale,
  inGrist,
  resolveFeatures,
  ROLES,
  type RecipeInputs,
  type ResolvedRow,
} from "./features.ts";
import { clamp, finite, defineCurve, interpolateCurve } from "./math.ts";
const FIXED_CURVE_0 = defineCurve([
  [0, 0],
  [10, 0.8],
  [20, 1.6],
  [35, 2.5],
  [50, 3.4],
  [70, 4.2],
  [100, 5],
]);
const FIXED_CURVE_3 = defineCurve([
  [50, 5],
  [60, 4],
  [70, 3],
  [78, 2],
  [85, 1],
  [92, 0],
]);
const FIXED_CURVE_4 = defineCurve([
  [0.99, 0],
  [1, 0.1],
  [1.004, 0.4],
  [1.008, 0.8],
  [1.012, 1.4],
  [1.018, 2.4],
  [1.026, 3.6],
  [1.04, 5],
]);
const FIXED_CURVE_5 = defineCurve([
  [0, 0],
  [5, 0.2],
  [10, 0.4],
  [20, 0.8],
  [40, 1.5],
]);
const FIXED_CURVE_6 = defineCurve([
  [50, 5],
  [60, 4],
  [70, 2.5],
  [78, 1.5],
  [85, 0.75],
  [92, 0],
]);
const FIXED_CURVE_7 = defineCurve([
  [0.99, 0.3],
  [1, 0.5],
  [1.006, 0.9],
  [1.01, 1.4],
  [1.014, 2],
  [1.02, 2.9],
  [1.028, 3.8],
  [1.04, 5],
]);
const FIXED_CURVE_8 = defineCurve([
  [0, 0],
  [5, 0.15],
  [15, 0.4],
  [30, 0.75],
  [50, 1],
]);
export function saturate(units: number): number {
  return -5 * Math.expm1(-units / 5);
}
// Descriptor salience heuristics: relative flavour strength per unit of grist.
const MALT_POTENCY: Readonly<Record<FermentableFamily, number>> = {
  pilsner: 0.55,
  pale: 0.65,
  wheat: 0.55,
  vienna: 1.4,
  munich: 1.8,
  biscuit: 3.5,
  aromatic: 3.5,
  crystal_light: 2.5,
  crystal_dark: 6.5,
  roasted: 15,
  chocolate: 13,
  dehusked_roast: 4.5,
  flaked: 0,
  rye: 1.2,
  carapils: 0,
  sugar: 0,
  lactose: 0,
  processing: 0,
  extract_pale: 0,
  extract_dark: 0,
  smoked: 4,
  peated: 40,
};
/** Crystal malt potency by colour band; `below` is an exclusive upper bound in °L. */
const CRYSTAL_POTENCY = [
  { below: 25, potency: 2.5 },
  { below: 75, potency: 4.5 },
  { below: Infinity, potency: 6.5 },
] as const;
const EXPRESSIVE_YEAST = new Set(["banana", "clove", "phenolic", "pepper", "spicy"]);
const POSITION_WEIGHTS = [1, 0.85, 0.7, 0.55] as const;
const BODY = { oats: 1, flaked_wheat: 1, chit: 1, rye: 0.8, wheat: 0.5, carapils: 0.4 } as const;
const ROAST = { black: 1, chocolate: 0.8, dehusked: 0.35, none: 0, unknown: 0 } as const;
function scalar(inputs: RecipeInputs, key: keyof BrewingInputs["scalars"]): number | null {
  const value = inputs.scalars[key].value;
  return finite(value) ? value : null;
}
function refs(rows: readonly ResolvedRow[]): string[] {
  return rows.flatMap((row) => row.sourcePaths);
}
/** Shared recipe calculations before either version applies its scales and presentation rules. */
export function recipeMetrics(inputs: RecipeInputs, features: ReturnType<typeof resolveFeatures>) {
  const fg = scalar(inputs, "fg"),
    og = scalar(inputs, "og"),
    ibu = scalar(inputs, "ibu"),
    abv = scalar(inputs, "abv"),
    volume = batchLitres(inputs);
  const validFg = fg !== null && fg >= 0.98 && fg <= 1.06 ? fg : null;
  const validOg = og !== null && og > 1 && og <= 1.2 ? og : null;
  const validAbv = abv !== null && abv >= 0 && abv <= 25 ? abv : null;
  const validIbu = ibu !== null && ibu >= 0 && ibu <= 200 ? ibu : null;
  const bitterBase = validIbu === null ? null : interpolateCurve(validIbu, FIXED_CURVE_0)!;
  const grist = composition(features.rows.fermentables, features.coverage.fermentables);
  const extractShare = grist.fractions.reduce((total, { row, fraction }) => {
    const family = row.resolution.family;
    return family === "extract_pale" ||
      family === "extract_dark" ||
      row.ingredient.type?.toLowerCase().includes("extract")
      ? total + fraction
      : total;
  }, 0);
  const unsupportedExtract = extractShare > 0.05 + 1e-12;
  const hopRows = features.rows.hops.filter((row) => row.ingredient.amount !== 0);
  const hopsComplete =
    features.coverage.hops.complete &&
    hopRows.every(
      (row) => finite(row.ingredient.grams) && row.ingredient.grams >= 0 && row.exposure !== null,
    );
  const attenuationKey = (
    ["apparentAttenuation", "reportedAttenuation", "recipeAttenuation"] as const
  ).find((key) => {
    const value = scalar(inputs, key);
    return value !== null && value >= 0 && value <= 150;
  });
  const validAttenuation = attenuationKey === undefined ? null : scalar(inputs, attenuationKey);
  let sweetness =
    validFg === null
      ? validAttenuation === null
        ? null
        : interpolateCurve(validAttenuation, FIXED_CURVE_3)
      : interpolateCurve(validFg, FIXED_CURVE_4);
  const beforeHops = sweetness;
  if (sweetness !== null && bitterBase !== null)
    sweetness = Math.max(0, sweetness - 0.08 * bitterBase);
  const lactose = [...features.rows.fermentables, ...features.rows.miscs].filter(
    (row) => row.resolution.family === "lactose" || row.resolution.functions.includes("lactose"),
  );
  const knownLactose = lactose.filter((row) => row.mass > 0);
  const floor =
    volume !== null && knownLactose.length > 0
      ? interpolateCurve(
          knownLactose.reduce((sum, row) => sum + row.mass, 0) / volume,
          FIXED_CURVE_5,
        )
      : null;
  const incompleteLactose =
    lactose.length > 0 && (volume === null || lactose.some((row) => row.missingMass));
  let body =
    validFg === null
      ? validAttenuation === null
        ? null
        : interpolateCurve(validAttenuation, FIXED_CURVE_6)
      : interpolateCurve(validFg, FIXED_CURVE_7);

  const adjunctPercent =
    grist.supported && !unsupportedExtract
      ? 100 *
        grist.fractions.reduce(
          (sum, { row, fraction }) =>
            sum +
            fraction * (row.resolution.bodyClass === null ? 0 : BODY[row.resolution.bodyClass]),
          0,
        )
      : 0;
  const bonus = interpolateCurve(adjunctPercent, FIXED_CURVE_8)!;
  const alcohol = validAbv === null ? 0 : clamp((validAbv - 3) * 0.08, 0, 0.6);
  const withoutAlcohol = body === null ? null : body + bonus * (1 - body / 5);
  if (body !== null) body += alcohol + bonus * (1 - body / 5);
  return {
    validFg,
    validOg,
    validIbu,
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
    beforeHops,
    lactose,
    knownLactose,
    floor,
    incompleteLactose,
    body,
    withoutAlcohol,
    adjunctPercent,
  };
}
export function rankedDescriptors(
  inputs: RecipeInputs,
  features: ReturnType<typeof resolveFeatures>,
) {
  const unknownDoseWords = new Set<string>();
  if (inputs.beverageType.toLowerCase() !== "beer")
    return { ranked: [], diagnostics: [], unknownDoseWords };
  const diagnostics = new Set<string>();
  // Linear "units" per (label, role) are summed before one saturation, so splitting an addition
  // never changes the result and each label belongs to its strongest contributor.
  const contributions = new Map<
    string,
    { units: Map<BrewingIngredientRole, number>; refs: Set<string>; credit: Map<string, number> }
  >();
  const add = (
    words: readonly string[],
    role: BrewingIngredientRole,
    units: number,
    sourceRows: ResolvedRow | readonly { row: ResolvedRow; share: number }[],
    allPaths?: readonly string[],
  ) => {
    if (!(units > 0)) return;
    const contributors = "ingredient" in sourceRows ? [{ row: sourceRows, share: 1 }] : sourceRows;
    const paths = allPaths ?? contributors.flatMap(({ row }) => row.sourcePaths);
    words.forEach((label, index) => {
      const entry = contributions.get(label) ?? {
        units: new Map(),
        refs: new Set<string>(),
        credit: new Map<string, number>(),
      };
      const weight = POSITION_WEIGHTS[Math.min(index, POSITION_WEIGHTS.length - 1)]!;
      entry.units.set(role, (entry.units.get(role) ?? 0) + units * weight);
      // Keep v4 paths in insertion order. Credit uses the same linear units before saturation.
      for (const path of paths) entry.refs.add(path);
      for (const { row, share } of contributors) {
        const name = row.ingredient.name ?? row.ingredient.productId;
        if (name) entry.credit.set(name, (entry.credit.get(name) ?? 0) + units * weight * share);
      }
      contributions.set(label, entry);
    });
  };
  const og = scalar(inputs, "og");
  const gravity = clamp(og === null ? 1 : (og - 1) / 0.05, 0.65, 1.75);
  const grist = composition(features.rows.fermentables, features.coverage.fermentables);
  const roastPercent = roastShare(grist);
  const sugars = grist.fractions.filter(
    ({ row }) => row.resolution.family === "sugar" && !row.resolution.descriptors.length,
  );
  for (const sugar of SUGAR_CHARACTER) {
    const parts = sugars.filter(({ row }) =>
      sugar.pattern.test(row.ingredient.name?.toLowerCase() ?? ""),
    );
    if (
      parts.some(
        ({ row, fraction }) => !fraction && row.missingMass && row.ingredient.percentage !== 0,
      )
    )
      for (const word of sugar.words) unknownDoseWords.add(word);
    const share = parts.reduce((sum, part) => sum + part.fraction, 0);
    if (share + 1e-12 >= sugar.minFraction)
      add(
        sugar.words,
        "fermentables",
        sugar.potency * share,
        parts.map(({ row, fraction }) => ({ row, share: fraction / share })),
      );
  }
  for (const { row, fraction } of grist.fractions) {
    const character = maltCharacter(row);
    const words = row.resolution.descriptors.length ? row.resolution.descriptors : character.words;
    if (!fraction && row.missingMass && row.ingredient.percentage !== 0)
      for (const word of words) unknownDoseWords.add(word);
    add(words, "fermentables", fraction * character.potency * gravity * 2.2, row);
  }
  const litres = batchLitres(inputs);
  for (const role of ["fermentables", "miscs"] as const) {
    for (const row of features.rows[role]) {
      if ((role === "fermentables" && inGrist(row)) || !row.resolution.descriptors.length) continue;
      const dose = adjunctDose(row, litres);
      if (dose.state === "ingredient_present") {
        diagnostics.add("adjunct_dose_unknown");
        for (const word of row.resolution.descriptors) unknownDoseWords.add(word);
        continue;
      }
      add(row.resolution.descriptors, role, dose.salience, row);
    }
  }
  for (const row of features.rows.hops) {
    if (
      row.ingredient.amount !== 0 &&
      (litres === null || row.missingMass || row.exposure === null)
    )
      for (const word of row.resolution.descriptors) unknownDoseWords.add(word);
  }
  if (litres !== null) {
    const exposure =
      features.rows.hops.reduce((sum, row) => sum + Math.max(0, row.exposure ?? 0), 0) / litres;
    // Mixture suppression: each hop's character is its share of one saturating hop aroma.
    const scale =
      exposure > 0 ? (saturate(exposure) / exposure) * (1 - Math.min(0.5, roastPercent / 20)) : 0;
    for (const row of features.rows.hops)
      add(
        row.resolution.descriptors,
        "hops",
        (Math.max(0, row.exposure ?? 0) / litres) * scale,
        row,
      );
  }
  // Co-pitching multiple packages of one strain does not multiply its character.
  const expressive = features.rows.yeasts.filter(
    (row) =>
      row.ingredient.amount !== 0 &&
      row.ingredient.type?.trim().toLowerCase() !== "lager" &&
      row.resolution.descriptors.length > 0,
  );
  for (const group of Map.groupBy(expressive, (row) => row.resolution.id).values()) {
    const row = group[0]!;
    const words = row.resolution.descriptors;
    add(
      words,
      "yeasts",
      words.some((word) => EXPRESSIVE_YEAST.has(word)) ? 3 : 1.1,
      row,
      refs(group),
    );
  }
  const ranked = [...contributions]
    .map(([label, entry]) => {
      const role = ROLES.reduce((best, candidate) =>
        (entry.units.get(candidate) ?? 0) > (entry.units.get(best) ?? 0) ? candidate : best,
      );
      const units = [...entry.units.values()].reduce((sum, value) => sum + value, 0);
      const ingredients = [...entry.credit]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))
        .filter(([, amount], index) => index === 0 || amount / units >= 0.2 - 1e-12)
        .map(([name]) => name);
      return {
        label,
        role,
        ingredients,
        salience: saturate(units),
        evidenceReferences: [...entry.refs],
      };
    })
    .sort((a, b) => b.salience - a.salience || a.label.localeCompare(b.label, "en"));
  const floor = ranked.filter((item) => item.salience >= 0.75).length >= 3 ? 0.75 : 0.6;
  return {
    ranked: ranked.filter((item) => item.salience >= floor),
    diagnostics: [...diagnostics],
    unknownDoseWords,
  };
}
/** Roast-weighted grist percent shared by the roast axis and hop-aroma masking. */
export function roastShare(grist: ReturnType<typeof composition>): number {
  return (
    100 *
    grist.fractions.reduce(
      (sum, { row, fraction }) => sum + fraction * ROAST[row.resolution.roastClass],
      0,
    )
  );
}
/** A malt's potency, and the words its family names itself (smoked, peated); every other word
 * comes from the maltster. */
function maltCharacter(row: ResolvedRow): { words: readonly string[]; potency: number } {
  const family = row.resolution.family;
  if (family === null) return { words: [], potency: 0 };
  if (family === "crystal_light" || family === "crystal_dark") {
    const lovibond = lovibondOf(row.ingredient);
    const band =
      lovibond === null
        ? CRYSTAL_POTENCY[family === "crystal_dark" ? CRYSTAL_POTENCY.length - 1 : 0]
        : CRYSTAL_POTENCY.find((item) => lovibond < item.below);
    return { words: [], potency: band!.potency };
  }
  return { words: FAMILY_CHARACTER[family] ?? [], potency: MALT_POTENCY[family] };
}
const GAP_ROLE: Readonly<Record<BrewingIngredientRole, string>> = {
  fermentables: "Fermentable",
  hops: "Hop",
  yeasts: "Yeast",
  miscs: "Misc",
};
/** Named ingredients a catalog entry would improve: unresolved rows of any role. Property-classified
 * malts and spice classes are complete, and an unnamed row needs a name in Brewfather rather than
 * a catalog entry. */
export function catalogGaps(features: ReturnType<typeof resolveFeatures>): string[] {
  const gaps = new Set<string>();
  for (const role of ROLES)
    for (const { ingredient, resolution } of features.rows[role]) {
      const name = ingredient.name?.trim();
      if (!name || resolution.level !== "unresolved") continue;
      const maker = role === "yeasts" ? ingredient.laboratory : ingredient.supplier;
      const identity = [maker, ingredient.productId].filter((part) => part?.trim()).join(" ");
      gaps.add(
        `${GAP_ROLE[role]} · ${name}${identity ? ` (${identity})` : ""}: ${resolution.diagnostics[0] ?? "not used for flavor words."}`,
      );
    }
  return [...gaps].slice(0, 30);
}
/** Grist rows whose mass share and Brewfather percentage disagree by more than two points.
 * Percentages are rescaled to the grist when fruit or processing rows carry their own share. */
function massPercentageDisagreements(features: ReturnType<typeof resolveFeatures>): string[] {
  const massG = features.coverage.fermentables.eligibleMassG;
  const grist = features.rows.fermentables.filter(inGrist);
  // Incomplete percentages are compared as recorded, row by row.
  const scale = gristPercentScale(grist, features.rows.fermentables) ?? 100;
  if (!(massG > 0)) return [];
  return grist
    .filter(
      (row) =>
        row.mass > 0 &&
        finite(row.ingredient.percentage) &&
        Math.abs((row.mass / massG) * 100 - (row.ingredient.percentage / scale) * 100) > 2,
    )
    .map(
      (row) =>
        `${row.ingredient.sourcePath}: mass/percentage disagreement; eligible positive mass selected.`,
    );
}
export function recipeDiagnostics(
  inputs: RecipeInputs | null,
  features: ReturnType<typeof resolveFeatures> | null,
  doseDiagnostics: readonly string[],
) {
  return [
    ...doseDiagnostics,
    ...(inputs?.diagnostics ?? []),
    ...(features ? massPercentageDisagreements(features) : []),
    ...(features
      ? ROLES.flatMap((role) => features.rows[role].flatMap((row) => row.resolution.diagnostics))
      : []),
  ].slice(0, 100);
}
