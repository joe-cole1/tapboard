import type { BeverageType } from "../beverages/types.ts";

type DrinkNumber = "ibu" | "og" | "fg";

const FERMENTED: readonly DrinkNumber[] = ["og", "fg"];
/**
 * The numbers that say something to a guest about each kind of drink. An operator can still fill
 * in the others, and Admin shows them.
 */
const SHOWN: Readonly<Record<BeverageType, readonly DrinkNumber[]>> = {
  beer: ["ibu", "og", "fg"],
  other: ["ibu", "og", "fg"],
  cider: FERMENTED,
  mead: FERMENTED,
  seltzer: FERMENTED,
  kombucha: FERMENTED,
  soda: [],
  water: [],
  cocktail: [],
  coffee: [],
};

export function showsNumber(beverageType: BeverageType, number: DrinkNumber): boolean {
  return SHOWN[beverageType].includes(number);
}
