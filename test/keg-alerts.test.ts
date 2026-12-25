import assert from "node:assert/strict";
import test from "node:test";

import { CAPACITY_ML, weighedTap } from "./fixtures/weighed-tap.ts";

const START = "2026-12-01T15:00:00.000Z";
const DAY = 86_400;
const severities = (events: readonly Readonly<Record<string, unknown>>[]) =>
  events.map(({ severity }) => severity);

/** A keg at 21%, whose level is steady. */
function almostLow(context: Parameters<typeof weighedTap>[0]) {
  const tap = weighedTap(context, START);
  tap.send(CAPACITY_ML * 0.21);
  tap.hold(120);
  assert.deepEqual(tap.events("keg.low"), []);
  return tap;
}

void test("a low keg is one message and one warning, however often somebody pours", (context) => {
  const tap = almostLow(context);
  for (let glass = 0; glass < 3; glass += 1) tap.pour(355);
  assert.deepEqual(severities(tap.events("keg.low")), ["warning"]);
  assert.equal(tap.incidents("low_keg"), 1);

  // A scale that is silent for a while doesn't fill the keg up either.
  tap.wait(40 * 60);
  assert.equal(tap.state("low_keg").state, "active");
  tap.hold(120);
  assert.deepEqual(severities(tap.events("keg.low")), ["warning"]);
  assert.equal(tap.incidents("low_keg"), 1);

  // Nor does a reading that jumps, such as somebody leaning on the keg.
  tap.send(CAPACITY_ML * 0.9);
  assert.equal(tap.state("low_keg").state, "active");
});

void test("the low warning stays while beer flows, and a full keg stays healthy", (context) => {
  const tap = almostLow(context);
  tap.wait(2);
  tap.send(tap.level() - 100);
  tap.wait(2);
  tap.send(tap.level() - 100);
  assert.equal(tap.state("low_keg").state, "healthy", "a pour doesn't put a healthy keg in doubt");
  tap.pour(400);
  assert.equal(tap.state("low_keg").state, "active");
  tap.wait(2);
  tap.send(tap.level() - 100);
  tap.wait(2);
  tap.send(tap.level() - 100);
  const { state, severity } = tap.state("low_keg");
  assert.deepEqual({ state, severity }, { state: "active", severity: "warning" });
});

void test("almost empty is said once more, and a keg first seen almost empty only that", (context) => {
  const tap = almostLow(context);
  tap.pour(500);
  tap.pour(CAPACITY_ML * 0.15);
  tap.pour(100);
  assert.deepEqual(severities(tap.events("keg.low")), ["warning", "critical"]);
  assert.equal(tap.incidents("low_keg"), 1);

  const nearlyEmpty = weighedTap(context, START);
  nearlyEmpty.send(CAPACITY_ML * 0.04);
  nearlyEmpty.hold(120);
  nearlyEmpty.pour(100);
  assert.deepEqual(severities(nearlyEmpty.events("keg.low")), ["critical"]);
});

void test("another sensor or another Tap doesn't say it again, and another keg does", (context) => {
  const tap = almostLow(context);
  tap.pour(500);
  tap.changeScale();
  tap.hold(120);
  tap.pour(100);
  assert.equal(tap.events("keg.low").length, 1, "another sensor");
  const second = tap.move();
  tap.hold(120);
  assert.equal(tap.state("low_keg", second).state, "active");
  assert.equal(tap.events("keg.low").length, 1, "another Tap");
  tap.taps.unassign(second);
  tap.taps.assignFill(second, { fillId: tap.newKeg() });
  tap.hold(120);
  assert.equal(tap.events("keg.low").length, 2, "another keg");
});

/** A keg with a few glasses on its first evening, and then nights in which nobody pours. */
function afterParty(
  context: Parameters<typeof weighedTap>[0],
  emptySoonDays: number,
  days: number,
) {
  const tap = weighedTap(context, START);
  tap.health.updateTapOverride(tap.tapId, { low_keg: { emptySoonDays } });
  tap.send(CAPACITY_ML * 0.3);
  tap.hold(120);
  for (let glass = 0; glass < 4; glass += 1) tap.pour(1_100);
  const pass = (count: number) => {
    for (let day = 0; day < count; day += 1) {
      tap.wait(DAY, false);
      tap.hold(60);
    }
  };
  pass(days);
  return { ...tap, pass, days: () => tap.forecasts.getForecast(tap.fillId).daysRemaining };
}

void test("empty soon waits for an estimate, comes without a pour, and only once", (context) => {
  const tap = afterParty(context, 3, 6);
  assert.equal(tap.days(), null);
  assert.deepEqual(tap.events("keg.empty_soon"), []);
  tap.pass(1);
  assert.notEqual(tap.days(), null);
  const [event, ...more] = tap.events("keg.empty_soon");
  assert.deepEqual(more, []);
  assert.equal(event?.threshold_days, 3);
  assert.ok((event.days_remaining as number) <= 3);

  // The estimate goes up while nobody pours, and down again: that is no news.
  tap.pass(14);
  assert.ok(tap.days()! > 3);
  tap.pour(1_000);
  assert.ok(tap.days()! <= 3);
  assert.equal(tap.events("keg.empty_soon").length, 1);
});

void test("empty soon follows the Tap's days, and 0 turns it off", (context) => {
  for (const [emptySoonDays, expected] of [
    [0, 0],
    [1, 0],
    [30, 1],
  ] as const) {
    const tap = afterParty(context, emptySoonDays, 7);
    assert.ok(tap.days()! > 1);
    assert.equal(tap.events("keg.empty_soon").length, expected, `${emptySoonDays} days`);
  }
  const tap = weighedTap(context, START);
  assert.throws(() => tap.health.updateGlobalConfig({ low_keg: { emptySoonDays: 31 } }));
  assert.throws(() => tap.health.updateGlobalConfig({ low_keg: { emptySoonDays: 1.5 } }));
});

void test("a scale that shows nothing, is checked or is silent never says that a keg is empty soon", (context) => {
  const empty = weighedTap(context, START);
  empty.send(0);
  empty.hold(120);
  assert.equal(empty.forecasts.getForecast(empty.fillId).daysRemaining, 0);
  assert.deepEqual(empty.events("keg.empty_soon"), [], "a new keg on a scale that shows 0");

  const tap = afterParty(context, 0, 7);
  tap.health.updateTapOverride(tap.tapId, { low_keg: { emptySoonDays: 30 } });
  tap.database.prepare("UPDATE taps SET level_paused_at = ?").run(tap.now().toISOString());
  tap.health.runSweepOnce(tap.now());
  assert.deepEqual(tap.events("keg.empty_soon"), [], "checked");
  tap.database.prepare("UPDATE taps SET level_paused_at = NULL").run();
  tap.wait(40 * 60);
  assert.deepEqual(tap.events("keg.empty_soon"), [], "silent");
  tap.hold(60);
  assert.equal(tap.events("keg.empty_soon").length, 1);
});
