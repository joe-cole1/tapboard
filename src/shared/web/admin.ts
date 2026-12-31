export type Workspace = "live" | "simulation";

export interface ApiError {
  readonly code: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly current?: unknown;
  /** With `current`: the save was based on an older revision of the record. */
  readonly revision?: string | number;
  readonly retryAfterSeconds?: number;
}

export interface AdminSession {
  readonly authenticated: true;
  readonly csrfToken: string;
  readonly workspace: Workspace;
  readonly buildId: string;
}

export interface TagAction {
  readonly label: string;
  readonly detail?: string;
  readonly href?: string;
  readonly post?: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export interface AdminTag {
  readonly documentTitle: string;
  readonly header: { readonly title: string; readonly intro?: string };
  readonly facts: readonly {
    readonly label: string;
    readonly value: string;
    readonly href: string | null;
  }[];
  readonly actions: readonly TagAction[];
  readonly more: readonly TagAction[];
}

export interface AdminPage {
  readonly page: "admin";
  readonly siteName: string;
  readonly issue?: AdminPageIssue;
}

export type AdminPageIssue =
  { readonly kind: "not-found" } | { readonly kind: "unavailable"; readonly message: string };

export interface AdminBadge {
  readonly label: string;
  readonly tone?: string;
}

export interface ActionLink {
  readonly label: string;
  readonly href: string;
}

/** A point in time, with the words people read for it. */
export interface TimeLabel {
  readonly datetime: string;
  readonly label: string;
}

/** One entry of the Activity log. */
export interface ActivityItem {
  readonly occurredAt: string;
  readonly occurredAtLabel: string;
  readonly sentence: string;
  readonly actorLabel: string;
  /** The record it is about, while that exists. */
  readonly href: string | null;
}

/** Why a permanent action can't run, and where that is fixed. */
export interface Blocker {
  readonly text: string;
  readonly href: string;
  readonly linkLabel: string;
}

export interface PageTabs {
  readonly label: string;
  readonly items: readonly (ActionLink & { readonly current: boolean })[];
}

/** How guests rated a drink, with what they gave it while its name was hidden apart. */
export interface RatingsTable {
  hasBlind: boolean;
  rows: readonly { label: string; named: number; blind: number }[];
}

export interface ListFilter {
  readonly action: string;
  readonly label: string;
  readonly search: { readonly value: string; readonly placeholder: string } | null;
  readonly selects: readonly {
    readonly name: string;
    readonly label: string;
    readonly options: readonly {
      readonly value: string;
      readonly label: string;
      readonly selected: boolean;
    }[];
  }[];
  readonly dates: readonly {
    readonly name: string;
    readonly label: string;
    readonly value: string;
  }[];
  /** The unfiltered list, while a search or filter is applied. */
  readonly clearHref: string | null;
}

export interface ListPagination {
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly previousHref: string | null;
  readonly nextHref: string | null;
}

export interface AdminOverviewLink {
  readonly title: string;
  readonly href: string;
  readonly badge: AdminBadge;
}

export interface AdminOverviewCount {
  readonly label: string;
  readonly value: number;
  readonly href: string;
}

export interface AdminOverview {
  readonly taps: readonly (AdminOverviewLink & { readonly assignmentLabel: string })[];
  readonly attention: readonly (AdminOverviewLink & { readonly checksLabel: string })[];
  readonly health: "empty" | "unreported" | "healthy" | "partial" | "attention" | "unavailable";
  readonly kegRoom: readonly AdminOverviewCount[];
  readonly connectivity: AdminBadge;
  readonly connections: readonly AdminOverviewCount[];
}
