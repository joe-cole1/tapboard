import type { DisplayUnitSystem } from "../display/types.ts";
import type { ActivityItem, AdminBadge, ListFilter, PageTabs, TimeLabel } from "./admin.ts";

/** One fact in a list of names and values. */
export interface Fact {
  readonly label: string;
  readonly value: string;
}

export interface SystemView {
  readonly badge: AdminBadge;
  readonly status: readonly Fact[];
  readonly records: readonly Fact[];
  readonly lastCleanup: TimeLabel | null;
  readonly calculation: {
    readonly revision: string;
    readonly fallbackFg: string;
    readonly servingSize: string;
    readonly servingUnit: string;
    readonly units: DisplayUnitSystem;
  };
  readonly tasting: {
    readonly revision: string;
    readonly recipe: boolean;
    readonly style: boolean;
  };
  readonly guestRetention: { readonly revision: string; readonly days: string };
  readonly units: {
    /** Shared with the Default theme, which is stored in the same record. */
    readonly revision: number;
    readonly unitSystem: DisplayUnitSystem;
    readonly showServingTemperature: boolean;
    readonly timeZones: readonly {
      readonly label: string;
      readonly options: readonly {
        readonly value: string;
        readonly label: string;
        readonly selected: boolean;
      }[];
    }[];
  };
  readonly sessions: {
    readonly revision: number;
    readonly inactivityMinutes: string;
    readonly absoluteMinutes: string;
  };
  readonly browserAddress: string;
}

export interface ActivityView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly filter: ListFilter;
  readonly items: readonly ActivityItem[];
  readonly olderHref: string | null;
  /** The newest entries, while older ones are shown. */
  readonly latestHref: string | null;
}

export interface SessionsView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly sessions: readonly {
    readonly id: string;
    readonly title: string;
    readonly isCurrent: boolean;
    readonly times: readonly (TimeLabel & { readonly term: string })[];
  }[];
}

export interface RetentionView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly revision: string;
  /** By the name of the form's field. */
  readonly values: Readonly<Record<string, number | string>>;
}
