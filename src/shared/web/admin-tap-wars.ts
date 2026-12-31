import type { AdminBadge } from "./admin.ts";
import type {
  PublicTapWarBannerView,
  PublicTapWarView,
  TapWarResult,
  TapWarStatus,
} from "./tap-wars.ts";

export interface MomentView {
  readonly datetime: string;
  readonly label: string;
}

export interface AdminTapWarSide {
  readonly side: 1 | 2;
  readonly assignmentId: string;
  readonly tapId: string;
  readonly tapNumber: number;
  readonly adminBeverageTitle: string;
  readonly voteCount: number;
  readonly percentage: number | null;
  readonly eligible: boolean;
  readonly unavailableReason: string | null;
}

export interface AdminTapWar {
  readonly id: string;
  readonly status: TapWarStatus;
  readonly result: TapWarResult | null;
  readonly startedAt: string;
  readonly pausedAt: string | null;
  readonly completedAt: string | null;
  readonly publishedAt: string | null;
  readonly dismissedAt: string | null;
  readonly heading: {
    readonly title: string;
    readonly eyebrow: string;
    readonly started: MomentView;
    readonly badge: AdminBadge;
  };
  readonly started: MomentView;
  readonly completed: MomentView;
  readonly totalVotes: number;
  readonly voteWord: string;
  readonly resultLabel: string;
  readonly leaderLabel: string;
  readonly leaderSide: 1 | 2 | null;
  readonly isTie: boolean;
  readonly completionPublicTitleSide1: string | null;
  readonly completionPublicTitleSide2: string | null;
  readonly competitors: readonly AdminTapWarSide[];
}

/** A war guests can see now, with the title each side has on the public Tapboard. */
export type ShownTapWar = Omit<AdminTapWar, "competitors"> & {
  readonly competitors: readonly (AdminTapWarSide & { readonly publicTitle: string })[];
};

/** The switch that makes both sides Mystery Taps: on only when both of them are. */
export interface TapWarMysterySwitch {
  readonly enabled: boolean;
  /** A Tap with a different Filled Keg now, whose Mystery setting belongs to that keg. */
  readonly blockedTapNumber: number | null;
  readonly onlyTapNumber: number | null;
}

/** `GET /api/admin/tap-wars`. */
export interface AdminTapWars {
  readonly current: ShownTapWar | null;
  readonly published: ShownTapWar | null;
  readonly publicVisible: PublicTapWarView | null;
  readonly history: readonly AdminTapWar[];
  readonly eligible: readonly {
    readonly assignmentId: string;
    readonly tapId: string;
    readonly tapNumber: number;
    readonly preview: {
      readonly tapId: string;
      readonly tapNumber: number;
      readonly title: string;
    } | null;
  }[];
  readonly mystery: TapWarMysterySwitch | null;
  readonly canResume: boolean;
}

export interface TapWarsView extends AdminTapWars {
  /** The two Taps chosen in the address, while no Tap War runs. */
  readonly matchup: {
    readonly side1: string;
    readonly side2: string;
    readonly banner: PublicTapWarBannerView | null;
  };
}

/** One Filled Keg that guests can meet, and whether they learn what is in it. */
export interface MysteryKeg {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly where: string;
  readonly guestsSee: string;
  readonly mystery: boolean;
  readonly updatedAt: string;
  /** Where to choose what a Mystery Tap reveals. */
  readonly revealHref: string | null;
}

export interface MysteryTapsView {
  readonly mysteryCount: number;
  readonly kegs: readonly MysteryKeg[];
}
