import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_DETECTOR_CONFIG } from "../src/features/telemetry/detector-config.ts";
import {
  advanceFlow,
  reduceFlow,
  waitingFlowState,
} from "../src/features/telemetry/flow-detector.ts";

const SECOND = 1_000;
const ML_PER_SECOND = 40;
const START_MS = 121_500;

interface Pour {
  readonly atMs: number;
  readonly seconds: number;
}

/** The recorded pours of a meter that is read every `everyMs`, with maintenance in between. */
function record(poured: readonly Pour[], everyMs: number, untilMs = 600_000): readonly number[] {
  const counter = (atMs: number) =>
    poured.reduce(
      (total, pour) =>
        total + ML_PER_SECOND * Math.max(0, Math.min(pour.seconds, (atMs - pour.atMs) / SECOND)),
      1_000,
    );
  const volumes: number[] = [];
  let state = waitingFlowState();
  for (let atMs = 0; atMs <= untilMs; atMs += 200) {
    const due = advanceFlow(state, DEFAULT_DETECTOR_CONFIG, atMs);
    const read =
      atMs % everyMs === 0
        ? reduceFlow(
            due.state,
            { atMs, counterMl: counter(atMs) },
            DEFAULT_DETECTOR_CONFIG,
            `pour-${atMs}`,
            19_000,
          )
        : { state: due.state, effects: [] };
    state = read.state;
    for (const effect of [...due.effects, ...read.effects])
      if (effect.type === "flow_pour_completed") volumes.push(Math.round(effect.volumeMl));
  }
  return volumes;
}

for (const seconds of [8, 12, 40])
  for (const every of [1, 2, 5, 10])
    void test(`a ${seconds}-second pour read every ${every} s is one pour`, () => {
      assert.deepEqual(record([{ atMs: START_MS, seconds }], every * SECOND), [
        seconds * ML_PER_SECOND,
      ]);
    });

void test("pours a minute apart stay apart, however slow the meter", () => {
  for (const every of [1, 2, 5, 10])
    assert.deepEqual(
      record(
        [
          { atMs: START_MS, seconds: 8 },
          { atMs: START_MS + 60 * SECOND, seconds: 12 },
        ],
        every * SECOND,
      ),
      [320, 480],
      `every ${every} s`,
    );
});

void test("a meter that reports every 2 seconds or faster closes a pour after the quiet period", () => {
  for (const every of [1, 2])
    assert.deepEqual(
      record(
        [
          { atMs: START_MS, seconds: 8 },
          { atMs: START_MS + 16 * SECOND, seconds: 8 },
        ],
        every * SECOND,
      ),
      [320, 320],
    );
});

/** Feeds `[atMs, counterMl]` readings and says when the open pour closes on its own. */
function closesAt(readings: readonly (readonly [number, number])[]): number {
  let state = waitingFlowState();
  for (const [atMs, counterMl] of readings)
    state = reduceFlow(state, { atMs, counterMl }, DEFAULT_DETECTOR_CONFIG, "p", 19_000).state;
  assert.notEqual(state.pour, null);
  for (let atMs = readings.at(-1)![0]; ; atMs += 100)
    if (advanceFlow(state, DEFAULT_DETECTOR_CONFIG, atMs).effects.length > 0) return atMs;
}

void test("one long silence doesn't make a fast meter look slow", () => {
  // Every second while beer flows, then nothing for an hour, then the next pour.
  const flowing: [number, number][] = [1, 2, 3, 4].map((at) => [at * SECOND, at * 100]);
  assert.equal(closesAt([...flowing, [3_600_000, 500]]), 3_605_000);
});

void test("an open pour never waits more than a minute for the next reading", () => {
  assert.equal(
    closesAt([
      [0, 0],
      [300_000, 0],
      [600_000, 500],
    ]),
    660_000,
  );
});

void test("flow that never stops is recorded in pieces of ten minutes", () => {
  const volumes = record([{ atMs: START_MS, seconds: 400 }], SECOND, 900_000);
  assert.deepEqual(volumes, [16_000]);
  // A slow leak of 10 ml a second, for 25 minutes.
  let state = waitingFlowState();
  const pieces: number[] = [];
  for (let at = 0; at <= 1_500; at += 1) {
    const next = reduceFlow(
      state,
      { atMs: at * SECOND, counterMl: at * 10 },
      DEFAULT_DETECTOR_CONFIG,
      `p${at}`,
      19_000,
    );
    state = next.state;
    for (const effect of next.effects)
      if (effect.type === "flow_pour_completed") pieces.push(effect.volumeMl);
  }
  assert.deepEqual(pieces, [6_000, 6_000]);
});
