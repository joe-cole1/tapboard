import type { Rating, RatingCount } from "../ratings/types.ts";

const RATING_LABELS: Readonly<Record<Rating, string>> = {
  not_for_me: "Not for me",
  good: "Good",
  love_it: "Love it",
};

const RATING_EMOJIS: Readonly<Record<Rating, string>> = {
  not_for_me: "😕",
  good: "😋",
  love_it: "😍",
};

/** The Story's buttons, from worst to best. */
export const RATING_BUTTONS = Object.entries(RATING_LABELS).map(([value, label]) => ({
  value,
  label,
  emoji: RATING_EMOJIS[value as Rating],
}));

/** What guests read beside the buttons. One guest can press twice, so it counts likes, not people. */
export function likesLabel(likes: number): string {
  if (likes === 0) return "";
  return likes === 1 ? "1 like" : `${likes} likes`;
}

/** The ratings table in Admin, or null while there are none. */
export function ratingsTable(ratings: readonly RatingCount[]) {
  if (ratings.every(({ count }) => count === 0)) return null;
  return {
    hasBlind: ratings.some(({ blind }) => blind > 0),
    rows: ratings.map(({ rating, count, blind }) => ({
      label: RATING_LABELS[rating],
      named: count - blind,
      blind,
    })),
  };
}
