import type { AdminBadge, ListFilter, PageTabs } from "./admin.ts";

/** One tasting party or BJCP judging session in a list. */
export interface PartySummary {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly started: string;
  readonly badge: AdminBadge;
  readonly participants: number;
  /** Saved casual answers, or submitted scoresheets. */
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

/** `/admin/tastings`, `/admin/judging` and the pages below them that list what was started. */
export interface EventListView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  /** What can be tasted or judged, on a page that starts something. */
  readonly beverages: readonly { readonly id: string; readonly name: string }[] | null;
  readonly filter: ListFilter | null;
  readonly parties: readonly PartySummary[] | null;
  readonly solo: readonly SoloSummary[] | null;
}
