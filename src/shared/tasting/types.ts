import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";
export type Answer = "blind" | "tapped" | "kept" | "left";
export interface AxisAnswer {
  stop: Stop;
  answer: Answer;
  recipeStop: Stop | null;
  styleGuided?: true;
}
/** The switches of a solo tasting, as they were left. */
export interface TastingGuidance {
  readonly showRecipe: boolean;
  readonly showStyle: boolean;
  readonly isPublic: boolean;
}
export interface Answers {
  axes: Partial<Record<TastingAxis, AxisAnswer>>;
  words: string[];
  wordsAnswer: Answer | null;
}
export interface Tasting extends Answers {
  id: string;
  beverageId: string;
  fillId: string | null;
  tastedAt: string;
  updatedAt: string;
  note: string | null;
  stillGreen: boolean;
  isPublic: boolean;
}
export interface Opening {
  hidden: boolean;
  /** Recipe hints were on at some time, so the answers are not blind. */
  hinted?: true;
  styleGuided?: true;
  folded?: readonly TastingAxis[];
  shown: Partial<Record<TastingAxis, Stop>>;
  selected: Partial<Record<TastingAxis, Stop>>;
  top: string[];
  selectedWords: string[] | null;
}
export interface Choices {
  stops: Partial<Record<TastingAxis, Stop>>;
  words: string[] | null;
  cleared?: readonly TastingAxis[];
}
