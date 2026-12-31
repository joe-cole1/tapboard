import assert from "node:assert/strict";
import type { DefaultThemeView, DisplaySummaryView } from "../src/shared/web/admin-display.ts";
import type { ActivityView, RetentionView, SystemView } from "../src/shared/web/admin-system.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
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

function post(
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

function location(response: Response): URL {
  assert.equal(response.status, 303);
  const value = response.headers.get("location");
  assert.ok(value);
  return new URL(value, ORIGIN);
}

function assertRejected(response: Response, message?: RegExp, page = "/admin/system"): void {
  const redirect = location(response);
  assert.equal(redirect.pathname, page);
  assert.ok(redirect.searchParams.has("error"));
  assert.equal(redirect.searchParams.has("notice"), false);
  if (message !== undefined) assert.match(redirect.searchParams.get("error") ?? "", message);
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
    assertRejected(
      await post(f, "/admin/system/calculation", calculation, browser, options),
      /authorized/u,
      // Nobody is signed in: the sign-in page says why, and leads back.
      options.cookie === null ? "/admin/login" : "/admin/system",
    );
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
    assertRejected(
      await post(f, path, { ...fields, unsupported: "must-not-be-used" }, browser),
      /unsupported field/u,
      page,
    );
    assert.deepEqual(settings(f), baseline);
    assert.equal(activityCount(f), auditCount);
    assert.deepEqual(f.auth.getCredentialStatus(), credential);
    assert.ok(f.auth.validateSession(browser.token));
    assert.ok(f.auth.validateSession(other.token));
  }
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
  assert.equal((await post(f, "/admin/system/pin", pin, browser)).status, 404);
});

void test("invalid retention horizons reject every setting atomically while valid saves persist", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const baseline = settings(f);
  const count = activityCount(f);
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
    assertRejected(
      await post(f, "/admin/logs/retention", invalid, browser),
      undefined,
      "/admin/logs/retention",
    );
    assert.deepEqual(settings(f), baseline);
    assert.equal(activityCount(f), count);
  }
  const saved = await post(f, "/admin/logs/retention", valid, browser);
  assert.equal(location(saved).pathname, "/admin/logs/retention");
  assert.ok(location(saved).searchParams.has("notice"));
  const { values } = await view<RetentionView>(f, "/admin/logs/retention", browser);
  for (const [name, value] of Object.entries(valid)) assert.equal(String(values[name]), value);
  assert.ok(activityCount(f) > count);
});

void test("valid calculation defaults save through the real System form and survive a fresh read", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const count = activityCount(f);
  const response = await post(
    f,
    "/admin/system/calculation",
    { units: "us", fallbackFg: "1.012", servingSizeMl: "12.5" },
    browser,
  );
  assert.ok(location(response).searchParams.has("notice"));
  const { calculation } = await system(f, browser);
  assert.deepEqual([calculation.fallbackFg, calculation.servingSize], ["1.012", "12.5"]);
  assert.ok(activityCount(f) > count);
  const repeated = await post(
    f,
    "/admin/system/calculation",
    {
      units: "us",
      fallbackFg: calculation.fallbackFg,
      servingSizeMl: calculation.servingSize,
    },
    browser,
  );
  assert.ok(location(repeated).searchParams.has("notice"));
  assert.deepEqual((await system(f, browser)).calculation, calculation);
});

void test("System session-policy forms enforce expected revision and keep the saved policy on conflict", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const expectedRevision = String((await system(f, browser)).sessions.revision);
  const first = await post(
    f,
    "/admin/system/session-policy",
    {
      inactivityMinutes: "120",
      absoluteMinutes: "240",
      expectedRevision,
    },
    browser,
  );
  assert.ok(location(first).searchParams.has("notice"));
  const saved = f.auth.getSessionPolicy();
  assert.equal(saved.revision, Number(expectedRevision) + 1);
  assert.equal(saved.inactivityMs, 120 * 60_000);
  assert.equal(saved.absoluteMs, 240 * 60_000);
  const count = activityCount(f);
  const stale = await post(
    f,
    "/admin/system/session-policy",
    {
      inactivityMinutes: "180",
      absoluteMinutes: "360",
      expectedRevision,
    },
    browser,
  );
  assertRejected(stale, /concurrently/u);
  assert.deepEqual(f.auth.getSessionPolicy(), saved);
  assert.equal(activityCount(f), count);
  assert.deepEqual((await system(f, browser)).sessions, {
    revision: saved.revision,
    inactivityMinutes: "120",
    absoluteMinutes: "240",
  });
});

void test("System session-policy minute forms round-trip whole milliseconds and reject genuinely fractional milliseconds", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const initial = (await system(f, browser)).sessions;
  const saved = await post(
    f,
    "/admin/system/session-policy",
    {
      inactivityMinutes: String(61_337 / 60_000),
      absoluteMinutes: String(123_457 / 60_000),
      expectedRevision: String(initial.revision),
    },
    browser,
  );
  assert.ok(location(saved).searchParams.has("notice"));
  assert.equal(f.auth.getSessionPolicy().inactivityMs, 61_337);
  assert.equal(f.auth.getSessionPolicy().absoluteMs, 123_457);
  const { revision, ...minutes } = (await system(f, browser)).sessions;
  const rendered = { ...minutes, expectedRevision: String(revision) };
  const policy = f.auth.getSessionPolicy();
  const count = activityCount(f);
  const roundTrip = await post(f, "/admin/system/session-policy", rendered, browser);
  assert.ok(location(roundTrip).searchParams.has("notice"));
  assert.deepEqual(f.auth.getSessionPolicy(), policy);
  assert.equal(activityCount(f), count);

  const decimal = await post(
    f,
    "/admin/system/session-policy",
    { ...rendered, inactivityMinutes: "1.001" },
    browser,
  );
  assert.ok(location(decimal).searchParams.has("notice"));
  const exact = f.auth.getSessionPolicy();
  assert.equal(exact.inactivityMs, 60_060);
  assert.equal(exact.absoluteMs, 123_457);
  assert.equal(exact.revision, policy.revision + 1);
  const exactCount = activityCount(f);
  for (const invalid of [
    { inactivityMinutes: "1.000001", absoluteMinutes: rendered.absoluteMinutes },
    { inactivityMinutes: "1.001", absoluteMinutes: "2.000001" },
  ]) {
    assertRejected(
      await post(
        f,
        "/admin/system/session-policy",
        { ...invalid, expectedRevision: String(exact.revision) },
        browser,
      ),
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
  assertRejected(
    await post(f, `/admin/logs/sessions/${selected.id}/revoke`, {}, current),
    undefined,
    "/admin/logs/sessions",
  );
  assert.ok(f.auth.validateSession(selected.token));
  const selectedResult = await post(
    f,
    `/admin/logs/sessions/${selected.id}/revoke`,
    { confirm: "revoke" },
    current,
  );
  assert.equal(location(selectedResult).pathname, "/admin/logs/sessions");
  await assertSignedOut(f, selected);
  assert.equal((await get(f, "/admin/system", current)).status, 200);
  assert.equal((await get(f, "/admin/system", other)).status, 200);
  const audit = readActivities(f.database).find(
    (row) => row.entityId === selected.id && row.action === "session_revoked",
  );
  assert.equal(audit?.sessionId, current.id);
  assert.equal(audit?.entityType, "admin_session");
  const selfResult = await post(
    f,
    `/admin/logs/sessions/${current.id}/revoke`,
    { confirm: "revoke" },
    current,
  );
  assert.equal(location(selfResult).pathname, "/admin/login");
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
  const saved = await post(
    f,
    "/admin/system/session-policy",
    {
      inactivityMinutes: "120",
      absoluteMinutes: "180",
      expectedRevision: String(simulationPage.sessions.revision),
    },
    current,
  );
  assert.ok(location(saved).searchParams.has("notice"));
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
    location(
      await post(f, `/admin/logs/sessions/${selected.id}/revoke`, { confirm: "revoke" }, current),
    ).pathname,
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
  const expectedDisplayRevision = String((await system(f, browser)).units.revision);
  const saved = await post(
    f,
    "/admin/system/units",
    { expectedDisplayRevision, unitSystem: "metric", showServingTemperature: "true" },
    browser,
  );
  assert.ok(location(saved).searchParams.has("notice"));
  const { units } = await system(f, browser);
  assert.deepEqual([units.unitSystem, units.showServingTemperature], ["metric", true]);
  assert.equal((await displaySummary(f, browser)).theme, "Modern Dark");

  // A stale revision is refused and keeps the saved values.
  assertRejected(
    await post(
      f,
      "/admin/system/units",
      { expectedDisplayRevision, unitSystem: "us", showServingTemperature: "true" },
      browser,
    ),
  );
  assert.equal((await system(f, browser)).units.unitSystem, "metric");
});

void test("Default theme autosave leaves units and serving temperature to System (#226)", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const { revision } = (await system(f, browser)).units;
  await post(
    f,
    "/admin/system/units",
    {
      expectedDisplayRevision: String(revision),
      unitSystem: "metric",
      showServingTemperature: "true",
    },
    browser,
  );
  const { look } = await defaultTheme(f, browser);
  const autosaved = await fetch(`${f.base}/admin/display/shared`, {
    method: "POST",
    redirect: "manual",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-tapboard-enhancement": "autosave",
      "x-csrf-token": browser.csrf,
      cookie: browser.cookie,
      origin: ORIGIN,
    },
    body: JSON.stringify({
      expectedRevision: String(look.revision),
      tapboardName: "Autosaved Tapboard",
      theme: "warm_pub",
      font: "rye",
      accent: "amber",
      layoutMode: "scroll",
    }),
  });
  assert.equal(autosaved.status, 200);
  const { units } = await system(f, browser);
  assert.deepEqual([units.unitSystem, units.showServingTemperature], ["metric", true]);
  assert.equal((await displaySummary(f, browser)).theme, "Warm Pub");
});

void test("Default theme saves a custom accent and leaves units to System", async (context) => {
  const f = await fixture(context);
  const browser = await login(f);
  const { revision } = (await system(f, browser)).units;
  await post(
    f,
    "/admin/system/units",
    {
      expectedDisplayRevision: String(revision),
      unitSystem: "metric",
    },
    browser,
  );

  // Every choice is on the page (admin-display.spec.ts), and Units stay on System.
  const view = await defaultTheme(f, browser);
  assert.ok(view.themes.some(({ value }) => value === "warm_pub"));
  assert.ok(view.fonts.some(({ value }) => value === "rye"));
  assert.ok(view.accents.every(({ value }) => value !== "custom"));
  assert.equal("unitSystem" in view.look, false);

  const saved = await post(
    f,
    "/admin/display/shared",
    {
      expectedRevision: String(view.look.revision),
      tapboardName: "Tapboard",
      theme: "warm_pub",
      font: "rye",
      accent: "custom",
      accentCustom: "#3A7BD5",
      layoutMode: "scroll",
    },
    browser,
  );
  const redirect = location(saved);
  assert.equal(redirect.pathname, "/admin/display/shared");
  assert.ok(redirect.searchParams.has("notice"));
  assert.deepEqual(await displaySummary(f, browser), {
    tapboardName: "Tapboard",
    theme: "Warm Pub",
    accent: "#3a7bd5",
    font: "Rye",
  });
  assert.equal((await system(f, browser)).units.unitSystem, "metric");
});
