/** Turns a flow rate into the rising count a flow meter would send. */
export interface FlowRateCounter {
  readonly atMs: number;
  readonly mlPerMinute: number;
  readonly totalMl: number;
  readonly intervalsMs: readonly number[];
}

const REMEMBERED_INTERVALS = 5;
/** Until three intervals are known, a longer silence than this counts as a gap. */
const DEFAULT_GAP_MS = 60_000;

/**
 * The previous rate counts until this reading. After a gap of more than three usual intervals
 * nobody knows what flowed, so nothing is added.
 */
export function addFlowRate(
  previous: FlowRateCounter | undefined,
  mlPerMinute: number,
  atMs: number,
): FlowRateCounter {
  if (previous === undefined) return { atMs, mlPerMinute, totalMl: 0, intervalsMs: [] };
  const elapsedMs = atMs - previous.atMs;
  if (elapsedMs <= 0) return previous;
  const known = [...previous.intervalsMs].sort((left, right) => left - right);
  const gapMs = known.length < 3 ? DEFAULT_GAP_MS : known[Math.floor(known.length / 2)]! * 3;
  return {
    atMs,
    mlPerMinute,
    totalMl:
      previous.totalMl + (elapsedMs <= gapMs ? (previous.mlPerMinute * elapsedMs) / 60_000 : 0),
    intervalsMs: [...previous.intervalsMs, elapsedMs].slice(-REMEMBERED_INTERVALS),
  };
}
