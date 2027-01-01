import assert from "node:assert/strict";
import type { DefaultThemeView, DisplaySummaryView } from "../src/shared/web/admin-display.ts";
import type { ActivityView, RetentionView, SystemView } from "../src/shared/web/admin-system.ts";
import type { ApiError } from "../src/shared/web/admin.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createApplication } from "../src/application.ts";
import { appendActivity, readActivities } from "../src/features/activity/index.ts";
import { createAuthService, type AuthService } from "../src/features/auth/index.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import {
  ADMIN_CSRF_COOKIE,
  ADMIN_SESSION_COOKIE,
} from "../src/infrastructure/http/security/cookie.ts";
import { createLogger } from "../src/infrastructure/logging.ts";

const ORIGIN = "http://tapboard.test";
const PRIVATE_NOTE = "PRIVATE_SYSTEM_ACTIVITY_NOTE";
const PRIVATE_ENDPOINT = "https://system-private.invalid/PRIVATE_ENDPOINT";
const PRIVATE_ACTOR = "PRIVATE_SYSTEM_ACTIVITY_ACTOR";
const PRIVATE_SESSION = "PRIVATE_SYSTEM_ACTIVITY_SESSION";
const PRIVATE_ENTITY = "PRIVATE_SYSTEM_ACTIVITY_ENTITY";

interface Fixture {
  readonly base: string;
  readonly databasePath: string;
  readonly database: DatabaseConnection;
  readonly auth: AuthService;
  readonly logs: readonly string[];
}

interface AdminBrowser {
  readonly cookie: string;
  readonly csrf: string;
  readonly token: string;
  readonly id: string;
}

async function fixture(context: TestContext): Promise<Fixture> {
  const directory = mkdtempSync("/tmp/tapboard-system-web-");
  const databasePath = join(directory, "PRIVATE_SYSTEM_DATABASE.sqlite3");
  const database = openDatabase(databasePath);
  const auth = createAuthService(database, { canonicalOrigin: ORIGIN });
  await auth.resetOperatorPin("1234");
  const logs: string[] = [];
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath,
      shutdownGraceMs: 100,
      canonicalExternalOrigin: ORIGIN,
      trustedProxies: [],
      sessionInactivityMs: 86_400_000,
      sessionAbsoluteMs: 86_400_000,
    },
    logger: createLogger({ sink: (line) => logs.push(line) }),
  });
  context.after(async () => {
    try {
      await application.stop();
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const address = await application.start();
  return {
    base: `http://127.0.0.1:${address.port}`,
    databasePath,
    database,
    auth,
    logs,
  };
}

function browserFromResponse(f: Fixture, response: Response): AdminBrowser {
  const cookies = new Map<string, string>();
  for (const value of response.headers.getSetCookie()) {
    const pair = value.split(";", 1)[0];
    assert.ok(pair);
    const separator = pair.indexOf("=");
    cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
  const token = cookies.get(ADMIN_SESSION_COOKIE);
  const csrf = cookies.get(ADMIN_CSRF_COOKIE);
  assert.ok(token && csrf, "successful login/switch must set both authentication cookies");
  const current = f.auth.validateSession(token);
  assert.ok(current, "the normal authentication authority must recognize the session");
  return {
    cookie: `${ADMIN_SESSION_COOKIE}=${token}; ${ADMIN_CSRF_COOKIE}=${csrf}`,
    csrf,
    token,
    id: current.id,
  };
}

async function login(f: Fixture, pin = "1234"): Promise<AdminBrowser> {
  const response = await fetch(`${f.base}/admin/login`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pin }),
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/admin");
  return browserFromResponse(f, response);
}

function get(f: Fixture, path: string, browser?: AdminBrowser): Promise<Response> {
  return fetch(`${f.base}${path}`, {
    redirect: "manual",
    ...(browser === undefined ? {} : { headers: { cookie: browser.cookie } }),
  });
}

/** A form of a page from before the update. PR 5 removes these. */
function postForm(
  f: Fixture,
  path: string,
  fields: Readonly<Record<string, string>>,
  browser: AdminBrowser,
  options: {
    readonly origin?: string | null;
    readonly csrf?: string | null;
    readonly cookie?: null;
  } = {},
): Promise<Response> {
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  const csrf = options.csrf === undefined ? browser.csrf : options.csrf;
  return fetch(`${f.base}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(options.cookie === null ? {} : { cookie: browser.cookie }),
      ...(origin === null ? {} : { origin }),
    },
    body: new URLSearchParams({ ...fields, ...(csrf === null ? {} : { _csrf: csrf }) }),
  });
}

/** An action of a page, as the console sends it. */
function act(
  f: Fixture,
  path: string,
  fields: Readonly<Record<string, string>>,
  browser: AdminBrowser,
  { workspace = "live", ...headers }: Readonly<Record<string, string>> = {},
): Promise<Response> {
  return fetch(`${f.base}/api/admin/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: browser.cookie,
      origin: ORIGIN,
      "x-csrf-token": browser.csrf,
      "x-tapboard-workspace": workspace,
      "idempotency-key": randomUUID(),
      ...headers,
    },
    body: JSON.stringify(fields),
  });
}

/** What the page at an Admin address reads. */
async function view<View>(f: Fixture, path: string, browser: AdminBrowser): Promise<View> {
  const response = await get(f, adminViewPath(path)!, browser);
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return (await response.json()) as View;
}
const system = (f: Fixture, browser: AdminBrowser) => view<SystemView>(f, "/admin/system", browser);
const retentionView = (f: Fixture, browser: AdminBrowser) =>
  view<RetentionView>(f, "/admin/logs/retention", browser);

function location(response: Response): URL {
  assert.equal(response.status, 303);
  const value = response.headers.get("location");
  assert.ok(value);
  return new URL(value, ORIGIN);
}

function assertFormRejected(response: Response, message: RegExp, page = "/admin/system"): void {
  const redirect = location(response);
  assert.equal(redirect.pathname, page);
  assert.ok(redirect.searchParams.has("error"));
  assert.equal(redirect.searchParams.has("notice"), false);
  assert.match(redirect.searchParams.get("error") ?? "", message);
}

/** Where a saved form leads, which also has something to say. */
async function saved(response: Promise<Response>): Promise<string> {
  const { status, text } = await response.then(async (reply) => ({
    status: reply.status,
    text: await reply.text(),
  }));
  assert.equal(status, 200, text);
  const { path, notice } = JSON.parse(text) as { path: string; notice?: string };
  assert.ok(notice);
  return path;
}

async function refused(response: Promise<Response>, status: number, message = /./u): Promise<void> {
  const reply = await response;
  assert.equal(reply.status, status);
  const { error } = (await reply.json()) as { error: ApiError };
  assert.match(error.message, message);
}

function settings(f: Fixture): unknown[] {
  return [
    "beverage_settings",
    "forecast_settings",
    "activity_retention",
    "telemetry_settings",
    "outbox_retention",
    "auth_session_settings",
  ].map((table) => f.database.prepare<[], Record<string, unknown>>(`SELECT * FROM ${table}`).get());
}

function activityCount(f: Fixture): number {
  return f.database
    .prepare<[], { count: number }>("SELECT count(*) AS count FROM activity_log")
    .get()!.count;
}

async function assertSignedOut(f: Fixture, browser: AdminBrowser): Promise<void> {
  const response = await get(f, "/admin/system", browser);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/admin/login?next=%2Fadmin%2Fsystem");
  assert.equal(f.auth.validateSession(browser.token), undefined);
}

void test("System and Logs are authenticated, with bounded Activity pagination and private diagnostics", async (context) => {
  const f = await fixture(context);
  for (const page of [
    "/admin/system",
    "/admin/logs",
    "/admin/logs/sessions",
    "/admin/logs/retention",
  ]) {
    const anonymous = await get(f, page);
    assert.equal(anonymous.status, 303);
    assert.equal(
      anonymous.headers.get("location"),
      `/admin/login?next=${encodeURIComponent(page)}`,
    );
    assert.equal((await get(f, adminViewPath(page)!)).status, 401);
  }
  const now = Date.now();
  for (let index = 0; index < 55; index += 1) {
    appendActivity(f.database, {
      category: "domain",
      action: "transition",
      actorType: "admin",
      actorId: PRIVATE_ACTOR,
      sessionId: PRIVATE_SESSION,
      entityType: index === 0 ? PRIVATE_ENTITY : "tap",
      entityId: PRIVATE_ENDPOINT,
      details: { note: PRIVATE_NOTE },
      occurredAt: new Date(now + index).toISOString(),
    });
  }
  const browser = await login(f);
  assert.equal((await get(f, "/admin/system", browser)).status, 200);
  const systemView = await system(f, browser);
  assert.deepEqual(systemView.status.map(({ label }) => label).slice(0, 2), [
    "Version",
    "Database version",
  ]);
  assert.ok(systemView.records.some(({ label }) => label === "Activity log entries"));
  const first = await view<ActivityView>(f, "/admin/logs?category=domain", browser);
  for (const privateValue of [
    PRIVATE_NOTE,
    PRIVATE_ENDPOINT,
    PRIVATE_ACTOR,
    PRIVATE_SESSION,
    PRIVATE_ENTITY,
    "PRIVATE_SYSTEM_DATABASE.sqlite3",
    f.databasePath,
    browser.token,
  ]) {
    for (const page of [systemView, first]) {
      assert.ok(
        !JSON.stringify(page).includes(privateValue),
        "System and Logs must exclude private metadata and session tokens",
      );
    }
  }
  assert.doesNotMatch(
    JSON.stringify([systemView, first]),
    /session_digest|csrf_digest|details_json/u,
  );
  const times = ({ items }: ActivityView) => items.map(({ occurredAt }) => occurredAt);
  assert.equal(first.items.length, 50);
  assert.equal(first.latestHref, null);
  assert.ok(first.olderHref);
  const olderUrl = new URL(first.olderHref, ORIGIN);
  assert.equal(olderUrl.pathname, "/admin/logs");
  assert.equal(olderUrl.searchParams.get("category"), "domain");
  assert.ok(olderUrl.searchParams.get("cursor"));
  const second = await view<ActivityView>(f, first.olderHref, browser);
  assert.equal(second.items.length, 5);
  assert.equal(second.olderHref, null);
  assert.equal(second.latestHref, "/admin/logs?category=domain");
  assert.equal(new Set([...times(first), ...times(second)]).size, 55);
  assert.ok(!JSON.stringify(second).includes(PRIVATE_ENTITY));
  for (const query of ["?category=unsupported", "?cursor=not-a-valid-cursor"]) {
    const invalid = await get(f, adminViewPath(`/admin/logs${query}`)!, browser);
    assert.equal(invalid.status, 400);
  }
  const publicHtml = await (await get(f, "/")).text();
  assert.ok(!publicHtml.includes(PRIVATE_NOTE));
  assert.ok(!publicHtml.includes("Stored records"));
});

void test("System rejects Origin/CSRF failures and unsupported form fields without mutation", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const other = await login(f);
  const baseline = settings(f);
  const auditCount = activityCount(f);
  const credential = f.auth.getCredentialStatus();
  const calculation = { fallbackFg: "1.020", servingSizeMl: "300" };
  for (const options of [
    { origin: null },
    { origin: "http://other.invalid" },
    { origin: "null" },
    { csrf: null },
    { csrf: "invalid" },
    { cookie: null },
  ]) {
    assertFormRejected(
      await postForm(f, "/admin/system/calculation", calculation, browser, options),
      /authorized/u,
      // Nobody is signed in: the sign-in page says why, and leads back.
      options.cookie === null ? "/admin/login" : "/admin/system",
    );
    assert.deepEqual(settings(f), baseline);
    assert.equal(activityCount(f), auditCount);
  }
  for (const [headers, status] of [
    [{ origin: "http://other.invalid" }, 403],
    [{ origin: "null" }, 403],
    [{ "x-csrf-token": "" }, 403],
    [{ "x-csrf-token": "invalid" }, 403],
    [{ cookie: "" }, 401],
  ] as const) {
    await refused(act(f, "system/actions/calculation", calculation, browser, headers), status);
    assert.deepEqual(settings(f), baseline);
    assert.equal(activityCount(f), auditCount);
  }
  const attempts: readonly [string, Record<string, string>, string?][] = [
    ["/admin/system/calculation", calculation],
    [
      "/admin/logs/retention",
      {
        activityDays: "14",
        rawSeconds: "300",
        receiptSeconds: "3600",
        reconnectSeconds: "60",
        outboxDays: "7",
      },
      "/admin/logs/retention",
    ],
    [
      "/admin/system/session-policy",
      { inactivityMinutes: "30", absoluteMinutes: "60", expectedRevision: "0" },
    ],
    [`/admin/logs/sessions/${other.id}/revoke`, { confirm: "revoke" }, "/admin/logs/sessions"],
  ];
  for (const [path, fields, page] of attempts) {
    assertFormRejected(
      await postForm(f, path, { ...fields, unsupported: "must-not-be-used" }, browser),
      /unsupported field/u,
      page,
    );
    assert.deepEqual(settings(f), baseline);
    assert.equal(activityCount(f), auditCount);
    assert.deepEqual(f.auth.getCredentialStatus(), credential);
    assert.ok(f.auth.validateSession(browser.token));
    assert.ok(f.auth.validateSession(other.token));
  }
  await refused(
    act(
      f,
      `logs/sessions/${other.id}/actions/revoke`,
      { confirm: "revoke", unsupported: "must-not-be-used" },
      browser,
    ),
    400,
    /unsupported field/u,
  );
  assert.ok(f.auth.validateSession(other.token));
  const pin = { currentPin: "1234", newPin: "2345", confirmPin: "2345" };
  for (const [fields, headers, status] of [
    [{ ...pin, unsupported: "must-not-be-used" }, {}, 400],
    [pin, { origin: "http://other.invalid" }, 403],
    [pin, { "x-csrf-token": "invalid" }, 403],
    [pin, { cookie: "" }, 401],
  ] as const) {
    const refused = await act(f, "system/actions/pin", fields, browser, headers);
    assert.equal(refused.status, status);
    assert.equal(activityCount(f), auditCount);
    assert.deepEqual(f.auth.getCredentialStatus(), credential);
  }
  // A PIN is never taken as a plain form, which could end up in an address or a log.
  assert.equal((await postForm(f, "/admin/system/pin", pin, browser)).status, 404);
});

void test("invalid retention horizons reject every setting atomically while valid saves persist", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const baseline = settings(f);
  const count = activityCount(f);
  const { revision: updatedAt } = await retentionView(f, browser);
  const valid = {
    activityDays: "14",
    rawSeconds: "0.25",
    receiptSeconds: "1",
    reconnectSeconds: "0.1",
    hourlyRollupDays: "7",
    dailyRollupDays: "90",
    outboxDays: "7",
  };
  for (const invalid of [
    { ...valid, rawSeconds: "2" },
    { ...valid, reconnectSeconds: "2" },
  ]) {
    await refused(act(f, "logs/actions/retention", { ...invalid, updatedAt }, browser), 400);
    assert.deepEqual(settings(f), baseline);
    assert.equal(activityCount(f), count);
  }
  assert.equal(
    await saved(act(f, "logs/actions/retention", { ...valid, updatedAt }, browser)),
    "/admin/logs/retention",
  );
  const { values } = await retentionView(f, browser);
  for (const [name, value] of Object.entries(valid)) assert.equal(String(values[name]), value);
  assert.ok(activityCount(f) > count);
});

void test("valid calculation defaults save from the System page and survive a fresh read", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const count = activityCount(f);
  const { revision } = (await system(f, browser)).calculation;
  const response = act(
    f,
    "system/actions/calculation",
    { updatedAt: revision, units: "us", fallbackFg: "1.012", servingSizeMl: "12.5" },
    browser,
  );
  await saved(response);
  const { calculation } = await system(f, browser);
  assert.deepEqual([calculation.fallbackFg, calculation.servingSize], ["1.012", "12.5"]);
  assert.ok(activityCount(f) > count);
  const repeated = act(
    f,
    "system/actions/calculation",
    {
      updatedAt: calculation.revision,
      units: "us",
      fallbackFg: calculation.fallbackFg,
      servingSizeMl: calculation.servingSize,
    },
    browser,
  );
  await saved(repeated);
  assert.deepEqual((await system(f, browser)).calculation, calculation);
});

void test("System session-policy forms enforce expected revision and keep the saved policy on conflict", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const updatedAt = String((await system(f, browser)).sessions.revision);
  const first = act(
    f,
    "system/actions/session-policy",
    {
      inactivityMinutes: "120",
      absoluteMinutes: "240",
      updatedAt,
    },
    browser,
  );
  await saved(first);
  const policy = f.auth.getSessionPolicy();
  assert.equal(policy.revision, Number(updatedAt) + 1);
  assert.equal(policy.inactivityMs, 120 * 60_000);
  assert.equal(policy.absoluteMs, 240 * 60_000);
  const count = activityCount(f);
  const stale = act(
    f,
    "system/actions/session-policy",
    {
      inactivityMinutes: "180",
      absoluteMinutes: "360",
      updatedAt,
    },
    browser,
  );
  await refused(stale, 409, /concurrently/u);
  assert.deepEqual(f.auth.getSessionPolicy(), policy);
  assert.equal(activityCount(f), count);
  assert.deepEqual((await system(f, browser)).sessions, {
    revision: policy.revision,
    inactivityMinutes: "120",
    absoluteMinutes: "240",
  });
});

void test("System session-policy minute forms round-trip whole milliseconds and reject genuinely fractional milliseconds", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const initial = (await system(f, browser)).sessions;
  const first = act(
    f,
    "system/actions/session-policy",
    {
      inactivityMinutes: String(61_337 / 60_000),
      absoluteMinutes: String(123_457 / 60_000),
      updatedAt: String(initial.revision),
    },
    browser,
  );
  await saved(first);
  assert.equal(f.auth.getSessionPolicy().inactivityMs, 61_337);
  assert.equal(f.auth.getSessionPolicy().absoluteMs, 123_457);
  const { revision, ...minutes } = (await system(f, browser)).sessions;
  const rendered = { ...minutes, updatedAt: String(revision) };
  const policy = f.auth.getSessionPolicy();
  const count = activityCount(f);
  const roundTrip = act(f, "system/actions/session-policy", rendered, browser);
  await saved(roundTrip);
  assert.deepEqual(f.auth.getSessionPolicy(), policy);
  assert.equal(activityCount(f), count);

  const decimal = act(
    f,
    "system/actions/session-policy",
    { ...rendered, inactivityMinutes: "1.001" },
    browser,
  );
  await saved(decimal);
  const exact = f.auth.getSessionPolicy();
  assert.equal(exact.inactivityMs, 60_060);
  assert.equal(exact.absoluteMs, 123_457);
  assert.equal(exact.revision, policy.revision + 1);
  const exactCount = activityCount(f);
  for (const invalid of [
    { inactivityMinutes: "1.000001", absoluteMinutes: rendered.absoluteMinutes },
    { inactivityMinutes: "1.001", absoluteMinutes: "2.000001" },
  ]) {
    await refused(
      act(
        f,
        "system/actions/session-policy",
        { ...invalid, updatedAt: String(exact.revision) },
        browser,
      ),
      400,
    );
    assert.deepEqual(f.auth.getSessionPolicy(), exact);
    assert.equal(activityCount(f), exactCount);
  }
});

void test("System revokes selected and current sessions without revoking other browsers", async (context) => {
  const f = await fixture(context);
  const current = await login(f);
  const selected = await login(f);
  const other = await login(f);
  await refused(act(f, `logs/sessions/${selected.id}/actions/revoke`, {}, current), 400);
  assert.ok(f.auth.validateSession(selected.token));
  const selectedResult = act(
    f,
    `logs/sessions/${selected.id}/actions/revoke`,
    { confirm: "revoke" },
    current,
  );
  assert.equal(await saved(selectedResult), "/admin/logs/sessions");
  await assertSignedOut(f, selected);
  assert.equal((await get(f, "/admin/system", current)).status, 200);
  assert.equal((await get(f, "/admin/system", other)).status, 200);
  const audit = readActivities(f.database).find(
    (row) => row.entityId === selected.id && row.action === "session_revoked",
  );
  assert.equal(audit?.sessionId, current.id);
  assert.equal(audit?.entityType, "admin_session");
  const selfResult = act(
    f,
    `logs/sessions/${current.id}/actions/revoke`,
    { confirm: "revoke" },
    current,
  );
  assert.equal(await saved(selfResult), "/admin/login");
  await assertSignedOut(f, current);
  assert.equal((await get(f, "/admin/system", other)).status, 200);
});

void test("changing the PIN through System revokes every previous session and never renders/logs PINs", async (context) => {
  const f = await fixture(context);
  const browsers = [await login(f), await login(f), await login(f)];
  const current = browsers[0]!;
  const baselineRevision = f.auth.getCredentialStatus().revision;
  const change = (fields: Readonly<Record<string, string>>) =>
    act(f, "system/actions/pin", fields, current);
  const mismatch = await change({ currentPin: "1234", newPin: "2345", confirmPin: "2346" });
  assert.equal(mismatch.status, 400);
  assert.match(await mismatch.text(), /The new PINs must match/u);
  const wrong = await change({ currentPin: "4321", newPin: "2345", confirmPin: "2345" });
  assert.equal(wrong.status, 400);
  assert.match(await wrong.text(), /The current PIN is wrong/u);
  assert.equal(f.auth.getCredentialStatus().revision, baselineRevision);
  const changed = await change({ currentPin: "1234", newPin: "2345", confirmPin: "2345" });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), {
    path: "/admin/login",
    notice: "PIN changed. Sign in again.",
  });
  assert.equal(f.auth.getCredentialStatus().revision, (baselineRevision ?? 0) + 1);
  for (const browser of browsers) await assertSignedOut(f, browser);
  // Its hash would give a four-digit PIN away, so nothing about the change waits for a retry.
  assert.equal(
    f.database
      .prepare<[], { count: number }>("SELECT count(*) AS count FROM admin_idempotency")
      .get()!.count,
    0,
  );
  const newBrowser = await login(f, "2345");
  assert.doesNotMatch(JSON.stringify(await system(f, newBrowser)), /"(?:1234|2345|4321)"/u);
  assert.doesNotMatch(f.logs.join("\n"), /1234|2345|4321/u);
  assert.doesNotMatch(JSON.stringify(readActivities(f.database)), /"(?:1234|2345|4321)"/u);
});

void test("System in Simulation uses normal authentication policy and revokes normal-authority sessions", async (context) => {
  const f = await fixture(context);
  let current = await login(f);
  const prior = await login(f);
  const enabled = await act(f, "workspace", { workspace: "simulation" }, current);
  assert.equal(enabled.status, 200);
  current = browserFromResponse(f, enabled);
  await assertSignedOut(f, prior);
  const simulationPage = await system(f, current);
  const first = act(
    f,
    "system/actions/session-policy",
    {
      inactivityMinutes: "120",
      absoluteMinutes: "180",
      updatedAt: String(simulationPage.sessions.revision),
    },
    current,
    { workspace: "simulation" },
  );
  await saved(first);
  assert.equal(f.auth.getSessionPolicy().inactivityMs, 120 * 60_000);
  assert.equal(f.auth.getSessionPolicy().absoluteMs, 180 * 60_000);
  const simulationDatabase = openDatabase(`${f.databasePath}.simulation.sqlite3`);
  try {
    assert.deepEqual(
      simulationDatabase
        .prepare<[], Record<string, unknown>>(
          "SELECT inactivity_ms, absolute_ms, revision FROM auth_session_settings WHERE id = 1",
        )
        .get(),
      {
        inactivity_ms: null,
        absolute_ms: null,
        revision: 0,
      },
    );
    assert.equal(
      simulationDatabase
        .prepare<[], { count: number }>("SELECT count(*) AS count FROM admin_sessions")
        .get()?.count,
      0,
    );
  } finally {
    simulationDatabase.close();
  }
  const selected = await login(f);
  assert.ok(f.auth.validateSession(selected.token));
  assert.equal(
    await saved(
      act(f, `logs/sessions/${selected.id}/actions/revoke`, { confirm: "revoke" }, current, {
        workspace: "simulation",
      }),
    ),
    "/admin/logs/sessions",
  );
  await assertSignedOut(f, selected);
  const disabled = await act(f, "workspace", { workspace: "live" }, current, {
    workspace: "simulation",
  });
  assert.equal(disabled.status, 200);
  current = browserFromResponse(f, disabled);
  assert.deepEqual((await system(f, current)).sessions, {
    revision: 1,
    inactivityMinutes: "120",
    absoluteMinutes: "180",
  });
});

const displaySummary = (f: Fixture, browser: AdminBrowser) =>
  view<DisplaySummaryView>(f, "/admin/display", browser);
const defaultTheme = (f: Fixture, browser: AdminBrowser) =>
  view<DefaultThemeView>(f, "/admin/display/shared", browser);

void test("System saves units and serving temperature without touching the default theme", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const updatedAt = String((await system(f, browser)).units.revision);
  const first = act(
    f,
    "system/actions/units",
    { updatedAt, unitSystem: "metric", showServingTemperature: "true" },
    browser,
  );
  await saved(first);
  const { units } = await system(f, browser);
  assert.deepEqual([units.unitSystem, units.showServingTemperature], ["metric", true]);
  assert.equal((await displaySummary(f, browser)).theme, "Modern Dark");

  // A stale revision is refused and keeps the saved values.
  await refused(
    act(
      f,
      "system/actions/units",
      { updatedAt, unitSystem: "us", showServingTemperature: "true" },
      browser,
    ),
    409,
  );
  assert.equal((await system(f, browser)).units.unitSystem, "metric");
});

void test("Default theme save leaves units and serving temperature to System (#226)", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const { revision } = (await system(f, browser)).units;
  await saved(
    act(
      f,
      "system/actions/units",
      {
        updatedAt: String(revision),
        unitSystem: "metric",
        showServingTemperature: "true",
      },
      browser,
    ),
  );
  const { look } = await defaultTheme(f, browser);
  await saved(
    act(
      f,
      "display/actions/shared",
      {
        updatedAt: String(look.revision),
        tapboardName: "Saved Tapboard",
        theme: "warm_pub",
        font: "rye",
        accent: "amber",
        layoutMode: "scroll",
      },
      browser,
    ),
  );
  const { units } = await system(f, browser);
  assert.deepEqual([units.unitSystem, units.showServingTemperature], ["metric", true]);
  assert.equal((await displaySummary(f, browser)).theme, "Warm Pub");
});

void test("Default theme saves a custom accent and leaves units to System", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const { revision } = (await system(f, browser)).units;
  await saved(
    act(
      f,
      "system/actions/units",
      {
        updatedAt: String(revision),
        unitSystem: "metric",
      },
      browser,
    ),
  );

  // Every choice is on the page (admin-display.spec.ts), and Units stay on System.
  const view = await defaultTheme(f, browser);
  assert.ok(view.themes.some(({ value }) => value === "warm_pub"));
  assert.ok(view.fonts.some(({ value }) => value === "rye"));
  assert.ok(view.accents.every(({ value }) => value !== "custom"));
  assert.equal("unitSystem" in view.look, false);

  const custom = act(
    f,
    "display/actions/shared",
    {
      updatedAt: String(view.look.revision),
      tapboardName: "Tapboard",
      theme: "warm_pub",
      font: "rye",
      accent: "custom",
      accentCustom: "#3A7BD5",
      layoutMode: "scroll",
    },
    browser,
  );
  assert.equal(await saved(custom), "/admin/display/shared");
  assert.deepEqual(await displaySummary(f, browser), {
    tapboardName: "Tapboard",
    theme: "Warm Pub",
    accent: "#3a7bd5",
    font: "Rye",
  });
  assert.equal((await system(f, browser)).units.unitSystem, "metric");
});
