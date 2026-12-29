import { validationError } from "../validation.ts";
import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";
import { axes } from "../tasting/answers.ts";
import {
  tastingStop,
  tastingWord,
  tastingWordError,
  type Form,
} from "../tasting/tasting-validation.ts";
import type { Choices } from "../tasting/types.ts";

export type PartyAnswer = Pick<Choices, "stops" | "words">;
export type PartyPredictions = { stops: PartyAnswer["stops"]; words: string[] };
export type PartyTotals = {
  responses: number;
  bars: Record<TastingAxis, number[]>;
  words: { word: string; count: number }[];
  none: number;
  approvedStops?: PartyAnswer["stops"];
};

export const ANSWER_LIMIT = 100;

export function readAnswer(
  vocabulary: readonly string[],
  form: Form,
  allowed = axes,
  draft = false,
): PartyAnswer {
  const stops: PartyAnswer["stops"] = {};
  const words: string[] = [];
  for (const [key, value] of Object.entries(form)) {
    if (key === "none") {
      if (value !== "1") throw validationError("answer", "Choose a tasting answer.");
    } else if (allowed.includes(key as TastingAxis)) {
      if (value !== "clear") stops[key as TastingAxis] = tastingStop(value);
    } else {
      words.push(tastingWord(key, value, vocabulary));
    }
  }
  const none = form.none === "1";
  const error = tastingWordError(words, none);
  if (error && !draft) throw validationError("words", error.message);
  if (!draft && !Object.keys(stops).length && !words.length && !none)
    throw validationError("answers", "Answer at least one bar or choose a flavor word.");
  return { stops, words: words.length || none ? words : null };
}

export function tally(answers: readonly PartyAnswer[]): PartyTotals {
  const bars: PartyTotals["bars"] = {
    bitterness: [0, 0, 0, 0, 0],
    body: [0, 0, 0, 0, 0],
    finish: [0, 0, 0, 0, 0],
    hopAroma: [0, 0, 0, 0, 0],
    roast: [0, 0, 0, 0, 0],
    tartness: [0, 0, 0, 0, 0],
  };
  const votes = new Map<string, number>();
  let none = 0;
  for (const answer of answers) {
    for (const axis of axes) {
      const stop = answer.stops[axis];
      if (stop !== undefined) bars[axis][stop] = bars[axis][stop]! + 1;
    }
    if (answer.words?.length === 0) none++;
    for (const word of answer.words ?? []) votes.set(word, (votes.get(word) ?? 0) + 1);
  }
  const words = [...votes]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
  return { responses: answers.length, bars, words, none };
}

export function medianChoices(counts: readonly number[]): Stop[] {
  const n = barAnswerCount(counts);
  if (n === 0) return [];
  const low = Math.floor((n - 1) / 2);
  const high = Math.floor(n / 2);
  let seen = 0;
  const choices: Stop[] = [];
  for (const [stop, count] of counts.entries()) {
    if ((seen <= low && low < seen + count) || (seen <= high && high < seen + count))
      choices.push(stop as Stop);
    seen += count;
  }
  return choices;
}

export function barAnswerCount(counts: readonly number[]) {
  return counts.reduce((total, count) => total + count, 0);
}

export function resultWords(totals: PartyTotals) {
  const none = totals.none > (totals.words[0]?.count ?? 0);
  const words = none ? [] : totals.words.filter(({ count }) => count >= 2).slice(0, 3);
  return { words, none };
}

export function hasPartyResult(totals: PartyTotals) {
  const words = resultWords(totals);
  return (
    totals.responses >= 3 &&
    (Object.values(totals.bars).some((counts) => barAnswerCount(counts) >= 3) ||
      words.words.length > 0 ||
      words.none)
  );
}
