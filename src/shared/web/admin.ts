export type Workspace = "live" | "simulation";

export interface ApiError {
  readonly code: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly current?: unknown;
  readonly revision?: number;
  readonly retryAfterSeconds?: number;
}

export interface AdminSession {
  readonly authenticated: true;
  readonly csrfToken: string;
  readonly idleReturnMinutes: number;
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
}
