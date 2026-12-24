const MINUTE_MS = 60_000;
/** How long an input is watched before how often it reports is believed. */
const WATCH_MS = 10 * MINUTE_MS;
const MISSED_READINGS = 3;
/** How long a higher choice must report without a break before it is used again. */
export const STEADY_MS = 5 * MINUTE_MS;

interface Heard {
  watchedSince: number;
  steadySince: number;
  lastAt: number;
  /** The longest gap between two readings, per minute; ordinary gaps only. */
  gaps: { readonly minute: number; longestMs: number }[];
}

/**
 * When each input was last heard and how often it usually reports, in memory only: after a restart
 * nobody is blamed for the time Tapboard itself was off. The longest usual gap counts, because a
 * meter reports every second during a pour and every minute without one.
 */
export class InputFreshness {
  readonly #startedAt: number;
  readonly #heard = new Map<string, Heard>();

  constructor(startedAt: number) {
    this.#startedAt = startedAt;
  }

  /** A reading arrived; `limitMs` is how old the Tap's readings may get. */
  note(key: string, at: number, limitMs: number): void {
    const heard = this.#heard.get(key);
    if (heard !== undefined && at === heard.lastAt) return;
    const gapMs = heard === undefined ? -1 : at - heard.lastAt;
    if (heard === undefined || gapMs < 0 || gapMs > this.#silentAfterMs(heard, limitMs)) {
      this.#heard.set(key, { watchedSince: at, steadySince: at, lastAt: at, gaps: [] });
      return;
    }
    heard.lastAt = at;
    const minute = Math.floor(at / MINUTE_MS);
    const latest = heard.gaps.at(-1);
    if (latest?.minute === minute) latest.longestMs = Math.max(latest.longestMs, gapMs);
    else
      heard.gaps = [
        ...heard.gaps.filter((gap) => gap.minute > minute - WATCH_MS / MINUTE_MS),
        { minute, longestMs: gapMs },
      ];
  }

  lastAt(key: string): number | null {
    return this.#heard.get(key)?.lastAt ?? null;
  }

  /** `since` is when the input got its job, for one that was never heard. */
  isSilent(key: string, now: number, limitMs: number, since = this.#startedAt): boolean {
    const heard = this.#heard.get(key);
    return heard === undefined
      ? now - Math.max(this.#startedAt, since) > limitMs
      : now - heard.lastAt > this.#silentAfterMs(heard, limitMs);
  }

  isSteady(key: string, now: number, limitMs: number): boolean {
    const heard = this.#heard.get(key);
    return (
      heard !== undefined &&
      !this.isSilent(key, now, limitMs) &&
      now - heard.steadySince >= STEADY_MS
    );
  }

  #silentAfterMs({ watchedSince, lastAt, gaps }: Heard, limitMs: number): number {
    if (lastAt - watchedSince < WATCH_MS) return limitMs;
    const usualMs = Math.max(...gaps.map((gap) => gap.longestMs));
    return Math.min(limitMs, Math.max(MINUTE_MS, MISSED_READINGS * usualMs));
  }
}
