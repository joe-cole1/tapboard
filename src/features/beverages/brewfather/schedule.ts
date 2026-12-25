import type { BrewingScheduleStep } from "../brewing-stage.ts";
import { cleanText, finiteNumber, STATUS_SET } from "./sanitizer.ts";

const DAY_MS = 86_400_000;
const MAX_STEPS = 50;
const MAX_NOTES = 500;

export interface BatchSchedule {
  readonly status: string;
  /** Null when the batch doesn't say; Tapboard then keeps the moment it saw the status first. */
  readonly since: string | null;
  readonly steps: readonly BrewingScheduleStep[];
}

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A time in milliseconds between 2000 and 2100. The service's documentation calls it hours. */
function time(value: unknown): number | null {
  return typeof value === "number" && value >= 946_684_800_000 && value < 4_102_444_800_000
    ? value
    : null;
}

function readSteps(batch: Record<string, unknown>): BrewingScheduleStep[] {
  const source = object(object(batch.recipe).fermentation).steps;
  // Where the next step starts by plan, for steps without a real time.
  let planned = time(batch.fermentationStartDate);
  const steps: BrewingScheduleStep[] = [];
  for (const value of (Array.isArray(source) ? source : []).slice(0, MAX_STEPS)) {
    const step = object(value);
    const length = finiteNumber(step.stepTime, 0, 3650);
    const ramp = finiteNumber(step.ramp, 0, 3650) ?? 0;
    const start =
      time(step.actualTime) ??
      (planned === null || length === null ? null : planned + ramp * DAY_MS);
    if (start === null) continue;
    planned = start + (length ?? 0) * DAY_MS;
    steps.push({
      name: cleanText(step.name, 64) ?? cleanText(step.type, 64),
      temperatureC: finiteNumber(step.stepTemp, -50, 150),
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(planned).toISOString(),
    });
  }
  return steps.sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt));
}

/** When the batch got its status, from the list of changes. The notes' text is never read. */
function statusChangedAt(batch: Record<string, unknown>, status: string): number | null {
  const notes = Array.isArray(batch.notes) ? batch.notes.slice(0, MAX_NOTES) : [];
  const times = notes
    .map(object)
    .filter((note) => note.type === "statusChanged" && note.status === status)
    .flatMap((note) => time(note.timestamp) ?? []);
  return times.length === 0 ? null : Math.max(...times);
}

/** Status, start and steps of a whole batch; null when Brewfather sent no status Tapboard knows. */
export function readBatchSchedule(batch: Record<string, unknown>, now: Date): BatchSchedule | null {
  const status = cleanText(batch.status, 32);
  if (status === null || !STATUS_SET.has(status)) return null;
  const changed = statusChangedAt(batch, status);
  const bottled = time(batch.bottlingDate);
  const since =
    status === "Fermenting"
      ? (time(batch.fermentationStartDate) ?? changed)
      : status === "Conditioning"
        ? (changed ?? (bottled !== null && bottled <= now.getTime() ? bottled : null))
        : changed;
  return {
    status,
    since: since === null ? null : new Date(since).toISOString(),
    steps: status === "Fermenting" ? readSteps(batch) : [],
  };
}
