import assert from "node:assert/strict";
import test from "node:test";

import type { ApiError } from "../src/shared/web/admin.ts";
import type { ConnectionView } from "../src/shared/web/admin-connections.ts";
import type { ConnectorDependencies } from "../src/features/connectors/registry.ts";
import { ConnectionService } from "../src/features/connectors/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { registerWebRoutes, type WebRouteDependencies } from "../src/features/web/routes.ts";
import { HttpServer } from "../src/infrastructure/http/server.ts";
import { Router } from "../src/infrastructure/http/router.ts";
import { createRenderer } from "../src/infrastructure/rendering/renderer.ts";
import { ApplicationError } from "../src/shared/errors.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import { NO_EQUIPMENT } from "./fixtures/equipment.ts";

const origin = "http://localhost:3000";
const cookie = "tapboard_admin_session=" + "s".repeat(43);
const sentinel = "PRIVATE_EXCEPTION_TOKEN";
const csrf = "PRIVATE_CSRF_TOKEN";

void test("Admin errors authenticate before parsing, preserve statuses and correlate sanitized logs", async (t) => {
  const logs: string[] = [];
  const logger = createLogger({ sink: (line) => logs.push(line) });
  let error: unknown = new ApplicationError({
    category: "unavailable",
    code: "secrets.not_configured",
    clientMessage: "Configure TAPBOARD_SECRET_KEY on the server.",
  });
  let calls = 0;
  let pageFails = false;
  let results: unknown[] = [];
  let connectionState = "unknown";
  let secretsReadable = false;
  const settings = {
    revision: 1,
    tapboardName: "Tapboard",
    theme: "dark",
    font: "system",
    accent: "amber",
    timeZone: "UTC",
  };
  const dependencies = {
    router: new Router(logger),
    logger,
    canonicalOrigin: origin,
    renderer: createRenderer(),
    authService: {
      authenticateSession: (token: string) =>
        token === "s".repeat(43) ? { id: "admin" } : undefined,
      validateSession: (token: string) => (token === "s".repeat(43) ? { id: "admin" } : undefined),
      authorizeCookieMutation: (input: {
        cookieHeader?: string;
        originHeader?: string;
        csrfHeader?: string;
      }) =>
        input.cookieHeader === cookie && input.originHeader === origin && input.csrfHeader === csrf
          ? { id: "admin" }
          : undefined,
    },
    displayService: {
      getSettings: () => settings,
      updateSettings: () => {
        calls++;
        throw error;
      },
    },
    beverageService: {
      setBrewfatherAccount: () => {
        calls++;
        throw error;
      },
      syncBrewfather: () => Promise.resolve(results),
      getBrewfatherStatus: () => {
        if (pageFails) throw error;
        return {
          configured: true,
          account: { id: "default", enabled: true, discoveryStatuses: [], updatedAt: "" },
          apiKeyConfigured: true,
          connectionState,
          totalCandidates: 0,
          totalLinkedBeverages: 0,
          links: { refreshed: 0, waiting: 0, failed: 0, oldestRefreshAt: null },
          lastDataUpdateAt: null,
          credentialStorage: { configured: secretsReadable, available: secretsReadable, count: 0 },
        };
      },
    },
    telemetryService: {
      createSource: () => {
        calls++;
        return { source: { name: "Sensor" }, initialToken: sentinel };
      },
      rotateSourceKey: () => {
        calls++;
        return { source: { name: "Sensor" }, replacementToken: sentinel };
      },
    },
  } as unknown as WebRouteDependencies;
  const connectionService = new ConnectionService({
    ...dependencies,
    readKeyService: { list: () => [] },
    maintenanceKeyService: { list: () => [] },
    equipmentService: NO_EQUIPMENT,
    telemetryService: { listSources: () => [], listTapInputs: () => new Map() },
    tapService: { listTaps: () => [] },
    outboundService: { list: () => [] },
    database: openDatabase(":memory:"),
  } as unknown as ConnectorDependencies);
  const get = connectionService.get.bind(connectionService);
  Object.assign(dependencies, {
    connectionService: Object.assign(connectionService, {
      get: (id: string) => (id === "source" ? { connectorId: "tapboard-telemetry" } : get(id)),
    }),
  });
  registerWebRoutes(dependencies);
  const server = new HttpServer({ router: dependencies.router, logger, shutdownGraceMs: 250 });
  t.after(() => server.stop());
  const address = await server.start("127.0.0.1", 0);
  const base = `http://127.0.0.1:${address.port}`;
  const post = (path: string, body = `_csrf=${csrf}`, authenticated = true) =>
    fetch(base + path, {
      method: "POST",
      redirect: "manual",
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
        ...(authenticated ? { cookie } : {}),
      },
      body,
    });
  /** An action as its page sends it. */
  const act = (path: string, values: Record<string, string>, extra: Record<string, string> = {}) =>
    fetch(`${base}/api/admin/${path}`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "x-csrf-token": csrf,
        "x-tapboard-workspace": "live",
        "content-type": "application/json",
        ...extra,
      },
      body: JSON.stringify(values),
    });
  const location = (response: Response) =>
    decodeURIComponent(response.headers.get("location") ?? "");

  let response = await post("/admin/connections/brewfather/account", `_csrf=${csrf}&userId=brewer`);
  assert.match(location(response), /Configure TAPBOARD_SECRET_KEY/);
  assert.match(location(response), /Reference:/);
  assert.equal(logs.length, 1);
  response = await post("/admin/connections/brewfather/account", "%ZZ", false);
  assert.match(location(response), /could not be authorized/);
  assert.doesNotMatch(location(response), /TAPBOARD_SECRET_KEY/);
  assert.equal(calls, 1);
  response = await post("/admin/connections/brewfather/account", "_csrf=wrong");
  assert.equal(calls, 1);
  assert.match(location(response), /could not be authorized/);

  for (const [category, status] of [
    ["unavailable", 503],
    ["internal", 500],
    ["not_found", 404],
    ["too_large", 413],
    ["validation", 422],
    ["conflict", 409],
  ] as const) {
    error = new ApplicationError({
      category,
      code: `fixture.${category}`,
      clientMessage: "Safe fixture failure.",
    });
    response = await fetch(base + "/admin/display/shared", {
      method: "POST",
      headers: {
        cookie,
        origin,
        "x-csrf-token": csrf,
        "content-type": "application/json",
        accept: "application/json",
        "x-tapboard-enhancement": "autosave",
      },
      body: JSON.stringify({ expectedRevision: "1", tapboardName: "Tapboard" }),
    });
    assert.equal(response.status, status, category);
    const body = (await response.json()) as {
      message: string;
      fields?: unknown;
      current?: unknown;
      revision?: unknown;
    };
    assert.match(body.message, /Safe fixture failure/);
    if (category === "validation")
      assert.deepEqual(body, {
        message: "Safe fixture failure.",
        fields: { _form: "Safe fixture failure." },
      });
    if (category === "conflict")
      // The current settings come back in the form's shape, never the stored row.
      assert.deepEqual(body, {
        message: "Safe fixture failure.",
        current: { tapboardName: "Tapboard", theme: "dark", font: "system", accent: "amber" },
        revision: 1,
      });
    response = await act("display/actions/shared", { updatedAt: "0", tapboardName: "Tapboard" });
    assert.equal(response.status, category === "validation" ? 400 : status, category);
    const { error: refusal } = (await response.json()) as { error: ApiError };
    assert.match(refusal.message, /Safe fixture failure/);
    assert.equal(refusal.code, `fixture.${category}`);
    if (category === "conflict")
      assert.deepEqual(
        [refusal.current, refusal.revision],
        [{ tapboardName: "Tapboard", theme: "dark", font: "system", accent: "amber" }, 1],
      );
  }

  error = new Error(sentinel);
  const autosaveLogsBefore = logs.length;
  const markers = [
    sentinel,
    "PRIVATE_STACK_MARKER",
    "PRIVATE_BODY_MARKER",
    "PRIVATE_COOKIE_MARKER",
    "PRIVATE_CSRF_MARKER",
    "PRIVATE_AUTHORIZATION_MARKER",
  ];
  (error as Error).stack = "PRIVATE_STACK_MARKER";
  response = await fetch(base + "/admin/display/shared", {
    method: "POST",
    headers: {
      cookie,
      origin,
      "x-csrf-token": csrf,
      "content-type": "application/json",
      accept: "application/json",
      "x-tapboard-enhancement": "autosave",
      authorization: "Bearer PRIVATE_AUTHORIZATION_MARKER",
      "x-private-cookie": "PRIVATE_COOKIE_MARKER",
      "x-private-csrf": "PRIVATE_CSRF_MARKER",
    },
    body: JSON.stringify({ expectedRevision: "1", tapboardName: "PRIVATE_BODY_MARKER" }),
  });
  assert.equal(response.status, 500);
  const unexpected = (await response.json()) as {
    message: string;
    code: string;
    reference: string;
  };
  assert.match(
    unexpected.reference,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
  );
  assert.deepEqual(unexpected, {
    message: `The autosave could not be completed. Reference: ${unexpected.reference}.`,
    code: "internal.unexpected",
    reference: unexpected.reference,
  });
  assert.equal(logs.length, autosaveLogsBefore + 1);
  const event = JSON.parse(logs[autosaveLogsBefore]!) as {
    context: { operation: string; reference: string };
  };
  assert.equal(event.context.operation, "admin.autosave");
  assert.equal(event.context.reference, unexpected.reference);
  for (const marker of [...markers, cookie, csrf]) {
    assert.equal(JSON.stringify(unexpected).includes(marker), false, marker);
    assert.equal(logs[autosaveLogsBefore]!.includes(marker), false, marker);
  }
  const beforeAction = logs.length;
  response = await act(
    "display/actions/shared",
    { updatedAt: "1", tapboardName: "PRIVATE_BODY_MARKER" },
    {
      authorization: "Bearer PRIVATE_AUTHORIZATION_MARKER",
      "x-private-cookie": "PRIVATE_COOKIE_MARKER",
      "x-private-csrf": "PRIVATE_CSRF_MARKER",
    },
  );
  assert.equal(response.status, 500);
  const answer = await response.text();
  assert.equal(logs.length, beforeAction + 1);
  const { reference } = (JSON.parse(logs.at(-1)!) as { context: { reference: string } }).context;
  assert.deepEqual(JSON.parse(answer), {
    error: {
      code: "internal.unexpected",
      message: `An unexpected error occurred. Reference: ${reference}.`,
    },
  });
  for (const marker of [...markers, cookie, csrf]) {
    assert.equal(answer.includes(marker), false, marker);
    assert.equal(logs.at(-1)!.includes(marker), false, marker);
  }
  const prior = logs.length;
  response = await post("/admin/connections/brewfather/account", `_csrf=${csrf}&userId=brewer`);
  assert.match(location(response), /The change could not be completed.*Reference:/);
  assert.doesNotMatch(location(response), new RegExp(sentinel));
  assert.equal(logs.length, prior + 1);
  assert.doesNotMatch(logs.join("\n"), new RegExp(sentinel));
  pageFails = true;
  response = await fetch(base + "/admin/connections/default", { headers: { cookie } });
  assert.equal(response.status, 500);
  assert.match(await response.text(), /Admin page could not be loaded.*Reference:/);
  error = new ApplicationError({
    category: "unavailable",
    code: "fixture.page_unavailable",
    clientMessage: "The integration is unavailable.",
  });
  response = await fetch(base + "/admin/connections/default", { headers: { cookie } });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /The integration is unavailable/);
  response = await fetch(base + "/api/admin/connections/default/view", { headers: { cookie } });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /The integration is unavailable/);
  response = await fetch(base + "/admin/connections/default", { redirect: "manual" });
  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get("location"),
    "/admin/login?next=%2Fadmin%2Fconnections%2Fdefault",
  );
  pageFails = false;

  const sync = async () => (await act("connections/brewfather/actions/sync", {})).text();
  let synced = await sync();
  assert.match(synced, /was not verified/);
  assert.doesNotMatch(synced, /refresh completed/);
  results = [
    {
      error: sentinel,
      linkedErrors: 1,
      failures: [
        {
          category: "unavailable",
          code: "brewfather.rate_limited",
          message: "Try again later.",
          providerStatus: 429,
          retryAfterMs: 1000,
        },
      ],
    },
  ];
  synced = await sync();
  assert.match(synced, /refresh incomplete/);
  assert.doesNotMatch(synced, new RegExp(sentinel));
  results = [{ connectionVerified: true, linkedErrors: 0 }];
  assert.match(await sync(), /refresh completed/);

  // Without its secret key Tapboard can't sign in, whatever the last refresh said.
  const shown = async () => {
    const page = await fetch(base + "/api/admin/connections/default/view", {
      headers: { cookie },
    });
    assert.equal(page.status, 200);
    return (await page.json()) as ConnectionView;
  };
  const unreadable = await shown();
  assert.equal(unreadable.badge.label, "Needs attention");
  assert.equal(unreadable.brewfather?.canStoreSecrets, false);
  secretsReadable = true;
  for (const [state, label] of [
    ["unknown", "Waiting for first data"],
    ["healthy", "Working"],
    ["partial", "Needs attention"],
    ["disconnected", "Needs attention"],
  ]) {
    connectionState = state!;
    const page = await shown();
    assert.equal(page.badge.label, label);
    assert.equal(page.brewfather?.canStoreSecrets, true);
  }
});
