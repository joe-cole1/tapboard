import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { TestContext } from "node:test";

import { createApplication, type CreateApplicationOptions } from "../../src/application.ts";
import { createAuthService } from "../../src/features/auth/service.ts";
import type { FetchJson } from "../../src/features/signals/fetch-json.ts";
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
 * A real application on `database`, signed in, with GET and form-POST helpers. Pass a
 * `secretKey` for pages that store credentials (outbound destinations).
 */
export async function adminApp(
  context: TestContext,
  database: DatabaseConnection,
  options: {
    readonly legacyTapPages?: boolean;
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
  let router: Pick<Router, "handle"> | undefined;
  const application = createApplication({
    legacyTapPages: options.legacyTapPages ?? true,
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
    logger: createLogger({ sink: () => undefined }),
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
  async function send(path: string, values?: Record<string, string>) {
    const body =
      values === undefined
        ? ""
        : new URLSearchParams({ _csrf: login.csrfToken!, ...values }).toString();
    const input = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      method: values === undefined ? "GET" : "POST",
      url: path,
      socket: { remoteAddress: "127.0.0.1" },
      headers: {
        cookie: `tapboard_admin_session=${login.session!}`,
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
      },
    });
    const response = new CapturedResponse();
    await route.handle(input as IncomingMessage, response as unknown as ServerResponse);
    return response;
  }
  return {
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
    /** An Admin JSON API call, signed in. */
    async api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const input = Object.assign(
        Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
        {
          method,
          url: path,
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
      await route.handle(
        input as unknown as IncomingMessage,
        response as unknown as ServerResponse,
      );
      return { status: response.status, body: response.chunks.join("") };
    },
    /** A page a form post answers with, instead of a redirect. */
    async submit(path: string, values: Record<string, string>) {
      const response = await send(path, values);
      return {
        status: response.status,
        body: response.chunks.join(""),
        location: response.headers.location,
      };
    },
    async get(path: string): Promise<string> {
      const response = await send(path);
      assert.equal(response.status, 200, path);
      return response.chunks.join("");
    },
    /** Where a GET leads: the address of its redirect. */
    async redirect(path: string): Promise<string> {
      const response = await send(path);
      assert.equal(response.status, 303, path);
      return response.headers.location ?? "";
    },
    async post(path: string, values: Record<string, string>): Promise<string> {
      const response = await send(path, values);
      assert.equal(response.status, 303, path);
      return response.headers.location ?? "";
    },
    /** A live save, as admin-autosave.js sends it: JSON with the CSRF token in a header. */
    async autosave(
      path: string,
      values: Record<string, string>,
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const input = Object.assign(Readable.from([Buffer.from(JSON.stringify(values))]), {
        method: "POST",
        url: path,
        headers: {
          cookie: `tapboard_admin_session=${login.session!}`,
          origin: ORIGIN,
          accept: "application/json",
          "content-type": "application/json",
          "x-csrf-token": login.csrfToken!,
          "x-tapboard-enhancement": "autosave",
        },
      });
      const response = new CapturedResponse();
      await route.handle(
        input as unknown as IncomingMessage,
        response as unknown as ServerResponse,
      );
      return {
        status: response.status,
        body: JSON.parse(response.chunks.join("")) as Record<string, unknown>,
      };
    },
  };
}
