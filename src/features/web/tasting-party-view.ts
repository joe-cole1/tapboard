import { TASTING_AXES, type TastingAxis } from "../../shared/story/flavor/recipe-flavor.ts";
import { vocabulary } from "../story/flavor/server-catalog.ts";
import type { PartyAnswer, PartyPredictions } from "../../shared/tasting-parties/answers.ts";
import type { PartyGroup } from "../../shared/tasting-parties/comparison.ts";
import { common } from "../../shared/tasting/answers.ts";
import { matchStyle, styleBar, styleByCode } from "../../shared/tasting/styles.ts";
import type { CasualForm } from "../../shared/web/party.ts";
import type { WebRouteDependencies } from "./contracts.ts";

type BeerStyle = NonNullable<ReturnType<typeof matchStyle>>;

/** The style whose usual ranges belong to a beer: the host's choice, or the one its name says. */
export function beverageStyle(
  d: Pick<WebRouteDependencies, "beverageService" | "tastingService">,
  beverageId: string | null,
): BeerStyle | undefined {
  if (beverageId === null) return undefined;
  const { beverageType, style } = d.beverageService.getBeverage(beverageId).effectivePresentation;
  if (beverageType !== "beer") return undefined;
  return styleByCode(d.tastingService.styleOverride(beverageId)) ?? matchStyle(style);
}

/** The number of a beer in an address or a form. */
export const beerPosition = (value: string | null | undefined) =>
  value && /^(?:[1-9]|1[0-2])$/u.test(value) ? Number(value) : null;

export const drinkFacts = (drink: { readonly style: string | null; readonly abv: number | null }) =>
  [drink.style, drink.abv === null ? null : `${drink.abv}% ABV`].filter(Boolean).join(" · ");

export function partyStyleRange(style: BeerStyle | undefined, axis: TastingAxis) {
  const range = style && styleBar(style, axis);
  if (!range) return undefined;
  const [first, last] = range;
  const { stops } = TASTING_AXES[axis];
  return {
    first,
    last,
    label: first === last ? stops[first] : stops[first] + " to " + stops[last],
  };
}

/** The bars and words that a guest answers, with what they answered before. */
export function answerForm(
  axes: readonly TastingAxis[],
  answer: PartyAnswer | undefined,
  predictions: PartyPredictions | null,
  style: BeerStyle | undefined,
): Omit<CasualForm, "path" | "answerId"> {
  const tinted = predictions?.words ?? [];
  const suggestions = [...new Set([...tinted, ...common])];
  return {
    answered: !!answer,
    bars: axes.map((key) => ({
      key,
      ...TASTING_AXES[key],
      selected: answer?.stops[key],
      shown: predictions?.stops[key],
      style: partyStyleRange(style, key),
    })),
    suggestions,
    picks: answer?.words ?? [],
    tinted,
    extra: vocabulary.filter((word) => !suggestions.includes(word)),
    none: answer?.words?.length === 0,
  };
}

export function comparisonBars(
  axes: readonly TastingAxis[],
  choices: PartyAnswer | null,
  group: PartyGroup | null,
  style: BeerStyle | undefined,
) {
  return axes.map((axis) => ({
    ...TASTING_AXES[axis],
    choice: choices?.stops[axis],
    result: group?.bars[axis],
    style: partyStyleRange(style, axis),
  }));
}
