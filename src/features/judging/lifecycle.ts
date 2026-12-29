import type { Party } from "../tasting-parties/repository.ts";
import type { JudgingSession } from "../../shared/judging/types.ts";

export function judgingGuard(session: JudgingSession, hostSubmitted: boolean) {
  return (
    session.scoring === "open" &&
    session.hostJudging === 1 &&
    !hostSubmitted &&
    !session.hostOverrideAt
  );
}

// Re-enable only after the discussion work in the release handoff is complete.
export const LIVE_JUDGING_DISCUSSION: boolean = false;

export function votingClosed(party: Party, session: JudgingSession) {
  return party.endedAt !== null && session.scoring !== "open";
}

export function revealEligible(party: Party, session: JudgingSession, judgingPublished: boolean) {
  return votingClosed(party, session) && (party.decision === "approved" || judgingPublished);
}

export const GUEST_GRACE_MS = 5 * 60 * 1000;
export const DAY_MS = 86_400_000;

export function accessExpiry(party: Party, session: JudgingSession): string | null {
  if (!party.endedAt || !votingClosed(party, session) || !session.retentionDays) return null;
  const closure = Math.max(
    Date.parse(party.endedAt),
    Date.parse(session.scoringClosedAt ?? party.endedAt),
  );
  return new Date(closure + session.retentionDays * DAY_MS).toISOString();
}
