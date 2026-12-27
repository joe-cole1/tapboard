import type { BrewingInputs } from "../beverages/brewing-types.ts";
import type { BeverageSensoryOverrides } from "../beverages/types.ts";
import { BEVERAGE_SENSORY_AXES } from "../beverages/types.ts";
import type { Answers } from "../tasting/types.ts";
import { axes, otherAxes, typedStops, legacyKey } from "../tasting/answers.ts";
import {
  TASTING_AXES,
  type RecipeFlavor,
  type Stop,
  type TastingAxis,
} from "./flavor/recipe-flavor.ts";
import type { SensoryProfile, PublicFlavorGuidance } from "./types.ts";

export interface PublicFlavorProfile {
  estimated: boolean;
  axes: { key: TastingAxis; label: string; stop: Stop; value: string }[];
  words: string[];
  processTags: string[];
}
export function hasFlavorProfileContent(profile: PublicFlavorProfile | null | undefined): boolean {
  return (
    !!profile &&
    (profile.axes.length > 0 || profile.words.length > 0 || profile.processTags.length > 0)
  );
}

const processLabels = {
  bourbon_barrel_recorded: "Bourbon barrel-aged",
  oak_barrel_recorded: "Oak barrel-aged",
  oak_contact_recorded: "Oak contact recorded",
  spirit_addition_recorded: "Spirit addition recorded",
  vanilla_addition_recorded: "Vanilla addition recorded",
};
const list = new Intl.ListFormat("en-GB");
function summary(p: PublicFlavorProfile) {
  const clauses: string[] = [];
  for (const key of ["body", "bitterness", "tartness", "finish"]) {
    const axis = p.axes.find((a) => a.key === key);
    if (!axis) continue;
    const label = axis.value.toLowerCase();
    const article =
      key === "finish" || key === "body" ? (/^[aeiou]/.test(label) ? "an " : "a ") : "";
    clauses.push(article + label + " " + key);
  }
  const line = p.words.length
    ? list.format(p.words) + " character" + (clauses.length ? " with " + list.format(clauses) : "")
    : clauses.length >= 2
      ? list.format(clauses)
      : "";
  return line ? line[0]!.toUpperCase() + line.slice(1) + "." : null;
}
export function effective(
  r: RecipeFlavor,
  input: BrewingInputs,
  typed?: BeverageSensoryOverrides,
  tasting?: Answers,
) {
  const beer = input.beverageType.toLowerCase() === "beer";
  const legacy = typedStops(typed);
  const known = tasting
    ? Object.fromEntries(Object.entries(tasting.axes).map(([k, v]) => [k, v.stop]))
    : legacy;
  const words = tasting?.wordsAnswer ? tasting.words : r.words.slice(0, 3).map((w) => w.word);
  const processTags = [...new Set(input.processFacts.map((f) => processLabels[f.kind]))];
  const profile: PublicFlavorProfile = {
    axes: [],
    words,
    processTags,
    estimated: !tasting && words.length > 0,
  };
  let incomplete = false;
  const sensory = Object.fromEntries(
    BEVERAGE_SENSORY_AXES.map((key) => [
      key,
      {
        value: null,
        source: "unavailable",
        confidence: null,
        support: "unavailable",
        band: "Unknown",
        evidence: "No usable input",
      },
    ]),
  ) as Record<string, SensoryProfile["body"]>;
  for (const key of axes) {
    const estimate = r.axes[key].stop;
    // Keep the legacy incomplete flag independent of which bars guests see.
    const expectedEstimate = key !== "tartness" || r.souring || input.format === "none";
    if (beer && !tasting && expectedEstimate && estimate === null) incomplete = true;
    const stop = known[key] ?? estimate;
    if (stop == null) continue;
    const manual = !!tasting || known[key] !== undefined;
    const { label, stops } = TASTING_AXES[key];
    const value = stops[stop];
    sensory[legacyKey(key)] = {
      value: stop * 1.25,
      source: manual ? "manual" : "recipe_prediction",
      confidence: null,
      support: "supported",
      band: value,
      evidence: manual ? "Manual value" : "Estimated from recipe and batch data",
    };
    if (!beer && !otherAxes.includes(key) && known[key] === undefined) continue;
    if (key === "hopAroma" && stop <= 1) continue;
    if (stop === 0 && (key === "roast" || key === "tartness")) continue;
    profile.axes.push({ key, label, stop, value });
    if (!manual) profile.estimated = true;
  }
  const flavor: PublicFlavorGuidance = {
    descriptors: words.map((label, i) => ({ label, role: tasting ? "miscs" : r.words[i]!.role })),
    processTags,
    summary: summary(profile),
    modelVersion: r.modelVersion,
    catalogVersion: r.catalogVersion,
    incomplete,
  };
  return { flavorProfile: profile, flavor, sensory: sensory as SensoryProfile };
}
