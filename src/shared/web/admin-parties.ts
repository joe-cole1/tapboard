import type { AdminBadge } from "./admin.ts";
import type { PartySummary } from "./admin-events.ts";
import type { JudgingSetup } from "./admin-judging.ts";
import type { GuestJudgingResult, PartyComparison, ScoreCategory } from "./party.ts";

/** A keg that guests can taste from, or the beverage itself while none is on tap. */
export interface PartyServing {
  /** Empty while the beverage is off tap. */
  readonly fillId: string;
  readonly label: string;
  /** The party or session that this keg already has. */
  readonly openHref: string | null;
  readonly isMystery: boolean;
  /** Mystery also hides what the beverage tastes like. */
  readonly hidesFlavor: boolean;
}

/** `/admin/tasting-parties?beverage=…`: starts a tasting party, or a judging session. */
export interface PartyStartView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly isBeer: boolean;
  /** The beer has a style whose usual ranges guests can be shown. */
  readonly hasStyle: boolean;
  /** Guests reach a party through the external address, so none can start without one. */
  readonly hasAddress: boolean;
  /** The external address uses HTTP. */
  readonly isInsecure: boolean;
  readonly retentionDays: number | null;
  readonly servings: readonly PartyServing[];
  /** Set for a judging session. */
  readonly judging: JudgingSetup | null;
  readonly parties: readonly PartySummary[];
}

/** What changes while guests answer. A page that shows another status is behind. */
export interface PartyStatus {
  readonly open: boolean;
  readonly count: number;
  /** Null for a party from before guests had recovery links. */
  readonly version: number | null;
}

export interface GuestLink {
  readonly link: string;
  /** The same link as a QR code, in a `data:` address. */
  readonly qr: string;
}

export interface PartyBar {
  readonly key: string;
  readonly label: string;
  readonly total: number;
  readonly counts: readonly { readonly label: string; readonly count: number }[];
  /** The middle answer, or two of them when they tie. Empty with too few answers. */
  readonly choices: readonly { readonly stop: number; readonly label: string }[];
}

export interface PartyReview {
  readonly closed: string;
  readonly outcome: { readonly text: string; readonly href: string | null } | null;
  /** Why nothing can be approved. */
  readonly problem: string | null;
  readonly bars: readonly PartyBar[];
  readonly words: readonly { readonly word: string; readonly count: number }[];
  /** Most guests found that no word fits. */
  readonly isWordless: boolean;
  readonly canApprove: boolean;
  readonly canReject: boolean;
  /** A tasting from after this party, which guests keep seeing. */
  readonly newerTasting: string | null;
}

/** `/admin/tasting-parties/:partyId` */
export interface PartyView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly badge: AdminBadge;
  readonly status: PartyStatus;
  /** What guests see, one setting each. */
  readonly settings: readonly string[];
  readonly guest: GuestLink | null;
  /** Its judging, or its participants. */
  readonly related: { readonly label: string; readonly href: string } | null;
  /** A party from before tastings and judging were separate can still take scoresheets. */
  readonly isScoring: boolean;
  /** Once voting has closed. */
  readonly review: PartyReview | null;
}

/** `/admin/tasting-parties/:partyId/presentation`, for a screen that guests can see. */
export interface PartyPresentationView {
  readonly documentTitle: string;
  /** The page that the host came from. */
  readonly backHref: string;
  readonly kind: "Tasting party" | "BJCP judging session";
  /** The drink or its entry number, or the kind while both are hidden. */
  readonly title: string;
  readonly facts: readonly string[];
  readonly join: GuestLink | null;
  readonly message: string | null;
  readonly comparison: PartyComparison | null;
  readonly styleSource: string | null;
  readonly result: GuestJudgingResult | null;
  /** The scoresheet's own names for what `result` adds up. */
  readonly categories: readonly ScoreCategory[] | null;
}
