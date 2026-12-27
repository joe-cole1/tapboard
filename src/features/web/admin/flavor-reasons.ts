import {
  TASTING_AXES,
  type EstimateReason,
  type RecipeFlavor,
  type RecipeEstimate,
  type TastingAxis,
} from "../../story/flavor/recipe-flavor.ts";
import { recipeMass, recipeNumber } from "../recipe-presentation.ts";
import { measurementText, type UnitSystem } from "./units.ts";

const missing = {
  ibu: "no IBU",
  gravity: "no final gravity",
  volume: "no batch size",
  hops: "incomplete or unsupported hop schedule",
  grist: "incomplete grain bill",
  beer: "estimates are for beer only",
};
const bodyGrain = {
  oats: "oats",
  wheat: "wheat",
  flaked_wheat: "flaked wheat",
  rye: "rye",
  chit: "chit malt",
  carapils: "Carapils",
};
const roastGrain = {
  black: "black malt",
  chocolate: "chocolate malt",
  dehusked: "dehusked roasted malt",
};
const list = new Intl.ListFormat("en", { type: "conjunction" });
function hopText(reason: Extract<EstimateReason, { kind: "hopAroma" }>, units: UnitSystem) {
  const volume = measurementText("kegVolume", reason.litres * 1000, units);
  return reason.additions
    .map(({ stage, grams, minutes }, i) => {
      const amount = recipeMass(grams, units, "hops");
      const timing =
        stage === "dry_hop"
          ? "of dry hops"
          : stage === "whirlpool"
            ? "in the whirlpool"
            : stage === "first_wort"
              ? "in the first wort"
              : stage === "mash"
                ? "in the mash"
                : minutes === 0
                  ? "at flameout"
                  : `with ${minutes} ${minutes === 1 ? "minute" : "minutes"} left`;
      return `${amount} ${timing}${i === 0 ? " in " + volume : ""}`;
    })
    .join(", and ");
}
function sentence(reason: EstimateReason, stop: number | null, units: UnitSystem): string {
  switch (reason.kind) {
    case "ibu":
      return reason.ibu === 0
        ? "0 IBU."
        : `${recipeNumber(reason.ibu)} IBU. The strength isn't known.`;
    case "balance": {
      const gravity = reason.og.toFixed(3);
      const strength =
        reason.og < 1.045
          ? `a beer this light (${gravity})`
          : reason.og < 1.065
            ? `a ${gravity} beer`
            : `a beer this strong (${gravity})`;
      const amount =
        reason.balanceStop < 2 ? "not much" : reason.balanceStop === 2 ? "middling" : "a lot";
      return `${recipeNumber(reason.ibu)} IBU is ${amount} for ${strength}.`;
    }
    case "body":
    case "finish": {
      const { basis } = reason;
      const parts: string[] = [];
      if (basis.kind === "attenuation")
        parts.push(`${recipeNumber(basis.percent, 1)}% attenuation. The final gravity isn't known`);
      else if (reason.kind === "body")
        parts.push(`it ${basis.measured ? "stopped at" : "should stop at"} ${basis.fg.toFixed(3)}`);
      else {
        const verb = basis.measured ? "leaves" : "should leave";
        const sweetness =
          basis.fg <= 1
            ? "very little sweetness"
            : basis.fg <= 1.015
              ? "a little sweetness"
              : "some sweetness";
        parts.push(`${basis.fg.toFixed(3)} ${verb} ${sweetness}`);
      }
      if (reason.kind === "body") {
        if (reason.grain)
          parts.push(
            `${bodyGrain[reason.grain.grain]} ${reason.grain.grain === "oats" ? "are" : "is"} ${recipeNumber(reason.grain.percent, 1)}% of the grain`,
          );
        if (reason.abv !== null)
          parts.push(`${recipeNumber(reason.abv, 1)}% alcohol adds a little`);
      } else {
        if (reason.hops)
          parts.push(
            basis.kind === "gravity" ? "the hops offset it" : "the hops offset some sweetness",
          );
        if (reason.lactose) parts.push("lactose adds sweetness");
      }
      const last = parts.pop()!;
      return (parts.length ? parts.join(", ") + ", and " : "") + last + ".";
    }
    case "hopAroma":
      if (stop === 0) {
        if (!reason.additions.length) return "no hops.";
        if (reason.additions.every((a) => a.stage === "boil"))
          return "the hops boiled too long to leave much aroma.";
      }
      return hopText(reason, units) + ".";
    case "roast":
      if (!reason.grains.length) return "no roasted malt.";
      if (stop === 0)
        return `only ${recipeNumber(
          reason.grains.reduce((n, g) => n + g.percent, 0),
          2,
        )}% roasted malt.`;
      return (
        list.format(
          reason.grains.map((g) => `${recipeNumber(g.percent)}% ${roastGrain[g.grain]}`),
        ) + "."
      );
    case "missing":
      return "The recipe can't say: " + missing[reason.fact] + ".";
    case "tartness":
      return (
        (reason.ingredient ? `Soured with ${reason.ingredient}. ` : "") +
        "The recipe can't say how tart it is."
      );
  }
}
export function flavorReason(
  axis: TastingAxis,
  estimate: RecipeEstimate,
  units: UnitSystem,
): string {
  const { stop, reason } = estimate;
  const prefix = stop === null ? "" : TASTING_AXES[axis].stops[stop] + ": ";
  return prefix + sentence(reason, stop, units);
}
export function wordReasons(words: RecipeFlavor["words"]): string[] {
  const byIngredient = new Map<string, string[]>();
  for (const { word, ingredients } of words.slice(0, 5))
    for (const ingredient of ingredients) {
      const labels = byIngredient.get(ingredient) ?? [];
      labels.push(word);
      byIngredient.set(ingredient, labels);
    }
  return [...byIngredient]
    .slice(0, 3)
    .map(([name, labels]) => `${name} gives ${list.format(labels)}.`);
}
