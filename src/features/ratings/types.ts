/** What a guest can say about a beer, from worst to best. */
export const RATINGS = ["not_for_me", "good", "love_it"] as const;
export type Rating = (typeof RATINGS)[number];

/** How often one rating was given, and how many of those were blind: rated as a mystery. */
export interface RatingCount {
  readonly rating: Rating;
  readonly count: number;
  readonly blind: number;
}
