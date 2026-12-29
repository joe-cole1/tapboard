export const BEVERAGE_TYPES = [
  "beer",
  "cider",
  "mead",
  "seltzer",
  "soda",
  "water",
  "cocktail",
  "kombucha",
  "coffee",
  "other",
] as const;

export type BeverageType = (typeof BEVERAGE_TYPES)[number];

export const BEVERAGE_SENSORY_AXES = [
  "malt",
  "hops",
  "bitterness",
  "sweetness",
  "body",
  "roast",
  "tartness",
  "alcohol",
] as const;

/** Canonical persisted/manual sensory values use the legacy 0..10 scale. */
export const BEVERAGE_SENSORY_CANONICAL_MIN = 0;
export const BEVERAGE_SENSORY_CANONICAL_MAX = 10;

export type BeverageSensoryAxis = (typeof BEVERAGE_SENSORY_AXES)[number];

export interface BeverageSensoryOverrides {
  readonly beverageId: string;
  readonly malt: number | null;
  readonly hops: number | null;
  readonly bitterness: number | null;
  readonly sweetness: number | null;
  readonly body: number | null;
  readonly roast: number | null;
  readonly tartness: number | null;
  readonly alcohol: number | null;
  readonly updatedAt: string;
}
