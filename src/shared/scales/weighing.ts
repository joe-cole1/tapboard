/** Pure rules for weighing an empty keg and for checking a scale. Weights are in grams. */

export interface WeightReading {
  readonly atMs: number;
  readonly value: number;
}

export type ScaleReading =
  /** Nothing arrived, or nothing for so long that it says nothing about now. */
  | { readonly state: "silent"; readonly ageMs: number | null }
  /** `moving`: the newest readings differ, or there are too few of them to tell. */
  | { readonly state: "moving" | "steady"; readonly value: number; readonly ageMs: number };

const G_PER_LB = 453.59237;
/** Scales waver by about this much even when nothing touches them. */
const STEADY_G = 50;
const STEADY_PART = 0.005;
const STEADY_READINGS = 3;
const SHORTEST_SILENCE_MS = 15_000;

/** How far a value may be off and still count as the same. */
export const steadyWithin = (value: number, gramsPerUnit = 1): number =>
  Math.max(STEADY_G / Math.abs(gramsPerUnit), Math.abs(value) * STEADY_PART);

/** A device's own numbers can sit far from zero, so once something moved, that says how much matters. */
const SETTLED_PART = 0.02;

const range = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);

const median = (values: readonly number[]): number =>
  [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)]!;

/**
 * What a scale shows now. `readings` are oldest first. `gramsPerUnit` turns a device's own number
 * into grams, for a scale that is read before its correction.
 */
export function readScale(
  readings: readonly WeightReading[],
  nowMs: number,
  oldAfterMs: number,
  gramsPerUnit = 1,
): ScaleReading {
  const newest = readings.at(-1);
  if (newest === undefined) return { state: "silent", ageMs: null };
  const ageMs = Math.max(0, nowMs - newest.atMs);
  if (ageMs >= oldAfterMs) return { state: "silent", ageMs };
  const latest = readings.slice(-STEADY_READINGS);
  const values = latest.map(({ value }) => value);
  const gapMs = Math.max(
    ...latest.slice(1).map(({ atMs }, index) => atMs - latest[index]!.atMs),
    0,
  );
  const within = steadyWithin(newest.value, gramsPerUnit);
  const moved = range(readings.map(({ value }) => value));
  const isSteady =
    latest.length === STEADY_READINGS &&
    range(values) <=
      (moved <= within
        ? within
        : Math.max(STEADY_G / Math.abs(gramsPerUnit), Math.min(within, SETTLED_PART * moved))) &&
    ageMs <= Math.max(SHORTEST_SILENCE_MS, 3 * gapMs);
  return isSteady
    ? { state: "steady", value: median(values), ageMs }
    : { state: "moving", value: newest.value, ageMs };
}

/** A new empty weight this far from the saved one is asked about. */
export const ASK_ABOVE_G = G_PER_LB;
/** No empty keg weighs less or more for each liter it holds, from thin plastic to thick steel. */
const LIGHTEST_G_PER_ML = 0.03;
const HEAVIEST_G_PER_ML = 0.5;

export type EmptyWeightAnswer = "ok" | "ask" | "too_light" | "too_heavy";

export function checkEmptyWeight(keg: {
  readonly capacityMl: number;
  readonly savedG: number;
  readonly weightG: number;
}): EmptyWeightAnswer {
  if (keg.weightG < keg.capacityMl * LIGHTEST_G_PER_ML) return "too_light";
  if (keg.weightG > keg.capacityMl * HEAVIEST_G_PER_ML) return "too_heavy";
  return Math.abs(keg.weightG - keg.savedG) > ASK_ABOVE_G ? "ask" : "ok";
}

/** Even a small keg weighs more than this empty, so a scale showing it may not be empty. */
const LIGHTEST_KEG_G = 2_500;

export const couldBeKeg = (weightG: number): boolean => weightG >= LIGHTEST_KEG_G;

/** A lighter known weight says little about a scale that carries a full keg. */
export const LIGHT_KNOWN_WEIGHT_G = 10 * G_PER_LB;

const NOTICED_PART = 0.1;

export interface ScaleCheck {
  /** What the scale reads now with nothing on it, and how far it is off with the known weight. */
  readonly emptyG: number;
  readonly errorG: number;
  readonly isRight: boolean;
  /** weight = input × scale + offset, in the mapping's own unit. */
  readonly scale: number;
  readonly offset: number;
}

/** Leaves out the digits that are only how computers write a fraction. */
const tidy = (value: number): number => Number(value.toPrecision(10)) + 0;

/**
 * Two readings of a scale, empty and with a known weight, give its zero and its factor. Undefined
 * when the known weight made no difference, so nothing can be said.
 */
export function checkScale(input: {
  readonly empty: number;
  readonly loaded: number;
  readonly knownG: number;
  readonly gramsPerUnit: number;
  /** The factor and offset in use now. */
  readonly scale: number;
  readonly offset: number;
}): ScaleCheck | undefined {
  const { empty, loaded, knownG, gramsPerUnit } = input;
  const scale = tidy(knownG / gramsPerUnit / (loaded - empty));
  if (!Number.isFinite(scale) || scale === 0 || Math.abs(scale) > 1e9) return undefined;
  const offset = tidy(-scale * empty);
  if (!Number.isFinite(offset) || Math.abs(offset) > 1e9) return undefined;
  const grams = (value: number): number => (value * input.scale + input.offset) * gramsPerUnit;
  // A known weight the scale hardly notices, or that was never put on it, would turn its noise
  // into a huge factor.
  if (
    Math.abs(loaded - empty) <= Math.abs(empty) * STEADY_PART ||
    Math.abs(grams(loaded) - grams(empty)) < knownG * NOTICED_PART
  )
    return undefined;
  const emptyG = grams(empty);
  const errorG = grams(loaded) - knownG;
  return {
    emptyG,
    errorG,
    isRight: Math.abs(emptyG) <= STEADY_G && Math.abs(errorG) <= steadyWithin(knownG),
    scale,
    offset,
  };
}

/** Typical kegs. Real ones differ by a pound or two, so the weight is a start, not a fact. */
export const KEG_PRESETS = [
  { id: "ball-lock", label: "5 gal ball lock", capacityMl: 18_927, tareG: 4_309 },
  { id: "pin-lock", label: "5 gal pin lock", capacityMl: 18_927, tareG: 4_536 },
] as const;
