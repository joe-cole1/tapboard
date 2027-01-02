import type { AdminBadge, ListFilter, ListPagination, PageTabs } from "./admin.ts";
import type { Glass } from "./party.ts";

/** One tasting in a list, with all its beers. */
export interface TastingSummary {
  readonly id: string;
  readonly title: string;
  readonly href: string;
  /** The first three. */
  readonly glasses: readonly Glass[];
  readonly facts: string;
  readonly badge: AdminBadge;
  readonly stage: "open" | "ready" | "finished";
  /** The big screen, while guests can still answer. */
  readonly screenHref: string | null;
}

/** `/admin/tastings` and its history. */
export interface TastingListView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly tastings: readonly TastingSummary[];
  /** Null for the tastings that are open or ready to check. */
  readonly past: { readonly filter: ListFilter; readonly pages: ListPagination } | null;
}

/** One BJCP judging session in a list. */
export interface PartySummary {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly started: string;
  readonly badge: AdminBadge;
  readonly participants: number;
  /** Submitted scoresheets. */
  readonly answers: number;
  /** The final score of finished judging, such as "Average 38 / 50 from 3 judges". */
  readonly result: string | null;
  /** The page to show guests, while they can still take part. */
  readonly presentationHref: string | null;
}

export interface SoloSummary {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly date: string;
  readonly total: number;
  readonly daysSinceFill: number | null;
}

/** `/admin/judging` and the pages below it that list what was started. */
export interface EventListView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  /** What can be judged, on a page that starts something. */
  readonly beverages: readonly { readonly id: string; readonly name: string }[] | null;
  readonly filter: ListFilter | null;
  readonly parties: readonly PartySummary[] | null;
  readonly solo: readonly SoloSummary[] | null;
}
