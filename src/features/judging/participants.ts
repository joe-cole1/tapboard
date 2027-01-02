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

/** One credential opens every beer of a tasting, and each stored digest is unique. */
export function sessionDigest({ id, position }: Pick<Party, "id" | "position">, token: string) {
  return tokenDigest("session", position === 1 ? token : token + ":" + id);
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
    ? repo.sessionParticipant(party.id, sessionDigest(party, credential))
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
  /** The same guest at another beer of this tasting. */
  known?: Participant,
): Allocation {
  if (session.revokedAt && !input.host) judgingConflict("Guest access has been revoked.");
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
    if (!sameDigest(first.sessionDigest, sessionDigest(party, sessionToken)))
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
  if (input.credential && !known)
    judgingConflict(
      "This participant session has ended. Switch participants or use your recovery link.",
    );
  if (!input.host && !known && !validPartyToken(input.browser))
    judgingConflict("Allow cookies for this page and reload before submitting.");
  if (accessExpiry(party, session) && at >= accessExpiry(party, session)!)
    judgingConflict("Guest access has expired.");
  if (
    !input.host &&
    !known &&
    repo.browserParticipant(party.linkCode, tokenDigest("browser", input.browser!))
  )
    judgingConflict(
      "This browser already submitted. Retry that submission or open your recovery link.",
    );
  verifyNew();
  const receipt = repo.nextReceipt(party.id);
  if (receipt > 100) judgingConflict("This link has reached its 100-participant limit.");
  const isNew = !input.host && !known;
  const sessionToken = isNew
    ? initialCredential("session", input.browser!, input.submissionId)
    : undefined;
  const recovery = isNew ? randomPartyToken() : undefined;
  const credential = sessionToken ?? (known && input.credential);
  const id = randomUUID();
  const participant: Participant = {
    id,
    partyId: party.id,
    guestId: known?.guestId ?? id,
    receipt,
    isHost: Number(input.host === true),
    firstSubmissionId: input.submissionId,
    firstSubmissionDigest: digest,
    createdAt: at,
    sessionDigest: credential ? sessionDigest(party, credential) : null,
    recoveryDigest: recovery ? tokenDigest("recovery", recovery) : null,
    initialBrowserDigest: isNew ? tokenDigest("browser", input.browser!) : null,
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

export function revokeParticipant(repo: JudgingRepository, p: Participant, at: string) {
  repo.credentials({
    ...p,
    sessionDigest: null,
    recoveryDigest: null,
    initialBrowserDigest: null,
    revokedAt: at,
  });
}
