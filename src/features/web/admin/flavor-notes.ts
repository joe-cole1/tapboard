/** Brewers' words for the codes the flavor model and recipe reader explain themselves with. */
const FLAVOR_NOTES: Readonly<Record<string, string>> = {
  adjunct_dose_unknown: "An addition lacks a usable dose, batch size or flavor threshold",
  lactose_floor: "Lactose sets a minimum sweetness estimate only",
  abv_warmth_proxy: "From the ABV",
  acidulated_malt_requires_review: "Acidulated malt can make this beer more tart than shown",
  all_zero_aroma_meaning_unverified: "Brewfather lists every hop aroma as zero",
  attenuation_fallback: "From how far the beer fermented",
  classified_grist_flavor_proxy: "From the malts in the recipe",
  complete_grist_no_roasted_contributors: "No roasted grain in the recipe",
  complete_schedule_no_conventional_hop_exposure: "No flavor or aroma hops in the recipe",
  custom_recipe_roles_and_schedule_limited:
    "A custom recipe does not say when each ingredient is added",
  does_not_model_fusel_aging_or_temperature:
    "Hot alcohols, aging and serving temperature are not counted",
  dry_hop_time_semantics_unresolved: "Dry hop time is unclear",
  effective_operator_gravity: "Uses the gravity you entered",
  extract_not_grist_equivalent: "Malt extract hides which malts were used",
  fg_fullness_proxy: "From the final gravity",
  fg_residual_extract_proxy: "From the final gravity",
  grist_context_unavailable: "The malts are not known",
  ibu_intensity_proxy: "From the IBU",
  ibu_is_not_sensory_measurement: "Bitterness you taste can differ from the IBU",
  identified_nonsouring_yeast_and_no_souring_evidence:
    "The yeast does not sour, and nothing else in the recipe does",
  identified_roasted_grain_proxy: "From the roasted grain in the recipe",
  incomplete_absence_support: "The recipe is not complete enough to rule this out",
  incomplete_grist_collection: "Some malts are missing or not recognized",
  incomplete_or_unsupported_hop_schedule: "Some hop additions are missing or not recognized",
  invalid_manual_override: "Your value could not be used",
  limited_attenuation_body_proxy: "From how far the beer fermented",
  limited_attenuation_finish_proxy: "From how far the beer fermented",
  manual_canonical_scale: "Your value",
  missing_defensible_volume: "The batch size is not known",
  missing_normalized_inputs: "No recipe details",
  missing_or_ambiguous_yeast: "The yeast is missing or not recognized",
  missing_relevant_inputs: "The recipe has nothing to estimate this from",
  missing_strength_context: "The gravity or ABV is not known",
  non_beer_model_not_applicable: "Estimates are for beer only",
  none_expected_is_not_measured_zero_acidity: "No tartness expected, but not measured",
  nonmass_amount: "Some amounts are not weights",
  not_sugar_concentration: "Not a measure of sugar",
  polymer_composition_not_measured: "Proteins and dextrins are not measured",
  process_weighted_hop_dose_proxy: "From the hops, and when they are added",
  provider_calculated_not_independent_measurement: "Worked out by Brewfather, not measured",
  recipe_attenuation_representation_ambiguous: "The recipe's attenuation is unclear",
  reviewed_exact_style_alias: "Typical for the style",
  simple_apparent_attenuation: "Worked out from OG and FG",
  souring_or_finished_acid_requires_separate_model: "Soured beer cannot be estimated yet",
  stage_weights_are_heuristic: "How much each hop addition counts is a rule of thumb",
  style_is_not_ingredient_evidence: "The recipe may differ from the style",
  target_or_estimated_input: "Uses a target, not a measurement",
  unclassified_or_invalid_grist_denominator: "Too few malts are recognized",
  unknown_hop_stage: "When a hop is added is not known",
  volume_proxy_not_exact_addition_volume: "Uses the batch size, not the volume at each addition",
  yeast_maker_describes_acidity: "The yeast maker describes it as tart",
};

const NOT_IN_CATALOG = "Ingredient identity is outside the reviewed catalog.";

/** Sentences pass through, codes become words, and a code without words is left out. */
export function flavorNotes(notes: readonly string[]): readonly string[] {
  return notes.flatMap((note) => {
    if (note === NOT_IN_CATALOG) return [];
    const words = FLAVOR_NOTES[note];
    if (words !== undefined) return [words];
    return /^\w+(?::[\w.[\]]+)?$/u.test(note) && note.includes("_") ? [] : [note];
  });
}

/** An ingredient the catalog lacks; the list's heading already says why it is there. */
export function catalogGapLabel(gap: string): string {
  return gap.replace(`: ${NOT_IN_CATALOG}`, "");
}
