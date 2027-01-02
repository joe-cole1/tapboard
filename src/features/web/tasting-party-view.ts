import { TASTING_AXES, type TastingAxis } from "../../shared/story/flavor/recipe-flavor.ts";
import type { PublicStoryService } from "../story/service.ts";
import type { PartyAnswer } from "../../shared/tasting-parties/answers.ts";
import type { PartyGroup } from "../../shared/tasting-parties/comparison.ts";
import type { PartyDrinkIdentity } from "../tasting-parties/service.ts";
import { matchStyle, styleBar } from "../../shared/tasting/styles.ts";

type BeerStyle = NonNullable<ReturnType<typeof matchStyle>>;

export function partyStyle(
  story: PublicStoryService,
  identity: PartyDrinkIdentity | null,
  styleCode: string | null,
) {
  if (!identity || !styleCode) return undefined;
  const presentation = story.getPartyDrink(identity);
  const style = matchStyle(presentation?.style ?? null);
  return style?.code === styleCode ? style : undefined;
}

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

export function comparisonBars(
  axes: readonly TastingAxis[],
  choices: PartyAnswer | null,
  group: PartyGroup | null,
  style: BeerStyle | undefined,
) {
  return axes.flatMap((axis) => {
    const choice = choices?.stops[axis];
    const result = group?.bars[axis];
    const range = partyStyleRange(style, axis);
    if (choice === undefined && !result && !range) return [];
    return [{ ...TASTING_AXES[axis], choice, result, style: range }];
  });
}
