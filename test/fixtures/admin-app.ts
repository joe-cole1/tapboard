import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { TestContext } from "node:test";

import { createApplication, type CreateApplicationOptions } from "../../src/application.ts";
import { createAuthService } from "../../src/features/auth/service.ts";
import type { FetchJson } from "../../src/features/signals/fetch-json.ts";
import { messageLocation } from "../../src/features/web/admin/context.ts";
import type { DatabaseConnection } from "../../src/infrastructure/database/connection.ts";
import type { Router } from "../../src/infrastructure/http/router.ts";
import { createLogger } from "../../src/infrastructure/logging.ts";

const ORIGIN = "http://127.0.0.1:3000";

class CapturedResponse extends EventEmitter {
  status = 200;
  headers: Record<string, string> = {};
  chunks: string[] = [];
  setHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }
  writeHead(status: number, headers: Record<string, string>): void {
    this.status = status;
    Object.assign(this.headers, headers);
  }
  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
  end(chunk?: string): void {
    if (chunk !== undefined) this.chunks.push(chunk);
  }
  destroy(): void {}
}

/**
 * A real application on `database`, signed in, with helpers for pages and actions. Pass a
 * `secretKey` for pages that store credentials (outbound destinations).
 */
/** What an Admin action answers: where to go, or why it refused. */
interface ActionReply {
  readonly path: string;
  readonly notice?: string;
  readonly revision?: string | number;
  /** Its own message when something was saved but needs attention. */
  readonly error?:
    | string
    | {
        readonly code: string;
        readonly message: string;
        readonly fields?: Readonly<Record<string, string>>;
        readonly current?: unknown;
        readonly revision?: string | number;
      };
}

/** Everything the database holds, as one text, bytes included, except the tables named. */
export function storedRows(database: DatabaseConnection, except: readonly string[] = []): string {
  const tables = database
    .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all();
  const readable = (value: unknown) => (Buffer.isBuffer(value) ? value.toString("latin1") : value);
  return JSON.stringify(
    tables
      .filter(({ name }) => !except.includes(name))
      .map(({ name }) => [
        name,
        database
          .prepare<[], Record<string, unknown>>(`SELECT * FROM "${name}"`)
          .all()
          .map((row) => Object.values(row).map(readable)),
      ]),
  );
}

export async function adminApp(
  context: TestContext,
  database: DatabaseConnection,
  options: {
    readonly existingLogin?: { session: string; csrfToken: string };
    readonly secretKey?: string;
    readonly fetchJson?: FetchJson;
    readonly mqttListenMs?: number;
    readonly createOutboundRuntime?: NonNullable<CreateApplicationOptions["createOutboundRuntime"]>;
  } = {},
) {
  const auth = createAuthService(database, { canonicalOrigin: ORIGIN });
  if (!options.existingLogin) await auth.setPin("1234");
  const login = options.existingLogin ?? (await auth.authenticate("1234"));
  assert.ok(login.session);
  assert.ok(login.csrfToken);
  const logs: string[] = [];
  let router: Pick<Router, "handle"> | undefined;
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      shutdownGraceMs: 100,
      canonicalExternalOrigin: ORIGIN,
      ...(options.secretKey === undefined ? {} : { secretKey: options.secretKey }),
    },
    // Never the network: without its own fake device, a test reads this one.
    fetchJson:
      options.fetchJson ?? (() => Promise.resolve({ text: '{"liters":12.5,"door":"closed"}' })),
    ...(options.mqttListenMs === undefined ? {} : { mqttListenMs: options.mqttListenMs }),
    logger: createLogger({ sink: (line) => logs.push(line) }),
    ...(options.createOutboundRuntime === undefined
      ? {}
      : { createOutboundRuntime: options.createOutboundRuntime }),
    openDatabase: () => database,
    createHttpServer: (options) => {
      router = options.router;
      return {
        start: () => Promise.resolve({ address: "127.0.0.1", family: "IPv4", port: 0 }),
        stop: () => Promise.resolve(),
      };
    },
  });
  context.after(() => application.stop());
  await application.start();
  assert.ok(router);
  const route = router;
  async function open(path: string) {
    const input = Object.assign(Readable.from([]), {
      method: "GET",
      url: path,
      socket: { remoteAddress: "127.0.0.1" },
      headers: { cookie: `tapboard_admin_session=${login.session!}`, origin: ORIGIN },
    });
    const response = new CapturedResponse();
    await route.handle(input as IncomingMessage, response as unknown as ServerResponse);
    return response;
  }
  /** An Admin JSON API call, signed in. */
  async function api(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const input = Object.assign(
      Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
      {
        method,
        url: path,
        socket: { remoteAddress: "127.0.0.1" },
        headers: {
          cookie: `tapboard_admin_session=${login.session!}; tapboard_admin_csrf=${login.csrfToken!}`,
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": login.csrfToken!,
          "x-tapboard-workspace": "live",
          "idempotency-key": randomUUID(),
          ...headers,
        },
      },
    );
    const response = new CapturedResponse();
    await route.handle(input as unknown as IncomingMessage, response as unknown as ServerResponse);
    return {
      status: response.status,
      body: response.chunks.join(""),
      headers: response.headers,
    };
  }
  /** What a page that was just opened sends along: the revision of its record. */
  function revision(path: string): { updatedAt?: string } {
    const [, table, id] =
      /^\/admin\/(taps|fills|kegs|beverages)\/([0-9a-f-]{36})\/(?!tastings)[^/]+$/u.exec(path) ??
      [];
    if (table === undefined) return {};
    const row = database
      .prepare<[string], { updatedAt: string }>(
        `SELECT updated_at AS updatedAt FROM ${table} WHERE id = ?`,
      )
      .get(id!);
    return { ...row };
  }
  /**
   * A form as its Admin page sends it. `/admin/taps/:id/move` answers at
   * `/api/admin/taps/:id/actions/move`; an address of its own is given in full.
   */
  async function act(
    path: string,
    values: Record<string, string>,
  ): Promise<{ status: number; body: ActionReply }> {
    const address = path.startsWith("/api/")
      ? path
      : "/api" + path.replace(/\/([^/]+)$/u, "/actions/$1");
    const reply = await api("POST", address, { ...revision(path), ...values });
    return { status: reply.status, body: JSON.parse(reply.body) as ActionReply };
  }
  return {
    /** What the application logged, one JSON text for each entry. */
    logs,
    async stopForRestart() {
      await application.stop();
      return { session: login.session!, csrfToken: login.csrfToken! };
    },
    /** Any request as a device sends it, without the Admin session. */
    async request(
      method: string,
      path: string,
      options: { headers?: Record<string, string>; body?: string } = {},
    ): Promise<{
      status: number;
      body: string;
      location: string | undefined;
      headers: Record<string, string>;
    }> {
      const input = Object.assign(
        Readable.from(options.body === undefined ? [] : [Buffer.from(options.body)]),
        {
          method,
          url: path,
          socket: { remoteAddress: "127.0.0.1" },
          headers: options.headers ?? {},
        },
      );
      const response = new CapturedResponse();
      await route.handle(input as IncomingMessage, response as unknown as ServerResponse);
      return {
        status: response.status,
        body: response.chunks.join(""),
        location: response.headers.location,
        headers: response.headers,
      };
    },
    api,
    act,
    /** What an open display hears from now on, one text for each live event. */
    async publicEvents(): Promise<string[]> {
      const { chunks } = await open("/api/public/events");
      chunks.length = 0;
      return chunks;
    },
    async get(path: string): Promise<string> {
      const response = await open(path);
      assert.equal(response.status, 200, path);
      return response.chunks.join("");
    },
    /** Where a GET leads: the address of its redirect. */
    async redirect(path: string): Promise<string> {
      const response = await open(path);
      assert.equal(response.status, 303, path);
      return response.headers.location ?? "";
    },
    /** Sends a form that is accepted. Where it leads, and the notice or error it shows there. */
    async post(path: string, values: Record<string, string>): Promise<string> {
      const { status, body } = await act(path, values);
      assert.equal(status, 200, `${path} ${JSON.stringify(body)}`);
      return typeof body.error === "string"
        ? messageLocation(body.path, "error", body.error)
        : messageLocation(body.path, "notice", body.notice ?? "");
    },
    /** Sends a form that is refused. Why, and the fields it names. */
    async refused(path: string, values: Record<string, string>) {
      const { status, body } = await act(path, values);
      assert.ok(status >= 400 && typeof body.error === "object", `${path} answered ${status}`);
      return { status, ...body.error };
    },
  };
}
