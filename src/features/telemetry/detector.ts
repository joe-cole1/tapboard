import type { DetectorConfig } from "./detector-config.ts";
export type DetectorPhase =
  "waiting_for_measurement" | "ready" | "candidate" | "pouring" | "cooldown" | "warning" | "closed";
export interface DetectorSample {
  readonly volumeMl: number;
  readonly atMs: number;
}
export interface DetectorRuntimeState {
  readonly phase: DetectorPhase;
  readonly tapId?: string;
  readonly baselineVolumeMl: number | null;
  readonly baselineAtMs: number | null;
  readonly lastMeasuredAtMs: number | null;
  readonly lastInterpretedVolumeMl: number | null;
  readonly lastStabilizedVolumeMl: number | null;
  readonly candidateSessionId: string | null;
  readonly candidateStartedAtMs: number | null;
  readonly candidateBaselineVolumeMl: number | null;
  readonly candidateLossMl: number | null;
  readonly arbitrationDeadlineMs: number | null;
  readonly lowestFlowVolumeMl: number | null;
  readonly lastMeaningfulFlowAtMs: number | null;
  readonly quietSinceMs: number | null;
  readonly timeoutAtMs: number | null;
  readonly cooldownUntilMs: number | null;
  readonly warningCode: "implausible_jump" | null;
  readonly warningActivityFlag: boolean;
  readonly warningStartedAtMs: number | null;
  readonly warningReferenceVolumeMl: number | null;
  readonly lastCancellationReason: "rebound" | "timeout" | "jump" | "arbitration" | null;
}
export type DetectorEffect =
  | { readonly type: "baseline_established"; readonly volumeMl: number }
  | { readonly type: "warning_opened"; readonly code: "implausible_jump" }
  | { readonly type: "warning_cleared"; readonly volumeMl: number }
  | { readonly type: "candidate_started"; readonly sessionId: string; readonly lossMl: number }
  | { readonly type: "candidate_updated"; readonly sessionId: string; readonly lossMl: number }
  | { readonly type: "candidate_activated"; readonly sessionId: string }
  | {
      readonly type: "candidate_cancelled";
      readonly sessionId: string;
      readonly reason: "rebound" | "jump" | "arbitration";
    }
  | {
      readonly type: "pour_completed";
      readonly sessionId: string;
      readonly volumeMl: number;
      readonly startedAtMs: number;
      readonly completedAtMs: number;
    };
export interface DetectorTransition {
  readonly state: DetectorRuntimeState;
  readonly effects: readonly DetectorEffect[];
}
export const waitingDetectorState = (): DetectorRuntimeState => ({
  phase: "waiting_for_measurement",
  baselineVolumeMl: null,
  baselineAtMs: null,
  lastMeasuredAtMs: null,
  lastInterpretedVolumeMl: null,
  lastStabilizedVolumeMl: null,
  candidateSessionId: null,
  candidateStartedAtMs: null,
  candidateBaselineVolumeMl: null,
  candidateLossMl: null,
  arbitrationDeadlineMs: null,
  lowestFlowVolumeMl: null,
  lastMeaningfulFlowAtMs: null,
  quietSinceMs: null,
  timeoutAtMs: null,
  cooldownUntilMs: null,
  warningCode: null,
  warningActivityFlag: false,
  warningStartedAtMs: null,
  warningReferenceVolumeMl: null,
  lastCancellationReason: null,
});
function med(v: readonly number[]) {
  const x = [...v].sort((a, b) => a - b),
    m = Math.floor(x.length / 2);
  return x.length % 2 ? x[m]! : (x[m - 1]! + x[m]!) / 2;
}
function last(h: readonly DetectorSample[], n: number) {
  return [...h].sort((a, b) => a.atMs - b.atMs).slice(-n);
}
/** The median of the shortest run of latest samples with at least n of them over at least span. */
function flat(h: readonly DetectorSample[], n: number, span: number, band: number) {
  const x = last(h, h.length),
    end = x.at(-1)?.atMs ?? 0;
  let from = x.length - n;
  while (from > 0 && end - x[from]!.atMs < span) from -= 1;
  if (from < 0 || end - x[from]!.atMs < span) return null;
  const v = x.slice(from).map((s) => s.volumeMl);
  return Math.max(...v) - Math.min(...v) <= band ? med(v) : null;
}
/** How long a level must hold to count as higher than before, at most. */
const RISE_SPAN_MS = 5_000;
/** Beer only leaves a keg, so a rise may be a hand on it: it must hold for longer than a fall. */
function baselineLevel(h: readonly DetectorSample[], c: DetectorConfig, previous: number | null) {
  const level = flat(h, c.baselineSamples, c.baselineSpanMs, c.baselineBandMl);
  return level === null || previous === null || level <= previous + c.baselineBandMl
    ? level
    : flat(
        h,
        c.baselineSamples,
        Math.max(c.baselineSpanMs, Math.min(RISE_SPAN_MS, 0.8 * c.historyMs)),
        c.baselineBandMl,
      );
}
function cooldown(
  s: DetectorRuntimeState,
  c: DetectorConfig,
  at: number,
  r: DetectorRuntimeState["lastCancellationReason"],
): DetectorRuntimeState {
  return {
    ...s,
    phase: "cooldown",
    candidateSessionId: null,
    candidateStartedAtMs: null,
    candidateBaselineVolumeMl: null,
    candidateLossMl: null,
    arbitrationDeadlineMs: null,
    lowestFlowVolumeMl: null,
    lastMeaningfulFlowAtMs: null,
    quietSinceMs: null,
    timeoutAtMs: null,
    cooldownUntilMs: at + c.cooldownMs,
    lastCancellationReason: r,
  };
}
export function suppressCandidate(
  s: DetectorRuntimeState,
  c: DetectorConfig,
  at: number,
  reason: "rebound" | "arbitration",
): DetectorTransition {
  const id = s.candidateSessionId;
  return {
    // A Tap that lost arbitration was moved by its neighbour's pour, so its level is unknown
    // until it settles again.
    state: cooldown(
      reason === "arbitration" ? { ...s, baselineVolumeMl: null, baselineAtMs: null } : s,
      c,
      at,
      reason,
    ),
    effects: id ? [{ type: "candidate_cancelled", sessionId: id, reason }] : [],
  };
}
export function reduceDetector(
  p: DetectorRuntimeState,
  cur: DetectorSample,
  history: readonly DetectorSample[],
  c: DetectorConfig,
  id: string,
): DetectorTransition {
  const h = history.filter((x) => x.atMs <= cur.atMs).sort((a, b) => a.atMs - b.atMs);
  let s: DetectorRuntimeState = {
    ...p,
    lastMeasuredAtMs: cur.atMs,
    lastInterpretedVolumeMl: cur.volumeMl,
  };
  const effects: DetectorEffect[] = [];
  if (s.phase === "closed") return { state: s, effects };
  if (s.phase === "waiting_for_measurement") {
    const v = flat(h, c.baselineSamples, c.baselineSpanMs, c.baselineBandMl);
    return v === null
      ? { state: s, effects }
      : {
          state: {
            ...s,
            phase: "ready",
            baselineVolumeMl: v,
            baselineAtMs: cur.atMs,
            lastStabilizedVolumeMl: v,
          },
          effects: [{ type: "baseline_established", volumeMl: v }],
        };
  }
  if (
    s.phase !== "warning" &&
    p.lastInterpretedVolumeMl !== null &&
    Math.abs(cur.volumeMl - p.lastInterpretedVolumeMl) > c.implausibleJumpMl
  ) {
    if (s.candidateSessionId)
      effects.push({
        type: "candidate_cancelled",
        sessionId: s.candidateSessionId,
        reason: "jump",
      });
    return {
      state: {
        ...cooldown(s, c, cur.atMs, "jump"),
        phase: "warning",
        cooldownUntilMs: null,
        warningCode: "implausible_jump",
        warningActivityFlag: true,
        warningStartedAtMs: cur.atMs,
        warningReferenceVolumeMl: p.lastInterpretedVolumeMl,
      },
      effects: [...effects, { type: "warning_opened", code: "implausible_jump" }],
    };
  }
  if (s.phase === "warning") {
    const reference = s.warningReferenceVolumeMl ?? s.baselineVolumeMl;
    if (reference !== null && Math.abs(cur.volumeMl - reference) <= c.jumpBandMl)
      return {
        state: {
          ...s,
          phase: "ready",
          cooldownUntilMs: null,
          lastCancellationReason: null,
          warningCode: null,
          warningActivityFlag: false,
          warningStartedAtMs: null,
          warningReferenceVolumeMl: null,
        },
        effects: [{ type: "warning_cleared", volumeMl: s.baselineVolumeMl ?? reference }],
      };
    const v = flat(
      h.filter((x) => x.atMs >= (s.warningStartedAtMs ?? cur.atMs)),
      c.jumpStableSamples,
      c.jumpStableSpanMs,
      c.jumpBandMl,
    );
    return v === null
      ? { state: s, effects }
      : {
          state: {
            ...s,
            phase: "ready",
            baselineVolumeMl: v,
            baselineAtMs: cur.atMs,
            lastStabilizedVolumeMl: v,
            cooldownUntilMs: null,
            lastCancellationReason: null,
            warningCode: null,
            warningActivityFlag: false,
            warningStartedAtMs: null,
            warningReferenceVolumeMl: null,
          },
          effects: [
            { type: "baseline_established", volumeMl: v },
            { type: "warning_cleared", volumeMl: v },
          ],
        };
  }
  if (s.phase === "cooldown") {
    const cooldownUntilMs = s.cooldownUntilMs;
    if (cooldownUntilMs === null || cur.atMs < cooldownUntilMs) return { state: s, effects };
    if (s.baselineVolumeMl === null) {
      const fresh = h.filter((x) => x.atMs >= cooldownUntilMs),
        v = flat(fresh, c.baselineSamples, c.baselineSpanMs, c.baselineBandMl);
      return v === null
        ? { state: s, effects }
        : {
            state: {
              ...s,
              phase: "ready",
              cooldownUntilMs: null,
              baselineVolumeMl: v,
              baselineAtMs: cur.atMs,
              lastStabilizedVolumeMl: v,
              lastCancellationReason: null,
            },
            effects: [{ type: "baseline_established", volumeMl: v }],
          };
    }
    // The level that ended the last pour is the baseline, so a pour that began during the
    // cooldown is measured from it.
    s = { ...s, phase: "ready", cooldownUntilMs: null, lastCancellationReason: null };
  }
  if (s.phase === "ready") {
    const base = baselineLevel(h, c, s.baselineVolumeMl);
    if (base !== null)
      s = { ...s, baselineVolumeMl: base, baselineAtMs: cur.atMs, lastStabilizedVolumeMl: base };
    const samples = h.filter((x) => x.atMs >= cur.atMs - c.candidateSampleWindowMs),
      v = samples.length >= c.candidateSamples ? med(samples.map((x) => x.volumeMl)) : null,
      loss =
        v === null ||
        s.baselineVolumeMl === null ||
        s.baselineAtMs === null ||
        cur.atMs - s.baselineAtMs > c.candidateLookbackMs
          ? 0
          : s.baselineVolumeMl - v;
    if (loss < c.candidateLossMl) return { state: s, effects };
    return {
      state: {
        ...s,
        phase: "candidate",
        candidateSessionId: id,
        candidateStartedAtMs: cur.atMs,
        candidateBaselineVolumeMl: s.baselineVolumeMl,
        candidateLossMl: loss,
        arbitrationDeadlineMs: cur.atMs + c.arbitrationMs,
        lowestFlowVolumeMl: cur.volumeMl,
        lastMeaningfulFlowAtMs: null,
        timeoutAtMs: null,
      },
      effects: [{ type: "candidate_started", sessionId: id, lossMl: loss }],
    };
  }
  // Smooth over three readings, unless one is enough to open a pour: on a slow scale the other two
  // would still be from before it.
  const robust = med(last(h, c.candidateSamples === 1 ? 1 : 3).map((x) => x.volumeMl)),
    loss = s.candidateBaselineVolumeMl! - robust;
  const flow = (s.lowestFlowVolumeMl ?? robust) - robust;
  s = {
    ...s,
    candidateLossMl: loss,
    lastStabilizedVolumeMl: robust,
    // The reference moves only with meaningful flow, so a slow pour adds up until it counts.
    ...(flow >= c.meaningfulFlowMl
      ? { lowestFlowVolumeMl: robust, lastMeaningfulFlowAtMs: cur.atMs }
      : {}),
  };
  if (s.phase === "candidate")
    effects.push({ type: "candidate_updated", sessionId: s.candidateSessionId!, lossMl: loss });
  return { state: s, effects };
}
export function activateCandidate(
  s: DetectorRuntimeState,
  at = s.arbitrationDeadlineMs ?? s.candidateStartedAtMs ?? 0,
  c?: DetectorConfig,
): DetectorTransition {
  return s.phase !== "candidate" || !s.candidateSessionId
    ? { state: s, effects: [] }
    : {
        state: {
          ...s,
          phase: "pouring",
          lastMeaningfulFlowAtMs: at,
          // The schema requires a time limit on an open pour, but only flow meters have one: a
          // scale pour ends when its level settles, however long that takes.
          timeoutAtMs: at + (c?.hardTimeoutMs ?? 0),
        },
        effects: [{ type: "candidate_activated", sessionId: s.candidateSessionId }],
      };
}
/**
 * How long after its last flow a pour may wait for a level that never looks settled, because a
 * typed band is narrower than the scale's noise.
 */
const UNSETTLED_LIMIT_MS = 180_000;

type DetectorDueDecision =
  | { readonly type: "activate"; readonly atMs: number }
  | { readonly type: "complete"; readonly atMs: number; readonly endVolumeMl: number };

function detectorDueDecision(
  s: DetectorRuntimeState,
  h: readonly DetectorSample[],
  c: DetectorConfig,
  now: number,
): DetectorDueDecision | null {
  if (s.phase === "candidate") {
    return s.arbitrationDeadlineMs !== null && s.arbitrationDeadlineMs <= now
      ? { type: "activate", atMs: s.arbitrationDeadlineMs }
      : null;
  }
  if (s.phase !== "pouring" || s.lastMeaningfulFlowAtMs === null) return null;
  const flowEndedAt = s.lastMeaningfulFlowAtMs;
  const quietDeadline = flowEndedAt + c.quietPeriodMs;
  if (quietDeadline > now) return null;
  const checkpoints = [
    quietDeadline,
    ...h
      .filter((sample) => sample.atMs > quietDeadline && sample.atMs <= now)
      .map((sample) => sample.atMs),
  ]
    .filter((atMs, index, values) => values.indexOf(atMs) === index)
    .sort((a, b) => a - b);
  for (const checkpoint of checkpoints) {
    const eligible = h.filter((sample) => sample.atMs <= checkpoint),
      quiet = eligible.filter((sample) => sample.atMs > flowEndedAt),
      endVolumeMl =
        flat(eligible, c.settledSamples, c.settledSpanMs, c.settledBandMl) ??
        (checkpoint - flowEndedAt >= UNSETTLED_LIMIT_MS && quiet.length >= c.settledSamples
          ? med(quiet.map((sample) => sample.volumeMl))
          : null);
    if (endVolumeMl !== null)
      return {
        type: "complete",
        atMs: Math.max(quietDeadline, last(eligible, 1)[0]!.atMs),
        endVolumeMl,
      };
  }
  return null;
}

function completePour(
  s: DetectorRuntimeState,
  c: DetectorConfig,
  atMs: number,
  endVolumeMl: number,
): DetectorTransition {
  const raw = Math.max(0, s.candidateBaselineVolumeMl! - endVolumeMl),
    volumeMl = (Math.round((raw / 29.5735295625) * 10) / 10) * 29.5735295625,
    settled = {
      ...s,
      baselineVolumeMl: endVolumeMl,
      baselineAtMs: atMs,
      lastStabilizedVolumeMl: endVolumeMl,
    };
  if (volumeMl < c.minimumPourMl) return suppressCandidate(settled, c, atMs, "rebound");
  return {
    state: cooldown(settled, c, atMs, null),
    effects: [
      {
        type: "pour_completed",
        sessionId: s.candidateSessionId!,
        volumeMl,
        startedAtMs: s.candidateStartedAtMs ?? atMs,
        completedAtMs: atMs,
      },
    ],
  };
}

/** Ends a pour at the last level its scale measured, because the scale went silent. */
export function endSilentPour(s: DetectorRuntimeState, c: DetectorConfig): DetectorTransition {
  return s.phase !== "pouring" || s.lastMeasuredAtMs === null || s.lastStabilizedVolumeMl === null
    ? { state: s, effects: [] }
    : completePour(s, c, s.lastMeasuredAtMs, s.lastStabilizedVolumeMl);
}

export function advanceDetector(
  s: DetectorRuntimeState,
  h: readonly DetectorSample[],
  c: DetectorConfig,
  now: number,
): DetectorTransition {
  const decision = detectorDueDecision(s, h, c, now);
  if (decision?.type === "activate") return activateCandidate(s, decision.atMs, c);
  if (decision?.type === "complete") return completePour(s, c, decision.atMs, decision.endVolumeMl);
  return { state: s, effects: [] };
}

/** Returns the logical timestamp of the transition that advanceDetector would perform by now. */
export function nextDetectorDueAt(
  s: DetectorRuntimeState,
  h: readonly DetectorSample[],
  c: DetectorConfig,
  now: number,
): number | null {
  return detectorDueDecision(s, h, c, now)?.atMs ?? null;
}
export interface ArbitrationDecision {
  readonly winnerTapId: string | null;
  readonly suppressedTapIds: readonly string[];
}
export function arbitrateCandidates(
  candidates: readonly DetectorRuntimeState[],
  c: DetectorConfig,
): ArbitrationDecision {
  const x = candidates
      .filter(
        (s) =>
          s.phase === "candidate" &&
          s.candidateLossMl !== null &&
          s.candidateStartedAtMs !== null &&
          s.tapId !== undefined,
      )
      .sort(
        (a, b) =>
          b.candidateLossMl! - a.candidateLossMl! ||
          a.candidateStartedAtMs! - b.candidateStartedAtMs! ||
          (a.tapId! < b.tapId! ? -1 : a.tapId! > b.tapId! ? 1 : 0),
      ),
    w = x[0];
  if (!w) return { winnerTapId: null, suppressedTapIds: [] };
  const r = x[1],
    ok =
      w.candidateLossMl! >= c.arbitrationMinimumMl &&
      (!r ||
        (w.candidateLossMl! - r.candidateLossMl! >= c.arbitrationMinimumMl &&
          w.candidateLossMl! / r.candidateLossMl! >= c.arbitrationDominanceRatio));
  return ok
    ? { winnerTapId: w.tapId!, suppressedTapIds: x.slice(1).map((s) => s.tapId!) }
    : { winnerTapId: null, suppressedTapIds: x.map((s) => s.tapId!) };
}
