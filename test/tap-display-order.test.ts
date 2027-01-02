import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { refreshDashboard } from "../client/public/data.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { MIGRATIONS } from "../src/infrastructure/database/migrations.ts";
import type { PublicDashboardView, PublicTapCardView } from "../src/shared/web/dashboard.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { defaultTheme } from "./fixtures/display-views.ts";

const ACTION = "/api/admin/display/actions/tap-order";

void test("schema 11 upgrades a schema 10 database without moving a Tap", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-tap-order-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "tapboard.sqlite3");
  const old = openDatabase(path, { migrations: MIGRATIONS.slice(0, 10) });
  const at = "2026-01-01T00:00:00.000Z";
  const insert = old.prepare<[string, number, number, string, string]>(
    "INSERT INTO taps (id, tap_number, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  const id = (tap: number) => `00000000-0000-4000-8000-00000000000${tap}`;
  for (const tap of [3, 1, 2]) insert.run(id(tap), tap, tap === 2 ? 0 : 1, at, at);
  const before = old.prepare("SELECT * FROM taps ORDER BY id").all();
  old.close();

  const upgraded = openDatabase(path);
  try {
    assert.deepEqual(
      upgraded.prepare("SELECT * FROM taps ORDER BY id").all(),
      before.map((row) => ({ ...(row as object), display_order: null })),
    );
    const taps = createTapService(upgraded);
    assert.deepEqual(taps.getDisplayOrder(), { tapIds: [id(1), id(2), id(3)], isCustom: false });
    assert.throws(() => upgraded.prepare("UPDATE taps SET display_order = 0").run(), /CHECK/u);
    assert.deepEqual(upgraded.pragma("foreign_key_check"), []);
  } finally {
    upgraded.close();
  }
});

void test("the Tap order moves the guest dashboard's cards and nothing else", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const [one, two, three] = [1, 2, 3].map((tapNumber) => taps.createTap({ tapNumber }).id) as [
    string,
    string,
    string,
  ];
  const admin = await adminApp(context, database);
  const guests = async () =>
    (
      JSON.parse((await admin.request("GET", "/api/public/dashboard")).body) as PublicDashboardView
    ).taps.map(({ tapNumber }) => tapNumber);
  const send = async (fields: Record<string, string>) =>
    admin.api("POST", ACTION, {
      updatedAt: (await defaultTheme(admin)).tapOrder.revision,
      ...fields,
    });
  assert.deepEqual(await guests(), [1, 2, 3]);

  // Tap 2 is hidden. Tap 3 moves up past it, and Tap 2 keeps the place it then has.
  taps.updateTap(two, { enabled: false });
  assert.equal((await send({ tapId: three, direction: "up" })).status, 200);
  assert.deepEqual(await guests(), [1, 3]);
  assert.equal((await send({ tapId: three, direction: "up" })).status, 200);
  assert.deepEqual(await guests(), [3, 1]);
  assert.equal((await send({ tapId: two, direction: "up" })).status, 200);
  taps.updateTap(two, { enabled: true });
  assert.deepEqual(await guests(), [3, 2, 1]);

  // The first Tap can't move up, a new one goes last, and a retired one leaves.
  assert.equal((await send({ tapId: three, direction: "up" })).status, 200);
  taps.createTap({ tapNumber: 4 });
  assert.deepEqual(await guests(), [3, 2, 1, 4]);
  assert.deepEqual((await defaultTheme(admin)).tapOrder, {
    revision: taps.getDisplayOrder().tapIds.join(),
    isCustom: true,
    taps: [3, 2, 1, 4].map((number, index) => ({
      id: taps.getDisplayOrder().tapIds[index],
      label: `Tap ${number}`,
      isHidden: false,
    })),
  });
  // Everything but the dashboard lists Taps by number.
  assert.deepEqual(
    taps.listTaps().map(({ tapNumber }) => tapNumber),
    [1, 2, 3, 4],
  );
  const listed = JSON.parse(await admin.get("/api/admin/taps/views/list")) as {
    taps: { id: string }[];
  };
  assert.deepEqual(
    listed.taps.map(({ id }) => id),
    taps.listTaps().map(({ id }) => id),
  );

  taps.retireTap(two);
  assert.deepEqual(await guests(), [3, 1, 4]);
  assert.equal((await send({ direction: "sideways", tapId: one })).status, 400);
  assert.equal((await send({ direction: "number" })).status, 200);
  assert.deepEqual(await guests(), [1, 3, 4]);
  assert.equal((await defaultTheme(admin)).tapOrder.isCustom, false);
});

void test("a move based on an older order is refused and answers with the order now", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const [one, two] = [1, 2].map((tapNumber) => taps.createTap({ tapNumber }).id) as [
    string,
    string,
  ];
  const admin = await adminApp(context, database);
  const { revision } = (await defaultTheme(admin)).tapOrder;
  const move = { updatedAt: revision, tapId: two, direction: "up" };
  const key = { "idempotency-key": "10000000-0000-4000-8000-000000000000" };
  const moved = await admin.api("POST", ACTION, move, key);
  assert.equal(moved.status, 200);
  // A quick second move starts from this answer, before the page has the new order.
  assert.equal((JSON.parse(moved.body) as { revision: string }).revision, [two, one].join());
  // The same press sent again, because its answer was lost, moves nothing twice.
  assert.equal((await admin.api("POST", ACTION, move, key)).status, 200);
  assert.deepEqual(taps.getDisplayOrder().tapIds, [two, one]);

  const stale = await admin.api("POST", ACTION, move);
  assert.equal(stale.status, 409);
  const { error } = JSON.parse(stale.body) as {
    error: { message: string; revision: string; current: { taps: { id: string }[] } };
  };
  assert.match(error.message, /changed on another device/u);
  assert.equal(error.revision, [two, one].join());
  assert.deepEqual(
    error.current.taps.map(({ id }) => id),
    [two, one],
  );
  assert.deepEqual(taps.getDisplayOrder().tapIds, [two, one]);
});

void test("a live change keeps the cards' order, and asks for it when a Tap is new or renumbered", async (context) => {
  const card = (id: string, tapNumber: number, tapName = id) =>
    ({ id, tapNumber, tapName }) as PublicTapCardView;
  const dashboard = {
    taps: [card("c", 3), card("a", 1), card("b", 2)],
  } as unknown as PublicDashboardView;
  const whole = { taps: [card("new", 9)] };
  let answers: Record<string, PublicTapCardView | null> = {};
  const asked: string[] = [];
  context.mock.method(globalThis, "fetch", (path: string) => {
    asked.push(path);
    const id = path.split("/taps/")[1];
    if (id === undefined) return Promise.resolve(Response.json(whole));
    const answer = answers[id];
    return Promise.resolve(answer ? Response.json(answer) : new Response(null, { status: 404 }));
  });
  const refresh = (ids: string[]) =>
    refreshDashboard(
      dashboard,
      new Map(ids.map((id) => ["tap:" + id, "tap.updated"] as const)),
      new AbortController().signal,
    );

  answers = { a: card("a", 1, "Renamed"), b: null };
  assert.deepEqual(await refresh(["a", "b"]), {
    taps: [card("c", 3), card("a", 1, "Renamed")],
  });
  assert.ok(!asked.includes("/api/public/dashboard"));
  answers = { d: card("d", 4) };
  assert.deepEqual(await refresh(["d"]), whole);
  answers = { a: card("a", 5) };
  assert.deepEqual(await refresh(["a"]), whole);
});
