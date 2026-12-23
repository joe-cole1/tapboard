import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_DETECTOR_CONFIG } from "../src/features/telemetry/detector-config.ts";
import {
  activateCandidate,
  advanceDetector,
  arbitrateCandidates,
  nextDetectorDueAt,
  reduceDetector,
  waitingDetectorState,
  type DetectorRuntimeState,
} from "../src/features/telemetry/detector.ts";
import { interpretTelemetry } from "../src/features/telemetry/interpretation.ts";

const config = {
  ...DEFAULT_DETECTOR_CONFIG,
  candidateLossMl: 20,
  candidateSamples: 3,
  candidateSampleWindowMs: 500,
  minimumPourMl: 25,
  quietPeriodMs: 1000,
  hardTimeoutMs: 3000,
  settledSamples: 3,
  settledSpanMs: 100,
  baselineSamples: 3,
  baselineSpanMs: 100,
  cooldownMs: 500,
};
function sample(volumeMl: number, atMs: number) {
  return { volumeMl, atMs };
}

void test("interpretation preserves actual impossible volumes while exposing a clamped public value", () => {
  const result = interpretTelemetry(
    { capacityMl: 1000, tareG: 100, densityGPerMl: 1 },
    { kind: "total_weight", value: 50 },
  );
  assert.equal(result.interpretedVolumeMl, -50);
  assert.equal(result.publicVolumeMl, 0);
  assert.equal(result.diagnosticCode, "below_tare");
});
void test("interpretation uses epoch density and capacity while remaining volume stays canonical", () => {
  const snapshot = { capacityMl: 2000, tareG: 100, densityGPerMl: 1.25 };
  assert.equal(
    interpretTelemetry(snapshot, { kind: "total_weight", value: 1100 }).interpretedVolumeMl,
    800,
  );
  assert.equal(
    interpretTelemetry(snapshot, { kind: "remaining_volume", value: 875 }).interpretedVolumeMl,
    875,
  );
  assert.equal(
    interpretTelemetry(snapshot, { kind: "fill_percentage", value: 25 }).interpretedVolumeMl,
    500,
  );
});
void test("a fresh epoch waits for a settled baseline plateau", () => {
  let state = waitingDetectorState();
  const history = [sample(1000, 0), sample(1001, 50), sample(999, 100)];
  ({ state } = reduceDetector(state, history[0]!, history.slice(0, 1), config, "baseline"));
  assert.equal(state.phase, "waiting_for_measurement");
  ({ state } = reduceDetector(state, history[1]!, history.slice(0, 2), config, "baseline"));
  assert.equal(state.phase, "waiting_for_measurement");
  const transition = reduceDetector(state, history[2]!, history, config, "baseline");
  assert.equal(transition.state.phase, "ready");
  assert.equal(transition.state.baselineVolumeMl, 1000);
  assert.equal(transition.effects[0]?.type, "baseline_established");
});
void test("noise stays in ready state and sustained median loss creates one candidate session", () => {
  let state = waitingDetectorState();
  let history = [sample(1000, 0)];
  ({ state } = reduceDetector(state, history[0]!, history, config, "one"));
  for (const item of [sample(996, 100), sample(1002, 200), sample(997, 300)]) {
    history = [...history, item];
    ({ state } = reduceDetector(state, item, history, config, "one"));
  }
  assert.equal(state.phase, "ready");
  for (const item of [sample(970, 400), sample(965, 500), sample(960, 600), sample(955, 700)]) {
    history = [...history, item];
    ({ state } = reduceDetector(state, item, history, config, "one"));
  }
  assert.equal(state.phase, "candidate");
  assert.equal(state.candidateSessionId, "one");
});
void test("arbitration is deterministic, and only an explicit group is subject to it", () => {
  const a = {
    ...waitingDetectorState(),
    phase: "candidate" as const,
    tapId: "b",
    candidateLossMl: 50,
    candidateStartedAtMs: 10,
  };
  const b = {
    ...waitingDetectorState(),
    phase: "candidate" as const,
    tapId: "a",
    candidateLossMl: 50,
    candidateStartedAtMs: 10,
  };
  assert.deepEqual(arbitrateCandidates([a, b], config), {
    winnerTapId: null,
    suppressedTapIds: ["a", "b"],
  });
  const c = { ...b, candidateLossMl: 80 };
  assert.equal(arbitrateCandidates([a, c], config).winnerTapId, "a");
});
void test("arbitration requires both a lead and dominance ratio", () => {
  const a = {
    ...waitingDetectorState(),
    phase: "candidate" as const,
    tapId: "a",
    candidateLossMl: 50,
    candidateStartedAtMs: 0,
  };
  const b = {
    ...waitingDetectorState(),
    phase: "candidate" as const,
    tapId: "b",
    candidateLossMl: 40,
    candidateStartedAtMs: 1,
  };
  assert.equal(arbitrateCandidates([a, b], config).winnerTapId, null);
});
void test("candidate median averages an even sample count", () => {
  const c = { ...config, candidateLossMl: 40, candidateSamples: 2, candidateSampleWindowMs: 100 };
  let state: DetectorRuntimeState = {
    ...waitingDetectorState(),
    phase: "ready",
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
  };
  let history = [sample(1000, 0)];
  for (const item of [sample(960, 100), sample(940, 200)]) {
    history = [...history, item];
    ({ state } = reduceDetector(state, item, history, c, "s"));
  }
  assert.equal(state.candidateLossMl, 50);
});
void test("candidate signal uses every observation in the configured time window", () => {
  const c = { ...config, candidateLossMl: 20, candidateSamples: 3, candidateSampleWindowMs: 100 };
  const state: DetectorRuntimeState = {
    ...waitingDetectorState(),
    phase: "ready",
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
  };
  const history = [
    sample(1000, 10),
    sample(1000, 20),
    sample(1000, 30),
    sample(970, 40),
    sample(970, 50),
  ];
  assert.equal(reduceDetector(state, history.at(-1)!, history, c, "s").state.phase, "ready");
});
void test("quiet plateau completes an activated pour with canonical tenth-ounce semantics", () => {
  let state: DetectorRuntimeState = {
    ...waitingDetectorState(),
    phase: "ready",
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
  };
  let history = [sample(1000, 0)];
  for (const item of [sample(970, 100), sample(965, 200), sample(960, 300)]) {
    history = [...history, item];
    ({ state } = reduceDetector(state, item, history, config, "s"));
  }
  ({ state } = activateCandidate(state, 300, config));
  for (const item of [sample(940, 400), sample(940, 500), sample(940, 600)]) {
    history = [...history, item];
    ({ state } = reduceDetector(state, item, history, config, "s"));
  }
  const result = advanceDetector(state, history, config, 1700);
  assert.equal(result.effects[0]?.type, "pour_completed");
  assert.equal(result.state.phase, "cooldown");
});
void test("without a known level, cooldown ends only on a plateau after its boundary", () => {
  let s: DetectorRuntimeState = {
    ...waitingDetectorState(),
    phase: "cooldown",
    cooldownUntilMs: 100,
  };
  let history = [sample(900, 0), sample(900, 50), sample(900, 99)];
  assert.equal(advanceDetector(s, history, config, 1000).state.phase, "cooldown");
  for (const item of [sample(870, 1000), sample(870, 1050)]) {
    history = [...history, item];
    ({ state: s } = reduceDetector(s, item, history, config, "new"));
    assert.equal(s.phase, "cooldown");
  }
  const item = sample(870, 1100);
  history = [...history, item];
  const result = reduceDetector(s, item, history, config, "new");
  assert.equal(result.state.phase, "ready");
  assert.equal(result.state.baselineVolumeMl, 870);
  assert.equal(result.state.baselineAtMs, 1100);
  assert.equal(result.effects[0]?.type, "baseline_established");
});
void test("the level that ended a pour is the next baseline, so a pour in the cooldown counts", () => {
  const pouring = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "first",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 5000,
  };
  let history = [sample(900, 900), sample(900, 950), sample(900, 1000)];
  let { state } = advanceDetector(pouring, history, config, 1000);
  assert.equal(state.phase, "cooldown");
  assert.equal(state.baselineVolumeMl, 900);
  // The second pour starts and ends before the cooldown does, at 1500.
  const effects: string[] = [];
  for (const item of [sample(850, 1200), sample(800, 1400), sample(800, 1500), sample(800, 1600)]) {
    history = [...history, item];
    const result = reduceDetector(state, item, history, config, "second");
    state = result.state;
    effects.push(...result.effects.map((effect) => effect.type));
  }
  assert.deepEqual(effects, ["candidate_started", "candidate_updated"]);
  assert.equal(state.candidateBaselineVolumeMl, 900);
});
void test("stale baseline cannot start a candidate", () => {
  const c = { ...config, candidateLookbackMs: 10 };
  const s = {
    ...waitingDetectorState(),
    phase: "ready" as const,
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
  };
  assert.equal(
    reduceDetector(s, sample(900, 100), [sample(900, 0), sample(900, 50), sample(900, 100)], c, "s")
      .state.phase,
    "ready",
  );
});
void test("flat samples do not postpone quiet completion", () => {
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 5000,
  };
  assert.equal(
    advanceDetector(s, [sample(950, 0), sample(950, 50), sample(950, 100)], config, 1000).effects[0]
      ?.type,
    "pour_completed",
  );
});
void test("sub-threshold terminal loss cancels as rebound and enters cooldown", () => {
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 5000,
  };
  const r = advanceDetector(s, [sample(990, 0), sample(990, 50), sample(990, 100)], config, 1000);
  assert.equal(r.state.phase, "cooldown");
  assert.equal(r.effects[0]?.type, "candidate_cancelled");
});
void test("minimum pour is evaluated after canonical tenth-ounce rounding", () => {
  const c = { ...config, minimumPourMl: 29.5735295625 };
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 5000,
  };
  const history = [sample(970.5, 0), sample(970.5, 50), sample(970.5, 100)];
  const result = advanceDetector(s, history, c, 1000);
  assert.equal(result.effects[0]?.type, "pour_completed");
  assert.equal(
    result.effects[0]?.type === "pour_completed" ? result.effects[0].volumeMl : null,
    29.5735295625,
  );
});
void test("a pour past the time limit keeps going until its level settles, then is recorded", () => {
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 9000,
    timeoutAtMs: 3000,
  };
  const flowing = [sample(600, 8000), sample(550, 9000)];
  assert.equal(advanceDetector(s, flowing, config, 9500).state.phase, "pouring");
  const settled = [...flowing, sample(500, 9900), sample(500, 9950), sample(500, 10_000)];
  const r = advanceDetector(s, settled, config, 10_000);
  assert.equal(r.state.phase, "cooldown");
  assert.equal(r.effects[0]?.type, "pour_completed");
});
void test("a level too noisy for a typed band still ends the pour, three minutes after the flow", () => {
  const c = { ...config, settledBandMl: 1 };
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 3000,
  };
  const noisy = (until: number) =>
    Array.from({ length: 20 }, (_, index) =>
      sample(700 + (index % 2 ? 5 : -5), until - (19 - index) * 1000),
    );
  assert.equal(advanceDetector(s, noisy(179_000), c, 179_000).state.phase, "pouring");
  const ended = advanceDetector(s, noisy(180_000), c, 180_000);
  assert.equal(ended.effects[0]?.type, "pour_completed");
  assert.equal(ended.state.baselineVolumeMl, 700);
  // Readings from before the silence say nothing about where the level ended.
  assert.equal(advanceDetector(s, [sample(800, 0)], c, 400_000).state.phase, "pouring");
});
void test("logical due time reflects settled completion rather than maintenance wake time", () => {
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 5000,
  };
  assert.equal(
    nextDetectorDueAt(s, [sample(950, 900), sample(950, 950), sample(950, 1000)], config, 2000),
    1000,
  );
});
void test("quiet completion is unaffected by a time limit at the same moment", () => {
  const s = {
    ...waitingDetectorState(),
    phase: "pouring" as const,
    candidateSessionId: "s",
    candidateBaselineVolumeMl: 1000,
    lastMeaningfulFlowAtMs: 0,
    timeoutAtMs: 1000,
  };
  assert.equal(
    advanceDetector(s, [sample(950, 0), sample(950, 50), sample(950, 100)], config, 1000).effects[0]
      ?.type,
    "pour_completed",
  );
});
void test("implausible jump return clears warning without changing baseline", () => {
  const c = { ...config, implausibleJumpMl: 100 };
  let s: DetectorRuntimeState = {
    ...waitingDetectorState(),
    phase: "ready",
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
    lastInterpretedVolumeMl: 1000,
  };
  ({ state: s } = reduceDetector(s, sample(1200, 10), [sample(1000, 0), sample(1200, 10)], c, "s"));
  const r = reduceDetector(
    s,
    sample(1000, 20),
    [sample(1000, 0), sample(1200, 10), sample(1000, 20)],
    c,
    "s",
  );
  assert.equal(r.state.phase, "ready");
  assert.equal(r.state.baselineVolumeMl, 1000);
});
void test("stable implausible plateau rebaselines without a pour", () => {
  const c = { ...config, implausibleJumpMl: 100, jumpStableSamples: 3, jumpStableSpanMs: 100 };
  let s: DetectorRuntimeState = {
    ...waitingDetectorState(),
    phase: "ready",
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
    lastInterpretedVolumeMl: 1000,
  };
  ({ state: s } = reduceDetector(s, sample(1200, 0), [sample(1000, -1), sample(1200, 0)], c, "s"));
  ({ state: s } = reduceDetector(s, sample(1200, 50), [sample(1200, 0), sample(1200, 50)], c, "s"));
  const r = reduceDetector(
    s,
    sample(1200, 100),
    [sample(1200, 0), sample(1200, 50), sample(1200, 100)],
    c,
    "s",
  );
  assert.equal(r.state.baselineVolumeMl, 1200);
  assert.equal(
    r.effects.some((x) => x.type === "pour_completed"),
    false,
  );
});
void test("cooldown requires settled rebaseline", () => {
  const s = { ...waitingDetectorState(), phase: "cooldown" as const, cooldownUntilMs: 0 };
  assert.equal(
    advanceDetector(s, [sample(1, 0), sample(50, 50), sample(1, 100)], config, 100).state.phase,
    "cooldown",
  );
});
void test("two ungrouped detector states activate and complete independently", () => {
  const a = {
    ...waitingDetectorState(),
    phase: "candidate" as const,
    candidateSessionId: "a",
    candidateBaselineVolumeMl: 1000,
    arbitrationDeadlineMs: 0,
  };
  const b = { ...a, candidateSessionId: "b" };
  assert.equal(advanceDetector(a, [], config, 0).effects[0]?.type, "candidate_activated");
  assert.equal(advanceDetector(b, [], config, 0).effects[0]?.type, "candidate_activated");
});
void test("timestamp replay yields identical state/effects", () => {
  const p = {
    ...waitingDetectorState(),
    phase: "ready" as const,
    baselineVolumeMl: 1000,
    baselineAtMs: 0,
  };
  const h = [sample(970, 0), sample(960, 50), sample(950, 100)];
  assert.deepEqual(
    reduceDetector(p, h[2]!, h, config, "s"),
    reduceDetector(p, h[2]!, h, config, "s"),
  );
});
void test("explicit-group recorder-style 20:35/20:46 dominance selects the materially larger loss", () => {
  const a = {
    ...waitingDetectorState(),
    phase: "candidate" as const,
    tapId: "20:35",
    candidateLossMl: 90,
    candidateStartedAtMs: 0,
  };
  const b = { ...a, tapId: "20:46", candidateLossMl: 40 };
  assert.equal(arbitrateCandidates([a, b], config).winnerTapId, "20:35");
});
