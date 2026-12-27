import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { TASTING_AXES, type RecipeFlavor, type Stop } from "../story/flavor/recipe-flavor.ts";
import { belowDisplayThreshold } from "./answers.ts";
import { TastingRepository } from "./repository.ts";
import type { AxisAnswer, Tasting } from "./types.ts";

const axes = ["bitterness", "body", "finish", "hopAroma", "roast"] as const;
type Axis = (typeof axes)[number];
type CalibrationTasting = Pick<Tasting, "tastedAt" | "stillGreen" | "axes">;
type AxisRepresentative = Omit<AxisAnswer, "answer"> & {
  answer: Exclude<AxisAnswer["answer"], "kept">;
  tastedAt: string;
  confirmedAt?: string;
};

function representative(
  axis: Axis,
  history: readonly CalibrationTasting[],
): AxisRepresentative | undefined {
  let greenOrigin: AxisRepresentative | undefined;
  let confirmation: AxisRepresentative | undefined;
  for (const { axes, stillGreen, tastedAt } of history) {
    const row = axes[axis];
    if (!row) {
      greenOrigin = undefined;
    } else if (row.answer !== "kept") {
      const fresh = { ...row, answer: row.answer, tastedAt };
      if (!stillGreen) return fresh;
      greenOrigin = fresh;
    } else if (greenOrigin?.stop !== row.stop) {
      greenOrigin = undefined;
    } else if (!stillGreen && !confirmation) {
      confirmation = { ...greenOrigin, confirmedAt: tastedAt };
    }
  }
  return confirmation;
}

function comparisonCounts() {
  return { n: 0, exact: 0, oneOff: 0, twoPlus: 0, tooLow: 0, tooHigh: 0, missingEstimate: 0 };
}

function visibleCounts() {
  return {
    left: 0,
    tappedSame: 0,
    tappedHigher: 0,
    tappedLower: 0,
    moreBarsMisses: 0,
    missingStored: 0,
  };
}

function tallyComparison(
  counts: ReturnType<typeof comparisonCounts>,
  answer: Stop,
  estimate: Stop | null,
) {
  if (estimate === null) {
    counts.missingEstimate++;
    return;
  }
  const difference = answer - estimate;
  const distance = Math.abs(difference);
  counts.n++;
  counts[distance === 0 ? "exact" : distance === 1 ? "oneOff" : "twoPlus"]++;
  if (difference > 0) counts.tooLow++;
  if (difference < 0) counts.tooHigh++;
}

function tallyVisible(
  counts: ReturnType<typeof visibleCounts>,
  axis: Axis,
  { stop, recipeStop, answer }: AxisRepresentative,
) {
  if (recipeStop === null) counts.missingStored++;
  else if (answer === "left") counts.left++;
  else if (stop === recipeStop) counts.tappedSame++;
  else if (belowDisplayThreshold(axis, recipeStop)) counts.moreBarsMisses++;
  else if (stop > recipeStop) counts.tappedHigher++;
  else counts.tappedLower++;
}

type Evidence = {
  axis: string;
  estimateDiffers: boolean;
  recipeSavedSinceTasting: boolean;
};

export function createCalibrationReader(
  database: DatabaseExecutor,
  readBeer: (
    id: string,
  ) => { name: string; flavor: RecipeFlavor; recipeSavedAt: string | null } | undefined,
) {
  const repository = new TastingRepository(database);
  return () => {
    const histories = repository.calibrationHistory();
    const bars = axes.map((axis) => ({
      axis,
      label: TASTING_AXES[axis].label,
      allToday: comparisonCounts(),
      allWhenTasted: comparisonCounts(),
      today: comparisonCounts(),
      whenTasted: comparisonCounts(),
      styleOnly: 0,
      visible: visibleCounts(),
    }));
    const evidence: { id: string; name: string; bars: Evidence[] }[] = [];
    let hasEligibleAnswers = false;
    for (const [id, history] of histories) {
      const selected = bars.flatMap((bar) => {
        const answer = representative(bar.axis, history);
        return answer ? [{ bar, answer }] : [];
      });
      if (!selected.length) continue;
      const beer = readBeer(id);
      if (!beer) continue;
      hasEligibleAnswers = true;
      const marked: Evidence[] = [];
      for (const { bar, answer } of selected) {
        const now = beer.flavor.axes[bar.axis].stop;
        tallyComparison(bar.allToday, answer.stop, now);
        tallyComparison(bar.allWhenTasted, answer.stop, answer.recipeStop);
        if (answer.answer === "blind") {
          tallyComparison(bar.today, answer.stop, now);
          tallyComparison(bar.whenTasted, answer.stop, answer.recipeStop);
        } else if (answer.styleGuided) {
          bar.styleOnly++;
        } else {
          tallyVisible(bar.visible, bar.axis, answer);
        }
        const estimateDiffers =
          now !== null && answer.recipeStop !== null && now !== answer.recipeStop;
        const recipeSavedSinceTasting =
          beer.recipeSavedAt !== null &&
          Date.parse(beer.recipeSavedAt) > Date.parse(answer.tastedAt);
        if (estimateDiffers || recipeSavedSinceTasting) {
          marked.push({ axis: bar.label, estimateDiffers, recipeSavedSinceTasting });
        }
      }
      if (marked.length) evidence.push({ id, name: beer.name, bars: marked });
    }
    evidence.sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id),
    );
    return { bars, evidence, hasEligibleAnswers, hasTastings: histories.size > 0 };
  };
}
