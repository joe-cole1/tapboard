import type { SCORESHEETS } from "../judging/scoring.ts";
import type { Statistics } from "../judging/types.ts";
import type { AdminBadge } from "./admin.ts";
import type { GuestLink, PartyStatus } from "./admin-parties.ts";
import type { EntryView, GuestJudgingResult, JudgeEditor } from "./party.ts";

/** The choices that set up one entry for judging, before its scoresheet. */
export interface JudgingSetup {
  readonly formats: readonly { readonly value: string; readonly label: string }[];
  readonly format: string;
  readonly styles: readonly { readonly id: string; readonly label: string }[];
  readonly style: {
    readonly id: string;
    readonly label: string;
    readonly declarations: readonly {
      readonly key: string;
      readonly label: string;
      readonly required: boolean;
      readonly options: readonly string[] | null;
    }[];
  } | null;
  readonly servings: readonly string[];
}

/** `/admin/tastings/solo/start`: what to judge, and an empty scoresheet for it. */
export interface SoloStartView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly fillId: string;
  /** To choose from while more than one Tap pours the beverage. */
  readonly kegs: readonly { readonly fillId: string; readonly label: string }[];
  readonly setup: JudgingSetup;
  /** Once a style is chosen. Its entry has no details yet. */
  readonly editor: JudgeEditor | null;
}

export type SheetReadout = Pick<JudgeEditor, "sheet" | "total" | "rank"> & {
  readonly scoring: (typeof SCORESHEETS)[keyof typeof SCORESHEETS];
};

/** `/admin/tastings/solo/:id`: a saved scoresheet, to read or to change. */
export interface SoloSheetView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly editor: JudgeEditor;
  /** The revision in the address, when that is not the latest one. */
  readonly older: (SheetReadout & { readonly revision: number }) | null;
  readonly history: readonly { readonly revision: number; readonly total: number }[];
  /** The submissions that were stored. */
  readonly saves: readonly string[];
  readonly context: readonly (readonly [string, string])[];
}

/** One judge's scoresheet in the host's review. */
export interface JudgeSheet {
  readonly id: string;
  readonly judge: string;
  readonly total: number;
  /** Whether the judge knew the entry, and whether a host had seen other scores. */
  readonly provenance: string;
  readonly badge: AdminBadge | null;
  readonly isExcluded: boolean;
  readonly isApproved: boolean;
  readonly canReopen: boolean;
}

export type JudgingStatistics = GuestJudgingResult &
  Pick<Statistics, "median" | "minimum" | "maximum">;

/** What the host decides on, once they may see the scores. */
export interface JudgingReview {
  readonly sheets: readonly JudgeSheet[];
  /** What the accepted scoresheets add up to. */
  readonly result: JudgingStatistics | null;
  readonly isBelowCourtesy: boolean;
  /** Scoring is closed and the session was not rejected. */
  readonly canApprove: boolean;
  /** The approved scoresheets that the next publication holds. */
  readonly staged: {
    readonly count: number;
    readonly minimum: number;
    readonly maximum: number;
  } | null;
  readonly consensus: number | null;
  readonly canReject: boolean;
  readonly publication: {
    readonly version: number;
    readonly count: number;
    /** The points between the lowest and highest score, when judges may want to talk about it. */
    readonly wideSpread: number | null;
  } | null;
  readonly story: {
    /** The published result that can go to the Story. */
    readonly offer: string | null;
    /** The Story has a score from this session, or moderation hid it. */
    readonly state: "published" | "hidden" | null;
  };
}

/** `/admin/tasting-parties/:partyId/judging`: a judging session, or a tasting's participants. */
export interface JudgingSessionView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly status: PartyStatus;
  /** The tasting party that these judges or participants also belong to. */
  readonly partyHref: string | null;
  readonly guest: GuestLink | null;
  readonly context: readonly (readonly [string, string])[];
  /** Null for a tasting party. */
  readonly judging: {
    readonly badge: AdminBadge;
    readonly entry: EntryView;
    readonly categories: SheetReadout["scoring"]["categories"];
    readonly isBlind: boolean;
    readonly isOpen: boolean;
    /** Null when the host is not judging. */
    readonly host: {
      readonly revision: number;
      readonly canScore: boolean;
      /** The submissions of the host's own scoresheet that were stored. */
      readonly saves: readonly string[];
      /** Only while `?host=1` asks for the scoresheet. */
      readonly editor: JudgeEditor | null;
    } | null;
    /** Null while seeing the scores could sway the host. */
    readonly review: JudgingReview | null;
  } | null;
  readonly participants: readonly {
    readonly id: string;
    readonly receipt: string;
    readonly note: string;
    readonly canRevoke: boolean;
  }[];
  readonly access: { readonly text: string; readonly isRevoked: boolean };
  readonly activity: readonly { readonly at: string; readonly text: string }[];
}

/** `/admin/tasting-parties/:partyId/judging/exclude|restore/:evaluation` */
export interface JudgingModerationView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly act: "exclude" | "restore";
  readonly judge: string;
  readonly evaluation: string;
  readonly version: number;
  readonly effects: readonly {
    readonly label: string;
    readonly current: string;
    readonly after: string;
  }[];
  readonly notes: readonly { readonly text: string; readonly isWarning: boolean }[];
}

/** `/admin/tasting-parties/:partyId/judging/sheet/:evaluation` */
export interface JudgeSheetView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly judge: string;
  readonly provenance: string;
  readonly entry: EntryView;
  readonly readout: SheetReadout;
  readonly revision: number;
  readonly history: readonly {
    readonly revision: number;
    readonly total: number;
    readonly kind: string;
  }[];
}
