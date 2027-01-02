import assert from "node:assert/strict";
import test from "node:test";
import type { AdminOverview, AdminPage, ApiError } from "../src/shared/web/admin.ts";
import type { Bootstrap } from "../src/shared/web/bootstrap.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";

function shell(html: string): Bootstrap<AdminPage> {
  const match = /<script type="application\/json" id="tapboard-bootstrap">([^<]*)<\/script>/u.exec(
    html,
  );
  assert.ok(match);
  return JSON.parse(match[1]!) as Bootstrap<AdminPage>;
}

void test("Home and the bookmarked Overview use the authenticated shell without embedding inventory", async (context) => {
  const admin = await adminApp(context, openDatabase(":memory:"));
  const bookmark = "/admin/overview?tab=old&tab=two&q=with%20spaces";
  for (const path of ["/admin", bookmark]) {
    const guest = await admin.request("GET", path);
    assert.equal(guest.status, 303);
    assert.equal(
      guest.location,
      path === "/admin" ? "/admin/login" : `/admin/login?next=${encodeURIComponent(bookmark)}`,
    );
    assert.deepEqual(shell(await admin.get(path)).data, { page: "admin", siteName: "Tapboard" });
  }
});

void test("the overview API requires a session, checks workspace, and projects empty inventory", async (context) => {
  const admin = await adminApp(context, openDatabase(":memory:"));
  const path = "/api/admin/overview";
  const guest = await admin.request("GET", path);
  assert.equal(guest.status, 401);
  assert.equal(guest.headers["cache-control"], "no-store");
  assert.equal((JSON.parse(guest.body) as { error: ApiError }).error.code, "auth.unauthorized");

  const stale = await admin.api("GET", path, undefined, { "x-tapboard-workspace": "simulation" });
  assert.equal(stale.status, 409);
  assert.equal((JSON.parse(stale.body) as { error: ApiError }).error.code, "workspace.mismatch");

  const result = await admin.api("GET", path);
  assert.equal(result.status, 200);
  const overview = JSON.parse(result.body) as AdminOverview;
  assert.equal(overview.health, "empty");
  assert.deepEqual(overview.taps, []);
  assert.deepEqual(overview.attention, []);
  assert.deepEqual(overview.connectivity, { label: "Nothing connected yet", tone: "muted" });
  assert.deepEqual(
    overview.kegRoom.map(({ value }) => value),
    [0, 0, 0, 0],
  );
  assert.deepEqual(
    overview.connections.map(({ href, value }) => [href, value]),
    [
      ["/admin/connections?status=working", 0],
      ["/admin/connections?status=attention", 0],
    ],
  );
});

void test("Overview names what needs attention on which Tap, and a retired Tap says so", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const [porch, patio] = ["Porch", "Patio"].map((name, index) =>
    taps.createTap({ tapNumber: index + 3, name }),
  );
  const old = taps.createTap({ tapNumber: 5, name: "Cellar" });
  taps.retireTap(old.id);
  const admin = await adminApp(context, database);
  database.execute("DELETE FROM health_check_state");
  for (const [tap, state, severity] of [
    [porch!, "active", "warning"],
    [patio!, "degraded", "info"],
    [old, "active", "critical"],
  ] as const)
    database
      .prepare(
        `INSERT INTO health_check_state (tap_id, check_id, state, severity, reason_code, revision, evaluated_at, updated_at)
         VALUES (?, 'low_keg', ?, ?, NULL, 1, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z')`,
      )
      .run(tap.id, state, severity);
  const { body } = await admin.api("GET", "/api/admin/overview");
  const overview = JSON.parse(body) as AdminOverview;
  assert.deepEqual(
    overview.attention.map(({ title, badge, checksLabel }) => [title, badge.label, checksLabel]),
    [
      ["Tap 3 — Porch", "Warning", "Low keg level"],
      ["Tap 4 — Patio", "Needs attention", "Low keg level"],
    ],
  );
  const retired = overview.taps.find(({ title }) => title === "Tap 5 — Cellar");
  assert.equal(retired?.badge.label, "Retired");
});

void test("background overview reads leave the session inactivity timestamp alone", async (context) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(context, db);
  const before = new Date(Date.now() - 600_000).toISOString();
  db.prepare("UPDATE admin_sessions SET last_used_at = ?").run(before);
  const result = await admin.api("GET", "/api/admin/overview");
  assert.equal(result.status, 200);
  assert.equal(
    db.prepare<[], { last_used_at: string }>("SELECT last_used_at FROM admin_sessions").get()
      ?.last_used_at,
    before,
  );
});

void test("unknown Admin pages redirect guests and keep an HTTP 404 for signed-in requests", async (context) => {
  const admin = await adminApp(context, openDatabase(":memory:"));
  const page = "/admin/missing?view=1";
  const guest = await admin.request("GET", page);
  assert.equal(guest.status, 303);
  assert.equal(guest.location, `/admin/login?next=${encodeURIComponent(page)}`);
  const signedIn = await admin.api("GET", page);
  assert.equal(signedIn.status, 404);
  assert.deepEqual(shell(signedIn.body).data.issue, { kind: "not-found" });
  const json = await admin.api("GET", "/api/admin/missing");
  assert.equal(json.status, 404);
  assert.equal((JSON.parse(json.body) as { error: ApiError }).error.code, "http.not_found");
});
