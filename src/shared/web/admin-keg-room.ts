import type { VesselGeometryDescriptor } from "../story/types.ts";
import type {
  ActionLink,
  AdminBadge,
  Blocker,
  ListFilter,
  ListPagination,
  PageTabs,
  RatingsTable,
} from "./admin.ts";

/** A keg drawn with what is left in it. */
export interface KegDrawing {
  readonly graphic: VesselGeometryDescriptor;
  readonly displayColor: string;
  readonly accessibleLabel: string;
  readonly fillPercent: number;
}

export interface FilledKegSummary {
  readonly id: string;
  readonly beverageName: string;
  readonly keg: { readonly id: string; readonly label: string };
  readonly state: "available" | "on_deck" | "on_tap" | "ended";
  readonly badge: AdminBadge;
  readonly tap: { readonly id: string | null; readonly label: string } | null;
  /** "Next" or "Number 2 in line", for a Filled Keg that is On Deck. */
  readonly queueLabel: string | null;
  readonly remaining: string;
  readonly vessel: KegDrawing;
}

export interface KegRoomView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly filter: ListFilter;
  readonly sections: readonly {
    readonly id: string;
    readonly title: string;
    readonly fills: readonly FilledKegSummary[];
  }[];
  readonly pagination: ListPagination;
}

export interface NewFilledKegView {
  readonly beverages: readonly { readonly id: string; readonly name: string }[];
  readonly kegs: readonly { readonly id: string; readonly label: string }[];
  readonly chosenKegId: string | null;
  readonly today: string;
  /** What must exist first, in place of the form. */
  readonly missing: {
    readonly title: string;
    readonly text: string;
    readonly actions: readonly (ActionLink & { readonly primary: boolean })[];
  } | null;
}

export interface PourHistoryView {
  readonly available: boolean;
  /** The link asked for a place in the history that no longer exists. */
  readonly cursorRejected: boolean;
  readonly entries: readonly {
    readonly volumeLabel: string;
    readonly completedAt: string;
    readonly relativeLabel: string;
    readonly absoluteLabel: string;
  }[];
  readonly isFirstPage: boolean;
  readonly olderHref: string | null;
}

export interface FilledKegView {
  readonly documentTitle: string;
  readonly title: string;
  readonly fill: FilledKegSummary & {
    readonly fillDate: string;
    readonly updatedAt: string;
    readonly updatedAtLabel: string;
    readonly confirmationLabel: string;
  };
  readonly pours: PourHistoryView;
  readonly ratings: RatingsTable | null;
  /** What can change until the Filled Keg is kicked. */
  readonly inUse: {
    readonly featured: boolean;
    readonly mystery: boolean;
    readonly tap: { readonly label: string; readonly href: string } | null;
    readonly emptyTaps: readonly {
      readonly id: string;
      readonly label: string;
      readonly updatedAt: string;
    }[];
  } | null;
  readonly deletion: { readonly blockers: readonly Blocker[]; readonly impact: string | null };
}
