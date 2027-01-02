import type { Edition, JudgingFormat } from "./catalog.ts";
import type { JudgeProfile, ServingFormat, Sheet, judgingStatistics } from "./scoring.ts";

export interface JudgingEntry {
  format: JudgingFormat;
  edition: Edition;
  definition: string;
  styleId: string;
  entryNumber: string;
  specialIngredients: string;
  serving: ServingFormat;
  declarations: Record<string, string>;
}

export interface JudgingSnapshot {
  name: string;
  evaluatedAt: string;
  fillId: string | null;
  kegNumber: number | null;
  tapNumber: number | null;
  daysSinceBrew: number | null;
  daysSinceFill: number | null;
  daysSinceTap: number | null;
  entry: JudgingEntry | null;
  blind: boolean;
  mystery: boolean;
}

export type JudgingDecision = "pending" | "approved" | "rejected" | "not_applicable";
export type Statistics = NonNullable<ReturnType<typeof judgingStatistics>>;

export interface JudgingSession {
  partyId: string;
  snapshot: JudgingSnapshot;
  blind: number;
  hostJudging: number;
  hostOverrideAt: string | null;
  scoring: "disabled" | "open" | "closed";
  scoringClosedAt: string | null;
  decision: JudgingDecision;
  retentionDays: number | null;
  revokedAt: string | null;
  consensus: number | null;
  version: number;
}

export interface Evaluation {
  id: string;
  beverageId: string;
  partyId: string | null;
  participantId: string | null;
  createdAt: string;
  snapshot: JudgingSnapshot | null;
  judge: JudgeProfile;
  provenance: "solo" | "blind" | "non_blind" | "host" | "host_override";
  excludedAt: string | null;
  approved: number;
  correctionOpen: number;
}

export interface PublishedMember {
  id: string;
  revision: number;
}

export interface PublishedJudging {
  version: number;
  members: readonly PublishedMember[];
  result: Statistics | null;
}

export interface Revision {
  evaluationId: string;
  revision: number;
  submissionId: string;
  submissionDigest: string;
  createdAt: string;
  kind: "initial" | "edit" | "correction" | "discussion" | "confirmed";
  total: number;
  sheet: Sheet;
}

export interface Participant {
  id: string;
  partyId: string;
  /** The same guest has one participant for each beer of a tasting. Joins them. */
  guestId: string;
  receipt: number;
  isHost: number;
  firstSubmissionId: string;
  firstSubmissionDigest: string;
  createdAt: string;
  sessionDigest: string | null;
  recoveryDigest: string | null;
  initialBrowserDigest: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface DiscussionRound {
  id: string;
  partyId: string;
  number: number;
  startedAt: string;
  endedAt: string | null;
  endReason: "host" | "panel" | null;
}

export interface DiscussionResponse {
  evaluationId: string;
  label: number;
  status: "pending" | "confirmed" | "revised" | "ineligible";
  consent: number | null;
  revision: number | null;
}
