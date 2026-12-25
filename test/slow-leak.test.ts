import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import {
  isLeakingSlowly,
  NIGHT_GLASS_ML,
  lastNight,
  nightLoss,
  nightWindows,
  SLOW_LEAK_ML,
} from "../src/features/health/slow-leak.ts";
import { calendarDay, zonedInstant } from "../src/shared/time-zone.ts";
import { weighedTap } from "./fixtures/weighed-tap.ts";

const HOUR = 3_600_000;
const utc = (instant: string) => Date.parse(instant);
const dayOf = (date: string) => calendarDay(new Date(`${date}T12:00:00Z`), "UTC");
const night = (date: string, timeZone: string) => {
  const [window] = nightWindows(dayOf(date), timeZone);
  assert.equal(window?.day, dayOf(date));
  return window;
};

void test("a night is 2 to 6 AM at home, and its hours are whole hours of the history", () => {
  assert.deepEqual(night("2026-12-10", "America/New_York"), {
    day: dayOf("2026-12-10"),
    startMs: utc("2026-12-10T07:00:00Z"),
    endMs: utc("2026-12-10T11:00:00Z"),
    earlyMs: utc("2026-12-10T07:00:00Z"),
    lateMs: utc("2026-12-10T10:00:00Z"),
  });
  // In India the clock is half an hour off, so the whole hours are 2:30 to 3:30 and 4:30 to 5:30.
  const india = night("2026-12-10", "Asia/Kolkata");
  assert.equal(india.earlyMs, utc("2026-12-09T21:00:00Z"));
  assert.equal(india.lateMs, utc("2026-12-09T23:00:00Z"));
});

void test("a clock change makes a night shorter or longer, and the loss counts for real time", () => {
  const lossOf = (date: string, mlPerHour: number) => {
    const window = night(date, "America/New_York");
    const hours = (window.lateMs - window.earlyMs) / HOUR;
    return { hours, loss: nightLoss(window, 5_000, 5_000 - mlPerHour * hours).lossMl };
  };
  assert.deepEqual(lossOf("2026-03-08", 30), { hours: 2, loss: 120 });
  assert.deepEqual(lossOf("2026-11-01", 30), { hours: 3, loss: 120 });
  assert.deepEqual(lossOf("2026-07-04", 30), { hours: 3, loss: 120 });
});

void test("a night is looked at from half past six", () => {
  const at = (time: string) => lastNight(utc(time), "UTC") - dayOf("2026-12-10");
  assert.equal(at("2026-12-10T06:29:59Z"), -1);
  assert.equal(at("2026-12-10T06:30:00Z"), 0);
  assert.equal(at("2026-12-10T23:59:59Z"), 0);
});

void test("two bad nights close together are a leak, and one good night ends it", () => {
  const nights = (...losses: readonly (number | null)[]) =>
    losses.flatMap((lossMl, ago) => (lossMl === null ? [] : [{ day: 100 - ago, lossMl }]));
  const BAD = SLOW_LEAK_ML;
  for (const [what, list, was, expected] of [
    ["no nights", [], false, false],
    ["one bad night", [BAD], false, false],
    ["two bad nights", [BAD, BAD], false, true],
    ["just under the limit", [BAD, BAD - 0.1], false, false],
    ["a good night last", [0, BAD, BAD], true, false],
    ["a good night between", [BAD, 0, BAD], false, false],
    ["two nights that don't count between", [BAD, null, null, BAD], false, true],
    ["three nights between", [BAD, null, null, null, BAD], false, false],
    ["still leaking", [BAD], true, true],
    ["no night that counts since", [], true, true],
  ] as const)
    assert.equal(isLeakingSlowly(nights(...list), was), expected, what);
});

const ZONE = "America/New_York";
const FIRST = dayOf("2026-12-02");

/** A Tap on which nobody pours, one night at a time. */
function cellar(context: TestContext) {
  const tap = weighedTap(context, "2026-12-01T18:00:00.000Z", ZONE);
  let level = 15_000;
  let day = FIRST;
  tap.send(level);
  tap.hold(60);
  const at = (minute: number, onDay = day) => zonedInstant(onDay, minute, ZONE).getTime();
  /** Readings every ten minutes from 1:40 to 6:40, in which the keg loses `lossMl` from 2 to 6. */
  const pass = (
    lossMl: number,
    options: {
      readonly noiseMl?: number;
      readonly silentUntil?: number;
      readonly during?: (minute: number) => void;
    } = {},
  ): void => {
    for (let minute = 100; minute <= 400; minute += 10) {
      tap.at(at(minute));
      options.during?.(minute);
      if (minute < (options.silentUntil ?? 0)) continue;
      const part = Math.min(1, Math.max(0, (minute - 120) / 240));
      const noise = (options.noiseMl ?? 0) * Math.sin(minute * 12.9898 + day * 78.233);
      tap.send(level - lossMl * part + noise);
    }
    level -= lossMl;
    tap.health.runSweepOnce(tap.now());
    day += 1;
  };
  return {
    ...tap,
    goTo: tap.at,
    pass,
    at,
    drop: (ml: number) => {
      level -= ml;
    },
    check: () => tap.state("slow_leak"),
    /** The messages about it, without the ones that only say it is watching. */
    said: () =>
      tap
        .events("health.transitioned")
        .filter(
          ({ check_id: id, state, previous_state: before }) =>
            id === "slow_leak" && (state === "active" || before === "active"),
        ),
  };
}

void test("a keg that leaks slowly is found after the second night, and is fine after a good one", (context) => {
  const tap = cellar(context);
  tap.pass(200);
  assert.equal(tap.check().state, "healthy");
  assert.deepEqual(tap.said(), []);
  tap.pass(200);
  const { state, severity, evidence } = tap.check();
  assert.deepEqual({ state, severity }, { state: "active", severity: "warning" });
  assert.ok(Math.abs((evidence.lossMl as number) - 200) < 1, "the loss of the whole night");
  assert.equal(tap.incidents("slow_leak"), 1);
  tap.pass(200);
  assert.equal(tap.said().length, 1, "said once");
  tap.pass(5);
  assert.equal(tap.check().state, "healthy");
  assert.deepEqual(
    tap.said().map(({ state: now, previous_state: before }) => [before, now]),
    [
      ["healthy", "active"],
      ["active", "healthy"],
    ],
  );
  // A scale this slow shows the leak in steps that look like tiny pours. They are the leak.
  const pours = tap.events("pour.completed").map(({ volume_ml: volume }) => volume as number);
  assert.ok(pours.length > 0 && pours.every((volume) => volume < NIGHT_GLASS_ML));
});

void test("a leak that is already there after an upgrade is told, and a huge one stops no reading", (context) => {
  const tap = cellar(context);
  tap.pass(200);
  tap.pass(200);
  tap.database.execute(
    "DELETE FROM health_check_state WHERE check_id = 'slow_leak'; DELETE FROM outbound_events;",
  );
  tap.health.runSweepOnce(tap.now());
  assert.deepEqual(
    tap.said().map(({ state, previous_state: before }) => [before, state]),
    [[undefined, "active"]],
  );
  const { outbound, database } = tap;
  outbound.healthTransitioned(database, {
    tapId: tap.tapId,
    checkId: "slow_leak",
    previousState: "healthy",
    previousSeverity: "none",
    current: { state: "active", severity: "warning", evidence: { lossMl: 226_000 } },
    occurredAt: tap.now().toISOString(),
  });
  assert.equal(tap.said().at(-1)?.lost_ml, 226_000);
});

void test("60 normal nights with noise and a little drift warn of nothing", (context) => {
  const tap = cellar(context);
  for (let count = 0; count < 60; count += 1) tap.pass(60, { noiseMl: 40 });
  assert.deepEqual(tap.said(), []);
  assert.equal(tap.incidents("slow_leak"), 0);
});

void test("nights that can't be compared don't count", (context) => {
  const cases: Readonly<Record<string, (tap: ReturnType<typeof cellar>) => void>> = {
    "a late glass": (tap) =>
      tap.pass(200, {
        during: (minute) => {
          if (minute !== 180) return;
          tap.pour(400);
          tap.drop(400);
          assert.ok(tap.events("pour.completed").some(({ volume_ml: ml }) => (ml as number) > 300));
        },
      }),
    "a scale that was silent until five": (tap) => tap.pass(200, { silentUntil: 300 }),
    "another scale at three": (tap) =>
      tap.pass(200, { during: (minute) => minute === 180 && tap.changeScale() }),
    "a scale check that began at three": (tap) => {
      tap.pass(200, {
        during: (minute) => {
          if (minute === 180)
            tap.database
              .prepare("UPDATE taps SET level_paused_at = ?")
              .run(tap.now().toISOString());
        },
      });
      tap.database.prepare("UPDATE taps SET level_paused_at = NULL").run();
    },
  };
  for (const [what, odd] of Object.entries(cases)) {
    const tap = cellar(context);
    tap.pass(200);
    odd(tap);
    assert.equal(tap.check().state, "healthy", `${what} is no second bad night`);
    if (what.includes("scale check")) continue;
    tap.pass(200);
    assert.equal(tap.check().state, "active", `${what}: the next bad night is`);
  }
});

void test("a night counts once its readings are in, also after a restart or when they come late", (context) => {
  const tap = cellar(context);
  tap.pass(200);
  // The scale kept its readings from three o'clock on, and sends them at eight.
  const kept: { readonly at: number; readonly ml: number }[] = [];
  for (let minute = 100; minute <= 400; minute += 10) {
    const ml = 14_800 - 200 * Math.min(1, Math.max(0, (minute - 120) / 240));
    if (minute >= 180) {
      kept.push({ at: tap.at(minute, FIRST + 1), ml });
      continue;
    }
    tap.goTo(tap.at(minute, FIRST + 1));
    tap.send(ml);
  }
  tap.goTo(tap.at(480, FIRST + 1));
  tap.health.runSweepOnce(tap.now());
  assert.equal(tap.check().state, "healthy");
  for (const { at, ml } of kept) tap.send(ml, at);
  assert.equal(tap.check().state, "active");
});

void test("the slow leak check needs a scale and a keg, and can be turned off", (context) => {
  const tap = cellar(context);
  tap.pass(200);
  tap.pass(200);
  tap.health.updateTapOverride(tap.tapId, { slow_leak: { enabled: false } });
  assert.equal(tap.check().state, "not_configured");
  tap.health.updateTapOverride(tap.tapId, { slow_leak: { enabled: true } });
  assert.equal(tap.check().state, "active");
  tap.taps.unassign(tap.tapId);
  assert.equal(tap.check().reason, "no_active_epoch");
  tap.taps.assignFill(tap.tapId, { fillId: tap.newKeg() });
  assert.equal(tap.check().state, "healthy", "another keg starts from nothing");
  tap.telemetry.setTapInputs(tap.tapId, { level: [], condition: [], flow: [] });
  assert.equal(tap.check().state, "not_configured");
});
