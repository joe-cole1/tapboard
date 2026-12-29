import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";
import {
  barAnswerCount,
  hasPartyResult,
  medianChoices,
  resultWords,
  type PartyTotals,
} from "./answers.ts";

export interface PartyGroup {
  bars: Partial<Record<TastingAxis, { stops: Stop[]; count: number; spread?: readonly number[] }>>;
  words: string[] | null;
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
    if (count < 3) continue;
    const selected = totals.approvedStops?.[axis];
    if (approved && selected === undefined) continue;
    bars[axis] = {
      stops: selected === undefined ? medianChoices(spread) : [selected],
      count,
      ...(approved ? { spread } : {}),
    };
  }
  const { words, none } = resultWords(totals);
  return { bars, words: words.length || none ? words.map(({ word }) => word) : null };
}
