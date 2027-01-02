import {
  TASTING_AXES,
  type TastingAxis,
  type Stop,
  type RecipeFlavor,
} from "../story/flavor/recipe-flavor.ts";
import {
  INGREDIENT_CLASSES,
  FAMILY_CHARACTER,
  SUGAR_CHARACTER,
} from "../story/flavor/catalog-data.ts";
import type { IngredientFact } from "../story/flavor/catalog-types.ts";
import type { BeverageSensoryOverrides } from "../beverages/types.ts";
import type { Opening, Choices, Answers } from "./types.ts";

export const axes = Object.keys(TASTING_AXES) as TastingAxis[];
export const otherAxes: TastingAxis[] = ["body", "finish", "tartness"];
export const common =
  "banana,berry,biscuit,bready,caramel,chocolate,citrus,clove,coffee,dark fruit,earthy,floral,grassy,herbal,honey,pine,roast,spicy,stone fruit,toasty,tropical fruit".split(
    ",",
  );
export function tastingVocabulary(facts: readonly IngredientFact[]): string[] {
  return [
    ...new Set([
      ...INGREDIENT_CLASSES.flatMap((i) => i.descriptors),
      ...facts.flatMap((i) => i.descriptors),
      ...Object.values(FAMILY_CHARACTER).flat(),
      ...SUGAR_CHARACTER.flatMap((i) => i.words),
    ]),
  ].sort();
}
export function legacyKey(a: TastingAxis) {
  return a === "finish" ? "sweetness" : a === "hopAroma" ? "hops" : a;
}
export function typedStops(typed?: BeverageSensoryOverrides) {
  const stops: Choices["stops"] = {};
  for (const a of axes) {
    const v = typed?.[legacyKey(a)];
    if (v != null && Number.isFinite(v) && v >= 0 && v <= 10)
      stops[a] = Math.round((v * 4) / 10) as Stop;
  }
  return stops;
}
function equal(a: string[] | null, b: string[] | null) {
  return (
    a === b || (a !== null && b !== null && a.length === b.length && a.every((v, i) => b[i] === v))
  );
}
export function opening(
  r: RecipeFlavor,
  beer: boolean,
  hidden: boolean,
  edit: boolean,
  previous?: Answers,
  typed?: BeverageSensoryOverrides,
): Opening {
  const shown: Opening["shown"] = {},
    selected: Opening["selected"] = {};
  const top = hidden ? [] : r.words.slice(0, 3).map((w) => w.word);
  const legacy = typedStops(typed);
  for (const a of beer ? axes : otherAxes) {
    if (hidden) continue;
    const s = r.axes[a].stop;
    if (s !== null) shown[a] = s;
    const row = previous?.axes[a];
    const stop = previous ? row?.stop : legacy[a];
    if (stop !== undefined && (!edit || row?.answer !== "left" || stop !== s)) selected[a] = stop;
  }
  const selectedWords =
    hidden ||
    !previous?.wordsAnswer ||
    (edit && previous.wordsAnswer === "left" && equal(top, previous.words))
      ? null
      : previous.words;
  return { shown, selected, top, selectedWords, hidden };
}
/** Check the opening selections against the unchanged revision and the estimates on the form.
 * A sync can have changed every estimate in the current recipe. */
export function matchesEdit(o: Opening, prior: Answers, beer: boolean) {
  for (const a of beer ? axes : otherAxes) {
    const row = prior.axes[a];
    const expected = row?.answer === "left" && row.stop === o.shown[a] ? undefined : row?.stop;
    if (o.selected[a] !== expected) return false;
  }
  const words =
    !prior.wordsAnswer || (prior.wordsAnswer === "left" && equal(o.top, prior.words))
      ? null
      : prior.words;
  return equal(o.selectedWords, words);
}
export function decide(
  o: Opening,
  c: Choices,
  edit?: Answers,
  currentEstimates?: RecipeFlavor["axes"],
): Answers {
  const rows: Answers["axes"] = {};
  for (const a of axes) {
    const v = c.stops[a],
      recipeStop = (o.hidden ? currentEstimates?.[a].stop : o.shown[a]) ?? null;
    if (edit && v === o.selected[a] && !c.cleared?.includes(a)) {
      const prior = edit.axes[a];
      if (prior) rows[a] = prior;
    } else if (v !== undefined) {
      rows[a] = {
        stop: v,
        recipeStop,
        answer:
          o.hidden && !o.styleGuided ? "blind" : !edit && v === o.selected[a] ? "kept" : "tapped",
        ...(o.styleGuided ? { styleGuided: true } : {}),
      };
    } else if (
      !o.hidden &&
      recipeStop !== null &&
      (!o.folded?.includes(a) || c.cleared?.includes(a))
    ) {
      rows[a] = { stop: recipeStop, recipeStop, answer: "left" };
    }
  }
  const same = equal(c.words, o.selectedWords);
  if (edit && same) return { axes: rows, words: edit.words, wordsAnswer: edit.wordsAnswer };
  if (c.words !== null)
    return {
      axes: rows,
      words: c.words,
      wordsAnswer: o.hidden && !o.styleGuided ? "blind" : !edit && same ? "kept" : "tapped",
    };
  return {
    axes: rows,
    words: o.hidden ? [] : o.top,
    wordsAnswer: !o.hidden && o.top.length ? "left" : null,
  };
}
