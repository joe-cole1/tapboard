import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { randomPartyToken, validPartyToken } from "../tasting-parties/service.ts";
import type { Party } from "../tasting-parties/repository.ts";
import type { JudgingRepository } from "./repository.ts";
import { judgingConflict } from "./service.ts";
import { accessExpiry, GUEST_GRACE_MS } from "./lifecycle.ts";
import type { JudgingSession, Participant } from "../../shared/judging/types.ts";

export function tokenDigest(kind: string, token: string) {
  return createHash("sha256")
    .update(kind + "\0" + token)
    .digest("hex");
}

function sameDigest(left: string | null, right: string) {
  return left !== null && timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function initialCredential(
  kind: "session" | "replayed-recovery",
  browser: string,
  submission: string,
) {
  return createHash("sha256")
    .update("tapboard:first-" + kind + "\0" + browser + "\0" + submission)
    .digest("base64url");
}

export function participantAccess(
  p: Participant | undefined,
  session: JudgingSession,
  at: string,
  expiry?: string | null,
): p is Participant {
  return (
    !!p &&
    !p.revokedAt &&
    !session.revokedAt &&
    (!(p.expiresAt ?? expiry) || at < (p.expiresAt ?? expiry)!)
  );
}

export function findParticipant(
  repo: JudgingRepository,
  party: Party,
  session: JudgingSession,
  credential: string | undefined,
  at: string,
) {
  const p = validPartyToken(credential)
    ? repo.sessionParticipant(party.id, tokenDigest("session", credential))
    : undefined;
  return participantAccess(p, session, at, accessExpiry(party, session)) && !p.isHost
    ? p
    : undefined;
}

type Allocation = {
  participant: Participant;
  sessionToken?: string;
  recovery?: string;
  replayed: boolean;
};
export interface SubmitIdentity {
  browser?: string | undefined;
  credential?: string | undefined;
  host?: boolean;
  submissionId: string;
}

export function allocateParticipant(
  repo: JudgingRepository,
  party: Party,
  session: JudgingSession,
  input: SubmitIdentity,
  digest: string,
  at: string,
  verifyNew: () => void,
): Allocation {
  if (session.revokedAt && !input.host)
    judgingConflict("Guest access for this party has been revoked.");
  const existing = input.host
    ? repo.host(party.id)
    : findParticipant(repo, party, session, input.credential, at);
  const first = repo.firstSubmission(party.id, input.submissionId);
  if (first) {
    if (
      (!input.host && !participantAccess(first, session, at, accessExpiry(party, session))) ||
      first.firstSubmissionDigest !== digest
    )
      judgingConflict("This submission cannot be replayed.");
    if (existing?.id === first.id) return { participant: first, replayed: true };
    if (
      input.host ||
      existing ||
      first.isHost ||
      !validPartyToken(input.browser) ||
      !sameDigest(first.initialBrowserDigest, tokenDigest("browser", input.browser)) ||
      Date.parse(at) >= Date.parse(first.createdAt) + GUEST_GRACE_MS
    )
      judgingConflict("This submission cannot be replayed. Use your private recovery link.");
    const sessionToken = initialCredential("session", input.browser, input.submissionId);
    if (!sameDigest(first.sessionDigest, tokenDigest("session", sessionToken)))
      judgingConflict("This submission cannot be replayed. Use your private recovery link.");
    // All eligible retries return the same replacement. A slower HTTP response
    // cannot show a recovery link invalidated by another retry of the same save.
    const recovery = initialCredential("replayed-recovery", input.browser, input.submissionId);
    const recoveryDigest = tokenDigest("recovery", recovery);
    if (!sameDigest(first.recoveryDigest, recoveryDigest))
      repo.credentials({ ...first, recoveryDigest });
    return { participant: first, sessionToken, recovery, replayed: true };
  }
  if (existing) return { participant: existing, replayed: false };
  if (input.credential)
    judgingConflict(
      "This participant session has ended. Switch participants or use your recovery link.",
    );
  if (!input.host && !validPartyToken(input.browser))
    judgingConflict("Allow cookies for this party and reload before submitting.");
  if (accessExpiry(party, session) && at >= accessExpiry(party, session)!)
    judgingConflict("Guest access for this party has expired.");
  if (!input.host && repo.browserParticipant(party.id, tokenDigest("browser", input.browser!)))
    judgingConflict(
      "This browser already submitted. Retry that submission or open your recovery link.",
    );
  verifyNew();
  const receipt = repo.nextReceipt(party.id);
  if (receipt > 100) judgingConflict("This party has reached its 100-participant limit.");
  const sessionToken = input.host
    ? undefined
    : initialCredential("session", input.browser!, input.submissionId);
  const recovery = input.host ? undefined : randomPartyToken();
  const participant: Participant = {
    id: randomUUID(),
    partyId: party.id,
    receipt,
    isHost: Number(input.host === true),
    firstSubmissionId: input.submissionId,
    firstSubmissionDigest: digest,
    createdAt: at,
    sessionDigest: sessionToken ? tokenDigest("session", sessionToken) : null,
    recoveryDigest: recovery ? tokenDigest("recovery", recovery) : null,
    initialBrowserDigest: input.host ? null : tokenDigest("browser", input.browser!),
    expiresAt: accessExpiry(party, session),
    revokedAt: null,
  };
  repo.insertParticipant(participant);
  return {
    participant,
    ...(sessionToken && recovery ? { sessionToken, recovery } : {}),
    replayed: false,
  };
}

export function redeemParticipant(repo: JudgingRepository, p: Participant) {
  const token = randomPartyToken();
  repo.credentials({
    ...p,
    sessionDigest: tokenDigest("session", token),
    initialBrowserDigest: null,
  });
  return token;
}

export function replaceRecovery(repo: JudgingRepository, p: Participant) {
  const recovery = randomPartyToken();
  repo.credentials({
    ...p,
    recoveryDigest: tokenDigest("recovery", recovery),
    initialBrowserDigest: null,
  });
  return recovery;
}

export function revokeParticipant(repo: JudgingRepository, p: Participant, at: string) {
  repo.credentials({
    ...p,
    sessionDigest: null,
    recoveryDigest: null,
    initialBrowserDigest: null,
    revokedAt: at,
  });
}
