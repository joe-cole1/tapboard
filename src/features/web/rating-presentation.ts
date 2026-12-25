import type { Rating, RatingCount } from "../ratings/types.ts";

const RATING_LABELS: Readonly<Record<Rating, string>> = {
  not_for_me: "Not for me",
  good: "Good",
  love_it: "Love it",
};

/** The Story's buttons, from worst to best. */
export const RATING_BUTTONS = Object.entries(RATING_LABELS).map(([value, label]) => ({
  value,
  label,
}));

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
