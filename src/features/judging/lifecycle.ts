import type { Party } from "../tasting-parties/repository.ts";
import type { JudgingSession } from "./types.ts";

export function judgingGuard(session: JudgingSession, hostSubmitted: boolean) {
  return (
    session.scoring === "open" &&
    session.hostJudging === 1 &&
    !hostSubmitted &&
    !session.hostOverrideAt
  );
}

export function revealEligible(
  party: Party,
  session: JudgingSession,
  activeDiscussion: boolean,
  casualCount: number,
) {
  return (
    party.endedAt !== null &&
    session.scoring !== "open" &&
    !activeDiscussion &&
    (casualCount === 0 || party.decision !== null) &&
    session.decision !== "pending" &&
    (party.decision === "approved" || session.decision === "approved")
  );
}

export const GUEST_GRACE_MS = 5 * 60 * 1000;
export const DAY_MS = 86_400_000;

export function accessExpiry(party: Party, session: JudgingSession): string | null {
  return party.endedAt && session.retentionDays
    ? new Date(Date.parse(party.endedAt) + session.retentionDays * DAY_MS).toISOString()
    : null;
}
