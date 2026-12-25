import assert from "node:assert/strict";
import test from "node:test";

import {
  checkEmptyWeight,
  checkScale,
  KEG_PRESETS,
  readScale,
  type WeightReading,
} from "../src/features/scales/weighing.ts";

const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const OLD = 5 * 60_000;
/** Readings `gapMs` apart, the last one `ageMs` ago. */
const every = (gapMs: number, values: readonly number[], ageMs = 0): WeightReading[] =>
  values.map((value, index) => ({
    value,
    atMs: NOW - ageMs - (values.length - 1 - index) * gapMs,
  }));

void test("a scale is steady when its newest three readings agree", () => {
  assert.deepEqual(readScale(every(1_000, [0, 9_000, 4_310, 4_320, 4_300]), NOW, OLD), {
    state: "steady",
    value: 4_310,
    ageMs: 0,
  });
  assert.equal(readScale(every(1_000, [4_310, 4_320, 4_500]), NOW, OLD).state, "moving");
  assert.equal(readScale(every(1_000, [4_310, 4_320]), NOW, OLD).state, "moving");
});

void test("a noisy scale, a slow scale and a heavy keg can be steady too", () => {
  assert.equal(readScale(every(200, [4_280, 4_325, 4_290]), NOW, OLD).state, "steady");
  assert.equal(readScale(every(60_000, [4_300, 4_300, 4_300], 50_000), NOW, OLD).state, "steady");
  assert.equal(readScale(every(1_000, [27_000, 27_100, 27_050]), NOW, OLD).state, "steady");
});

void test("a scale that stopped is not steady, and in the end silent", () => {
  assert.equal(readScale(every(1_000, [4_300, 4_300, 4_300], 20_000), NOW, OLD).state, "moving");
  assert.deepEqual(readScale(every(1_000, [4_300, 4_300, 4_300], OLD), NOW, OLD), {
    state: "silent",
    ageMs: OLD,
  });
  assert.deepEqual(readScale([], NOW, OLD), { state: "silent", ageMs: null });
});

void test("raw numbers are steady when they waver by half a percent", () => {
  assert.equal(readScale(every(500, [84_100, 84_300, 84_000]), NOW, OLD, 1_000).state, "steady");
  assert.equal(readScale(every(500, [84_100, 86_300, 84_000]), NOW, OLD, 1_000).state, "moving");
});

void test("a device's numbers far from zero are only steady once the weight has landed", () => {
  const counts = (values: readonly number[]) =>
    readScale(every(500, values), NOW, OLD, 1_000).state;
  assert.equal(counts([8_400_000, 8_400_300, 8_399_900]), "steady");
  assert.equal(counts([8_400_000, 8_400_300, 8_590_000, 8_610_000, 8_620_000]), "moving");
  assert.equal(counts([8_400_000, 8_590_000, 8_620_100, 8_620_000, 8_620_300]), "steady");
});

void test("an empty weight more than a pound off is asked about, and an impossible one refused", () => {
  const five = (weightG: number, savedG = 4_309) =>
    checkEmptyWeight({ capacityMl: 18_927, savedG, weightG });
  assert.equal(five(4_309 + 453), "ok");
  assert.equal(five(4_309 + 454), "ask");
  assert.equal(five(4_309 - 454), "ask");
  assert.equal(five(4_309, 0), "ask");
  assert.equal(five(6_350), "ask", "14 lb");
  assert.equal(five(18_144), "too_heavy", "40 lb");
  assert.equal(five(20), "too_light", "a scale that takes the keg off itself");
  assert.equal(five(-200), "too_light");
  for (const { capacityMl, tareG } of KEG_PRESETS)
    assert.equal(checkEmptyWeight({ capacityMl, savedG: tareG, weightG: tareG }), "ok");
  // A half barrel and a small plastic keg.
  assert.equal(checkEmptyWeight({ capacityMl: 58_674, savedG: 13_500, weightG: 13_500 }), "ok");
  assert.equal(checkEmptyWeight({ capacityMl: 8_000, savedG: 300, weightG: 300 }), "ok");
});

const check = (
  empty: number,
  loaded: number,
  knownG: number,
  { gramsPerUnit = 1_000, scale = 1, offset = 0 } = {},
) => checkScale({ empty, loaded, knownG, gramsPerUnit, scale, offset });

void test("a scale that is right is left alone", () => {
  assert.equal(check(0.01, 10.02, 10_000)?.isRight, true);
});

void test("a wrong zero and factor are corrected, also below zero and from raw counts", () => {
  for (const [empty, loaded, knownG] of [
    [0.5, 10.7, 10_000],
    [-0.8, 8.1, 9_072],
    [84_000, 512_000, 11_340],
    [84_000, -300_000, 11_340],
  ] as const) {
    const result = check(empty, loaded, knownG)!;
    assert.equal(result.isRight, false);
    const corrected = (input: number) => (input * result.scale + result.offset) * 1_000;
    assert.ok(Math.abs(corrected(empty)) < 0.01, `${empty}: ${corrected(empty)}`);
    assert.ok(Math.abs(corrected(loaded) - knownG) < 0.01, `${loaded}: ${corrected(loaded)}`);
  }
  assert.equal(Object.is(check(0, 9, 10_000)!.offset, 0), true, "never -0");
});

void test("the error is what the scale shows now", () => {
  const result = check(0.5, 10.7, 10_000)!;
  assert.ok(Math.abs(result.emptyG - 500) < 1e-6);
  assert.ok(Math.abs(result.errorG - 700) < 1e-6);
});

void test("a known weight that makes no difference says nothing", () => {
  assert.equal(check(5, 5, 10_000), undefined);
  assert.equal(check(84_000, 84_100, 10_000), undefined);
  assert.equal(check(5, 9, 0), undefined);
  assert.equal(check(0, 0.01, 10_000), undefined, "the weight was never put on");
});
