export type TapWarStatus = "active" | "paused" | "completed";
export type TapWarResult = "side1" | "side2" | "tie";

/** Purpose-built, identity-safe public projection. */
export interface PublicTapWarSideView {
  readonly side: 1 | 2;
  readonly tapId: string;
  readonly tapNumber: number;
  readonly title: string;
  /** Safe card-association flag; never exposes the underlying assignment ID. */
  readonly isCardParticipant: boolean;
  readonly voteCount: number;
  readonly percentage: number | null;
  readonly meterLabel: string;
}

export interface PublicTapWarView {
  readonly id: string;
  readonly status: TapWarStatus;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly side1: PublicTapWarSideView;
  readonly side2: PublicTapWarSideView;
  readonly totalVotes: number;
  readonly result: TapWarResult | null;
  readonly winnerSide: 1 | 2 | null;
  readonly leaderSide: 1 | 2 | null;
  readonly isTie: boolean;
  readonly canVote: boolean;
  readonly votePath: string;
  readonly statusLabel: string;
}

/**
 * What the public banner shows: a war guests can see, or (on the Admin page) a matchup that
 * hasn't started, at 0 votes.
 */
export type PublicTapWarBannerView = Omit<
  PublicTapWarView,
  "id" | "startedAt" | "completedAt" | "canVote" | "votePath"
>;
