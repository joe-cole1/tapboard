import type { AdminBadge } from "./admin.ts";
import type { PartySummary } from "./admin-events.ts";
import type { JudgingSetup } from "./admin-judging.ts";
import type {
  Glass,
  GuestJudgingResult,
  PartyComparison,
  ScoreCategory,
  StyleCredit,
} from "./party.ts";

/** A beer on a keg, or one that isn't on tap, to choose for a tasting. */
export interface TastingChoice {
  /** The beverage, and the keg it is tasted from. */
  readonly key: string;
  readonly beverageId: string;
  readonly name: string;
  readonly style: string | null;
  readonly abv: string | null;
  /** "Tap 1", "In a keg" or "No keg". */
  readonly where: string;
  /** Empty while it is off tap. */
  readonly tap: number | null;
  readonly glass: Glass;
  /** The open tasting that already has it. */
  readonly openHref: string | null;
  readonly isMystery: boolean;
}

/** `/admin/tasting-parties`: the steps that start a tasting. */
export interface TastingStartView {
  readonly kind: "start";
  readonly documentTitle: string;
  /** Guests reach a tasting through the external address, so none can start without one. */
  readonly hasAddress: boolean;
  readonly retentionDays: number | null;
  readonly choices: readonly TastingChoice[];
}

/** A switch or choice that the host can change while guests taste, by its field's name. */
export type TastingSetting = "identity" | "group" | "bjcp" | "predictions" | "public";

export interface TastingHostBeer {
  readonly position: number;
  readonly name: string;
  readonly glass: Glass;
  readonly count: number;
  /** What guests don't see of it, or why it closed before the others. */
  readonly note: string | null;
}

export interface CheckedBar {
  readonly key: string;
  readonly label: string;
  readonly stops: readonly string[];
  /** The steps that can be the result, and the one filled in. Empty if nobody answered. */
  readonly steps: readonly number[];
  readonly step: number | null;
  /** How many guests chose each step. */
  readonly counts: readonly number[];
}

/** The result of one beer, before or after it is saved. */
export interface CheckedBeer {
  readonly position: number;
  readonly name: string;
  readonly glass: Glass;
  readonly count: number;
  /** Set once it is decided. */
  readonly outcome: { readonly text: string; readonly href: string | null } | null;
  readonly bars: readonly CheckedBar[];
  readonly words: readonly { readonly word: string; readonly count: number }[];
  /** Most guests found that no word fits. */
  readonly isWordless: boolean;
  /** A tasting from after this one, which guests keep seeing. */
  readonly newerTasting: string | null;
  readonly canBeGreen: boolean;
}

/** `/admin/tasting-parties/:partyId` of a tasting. */
export interface TastingHostView {
  readonly kind: "tasting";
  readonly documentTitle: string;
  readonly title: string;
  readonly started: string;
  readonly badge: AdminBadge;
  readonly status: PartyStatus;
  readonly guests: number;
  readonly beers: readonly TastingHostBeer[];
  readonly hasBeer: boolean;
  readonly guest: GuestLink | null;
  readonly accessHref: string;
  readonly settings: Readonly<Record<TastingSetting, boolean>>;
  /** Once it has ended. */
  readonly check: { readonly canSave: boolean; readonly beers: readonly CheckedBeer[] } | null;
}

/** `/admin/tasting-parties/:partyId/presentation` of a tasting: one beer at a time. */
export interface TastingScreenView {
  readonly kind: "tasting";
  readonly documentTitle: string;
  readonly backHref: string;
  readonly title: string;
  readonly facts: string;
  readonly glass: Glass | null;
  readonly position: number;
  readonly beers: readonly {
    readonly position: number;
    readonly name: string | null;
    readonly glass: Glass | null;
    readonly count: number;
  }[];
  readonly join: GuestLink | null;
  /** What the host can switch here. Null once the tasting has ended. */
  readonly settings: { readonly group: boolean } | null;
  readonly comparison: PartyComparison;
  readonly message: string | null;
  readonly style: StyleCredit | null;
}

/** A keg that judges can taste from, or the beverage itself while none is on tap. */
export interface PartyServing {
  /** Empty while the beverage is off tap. */
  readonly fillId: string;
  readonly label: string;
  /** The party or session that this keg already has. */
  readonly openHref: string | null;
  readonly isMystery: boolean;
}

/** `/admin/tasting-parties?beverage=…&structured=1`: starts a judging session. */
export interface PartyStartView {
  readonly kind: "judging";
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  /** Guests reach a party through the external address, so none can start without one. */
  readonly hasAddress: boolean;
  readonly retentionDays: number | null;
  readonly servings: readonly PartyServing[];
  readonly judging: JudgingSetup;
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
  /** The steps that can be the result. More than one when two middle answers tie. */
  readonly choices: readonly { readonly stop: number; readonly label: string }[];
  /** The step that is filled in: the one closest to the average. */
  readonly suggested: number | null;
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

/** `/admin/tasting-parties/:partyId` of a party from before tastings could have several beers. */
export interface PartyView {
  readonly kind: "party";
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

/** The same of a judging session, or of a party from before. */
export interface PartyPresentationView {
  readonly kind: "party" | "judging";
  readonly documentTitle: string;
  /** The page that the host came from. */
  readonly backHref: string;
  readonly name: "Tasting" | "BJCP judging session";
  /** The drink or its entry number, or the name while both are hidden. */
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
