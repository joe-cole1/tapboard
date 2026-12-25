import { ApplicationError } from "../../shared/errors.ts";
import { RATINGS, type Rating } from "./types.ts";

export function validateRating(value: unknown): Rating {
  const rating = RATINGS.find((known) => known === value);
  if (rating === undefined)
    throw new ApplicationError({
      category: "validation",
      code: "rating.invalid",
      clientMessage: "Choose one of the three ratings.",
    });
  return rating;
}
