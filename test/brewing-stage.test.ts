import assert from "node:assert/strict";
import test from "node:test";

import { readBatchSchedule } from "../src/features/beverages/brewfather/schedule.ts";
import {
  brewingDaysText,
  compareBrewing,
  currentBrewingStage,
  type CurrentBrewingStage,
} from "../src/features/beverages/brewing-stage.ts";

const ZONE = "America/Chicago";
const at = (value: string) => Date.parse(value);
const step = (stepTemp: number | null, stepTime: number, more: object = {}) => ({
  type: "Primary",
  stepTemp,
  stepTime,
  ramp: null,
  ...more,
});

/** Made up, with the shape of a real lager: every step says "Primary", with times in milliseconds. */
const LAGER_STEPS = [
  step(11.111111, 7, { actualTime: at("2026-03-02T16:00:00Z") }),
  step(17.777778, 3, {
    ramp: 3,
    actualRampTime: at("2026-03-09T16:00:00Z"),
    actualTime: at("2026-03-12T16:00:00Z"),
  }),
  step(11.111111, 2, { actualTime: at("2026-03-15T16:00:00Z") }),
  step(7.222222, 1, { actualTime: at("2026-03-17T16:00:00Z") }),
  step(0.555556, 2, { actualTime: at("2026-03-18T16:00:00Z") }),
];
const batch = (more: object = {}, steps: unknown = LAGER_STEPS) => ({
  _id: "fake",
  name: "Batch",
  status: "Fermenting",
  fermentationStartDate: at("2026-03-02T06:00:00Z"),
  bottlingDate: at("2026-03-20T05:00:00Z"),
  recipe: { name: "Fake lager", fermentation: { steps } },
  ...more,
});
/** Stage and words at noon in the household on a day in March 2026. */
const on = (day: number, source: Record<string, unknown> = batch()) => {
  const now = new Date(`2026-03-${String(day).padStart(2, "0")}T17:00:00Z`);
  const schedule = readBatchSchedule(source, now);
  assert.ok(schedule);
  const stage = currentBrewingStage(schedule, now, ZONE);
  return stage && [stage.stage, brewingDaysText(stage)];
};

void test("a lager is fermenting until its first cold step after a warmer one", () => {
  assert.deepEqual(on(2), ["fermenting", "15 days left"]);
  // The clocks go forward on March 8; days are still calendar days.
  assert.deepEqual(on(8), ["fermenting", "9 days left"]);
  assert.deepEqual(on(16), ["fermenting", "1 day left"]);
  assert.deepEqual(on(17), ["cold_crashing", "3 days left"]);
  assert.deepEqual(on(19), ["cold_crashing", "1 day left"]);
  assert.deepEqual(on(20), ["cold_crashing", "any day now"]);
  assert.deepEqual(on(30), ["cold_crashing", "any day now"]);
});

void test("the household's calendar decides the day, not UTC", () => {
  const schedule = readBatchSchedule(batch(), new Date("2026-03-17T03:00:00Z"))!;
  const evening = currentBrewingStage(schedule, new Date("2026-03-17T03:00:00Z"), ZONE)!;
  assert.deepEqual([evening.stage, evening.daysLeft], ["fermenting", 1]);
  assert.equal(
    currentBrewingStage(schedule, new Date("2026-03-17T03:00:00Z"), "UTC")!.stage,
    "cold_crashing",
  );
});

void test("Brewfather's status wins over the steps", () => {
  const notes = [
    { type: "statusChanged", status: "Conditioning", timestamp: at("2026-03-22T18:00:00Z") },
    { type: "statusChanged", status: "Fermenting", timestamp: at("2026-03-02T18:00:00Z") },
    { type: "note", status: "Conditioning", timestamp: at("2026-03-25T18:00:00Z"), note: "x" },
  ];
  assert.deepEqual(on(22, batch({ status: "Conditioning", notes })), [
    "conditioning",
    "since today",
  ]);
  assert.deepEqual(on(29, batch({ status: "Conditioning", notes })), ["conditioning", "7 days"]);
  for (const status of ["Planning", "Brewing", "Completed", "Archived"])
    assert.equal(on(10, batch({ status })), null, status);
  assert.equal(readBatchSchedule(batch({ status: "Bottled" }), new Date()), null);
});

void test("conditioning without a recorded change starts at a bottling date that has passed", () => {
  const conditioning = batch({ status: "Conditioning" });
  assert.deepEqual(on(21, conditioning), ["conditioning", "1 day"]);
  // Not yet: Tapboard fills in when it first saw the status.
  assert.equal(readBatchSchedule(conditioning, new Date("2026-03-10T12:00:00Z"))!.since, null);
});

void test("a clear step name starts the cold crash at any temperature", () => {
  const steps = [
    step(20, 5, { actualTime: at("2026-03-02T16:00:00Z") }),
    step(10, 3, { actualTime: at("2026-03-07T16:00:00Z"), name: "Cold Crash" }),
  ];
  assert.deepEqual(on(6, batch({}, steps)), ["fermenting", "1 day left"]);
  assert.deepEqual(on(7, batch({}, steps)), ["cold_crashing", "3 days left"]);
  // Without a name of its own, the step's type counts.
  const typed = [steps[0], { ...steps[1], name: "", type: "Cold Crash" }];
  assert.deepEqual(on(7, batch({}, typed)), ["cold_crashing", "3 days left"]);
});

void test("a beer that starts cold is fermenting, and 46 °F is not a crash", () => {
  const cold = [step(6, 10, { actualTime: at("2026-03-02T16:00:00Z") })];
  assert.deepEqual(on(5, batch({}, cold)), ["fermenting", "7 days left"]);
  const mild = [
    step(12, 3, { actualTime: at("2026-03-02T16:00:00Z") }),
    step(7.777778, 3, { actualTime: at("2026-03-05T16:00:00Z") }),
  ];
  assert.deepEqual(on(6, batch({}, mild)), ["fermenting", "2 days left"]);
});

void test("steps without real times follow the plan, ramps included", () => {
  const planned = [step(18, 4), step(20, 2, { ramp: 1 }), step(4, 2)];
  assert.deepEqual(on(3, batch({}, planned)), ["fermenting", "6 days left"]);
  assert.deepEqual(on(9, batch({}, planned)), ["cold_crashing", "2 days left"]);
});

void test("steps in the wrong order are put in order", () => {
  assert.deepEqual(on(16, batch({}, [...LAGER_STEPS].reverse())), ["fermenting", "1 day left"]);
});

void test("without usable steps the days so far are shown, and without dates none", () => {
  for (const steps of [undefined, null, [], "x", [null, 3]])
    assert.deepEqual(on(5, batch({}, steps ?? [])), ["fermenting", "3 days"]);
  assert.deepEqual(on(2, batch({}, [])), ["fermenting", "since today"]);
  const undated = batch({ fermentationStartDate: null }, [step(20, 5)]);
  assert.deepEqual(on(5, undated), ["fermenting", null]);
  // Hours or seconds instead of milliseconds are no usable time.
  const hours = [step(20, 5, { actualTime: 168 })];
  assert.deepEqual(on(4, batch({}, hours)), ["fermenting", "3 days left"]);
});

void test("a stage chosen by hand counts the days so far", () => {
  const stage = currentBrewingStage(
    { status: "Cold crashing", since: "2026-03-10T17:00:00.000Z", steps: [] },
    new Date("2026-03-12T17:00:00Z"),
    ZONE,
  )!;
  assert.deepEqual([stage.stage, brewingDaysText(stage)], ["cold_crashing", "2 days"]);
});

void test("closest to a glass comes first", () => {
  const entry = (stage: string, daysLeft: number | null, daysSoFar: number | null) =>
    ({ stage, daysLeft, daysSoFar }) as CurrentBrewingStage;
  const sorted = [
    entry("fermenting", null, 2),
    entry("fermenting", 9, 3),
    entry("conditioning", null, 4),
    entry("cold_crashing", 2, 12),
    entry("conditioning", null, 90),
    entry("fermenting", 1, 8),
    entry("fermenting", null, 6),
  ].sort(compareBrewing);
  assert.deepEqual(
    sorted.map(({ stage, daysLeft, daysSoFar }) => [stage, daysLeft, daysSoFar]),
    [
      ["conditioning", null, 90],
      ["conditioning", null, 4],
      ["cold_crashing", 2, 12],
      ["fermenting", 1, 8],
      ["fermenting", 9, 3],
      ["fermenting", null, 6],
      ["fermenting", null, 2],
    ],
  );
});
