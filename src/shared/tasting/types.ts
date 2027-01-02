import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";
export type Answer = "blind" | "tapped" | "kept" | "left";
export interface AxisAnswer {
  stop: Stop;
  answer: Answer;
  recipeStop: Stop | null;
  styleGuided?: true;
}
export interface TastingGuidance {
  readonly showRecipe: boolean;
  readonly showStyle: boolean;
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
