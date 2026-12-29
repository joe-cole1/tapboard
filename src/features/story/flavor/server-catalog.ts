import { createIngredientResolver } from "../../../shared/story/flavor/catalog.ts";
import { ingredientFacts } from "../../../shared/story/flavor/catalog-data.ts";
import { resolveFeatures, type RecipeInputs } from "../../../shared/story/flavor/features.ts";
import { recipeFlavor } from "../../../shared/story/flavor/recipe-flavor.ts";
import { tastingVocabulary } from "../../../shared/tasting/answers.ts";
import { SOURCED_FACTS } from "./sourced.ts";

export const catalogFacts = ingredientFacts(SOURCED_FACTS);
export const resolveIngredient = createIngredientResolver(catalogFacts);
export const vocabulary = tastingVocabulary(catalogFacts);

export function predictRecipeFlavor(inputs: RecipeInputs) {
  return recipeFlavor(inputs, resolveIngredient);
}

export function resolveRecipeFeatures(inputs: RecipeInputs) {
  return resolveFeatures(inputs, resolveIngredient);
}
