import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_DETECTOR_CONFIG,
  typedDetectorFields,
  type DetectorConfig,
} from "../src/features/telemetry/detector-config.ts";
import { validateCompleteDetectorConfig } from "../src/features/telemetry/detector-validation.ts";
import { measureScale, tuneDetectorConfig } from "../src/features/telemetry/detector-tuning.ts";
import { scaleDetectionPresentation } from "../src/features/web/admin/detector-presentation.ts";

const none = new Set<never>();

/** Readings at one interval, whose errors repeat 0, +noise, 0, -noise. */
function readings(intervalMs: number, noiseMl = 0, count = 30) {
  return Array.from({ length: count }, (_, index) => ({
    atMs: index * intervalMs,
    volumeMl: 10_000 + [0, noiseMl, 0, -noiseMl][index % 4]!,
  }));
}

function present(
  history: ReturnType<typeof readings>,
  override: Partial<DetectorConfig> = {},
  units = "us",
) {
  const typedFields = typedDetectorFields(DEFAULT_DETECTOR_CONFIG, override);
  const config = { ...DEFAULT_DETECTOR_CONFIG, ...override };
  return scaleDetectionPresentation(
    {
      scale: measureScale(history),
      config: tuneDetectorConfig(config, typedFields, history),
      typedFields,
    },
    units,
  );
}

void test("a scale is measured by its typical gap, and beer leaving is not noise", () => {
  assert.equal(measureScale(readings(1_000, 0, 4)), null);
  const pour = readings(1_000).map((reading, index) => ({
    ...reading,
    volumeMl: reading.volumeMl - Math.max(0, index - 20) * 59,
  }));
  assert.deepEqual(measureScale(pour), { intervalMs: 1_000, noiseMl: 0, settled: true });
  // One long silence and one bump change neither the interval nor the noise.
  const bumped = readings(1_000).map((reading, index) => ({
    atMs: reading.atMs + (index >= 10 ? 600_000 : 0),
    volumeMl: reading.volumeMl + (index === 15 ? 400 : 0),
  }));
  assert.deepEqual(measureScale(bumped), { intervalMs: 1_000, noiseMl: 0, settled: true });
});

void test("noise is overestimated until there are enough readings to trust", () => {
  const early = measureScale(readings(1_000, 10, 12))!;
  const later = measureScale(readings(1_000, 10))!;
  assert.equal(early.settled, false);
  assert.equal(later.settled, true);
  assert.ok(early.noiseMl > 2 * later.noiseMl);
});

void test("the shipped settings stay as they are for the quiet 200 ms scale they were made for", () => {
  const tuned = tuneDetectorConfig(DEFAULT_DETECTOR_CONFIG, none, readings(200));
  for (const field of [
    "candidateLossMl",
    "candidateSamples",
    "minimumPourMl",
    "settledSamples",
  ] as const)
    assert.equal(tuned[field], DEFAULT_DETECTOR_CONFIG[field], field);
  assert.equal(
    tuneDetectorConfig(DEFAULT_DETECTOR_CONFIG, none, readings(200, 0, 3)),
    DEFAULT_DETECTOR_CONFIG,
  );
});

void test("windows follow the interval, the smallest pour follows the noise, and typed values win", () => {
  const slow = tuneDetectorConfig(DEFAULT_DETECTOR_CONFIG, none, readings(30_000));
  assert.equal(slow.candidateSamples, 1);
  assert.equal(slow.settledSamples, 2);
  assert.ok(slow.candidateSampleWindowMs >= 60_000);
  assert.ok(slow.implausibleJumpMl > 2_000);
  const noisy = tuneDetectorConfig(DEFAULT_DETECTOR_CONFIG, none, readings(1_000, 50));
  assert.ok(noisy.minimumPourMl > 100);
  // A value typed on a Tap wins even when it equals the shipped one.
  const override = { minimumPourMl: DEFAULT_DETECTOR_CONFIG.minimumPourMl, candidateSamples: 4 };
  const typed = tuneDetectorConfig(
    { ...DEFAULT_DETECTOR_CONFIG, ...override },
    typedDetectorFields(DEFAULT_DETECTOR_CONFIG, override),
    readings(30_000, 50),
  );
  assert.equal(typed.minimumPourMl, override.minimumPourMl);
  assert.equal(typed.candidateSamples, 4);
  assert.equal(typed.settledSamples, 2);
});

void test("an automatic value shown on the Sensors tab can be typed as it is", () => {
  const { candidateSampleWindowMs, candidateLookbackMs } = tuneDetectorConfig(
    DEFAULT_DETECTOR_CONFIG,
    none,
    readings(10_000),
  );
  for (const typed of [{ candidateSampleWindowMs }, { candidateLookbackMs }])
    validateCompleteDetectorConfig({ ...DEFAULT_DETECTOR_CONFIG, ...typed });
  assert.throws(() =>
    validateCompleteDetectorConfig({
      ...DEFAULT_DETECTOR_CONFIG,
      candidateLookbackMs: 4_000,
      candidateSampleWindowMs: 5_000,
    }),
  );
});

void test("a customized global setting is typed; a shipped one is not", () => {
  const fields = typedDetectorFields({ ...DEFAULT_DETECTOR_CONFIG, cooldownMs: 1 }, undefined);
  assert.deepEqual([...fields], ["cooldownMs"]);
});

void test("the Sensors tab shows the interval and smallest pour, and warns only when it matters", () => {
  assert.match(present(readings(1_000, 0, 3)).summary, /Waiting for enough scale readings/);
  const good = present(readings(1_000));
  assert.match(
    good.summary,
    /about every second\. The smallest pour it can record is 1(\.0)? fl oz/,
  );
  assert.doesNotMatch(good.summary, /recorded as one/);
  assert.deepEqual(good.warnings, []);
  const slow = present(readings(10_000), {}, "metric");
  assert.match(slow.summary, /every 10 seconds/);
  assert.match(slow.summary, /less than about 30 seconds apart/);
  assert.deepEqual(slow.warnings, []);
  assert.deepEqual(present(readings(63_000)).warnings, []);
  assert.match(present(readings(90_000)).warnings.join(), /reports too slowly/);
  assert.match(present(readings(1_000, 80)).warnings.join(), /readings are noisy/);
  // Too few readings to call it noisy yet.
  assert.deepEqual(present(readings(1_000, 80, 10)).warnings, []);
  assert.match(
    present(readings(10_000), {
      candidateSampleWindowMs: 400,
      candidateSamples: 3,
    }).warnings.join(),
    /typed under Advanced settings do not suit/,
  );
  assert.deepEqual(present(readings(1_000), { cooldownMs: 1_000 }).warnings, []);
});
