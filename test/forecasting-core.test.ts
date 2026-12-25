import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  DAY_MS,
  estimateWords,
  forecastFill,
  ML_PER_US_FL_OZ,
} from "../src/features/forecasting/forecast.ts";
import { toPublicForecastProjection } from "../src/features/forecasting/projections.ts";
import type { ForecastInput, OnTapPeriod } from "../src/features/forecasting/types.ts";

const start = "2026-01-01T12:00:00.000Z";
const now = "2026-01-15T12:00:00.000Z";
function input(overrides: Partial<ForecastInput> = {}): ForecastInput {
  return {
    fill: {
      id: "b3c2970c-10aa-4f2d-b677-e8f7cc830556",
      endedAt: null,
      onTap: [{ from: start, to: null }],
    },
    pours: [],
    currentVolume: {
      kind: "available",
      volumeMl: 120 * ML_PER_US_FL_OZ,
      capacityMl: 5_000,
      diagnosticCode: "ok",
      provenance: provenance("epoch", "tap", "assignment", overrides.now ?? now),
    },
    servingSizeMl: 12 * ML_PER_US_FL_OZ,
    now,
    ...overrides,
  };
}
function provenance(
  epochId: string,
  tapId: string,
  assignmentId: string,
  asOf: string | number | Date = now,
) {
  return {
    identifier: "telemetry_epoch_stabilized" as const,
    epochId,
    tapId,
    assignmentId,
    measuredAt: start,
    asOf:
      asOf instanceof Date
        ? asOf.toISOString()
        : typeof asOf === "number"
          ? new Date(asOf).toISOString()
          : asOf,
  };
}
function pour(day: number, volumeMl = 100) {
  return {
    id: `pour-${day}`,
    fillId: "b3c2970c-10aa-4f2d-b677-e8f7cc830556",
    attributed: true,
    volumeMl,
    startedAt: null,
    completedAt: `2026-01-${String(day).padStart(2, "0")}T18:00:00.000Z`,
  };
}

const HOUR_MS = DAY_MS / 24;
const KEG_OUNCES = 640;

/**
 * A keg somebody drinks from, opened on a Thursday at noon. `ouncesOn` says how much is poured each
 * evening it is on Tap; the answer is the estimate at noon after `day` days.
 */
function drinkers(
  ouncesOn: (day: number) => number,
  { onTap = [[0, null]] as readonly (readonly [number, number | null])[] } = {},
) {
  const opened = Date.parse(start);
  const at = (day: number) => new Date(opened + day * DAY_MS).toISOString();
  return (day: number) => {
    const now = at(day);
    const pours: ForecastInput["pours"][number][] = [];
    let left = KEG_OUNCES;
    for (let evening = 0; evening < day; evening += 1) {
      const tapped = onTap.some(([from, to]) => evening >= from && (to === null || evening < to));
      const ounces = tapped ? ouncesOn(evening) : 0;
      // Half at seven, half at half past eight.
      for (const hours of ounces === 0 ? [] : [7, 8.5]) {
        pours.push({
          ...pour(1, (ounces / 2) * ML_PER_US_FL_OZ),
          id: `${evening}-${hours}`,
          completedAt: new Date(opened + evening * DAY_MS + hours * HOUR_MS).toISOString(),
        });
      }
      left -= ounces;
    }
    const periods: OnTapPeriod[] = onTap
      .filter(([from]) => from <= day)
      .map(([from, to]) => ({ from: at(from), to: to === null || to > day ? null : at(to) }));
    const result = forecastFill(
      input({
        fill: { id: "b3c2970c-10aa-4f2d-b677-e8f7cc830556", endedAt: null, onTap: periods },
        pours,
        currentVolume: {
          kind: "available",
          volumeMl: left * ML_PER_US_FL_OZ,
          capacityMl: 20_000,
          diagnosticCode: "ok",
          provenance: provenance("epoch", "tap", "assignment", now),
        },
        now,
      }),
    );
    return { days: result.daysRemaining, isNew: result.isNew, left };
  };
}

/** How far an estimate may be from what is left at the household's own pace. */
function near(actual: number | null, expected: number, within: number, message?: string): void {
  assert.ok(actual !== null, message);
  assert.ok(
    Math.abs(actual - expected) <= within * expected,
    `${message ?? ""} estimated ${actual}, and ${expected.toFixed(1)} is true`,
  );
}

void test("steady drinking gives the days that are left, from the first estimate on", () => {
  const keg = drinkers(() => 24);
  for (const day of [7, 10, 14, 20, 24]) {
    const { days, left } = keg(day);
    near(days, left / 24, 0.05, `day ${day}:`);
  }
});

void test("the first estimate needs seven days on Tap and three pours", () => {
  const daily = drinkers(() => 24);
  assert.equal(daily(6.9).days, null);
  assert.notEqual(daily(7).days, null);
  const estimate = (pours: number) =>
    forecastFill(input({ pours: Array.from({ length: pours }, (_, index) => pour(index + 2)) }));
  assert.equal(estimate(2).daysRemaining, null);
  assert.equal(estimate(2).reason, "insufficient_fill_history");
  // Without an estimate the level still says how many servings are left.
  assert.equal(estimate(2).servingsRemaining, 10);
  assert.equal(estimate(3).reason, "sufficient_fill_history");
  assert.notEqual(estimate(3).daysRemaining, null);
});

void test("a keg is new until its first estimate, and for fourteen days on Tap at most", () => {
  const drunk = drinkers(() => 24);
  assert.equal(drunk(3).isNew, true);
  assert.equal(drunk(7).isNew, false);
  const untouched = drinkers(() => 0);
  assert.equal(untouched(3).isNew, true);
  assert.equal(untouched(9).isNew, true);
  assert.equal(untouched(13.9).isNew, true);
  assert.equal(untouched(14).isNew, false);
  assert.equal(untouched(15).days, null);
  // Days in the cellar don't make a keg old.
  const moved = drinkers(() => 0, {
    onTap: [
      [0, 3],
      [30, null],
    ],
  });
  assert.equal(moved(40).isNew, true);
  assert.equal(moved(42).isNew, false);
});

void test("recent days weigh more: a household that starts to drink more is followed", () => {
  const keg = drinkers((day) => (day < 30 ? 6 : 60));
  // Two busy days are enough, where the average since the first day would still say 33 days.
  const { days, left } = keg(33);
  near(days, left / 60, 2.5, "three busy days later:");
  assert.ok(days! < 20);
  near(keg(35).days, keg(35).left / 60, 1.6, "five busy days later:");
});

void test("one party does not decide the estimate", () => {
  for (const [party, day] of [
    [0, 7],
    [0, 10],
    [0, 15],
    [10, 14],
  ] as const) {
    const { days, left } = drinkers((evening) => (evening === party ? 300 : 15))(day);
    near(days, left / 15, 0.12, `a party on day ${party}, seen on day ${day}:`);
  }
});

void test("a party past midnight, at any hour, still counts as one day", () => {
  const opened = Date.parse(start);
  const estimate = (startsAtHour: number) => {
    const pours = [
      // A pour every half hour for eight hours.
      ...Array.from({ length: 16 }, (_, index) => ({
        ...pour(1, 20 * ML_PER_US_FL_OZ),
        id: `party-${index}`,
        completedAt: new Date(
          opened + 3 * DAY_MS + (startsAtHour + index / 2) * HOUR_MS,
        ).toISOString(),
      })),
      ...[0, 1, 5, 6, 7, 8, 9].map((day) => ({
        ...pour(1, 15 * ML_PER_US_FL_OZ),
        id: `day-${day}`,
        completedAt: new Date(opened + day * DAY_MS + 7 * HOUR_MS).toISOString(),
      })),
    ];
    return forecastFill(input({ pours, now: "2026-01-11T12:00:00.000Z" })).daysRemaining!;
  };
  // At noon, across UTC midnight, and across midnight in several time zones.
  const [noon, ...others] = [0, 4, 8, 11].map(estimate);
  for (const other of others) near(other, noon!, 0.1);
});

void test("a keg that was only ever poured from on one day has nothing to compare it with", () => {
  const pours = [0, 1, 2].map((index) => ({
    ...pour(2, 40 * ML_PER_US_FL_OZ),
    id: `only-${index}`,
    completedAt: `2026-01-02T2${index}:00:00.000Z`,
  }));
  const result = forecastFill(input({ pours }));
  assert.notEqual(result.daysRemaining, null);
});

void test("weekend drinkers get a steady estimate on every day of the week", () => {
  // Opened on a Thursday, so days 1 and 2 of each week are Friday and Saturday.
  const keg = drinkers((day) => (day % 7 === 1 || day % 7 === 2 ? 56 : 0));
  for (const day of [14, 16, 18, 20]) {
    const { days, left } = keg(day);
    near(days, left / 16, 0.6, `day ${day}:`);
  }
});

void test("days off the Tap say nothing about how fast a keg empties", () => {
  const steady = drinkers(() => 24)(14);
  const paused = drinkers(() => 24, {
    onTap: [
      [0, 7],
      [37, null],
    ],
  })(44);
  assert.equal(paused.left, steady.left);
  near(paused.days, steady.days!, 0.01);
});

void test("an hour that the clocks skip or repeat changes nothing", () => {
  // Sunday 8 March 2026, when most of North America sets its clocks forward.
  const spring = Date.parse("2026-03-04T12:00:00.000Z");
  const summer = Date.parse("2026-06-03T12:00:00.000Z");
  const estimate = (opened: number) =>
    forecastFill(
      input({
        fill: {
          id: "b3c2970c-10aa-4f2d-b677-e8f7cc830556",
          endedAt: null,
          onTap: [{ from: new Date(opened).toISOString(), to: null }],
        },
        pours: Array.from({ length: 9 }, (_, day) => ({
          ...pour(1, 300),
          id: `${day}`,
          completedAt: new Date(opened + (day + 0.3) * DAY_MS).toISOString(),
        })),
        currentVolume: {
          kind: "available",
          volumeMl: 3_000,
          capacityMl: 5_000,
          diagnosticCode: "ok",
          provenance: {
            ...provenance("epoch", "tap", "assignment", opened + 9 * DAY_MS),
            measuredAt: new Date(opened).toISOString(),
          },
        },
        now: opened + 9 * DAY_MS,
      }),
    ).daysRemaining;
  assert.equal(estimate(spring), estimate(summer));
});

void test("the estimate reads as days, then weeks, then months", () => {
  for (const [days, words] of [
    [0, "Under 1 day"],
    [0.4, "Under 1 day"],
    [0.6, "About 1 day"],
    [1.6, "About 2 days"],
    [10.2, "About 10 days"],
    [14.4, "About 14 days"],
    [14.6, "About 2 weeks"],
    [21, "About 3 weeks"],
    [59, "About 8 weeks"],
    [60, "About 2 months"],
    [365, "About 12 months"],
    [700, "Over 1 year"],
  ] as const)
    assert.equal(estimateWords(days), words, String(days));
});

void test("zero volume is depleted and exposes zero whole servings", () => {
  const result = forecastFill(
    input({
      currentVolume: {
        kind: "available",
        volumeMl: 0,
        capacityMl: 100,
        diagnosticCode: "ok",
        provenance: provenance("e", "t", "a"),
      },
    }),
  );
  assert.equal(result.status, "depleted");
  assert.equal(result.reason, "current_volume_depleted");
  assert.equal(result.servingsRemaining, 0);
  assert.equal(result.daysRemaining, 0);
});

void test("a keg that is not on Tap yet fails closed", () => {
  const futureStart = forecastFill(
    input({
      fill: {
        id: "b3c2970c-10aa-4f2d-b677-e8f7cc830556",
        endedAt: null,
        onTap: [{ from: "2026-01-15T18:00:00.000Z", to: null }],
      },
    }),
  );
  assert.equal(futureStart.status, "anomaly");
  assert.equal(futureStart.reason, "invalid_observation_range");
  const never = forecastFill(input({ fill: { id: "x", endedAt: null, onTap: [] } }));
  assert.equal(never.reason, "no_assignment_history");
  const ended = forecastFill(input({ fill: { id: "x", endedAt: now, onTap: [] } }));
  assert.equal(ended.reason, "fill_ended");
  for (const result of [futureStart, never, ended]) {
    assert.equal(result.daysRemaining, null);
    assert.equal(result.isNew, false);
  }
});

void test("invalid, future, pre-start, and mismatched pours are excluded while valid evidence remains", () => {
  const pours = [
    pour(2),
    { ...pour(3), id: "future", completedAt: "2026-02-01T00:00:00.000Z" },
    { ...pour(3), id: "before", completedAt: "2025-12-30T00:00:00.000Z" },
    { ...pour(3), id: "bad", completedAt: "2026-01-03 12:00:00" },
    { ...pour(3), id: "wrong", fillId: "other" },
    { ...pour(3), id: "zero", volumeMl: 0 },
  ];
  const result = forecastFill(input({ pours }));
  assert.equal(result.totalVolumeMl, 100);
  assert.equal(result.status, "anomaly");
  assert.deepEqual(result.anomalies, {
    invalidTimestamp: 1,
    futureTimestamp: 1,
    beforeObservationRange: 1,
    fillMismatch: 1,
    invalidVolume: 1,
  });
});

void test("invalid current volume and capacity inconsistency fail closed", () => {
  const invalid = forecastFill(
    input({ currentVolume: { kind: "anomaly", reason: "invalid_current_volume" } }),
  );
  const capacity = forecastFill(
    input({
      currentVolume: {
        kind: "available",
        volumeMl: 101,
        capacityMl: 100,
        diagnosticCode: "ok",
        provenance: provenance("e", "t", "a"),
      },
    }),
  );
  const futureMeasurement = forecastFill(
    input({
      currentVolume: {
        kind: "available",
        volumeMl: 50,
        capacityMl: 100,
        diagnosticCode: "ok",
        provenance: { ...provenance("e", "t", "a"), measuredAt: "2026-01-16T00:00:00.000Z" },
      },
    }),
  );
  assert.equal(invalid.reason, "invalid_current_volume");
  assert.equal(capacity.reason, "capacity_inconsistency");
  assert.equal(futureMeasurement.reason, "invalid_current_volume");
  assert.equal(invalid.daysRemaining, null);
  assert.equal(capacity.daysRemaining, null);
  assert.equal(futureMeasurement.daysRemaining, null);
});

void test("stale volume keeps its forecast while reporting stale status", () => {
  const result = forecastFill(
    input({
      currentVolume: {
        kind: "stale",
        volumeMl: 500,
        capacityMl: 1_000,
        diagnosticCode: "ok",
        provenance: provenance("e", "t", "a"),
      },
    }),
  );
  assert.equal(result.status, "stale");
  assert.equal(result.reason, "stale_current_volume");
});

void test("servings are an exact conservative floor independent of depletion rate", () => {
  const exact = forecastFill(
    input({
      currentVolume: {
        kind: "available",
        volumeMl: 20,
        capacityMl: 100,
        diagnosticCode: "ok",
        provenance: provenance("e", "t", "a"),
      },
      servingSizeMl: 10,
    }),
  );
  const partial = forecastFill(
    input({
      currentVolume: {
        kind: "available",
        volumeMl: 25,
        capacityMl: 100,
        diagnosticCode: "ok",
        provenance: provenance("e", "t", "a"),
      },
      servingSizeMl: 10,
    }),
  );
  assert.equal(exact.servingsRemaining, 2);
  assert.equal(partial.servingsRemaining, 2);
  assert.equal(partial.servingSizeMl, 10);
});

void test("public projection excludes IDs, telemetry provenance, aggregates, and anomaly counts", () => {
  const publicView = toPublicForecastProjection(forecastFill(input()));
  assert.deepEqual(Object.keys(publicView).sort(), [
    "daysRemaining",
    "isNew",
    "reason",
    "servingSizeMl",
    "servingsRemaining",
    "status",
  ]);
  assert.equal(JSON.stringify(publicView).includes("epoch"), false);
});

void test("forecast output is stable across process restarts and host timezones", () => {
  const moduleUrl = new URL("../src/features/forecasting/forecast.ts", import.meta.url).href;
  const script = `
    import { forecastFill, ML_PER_US_FL_OZ } from ${JSON.stringify(moduleUrl)};
    const fillId = "b3c2970c-10aa-4f2d-b677-e8f7cc830556";
    const pours = Array.from({ length: 8 }, (_, index) => ({
      id: String(index), fillId, attributed: true, volumeMl: 100 + index,
      startedAt: null,
      completedAt: new Date(Date.UTC(2026, 0, 1 + index * 3, 12)).toISOString(),
    }));
    const result = forecastFill({
      fill: { id: fillId, endedAt: null, onTap: [{ from: "2026-01-01T00:00:00.000Z", to: null }] },
      pours,
      currentVolume: {
        kind: "available", volumeMl: 120 * ML_PER_US_FL_OZ, capacityMl: 5000,
        diagnosticCode: "ok",
        provenance: {
          identifier: "telemetry_epoch_stabilized", epochId: "epoch", tapId: "tap",
          assignmentId: "assignment", measuredAt: "2026-01-29T12:00:00.000Z",
          asOf: "2026-01-29T12:00:00.000Z",
        },
      },
      servingSizeMl: 12 * ML_PER_US_FL_OZ,
      now: "2026-01-29T12:00:00.000Z",
    });
    process.stdout.write(JSON.stringify(result));
  `;
  const run = (timezone: string) => {
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      encoding: "utf8",
      env: { ...process.env, TZ: timezone },
    });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  };
  assert.equal(run("UTC"), run("America/Los_Angeles"));
  assert.equal(run("UTC"), run("UTC"));
});

void test("a stay that ended before it began, after a clock was set back, counts as no time", () => {
  const pours = [2, 5, 9].map((day) => pour(day, 500));
  const fill = (onTap: readonly OnTapPeriod[]) => ({ ...input().fill, onTap });
  const steady = forecastFill(input({ pours, fill: fill([{ from: start, to: null }]) }));
  const backwards = forecastFill(
    input({
      pours,
      fill: fill([
        { from: "2026-01-01T12:00:10.000Z", to: "2026-01-01T11:59:58.000Z" },
        { from: start, to: null },
      ]),
    }),
  );
  assert.equal(backwards.status, "available");
  assert.notEqual(backwards.daysRemaining, null);
  assert.equal(backwards.daysRemaining, steady.daysRemaining);
});
