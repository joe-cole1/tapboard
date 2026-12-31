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
