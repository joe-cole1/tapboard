import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { TapDetailView, TapListView, TapSwapView } from "../src/shared/web/admin-taps.ts";
import { adminApp } from "./fixtures/admin-app.ts";

void test("Tap shells and projections keep list order, filters, return paths and Mystery privacy", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const beverage = createBeverageService(database).createCustomBeverage({
    name: "Hidden preview beer",
  });
  const keg = createKegService(database).createKeg({ kegNumber: 8, capacityMl: 19000 });
  const fill = createFillService(database).createFill({
    beverageId: beverage.beverage.id,
    kegId: keg.id,
  });
  taps.createTap({ tapNumber: 10, name: "Patio" });
  const tap = taps.createTap({ tapNumber: 2, name: "Mystery porch" });
  taps.createTap({ tapNumber: 5, name: "Inside", enabled: false });
  taps.assignFill(tap.id, { fillId: fill.id, mystery: true });
  const admin = await adminApp(context, database, { legacyTapPages: false });

  const path = "/admin/taps?state=unassigned&q=Patio&page=2";
  const signedOut = await admin.request("GET", path);
  assert.equal(new URL(signedOut.location!, "http://localhost").searchParams.get("next"), path);
  assert.equal((await admin.request("GET", "/api/admin/taps/views/list")).status, 401);
  assert.match(await admin.get(path), /data-area="admin"/u);
  const list = async (query = "") => {
    const response = await admin.api("GET", "/api/admin/taps/views/list" + query);
    assert.equal(response.status, 200);
    return JSON.parse(response.body) as TapListView;
  };
  assert.deepEqual(
    (await list()).taps.map((row) => row.tapNumber),
    [2, 5, 10],
  );
  assert.deepEqual(
    (await list("?state=unassigned&q=patio&page=2")).taps.map((row) => row.tapNumber),
    [10],
  );
  assert.deepEqual(
    (await list("?state=disabled")).taps.map((row) => row.tapNumber),
    [5],
  );
  const response = await admin.api("GET", `/api/admin/taps/${tap.id}/view`);
  const view = JSON.parse(response.body) as TapDetailView;
  assert.equal(view.tab, "card");
  assert.equal(view.tap.publicPreview?.title, "Mystery Tap");
  assert.doesNotMatch(JSON.stringify(view.tap.publicPreview), /Hidden preview beer|Mystery porch/u);
  const guest = await admin.request("GET", "/t/2");
  assert.equal(guest.status, 302);
  assert.equal(guest.location, `/taps/${tap.id}/story?tag=1`);
  assert.equal(
    (
      await admin.api("GET", "/api/admin/taps/views/list", undefined, {
        "x-tapboard-workspace": "simulation",
      })
    ).status,
    409,
  );
});

void test("Swap rejects no eligible keg, ignores an ineligible next choice and replays a committed swap", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const tap = taps.createTap({ tapNumber: 1 });
  const other = taps.createTap({ tapNumber: 2 });
  const beers = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database);
  const fill = (kegNumber: number) =>
    fills.createFill({
      beverageId: beers.createCustomBeverage({ name: `Beer ${kegNumber}` }).beverage.id,
      kegId: kegs.createKeg({ kegNumber, capacityMl: 19000 }).id,
    });
  const ineligible = fill(1);
  taps.assignFill(other.id, { fillId: ineligible.id });
  const admin = await adminApp(context, database);
  const path = `/api/admin/taps/${tap.id}/swap`;
  const view = async () =>
    JSON.parse((await admin.api("GET", path + "?next=" + ineligible.id)).body) as TapSwapView;
  assert.deepEqual((await view()).waiting, []);
  assert.ok((await admin.api("POST", path, { current: "", next: ineligible.id })).status >= 400);
  assert.equal(taps.getTap(tap.id).activeAssignment, null);

  const first = fill(2);
  taps.assignFill(tap.id, { fillId: first.id });
  const next = fills.markOnDeck(fill(3).id);
  assert.deepEqual(
    (await view()).waiting.map(({ id, chosen }) => [id, chosen]),
    [[next.id, true]],
  );
  const body = { current: first.id, next: next.id, lineCleaned: "true", confirmKick: "true" };
  const headers = { "idempotency-key": randomUUID() };
  const result = await admin.api("POST", path, body, headers);
  assert.equal(result.status, 200, result.body);
  assert.deepEqual(await admin.api("POST", path, body, headers), result);
  assert.equal(taps.getTap(tap.id).activeAssignment?.fillId, next.id);
  assert.equal(fills.getFill(first.id).state, "ended");
  assert.equal((await admin.api("POST", path, body)).status, 409);
});

void test("Tap maintenance is scoped, validates input and records a retried action once", async (context) => {
  const database = openDatabase(":memory:");
  const tap = createTapService(database).createTap({ tapNumber: 4 });
  const admin = await adminApp(context, database);
  const path = `/api/admin/taps/${tap.id}`;
  const headers = { "idempotency-key": randomUUID() };
  const data = { maintenanceType: "inspection", notes: "Check seal" };
  const wrong = await admin.api("POST", path + "/actions/maintenance", data, {
    ...headers,
    "x-tapboard-workspace": "simulation",
  });
  assert.equal(wrong.status, 409);
  const result = await admin.api("POST", path + "/actions/maintenance", data, headers);
  assert.equal(result.status, 200, result.body);
  assert.deepEqual(await admin.api("POST", path + "/actions/maintenance", data, headers), result);
  const response = await admin.api("GET", path + "/view/maintenance");
  const view = JSON.parse(response.body) as TapDetailView;
  assert.equal(view.tab, "maintenance");
  assert.deepEqual(
    view.tap.maintenance.records.map(({ typeLabel }) => typeLabel),
    ["Inspection"],
  );
});
