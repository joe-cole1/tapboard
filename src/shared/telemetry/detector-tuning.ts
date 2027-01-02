import { type DetectorConfig, type DetectorConfigField } from "./detector-config.ts";
import type { DetectorSample } from "./detector.ts";

/**
 * Fits the scale detector to the scale. Real scales report anywhere from ten times a second to
 * once a minute, with very different noise, so every setting the operator has not typed follows
 * the interval and noise measured in the epoch's recent readings. Flow meters use none of this.
 */

/** How many recent readings the detector keeps and measures, whatever their interval. */
export const TUNING_SAMPLES = 30;
/** Fewer readings than this say too little about a scale to replace the shipped settings. */
const MINIMUM_SAMPLES = 5;
/**
 * From this interval a pour is a step between two settled levels rather than a visible flow: one
 * low reading opens it, and two readings that agree close it.
 */
const STEP_INTERVAL_MS = 5_000;
/** The slowest interval pours are promised at, with room for the jitter of a 60 s device. */
export const SLOWEST_SUITABLE_INTERVAL_MS = 75_000;
/** After a longer silence the keg may have been changed, so a lower level is not a pour. */
const LONGEST_SILENCE_MS = 180_000;
/** An ordinary faucet (2 US fl oz a second), and the fastest one worth believing. */
const FAUCET_ML_PER_MS = 0.059;
const FASTEST_FAUCET_ML_PER_MS = 0.075;

export interface ScaleMeasurement {
  readonly intervalMs: number;
  /** The standard deviation of one reading, in ml. */
  readonly noiseMl: number;
  /** False while there are few readings, when the noise is deliberately overestimated. */
  readonly settled: boolean;
}

/** Measures a scale from its recent readings, oldest first; null until there are enough. */
export function measureScale(history: readonly DetectorSample[]): ScaleMeasurement | null {
  const samples = history.slice(-TUNING_SAMPLES);
  if (samples.length < MINIMUM_SAMPLES) return null;
  const gaps: number[] = [];
  const rises: number[] = [];
  for (const [index, sample] of samples.slice(1).entries()) {
    gaps.push(sample.atMs - samples[index]!.atMs);
    rises.push(Math.max(0, sample.volumeMl - samples[index]!.volumeMl));
  }
  gaps.sort((a, b) => a - b);
  rises.sort((a, b) => b - a);
  // Beer only leaves a keg, so a rise is noise and a pour cannot inflate the estimate. One large
  // rise may be a bump, so once there are enough readings the second largest stands for the scale:
  // for normal noise it is about 2.2 standard deviations. Fewer readings can look quiet by chance,
  // so until there are enough of them the estimate stays high.
  const typicalRise = rises.length < 12 ? rises[0]! : rises[1]!;
  const settled = samples.length === TUNING_SAMPLES;
  return {
    intervalMs: gaps[Math.floor(gaps.length / 2)]!,
    noiseMl: settled ? typicalRise / 2.2 : 1.5 * typicalRise,
    settled,
  };
}

/** From this interval pours close together can merge, because two readings must agree between them. */
export const canMergePours = (intervalMs: number): boolean => intervalMs >= STEP_INTERVAL_MS;

/** The settings the detector uses: `typed` fields as configured, the rest fitted to the scale. */
export function tuneDetectorConfig(
  config: DetectorConfig,
  typed: ReadonlySet<DetectorConfigField>,
  history: readonly DetectorSample[],
): DetectorConfig {
  const scale = measureScale(history);
  if (scale === null) return config;
  const { intervalMs, noiseMl } = scale;
  const step = canMergePours(intervalMs);
  const bandMl = Math.max(config.baselineBandMl, 6 * noiseMl);
  // A stable window must be long enough that beer flowing through it would leave the band.
  const spanMs = step
    ? 0
    : Math.min(
        5_000,
        0.8 * config.historyMs,
        Math.max(config.baselineSpanMs, Math.round((2 * bandMl) / FAUCET_ML_PER_MS)),
      );
  const fitted: Partial<DetectorConfig> = {
    candidateLossMl: Math.max(config.candidateLossMl, 5 * noiseMl),
    candidateSamples: step ? 1 : config.candidateSamples,
    candidateSampleWindowMs: Math.max(config.candidateSampleWindowMs, 3 * intervalMs),
    candidateLookbackMs: Math.max(LONGEST_SILENCE_MS, 5 * intervalMs),
    arbitrationMs: Math.max(config.arbitrationMs, intervalMs),
    meaningfulFlowMl: Math.max(config.meaningfulFlowMl, 4 * noiseMl),
    minimumPourMl: Math.max(config.minimumPourMl, 6 * noiseMl),
    implausibleJumpMl: Math.max(
      config.implausibleJumpMl,
      FASTEST_FAUCET_ML_PER_MS * Math.min(intervalMs, 60_000),
    ),
    jumpStableSamples: step ? 2 : config.jumpStableSamples,
    jumpStableSpanMs: step ? 0 : config.jumpStableSpanMs,
    jumpBandMl: Math.max(config.jumpBandMl, 6 * noiseMl),
    baselineSamples: step ? 3 : config.baselineSamples,
    baselineSpanMs: spanMs,
    baselineBandMl: bandMl,
    settledSamples: step ? 2 : intervalMs > 1_500 ? 3 : config.settledSamples,
    settledSpanMs: spanMs,
    settledBandMl: bandMl,
  };
  const tuned = { ...config, ...fitted };
  for (const field of typed) tuned[field] = config[field];
  return tuned;
}
