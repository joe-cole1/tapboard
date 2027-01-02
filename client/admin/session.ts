import { signal } from "@preact/signals";
import type { AdminSession, ApiError, Workspace } from "../../src/shared/web/admin.ts";

export class AdminRequestError extends Error {
  constructor(
    readonly status: number,
    readonly error: ApiError,
  ) {
    super(error.message);
  }
}

type MutationMethod = "POST" | "PUT" | "PATCH" | "DELETE";

/** What the operator had typed, by field, with the server's value it was typed over. */
export type FormDraft = ReadonlyMap<string, { readonly value: string; readonly synced: string }>;

interface KeptDraft {
  readonly fields: FormDraft;
  /** A password, key or PIN was typed too. It is never kept, so the page has to say so. */
  readonly isSecretDropped: boolean;
}

type SessionState = "loading" | "ready" | "switching" | "locked" | "unavailable";

const RELOAD_RETRY_MS = 5_000;
/** The one action whose answer brings a new session. Until it arrives, the old one is refused. */
const REPLACES_SESSION = "/api/admin/simulation/actions/reset";
const eventNames = [
  "tap.updated",
  "fill.updated",
  "telemetry.updated",
  "health.updated",
  "ondeck.updated",
  "integration_status.updated",
  "display.updated",
  "tap_wars.updated",
  "resync",
] as const;

async function json<T>(path: string, options: RequestInit): Promise<T> {
  if (!path.startsWith("/api/admin/"))
    throw new TypeError("Expected a same-origin Admin API path.");
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = (payload as { error?: ApiError } | undefined)?.error;
    throw new AdminRequestError(
      response.status,
      error ?? {
        code: "http.unexpected_response",
        message: "Tapboard could not complete the request.",
      },
    );
  }
  if (options.signal?.aborted) throw options.signal.reason;
  return payload as T;
}

export function requestMessage(error: unknown): string {
  return error instanceof AdminRequestError
    ? error.message
    : "Tapboard could not be reached. Try again.";
}

export function interrupted(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export class AdminClient {
  readonly state = signal<SessionState>("loading");
  readonly workspace = signal<Workspace>("live");
  readonly offline = signal(false);
  readonly generation = signal(0);
  readonly changes = signal(0);
  readonly overviewChanges = signal(0);
  /** Votes come often, so only the Tap Wars page reads its data again for them. */
  readonly tapWarChanges = signal(0);
  /** The server runs a newer build than this page. */
  readonly outdated = signal(false);
  readonly #buildId: string;
  #position: string;
  #session: AdminSession | undefined;
  #pending = new AbortController();
  #probe: Promise<AdminSession> | undefined;
  #source: EventSource | undefined;
  #reconnect = 0;
  #silence = 0;
  #reload = 0;
  #reloadHolds = 0;
  readonly #drafts = new Map<string, KeptDraft>();
  readonly #forms = new Set<() => boolean>();
  readonly #saves = new Set<Promise<boolean>>();
  /** Counts the starts and ends of replacing the session, so it is odd while one is under way. */
  #replaced = 0;

  constructor(bootstrap: { workspace: Workspace; buildId: string; livePosition: string }) {
    this.workspace.value = bootstrap.workspace;
    this.#buildId = bootstrap.buildId;
    this.#position = bootstrap.livePosition;
  }

  async start(): Promise<void> {
    this.state.value = "loading";
    try {
      await this.#refresh();
    } catch (error) {
      if (!interrupted(error) && this.state.peek() === "loading") this.state.value = "unavailable";
    }
  }

  csrfToken(): string | undefined {
    return this.#session?.csrfToken;
  }

  stop(): void {
    this.state.value = "loading";
    this.#clear();
  }

  #clear(): void {
    this.#pending.abort();
    this.#pending = new AbortController();
    this.#probe = undefined;
    this.#session = undefined;
    this.#closeStream();
    this.changes.value = 0;
    this.overviewChanges.value = 0;
    this.tapWarChanges.value = 0;
    this.generation.value += 1;
  }

  #lock(): void {
    if (this.state.peek() === "locked") return;
    this.state.value = "locked";
    this.#clear();
  }

  /**
   * A 401 locks the page, unless the session was being replaced since `replaced` was read. The
   * replacing request passes none: its own 401 is about the session it was sent with.
   */
  #refused(error: unknown, replaced: number | undefined): unknown {
    if (!(error instanceof AdminRequestError) || error.status !== 401) return error;
    if (replaced !== undefined && (replaced % 2 === 1 || replaced !== this.#replaced))
      return new DOMException("Admin session replaced", "AbortError");
    this.#lock();
    return error;
  }

  #closeStream(): void {
    window.clearTimeout(this.#reconnect);
    window.clearTimeout(this.#silence);
    this.#reconnect = 0;
    this.#source?.close();
    this.#source = undefined;
  }

  #accept(session: AdminSession): void {
    if (session.workspace !== this.workspace.peek()) {
      this.#clear();
      this.#drafts.clear();
      this.#position = "";
      this.workspace.value = session.workspace;
    }
    this.#session = session;
    this.state.value = "ready";
    if (session.buildId !== this.#buildId) {
      this.#closeStream();
      this.offline.value = false;
      this.outdated.value = true;
      this.#reloadWhenIdle();
      return;
    }
    this.#openStream();
  }

  #reloadWhenIdle(): void {
    window.clearTimeout(this.#reload);
    if (!this.outdated.peek() || this.#reloadHolds > 0 || this.#drafts.size > 0) return;
    // The page may refuse a reload soon after the last one, so ask until it happens.
    this.#reload = window.setTimeout(() => this.#reloadWhenIdle(), RELOAD_RETRY_MS);
    window.dispatchEvent(new Event("tapboard:reload"));
  }

  /** Keeps a new build from reloading the page until the returned function is called. */
  holdReload(): () => void {
    this.#reloadHolds += 1;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#reloadHolds -= 1;
      this.#reloadWhenIdle();
    };
  }

  /** Asks `isUnsaved` before the page is left, until the returned function is called. */
  watchUnsaved(isUnsaved: () => boolean): () => void {
    this.#forms.add(isUnsaved);
    return () => this.#forms.delete(isUnsaved);
  }

  hasUnsaved(): boolean {
    return Array.from(this.#forms).some((isUnsaved) => isUnsaved());
  }

  /** Counts a save as on its way, until the returned function says whether it was stored. */
  trackSave(): (isStored: boolean) => void {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#saves.add(promise);
    return (isStored) => {
      this.#saves.delete(promise);
      resolve(isStored);
    };
  }

  isSaving(): boolean {
    return this.#saves.size > 0;
  }

  /** Whether all saves on their way were stored, or undefined if one still isn't after `ms`. */
  async settleSaves(ms: number): Promise<boolean | undefined> {
    const late = new Promise<undefined>((resolve) => window.setTimeout(resolve, ms));
    let isStored = true;
    while (this.#saves.size > 0) {
      const settled = await Promise.race([late, Promise.all(this.#saves)]);
      if (settled === undefined) return undefined;
      isStored &&= settled.every(Boolean);
    }
    return isStored;
  }

  /** A lock removes the page's data, so what was typed waits here, in memory only. */
  keepDraft(form: string, fields: FormDraft, isSecretDropped = false): void {
    if (fields.size > 0 || isSecretDropped) this.#drafts.set(form, { fields, isSecretDropped });
  }

  takeDraft(form: string): KeptDraft | undefined {
    const draft = this.#drafts.get(form);
    this.#drafts.delete(form);
    return draft;
  }

  /** Opening another page counts as use. Background refreshes never extend the session. */
  navigated(): void {
    this.#drafts.clear();
    this.#reloadWhenIdle();
    void this.mutate("/api/admin/session", {}).catch(() => undefined);
  }

  #refresh(): Promise<AdminSession> {
    if (this.#probe !== undefined) return this.#probe;
    const signal = this.#pending.signal;
    const replaced = this.#replaced;
    const probe = json<AdminSession>("/api/admin/session", { signal })
      .then((session) => {
        if (this.state.peek() === "switching" && this.#session?.workspace === session.workspace) {
          this.#session = session;
        } else {
          this.#accept(session);
        }
        return session;
      })
      .catch((error: unknown) => {
        throw signal.aborted ? error : this.#refused(error, replaced);
      })
      .finally(() => {
        if (this.#probe === probe) this.#probe = undefined;
      });
    this.#probe = probe;
    return probe;
  }

  async unlock(pin: string): Promise<void> {
    const signal = this.#pending.signal;
    const attempt = () =>
      json<AdminSession>("/api/admin/unlock", {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-tapboard-workspace": this.workspace.peek(),
        },
        body: JSON.stringify({ pin }),
      });
    try {
      this.#accept(await attempt());
    } catch (error) {
      if (error instanceof AdminRequestError && error.error.code === "workspace.mismatch") {
        const current = error.error.current as { workspace?: Workspace } | undefined;
        if (current?.workspace === "live" || current?.workspace === "simulation") {
          this.workspace.value = current.workspace;
          this.#drafts.clear();
          this.#position = "";
          this.#accept(await attempt());
          return;
        }
      }
      throw error;
    }
  }

  async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.#request<T>(path, "GET", undefined, undefined, signal);
  }

  async mutate<T>(
    path: string,
    input: unknown,
    {
      key,
      method = "POST",
      signal,
    }: { key?: string; method?: MutationMethod; signal?: AbortSignal } = {},
  ): Promise<T> {
    const answer = this.#request<T>(path, method, JSON.stringify(input), key, signal);
    if (path !== REPLACES_SESSION) return answer;
    this.#replaced += 1;
    return answer.finally(() => (this.#replaced += 1));
  }

  async #request<T>(
    path: string,
    method: "GET" | MutationMethod,
    body: string | undefined,
    key: string | undefined,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    const session = this.#session;
    if (session === undefined) throw new DOMException("Admin session changed", "AbortError");
    const signal = callerSignal
      ? AbortSignal.any([this.#pending.signal, callerSignal])
      : this.#pending.signal;
    const replaced = path === REPLACES_SESSION ? undefined : this.#replaced;
    const attempt = (csrfToken: string) =>
      json<T>(path, {
        method,
        signal,
        ...(body === undefined ? {} : { body }),
        headers: {
          "x-tapboard-workspace": session.workspace,
          ...(method === "GET"
            ? {}
            : {
                "content-type": "application/json",
                "x-csrf-token": csrfToken,
                ...(key === undefined ? {} : { "idempotency-key": key }),
              }),
        },
      });

    try {
      try {
        return await attempt(session.csrfToken);
      } catch (error) {
        if (
          !(error instanceof AdminRequestError) ||
          error.status !== 403 ||
          error.error.code !== "csrf.invalid"
        )
          throw error;
        const refreshed =
          this.#session?.csrfToken !== session.csrfToken ? this.#session : await this.#refresh();
        if (signal.aborted || refreshed?.workspace !== session.workspace)
          throw new DOMException("Admin workspace changed", "AbortError");
        return await attempt(refreshed.csrfToken);
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof AdminRequestError && error.error.code === "workspace.mismatch") {
        this.state.value = "switching";
        this.#clear();
        this.#position = "";
        await this.start();
      }
      throw this.#refused(error, replaced);
    }
  }

  async switchWorkspace(workspace: Workspace): Promise<void> {
    const session = this.#session;
    if (session === undefined || this.state.peek() !== "ready" || session.workspace === workspace)
      return;
    this.state.value = "switching";
    this.#clear();
    this.#session = session;
    try {
      await this.mutate("/api/admin/workspace", { workspace });
    } catch (error) {
      if (this.state.peek() === "switching") await this.start();
      throw error;
    }
    this.#clear();
    this.#position = "";
    await this.start();
  }

  async validateStreamSession(): Promise<void> {
    if (this.state.peek() === "ready") await this.#refresh();
  }

  #openStream(): void {
    if (
      this.#source !== undefined ||
      this.#reconnect !== 0 ||
      this.state.peek() !== "ready" ||
      this.outdated.peek()
    )
      return;
    const since = this.#position ? "?since=" + encodeURIComponent(this.#position) : "";
    const stream = new EventSource("/api/admin/events" + since);
    this.#source = stream;

    const lost = () => {
      if (this.#source !== stream) return;
      this.#closeStream();
      this.offline.value = true;
      const signal = this.#pending.signal;
      // Keep the reconnect gate occupied until the session probe settles.
      this.#reconnect = -1;
      void this.#refresh()
        .catch(() => undefined)
        .finally(() => {
          if (signal.aborted || this.state.peek() !== "ready") return;
          this.#reconnect = window.setTimeout(() => {
            this.#reconnect = 0;
            this.#openStream();
          }, 1_500);
        });
    };
    const heard = (event?: MessageEvent<string>) => {
      if (this.#source !== stream) return;
      if (event?.lastEventId) this.#position = event.lastEventId;
      window.clearTimeout(this.#silence);
      this.#silence = window.setTimeout(lost, 40_000);
    };
    heard();
    stream.addEventListener("error", lost);
    stream.addEventListener("heartbeat", () => {
      if (this.#source !== stream) return;
      heard();
      // Counts and equipment status can change without an existing targeted event.
      this.overviewChanges.value += 1;
    });
    stream.addEventListener("hello", (event: MessageEvent<string>) => {
      if (this.#source !== stream) return;
      heard(event);
      const hello = JSON.parse(event.data) as Pick<AdminSession, "buildId" | "workspace">;
      if (hello.workspace !== this.workspace.peek() || hello.buildId !== this.#buildId) {
        lost();
        return;
      }
      if (this.offline.peek()) this.overviewChanges.value += 1;
      this.offline.value = false;
    });
    for (const name of eventNames) {
      stream.addEventListener(name, (event: MessageEvent<string>) => {
        if (this.#source !== stream) return;
        heard(event);
        if (
          name === "tap.updated" ||
          name === "fill.updated" ||
          name === "health.updated" ||
          name === "display.updated" ||
          name === "resync"
        )
          this.changes.value += 1;
        if (name === "tap_wars.updated") this.tapWarChanges.value += 1;
        else if (name !== "display.updated") this.overviewChanges.value += 1;
      });
    }
  }
}
