import { calendarDay } from "../../shared/time-zone.ts";

/** The groups between Brewfather and a keg, closest to drinking first. */
export const BREWING_STAGES = ["conditioning", "cold_crashing", "fermenting"] as const;
export type BrewingStage = (typeof BREWING_STAGES)[number];

export const BREWING_STAGE_LABELS: Readonly<Record<BrewingStage, string>> = {
  conditioning: "Conditioning",
  cold_crashing: "Cold crashing",
  fermenting: "Fermenting",
};

/** One fermentation step with its real times, oldest first. */
export interface BrewingScheduleStep {
  readonly name: string | null;
  readonly temperatureC: number | null;
  readonly startsAt: string;
  readonly endsAt: string;
}

export interface BrewingProgress {
  /** Brewfather's batch status, or a stage chosen by hand. */
  readonly status: string | null;
  /** When that status began, as far as Tapboard knows. */
  readonly since: string | null;
  readonly steps: readonly BrewingScheduleStep[];
}

export interface CurrentBrewingStage {
  readonly stage: BrewingStage;
  /** Calendar days until this stage's planned end; 0 or less once it is due. */
  readonly daysLeft: number | null;
  /** Calendar days since the status began. */
  readonly daysSoFar: number | null;
}

/** 45 °F is 7.22 °C, which Brewfather stores with six decimals. */
const COLD_CRASH_MAX_C = 7.3;
const COLD_CRASH_NAME = /\bcrash/iu;

/** The step that starts the cold crash: named so, or else a cold one after a warmer one. */
function coldCrashStep(steps: readonly BrewingScheduleStep[]): BrewingScheduleStep | undefined {
  const named = steps.find((step) => step.name !== null && COLD_CRASH_NAME.test(step.name));
  if (named) return named;
  let warmer = false;
  for (const step of steps) {
    if (step.temperatureC === null) continue;
    if (step.temperatureC > COLD_CRASH_MAX_C) warmer = true;
    else if (warmer) return step;
  }
  return undefined;
}

/** Where a batch is on this calendar day, or null when it is in none of the groups. */
export function currentBrewingStage(
  { status, since, steps }: BrewingProgress,
  now: Date,
  timeZone: string,
): CurrentBrewingStage | null {
  const day = (at: string | Date): number => calendarDay(new Date(at), timeZone);
  const today = day(now);
  const daysSoFar = since === null ? null : Math.max(0, today - day(since));
  if (status === "Conditioning") return { stage: "conditioning", daysLeft: null, daysSoFar };
  if (status === "Cold crashing") return { stage: "cold_crashing", daysLeft: null, daysSoFar };
  if (status !== "Fermenting") return null;
  const crash = coldCrashStep(steps);
  const crashing = crash !== undefined && today >= day(crash.startsAt);
  const end =
    crash !== undefined && !crashing
      ? day(crash.startsAt)
      : steps.length === 0
        ? null
        : Math.max(...steps.map((step) => day(step.endsAt)));
  return {
    stage: crashing ? "cold_crashing" : "fermenting",
    daysLeft: end === null ? null : end - today,
    daysSoFar,
  };
}

const days = (count: number): string => `${count} day${count === 1 ? "" : "s"}`;

/** The words after the name, such as "9 days left"; null when Tapboard has no date yet. */
export function brewingDaysText({ daysLeft, daysSoFar }: CurrentBrewingStage): string | null {
  if (daysLeft !== null) return daysLeft > 0 ? `${days(daysLeft)} left` : "any day now";
  if (daysSoFar === null) return null;
  return daysSoFar === 0 ? "since today" : days(daysSoFar);
}

/** Closest to a glass first: fewest days left, then without a countdown the longest underway. */
export function compareBrewing(left: CurrentBrewingStage, right: CurrentBrewingStage): number {
  return (
    BREWING_STAGES.indexOf(left.stage) - BREWING_STAGES.indexOf(right.stage) ||
    (left.daysLeft ?? Number.MAX_SAFE_INTEGER) - (right.daysLeft ?? Number.MAX_SAFE_INTEGER) ||
    (right.daysSoFar ?? -1) - (left.daysSoFar ?? -1)
  );
}
