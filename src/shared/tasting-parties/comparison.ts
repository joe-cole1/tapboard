import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";
import {
  averageStop,
  barAnswerCount,
  hasPartyResult,
  medianChoices,
  resultWords,
  type PartyTotals,
} from "./answers.ts";

export interface PartyGroup {
  bars: Partial<
    Record<
      TastingAxis,
      {
        stops: Stop[];
        count: number;
        /** Where the answers balance, until the result is saved. */
        average?: number;
        spread?: readonly number[];
      }
    >
  >;
  words: PartyTotals["words"] | null;
}

export function groupComparison(
  totals: PartyTotals,
  axes: readonly TastingAxis[],
  approved: boolean,
): PartyGroup | null {
  if (!hasPartyResult(totals) || (approved && !totals.approvedStops)) return null;

  const bars: PartyGroup["bars"] = {};
  for (const axis of axes) {
    const spread = totals.bars[axis];
    const count = barAnswerCount(spread);
    if (count === 0) continue;
    const selected = totals.approvedStops?.[axis];
    if (approved && selected === undefined) continue;
    bars[axis] = {
      stops: selected === undefined ? medianChoices(spread) : [selected],
      count,
      ...(approved ? { spread } : { average: averageStop(spread) }),
    };
  }
  const { words, none } = resultWords(totals);
  return { bars, words: words.length || none ? words : null };
}
