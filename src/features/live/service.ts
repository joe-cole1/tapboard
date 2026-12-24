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
}

export interface LiveUpdateServiceOptions {
  readonly heartbeatMs?: number;
  readonly publicMaxClients?: number;
  readonly adminMaxClients?: number;
  readonly maxQueuedEvents?: number;
  readonly maxQueuedBytes?: number;
  readonly adminRevalidateMs?: number;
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
  readonly #onPublished: LiveUpdateServiceOptions["onPublished"];
  readonly #publicHub: SseHub;
  readonly #adminHub: SseHub<AdminSseContext>;

  constructor(authService: AuthService, options: LiveUpdateServiceOptions = {}) {
    this.#onPublished = options.onPublished;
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
    this.#adminHub = new SseHub<AdminSseContext>({
      ...shared,
      maxClients: options.adminMaxClients ?? 16,
      authRevalidateMs: options.adminRevalidateMs ?? 60_000,
      authRevalidate: (context) => authService.validateSession(context.sessionToken) !== undefined,
    });
  }

  /** How current a page rendered now is. It says so when it connects, to get what it missed. */
  position(): string {
    return `${this.#run}.${this.#published}`;
  }

  /** `since` is the position the page was rendered at; without one, only later events are sent. */
  connectPublic(response: ServerResponse, since?: string | null): boolean {
    return this.#publicHub.connect(response, {}, this.#missedSince(since));
  }

  connectAdmin(response: ServerResponse, sessionToken: string, since?: string | null): boolean {
    return this.#adminHub.connect(
      response,
      { isAdmin: true, sessionToken },
      this.#missedSince(since),
    );
  }

  #missedSince(since: string | null | undefined): readonly SseEvent[] {
    if (since === null || since === undefined) return [];
    const [run, digits = "", ...rest] = since.split(".", 3);
    const number = /^\d{1,15}$/u.test(digits) ? Number(digits) : Infinity;
    if (run !== this.#run || rest.length > 0 || number > this.#published) return [RESYNC];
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
      event: { name: event.name, value: payload, dirtyKey },
    });
    this.#publicHub.publish(event.name, payload, { dirtyKey });
    this.#adminHub.publish(event.name, payload, { dirtyKey });
  }

  stats(): { readonly public: SseHubStats; readonly admin: SseHubStats } {
    return { public: this.#publicHub.stats(), admin: this.#adminHub.stats() };
  }

  stop(): void {
    this.#publicHub.stop();
    this.#adminHub.stop();
  }

  disconnectAll(): void {
    this.#publicHub.disconnectAll();
    this.#adminHub.disconnectAll();
  }
}
