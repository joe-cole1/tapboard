import type { entryView } from "../judging/entry.ts";
import type { JudgeProfile, SCORESHEETS, Sheet } from "../judging/scoring.ts";
import type { Statistics } from "../judging/types.ts";
import type { PartyGroup } from "../tasting-parties/comparison.ts";
import type { Stop } from "../story/flavor/recipe-flavor.ts";
import type { VesselGeometryDescriptor } from "../story/types.ts";

interface StyleRange {
  readonly first: number;
  readonly last: number;
  readonly label: string;
}

interface Bar {
  readonly label: string;
  readonly stops: readonly string[];
  readonly style?: StyleRange | undefined;
}

/** A drink's glass, filled in its own color. */
export interface Glass {
  readonly graphic: VesselGeometryDescriptor;
  readonly color: string;
}

export interface CasualForm {
  readonly path: string;
  readonly draftKey?: string;
  readonly answerId: string;
  readonly answered: boolean;
  readonly bars: readonly (Bar & {
    readonly key: string;
    readonly selected: Stop | undefined;
    readonly shown: Stop | undefined;
  })[];
  readonly suggestions: readonly string[];
  readonly picks: readonly string[];
  readonly tinted: readonly string[];
  readonly extra: readonly string[];
  readonly none: boolean;
}

export interface PartyComparison {
  readonly bars: readonly (Bar & {
    readonly choice: Stop | undefined;
    readonly result?:
      | {
          readonly count: number;
          readonly stops: readonly Stop[];
          readonly average?: number;
          readonly spread?: readonly number[];
        }
      | undefined;
  })[];
  readonly words: readonly string[] | null;
  readonly group: PartyGroup | null;
  readonly approved: boolean;
}

export interface StyleCredit {
  readonly name: string;
  readonly source: string;
}

/** A beer that a guest can go to. Without a name, it is known by its number. */
export interface TastingBeer {
  readonly position: number;
  readonly name: string | null;
  readonly glass: Glass | null;
  readonly isAnswered: boolean;
  readonly isOpen: boolean;
}

/** One beer of a tasting, on a guest's phone. */
export interface TastingPage {
  readonly title: string;
  /** The guest's access has ended, so nothing else is here. */
  readonly blocked?: boolean;
  readonly path?: string;
  /** Where the page opens again as it is now. */
  readonly address?: string;
  /** Names what the page shows, so that a phone asks for changes only. */
  readonly version?: string;
  readonly partyScope?: string;
  readonly clearDraft?: string | undefined;
  readonly moveDrafts?: { readonly from: string; readonly to: string } | undefined;
  readonly beers?: readonly TastingBeer[];
  readonly position?: number;
  readonly facts?: string | null;
  readonly style?: StyleCredit | null;
  readonly form?: CasualForm | null;
  readonly comparison?: PartyComparison | null;
  readonly count?: number;
  /** "dropped" once it is decided that there will be no result. */
  readonly phase?: "voting" | "review" | "approved" | "dropped";
  readonly isLive?: boolean;
  /** The guest has answered a beer, so there is something to take to another device. */
  readonly isKnown?: boolean;
}

export interface CasualPage {
  readonly title: string;
  readonly form?: CasualForm;
  readonly facts?: string;
  readonly style?: StyleCredit | undefined;
  readonly editHref?: string | null;
  readonly refreshHref?: string;
  readonly comparison?: PartyComparison;
  readonly phase?: string;
  readonly immediate?: boolean;
}

export type EntryView = ReturnType<typeof entryView>;

export interface JudgeEditor {
  readonly entry: EntryView;
  readonly scoring: (typeof SCORESHEETS)[keyof typeof SCORESHEETS];
  readonly judge: Pick<JudgeProfile, "displayName" | "status"> | undefined;
  readonly revision: number;
  readonly sheet: Sheet | undefined;
  readonly total: number | undefined;
  readonly rank: string | undefined;
  readonly submissionId: string;
  readonly judgeStatuses: readonly string[];
  readonly qualifications: readonly string[];
  readonly intensities: readonly string[];
  readonly scaleLevels: readonly string[];
  readonly bands: readonly { readonly minimum: number; readonly label: string }[];
  readonly courtesy: number;
}

/** One part of a scoresheet, as its own format names it. */
export type ScoreCategory = Pick<
  JudgeEditor["scoring"]["categories"][number],
  "key" | "label" | "max"
>;

export type GuestJudgingResult = Pick<
  Statistics,
  "headline" | "classification" | "count" | "consensus" | "average" | "categories"
> & {
  readonly wideSpread: boolean;
};

export interface JudgingPage {
  readonly title?: string;
  readonly path?: string;
  readonly section?: "casual" | "scoring";
  readonly error?: string | undefined;
  readonly notice?: string | null;
  readonly partyScope?: string;
  readonly clearDraft?: string | null;
  readonly blocked?: boolean;
  readonly receipt?: string | null;
  readonly entry?: EntryView | null;
  readonly editor?: JudgeEditor | null;
  readonly hasSheet?: boolean;
  readonly showScoreForm?: boolean;
  readonly scoring?: string;
  readonly casualOpen?: boolean;
  readonly canScore?: boolean;
  readonly editingCasual?: boolean;
  readonly scoreDraftKey?: string;
  readonly allowGuess?: boolean;
  readonly setupFields?: readonly { readonly key: string; readonly value: string }[];
  readonly facts?: string | null;
  readonly casual?: CasualForm | null;
  readonly style?: StyleCredit | null;
  readonly comparison?: PartyComparison | null;
  readonly result?: GuestJudgingResult | null;
  readonly publicationVersion?: number | null;
}

export interface PrintedSheet extends Pick<JudgeEditor, "sheet" | "total" | "rank" | "revision"> {
  readonly kind: string;
  readonly judge: Pick<JudgeProfile, "displayName" | "status"> & {
    readonly credentials: readonly string[];
    /** Empty unless the print asks for it. So is the BJCP ID. */
    readonly email: string;
    readonly bjcpId: string;
  };
}

/** Scoresheets to print: one, or every accepted one of a session after its `summary`. */
export interface PrintPage {
  /** Empty while the guests may not know the drink. */
  readonly name: string | null;
  readonly date: string;
  readonly entry: EntryView;
  readonly scoring: Pick<JudgeEditor["scoring"], "categories">;
  readonly options: {
    readonly sheet: string | null;
    readonly revision: string | null;
    readonly email: boolean;
    readonly bjcpId: boolean;
  };
  readonly summary: {
    readonly result:
      (GuestJudgingResult & Pick<Statistics, "median" | "minimum" | "maximum">) | null;
  } | null;
  readonly sheets: readonly PrintedSheet[];
}

/** The reply to a guest's form: the page to go on with, or the address of another one. */
export type GuestReply = GuestPage | { readonly redirect: string };

export type GuestPage =
  | { readonly page: "party"; readonly party: CasualPage }
  | { readonly page: "tasting"; readonly party: TastingPage }
  | { readonly page: "judging"; readonly party: JudgingPage }
  | { readonly page: "recovery"; readonly party: RecoveryPage };

/** A refused form. `current` is what the guest's page would show now. */
export interface GuestRefusal {
  readonly error: {
    readonly code: string;
    readonly message: string;
    /** What is wrong with a field, by its name. */
    readonly fields?: Readonly<Record<string, string>>;
    readonly current?: GuestPage;
    readonly retryAfterSeconds?: number;
  };
}

export interface RecoveryPage {
  readonly landing?: boolean;
  readonly receipt?: string;
  readonly path?: string;
  readonly recoveryLink?: string;
  readonly clearDraft?: string | undefined;
  readonly moveDrafts?: { readonly from: string; readonly to: string } | undefined;
  readonly error?: string;
}
