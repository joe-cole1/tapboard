import type { TapAssignmentMysteryConfig } from "../taps/types.ts";
import type { MysteryRevealKey, MysteryVisibilityPolicy } from "../../shared/story/types.ts";

const MYSTERY_TITLE = "Mystery Tap" as const;

const REVEAL_FIELDS: Readonly<Record<MysteryRevealKey, keyof TapAssignmentMysteryConfig>> = {
  beverage_type: "revealBeverageType",
  style: "revealStyle",
  abv: "revealAbv",
  ibu: "revealIbu",
  og: "revealOg",
  fg: "revealFg",
  srm: "revealSrm",
  description: "revealDescription",
  recipe: "revealRecipe",
  sensory: "revealSensory",
  history: "revealHistory",
};

/**
 * What everything that leaves Admin may show of a beer. Only a setting that says `enabled: false`
 * shows it; one that can't be read hides everything.
 */
export function mysteryVisibilityPolicy(
  config: TapAssignmentMysteryConfig | null | undefined,
): MysteryVisibilityPolicy {
  const enabled = config?.enabled !== false;
  const reveal = Object.fromEntries(
    Object.entries(REVEAL_FIELDS).map(([key, field]) => [key, config?.[field] === true]),
  ) as Record<MysteryRevealKey, boolean>;
  return { title: enabled ? MYSTERY_TITLE : null, enabled, reveal };
}
