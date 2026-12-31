import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { AuthService } from "../auth/service.ts";
import {
  SseHub,
  type SseClientContext,
  type SseEvent,
  type SseHubStats,
} from "../../infrastructure/sse/hub.ts";

export type PublicLiveEvent =
  | {
      readonly name: "tap.updated" | "fill.updated" | "telemetry.updated" | "health.updated";
      readonly tapId: string;
    }
  | { readonly name: "ondeck.updated"; readonly target: "ondeck" }
  | { readonly name: "integration_status.updated"; readonly target: "header" }
  | { readonly name: "display.updated"; readonly target: "display" | "cards" }
  | { readonly name: "tap_wars.updated"; readonly target: "tap-wars" };

interface AdminSseContext extends SseClientContext {
  readonly isAdmin: true;
  readonly sessionToken: string;
  readonly sessionId: string;
}

export interface LiveUpdateServiceOptions {
  readonly heartbeatMs?: number;
  readonly publicMaxClients?: number;
  readonly adminMaxClients?: number;
  readonly maxQueuedEvents?: number;
  readonly maxQueuedBytes?: number;
  readonly adminRevalidateMs?: number;
  readonly replayLimit?: number;
  /** Also told about every change, in this process. */
  readonly onPublished?: (event: PublicLiveEvent) => void;
}

/** A page rendered before this run, or by another workspace, can't be told what it missed. */
const RESYNC: SseEvent = { name: "resync", value: {} };

export class LiveUpdateService {
  readonly #run = randomUUID();
  #published = 0;
  /** The latest event of each kind and target with its number, oldest first. */
  readonly #latest = new Map<string, { readonly number: number; readonly event: SseEvent }>();
  readonly #replayLimit: number;
  #replayFloor = 0;
  readonly #onPublished: LiveUpdateServiceOptions["onPublished"];
  readonly #publicHub: SseHub;
  readonly #unsubscribeSession: () => void;
  readonly #auth: AuthService;
  readonly #adminHub: SseHub<AdminSseContext>;
  readonly #scaleHub: SseHub<AdminSseContext & { readonly read: () => unknown }>;
  #scaleTimer: ReturnType<typeof setInterval> | undefined;

  constructor(authService: AuthService, options: LiveUpdateServiceOptions = {}) {
    this.#onPublished = options.onPublished;
    this.#auth = authService;
    this.#replayLimit = options.replayLimit ?? 256;
    const shared = {
      heartbeatMs: options.heartbeatMs ?? 15_000,
      maxQueuedEvents: options.maxQueuedEvents ?? 64,
      maxQueuedBytes: options.maxQueuedBytes ?? 65_536,
      retryMs: 3_000,
    };
    this.#publicHub = new SseHub({
      ...shared,
      maxClients: options.publicMaxClients ?? 32,
    });
    const admin = {
      ...shared,
      maxClients: options.adminMaxClients ?? 16,
      authRevalidateMs: options.adminRevalidateMs ?? 1_000,
      authRevalidate: (context: AdminSseContext) =>
        authService.validateSession(context.sessionToken) !== undefined,
    };
    this.#adminHub = new SseHub(admin);
    this.#scaleHub = new SseHub<AdminSseContext & { readonly read: () => unknown }>({
      ...admin,
      heartbeatMs: 0,
    });
    this.#unsubscribeSession = authService.onSessionInvalidated((id) => {
      const matches = (client: AdminSseContext) => id === undefined || client.sessionId === id;
      this.#adminHub.disconnect(matches);
      this.#scaleHub.disconnect(matches);
    });
  }

  /** How current a page rendered now is. It says so when it connects, to get what it missed. */
  position(): string {
    return `${this.#run}.${this.#published}`;
  }

  /** `since` is the position the page was rendered at; without one, only later events are sent. */
  connectPublic(
    response: ServerResponse,
    since?: string | null,
    hello?: { readonly buildId: string; readonly workspace: "live" | "simulation" },
  ): boolean {
    const missed = this.#missedSince(since);
    const current = this.position();
    return this.#publicHub.connect(response, {}, [
      ...(hello
        ? [{ name: "hello", value: hello, ...(missed.length === 0 ? { id: current } : {}) }]
        : []),
      ...missed.map((event) => (event.name === "resync" ? { ...event, id: current } : event)),
    ]);
  }

  connectAdmin(
    response: ServerResponse,
    sessionToken: string,
    since?: string | null,
    hello?: { readonly buildId: string; readonly workspace: "live" | "simulation" },
  ): boolean {
    const session = this.#auth.validateSession(sessionToken);
    if (session === undefined) return false;
    const missed = this.#missedSince(since);
    const current = this.position();
    return this.#adminHub.connect(
      response,
      { isAdmin: true, sessionToken, sessionId: session.id },
      [
        ...(hello
          ? [{ name: "hello", value: hello, ...(missed.length === 0 ? { id: current } : {}) }]
          : []),
        ...missed.map((event) => (event.name === "resync" ? { ...event, id: current } : event)),
      ],
    );
  }

  connectAdminScale(response: ServerResponse, sessionToken: string, read: () => unknown): boolean {
    const session = this.#auth.validateSession(sessionToken);
    if (session === undefined) return false;
    const tick = () => ({ name: "scale.reading", value: read(), dirtyKey: "scale.reading" });
    const connected = this.#scaleHub.connect(
      response,
      { isAdmin: true, sessionToken, sessionId: session.id, read },
      [tick()],
    );
    if (connected) {
      response.once("close", () => {
        if (this.#scaleHub.stats().clients === 0) this.#stopScaleTicks();
      });
    }
    if (connected && this.#scaleTimer === undefined) {
      this.#scaleTimer = setInterval(() => {
        if (this.#scaleHub.stats().clients === 0) {
          this.#stopScaleTicks();
        } else {
          this.#scaleHub.publishEach(({ read: current }) => ({
            name: "scale.reading",
            value: current(),
            dirtyKey: "scale.reading",
          }));
        }
      }, 1_000);
      this.#scaleTimer.unref();
    }
    return connected;
  }

  #stopScaleTicks(): void {
    clearInterval(this.#scaleTimer);
    this.#scaleTimer = undefined;
  }

  #missedSince(since: string | null | undefined): readonly SseEvent[] {
    if (since === null || since === undefined) return [];
    const [run, digits = "", ...rest] = since.split(".", 3);
    const number = /^\d{1,15}$/u.test(digits) ? Number(digits) : Infinity;
    if (
      run !== this.#run ||
      rest.length > 0 ||
      number > this.#published ||
      number < this.#replayFloor
    )
      return [RESYNC];
    return [...this.#latest.values()]
      .filter((latest) => latest.number > number)
      .map(({ event }) => event);
  }

  publish(event: PublicLiveEvent): void {
    this.#onPublished?.(event);
    const payload = "tapId" in event ? { tapId: event.tapId } : { target: event.target };
    const dirtyKey =
      "tapId" in event ? `${event.name}:tap:${event.tapId}` : `${event.name}:${event.target}`;
    this.#published += 1;
    this.#latest.delete(dirtyKey);
    this.#latest.set(dirtyKey, {
      number: this.#published,
      event: { name: event.name, value: payload, dirtyKey, id: this.position() },
    });
    if (this.#latest.size > this.#replayLimit) {
      const oldest = this.#latest.entries().next().value!;
      this.#latest.delete(oldest[0]);
      this.#replayFloor = oldest[1].number;
    }
    this.#publicHub.publish(event.name, payload, { dirtyKey, id: this.position() });
    this.#adminHub.publish(event.name, payload, { dirtyKey, id: this.position() });
  }

  stats(): { readonly public: SseHubStats; readonly admin: SseHubStats } {
    return { public: this.#publicHub.stats(), admin: this.#adminHub.stats() };
  }

  stop(): void {
    this.#unsubscribeSession();
    this.#publicHub.stop();
    this.#adminHub.stop();
    this.#scaleHub.stop();
    this.#stopScaleTicks();
  }

  disconnectAll(): void {
    this.#publicHub.disconnectAll();
    this.#adminHub.disconnectAll();
    this.#scaleHub.disconnectAll();
    this.#stopScaleTicks();
  }
}
