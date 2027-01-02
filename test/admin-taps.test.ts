import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService, TapService } from "../src/features/taps/service.ts";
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
  const admin = await adminApp(context, database);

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
  const preview = JSON.stringify(view.tap.publicPreview);
  for (const hidden of ["Hidden preview beer", "Mystery porch", tap.id, fill.id])
    assert.ok(!preview.includes(hidden), hidden);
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

void test("a Mystery beer's preview never names it, also when its settings can't be read", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database);
  const put = (tapNumber: number, name: string, style: string, mystery: boolean) => {
    const beverageId = beverages.createCustomBeverage({ name, style }).beverage.id;
    const kegId = kegs.createKeg({ kegNumber: tapNumber, capacityMl: 19_000 }).id;
    const tap = taps.createTap({ tapNumber });
    taps.assignFill(tap.id, { fillId: fills.createFill({ beverageId, kegId }).id, mystery });
    return tap.id;
  };
  // A beer may be called "Mystery Tap" without being one.
  const open = put(1, "Mystery Tap", "Open Style", false);
  const hidden = put(2, "Secret Stout", "Secret Style", true);
  const admin = await adminApp(context, database);
  const preview = async (id: string) => {
    const { body } = await admin.api("GET", `/api/admin/taps/${id}/view`);
    const view = JSON.parse(body) as TapDetailView;
    assert.equal(view.tab, "card");
    return view.tap.publicPreview;
  };
  const shown = await preview(open);
  assert.deepEqual([shown?.title, shown?.style], ["Mystery Tap", "Open Style"]);
  assert.match(shown!.accessibleLabel ?? "", /Mystery Tap/u);
  const redacted = await preview(hidden);
  assert.equal(redacted?.title, "Mystery Tap");
  assert.doesNotMatch(JSON.stringify(redacted), /Secret/u);

  // The card itself reads these settings first. The page reads them last, to know that it must
  // hide more; when only that read fails, the card isn't shown.
  const mystery = taps.getAssignmentMystery(hidden);
  let [reads, failing] = [0, 0];
  context.mock.method(TapService.prototype, "getAssignmentMystery", () => {
    reads += 1;
    if (reads === failing) throw new Error("The Mystery settings can't be read.");
    return mystery;
  });
  assert.equal((await preview(hidden))?.title, "Mystery Tap");
  failing = reads * 2;
  assert.equal(await preview(hidden), null);
  assert.equal(reads, failing);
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

void test("every Tap save moves the revision, so a form opened before it can't overwrite it", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const { beverage } = createBeverageService(database).createCustomBeverage({ name: "Revised" });
  const keg = createKegService(database).createKeg({ kegNumber: 3, capacityMl: 19_000 });
  const fill = createFillService(database).createFill({ beverageId: beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 6 });
  taps.assignFill(tap.id, { fillId: fill.id });
  const admin = await adminApp(context, database);
  const revision = () => taps.getTap(tap.id).updatedAt;
  const act = (action: string, values: Record<string, string>, updatedAt: string) =>
    admin.api("POST", `/api/admin/taps/${tap.id}/actions/${action}`, { ...values, updatedAt });
  const source = await admin.api("POST", "/api/admin/telemetry/sources", { name: "Scale" });
  const { id } = (JSON.parse(source.body) as { source: { id: string } }).source;
  const noSource = { levelSourceId: "", conditionSourceId: "", flowSourceId: "" };
  const second = {
    ...noSource,
    levelSourceId: id,
    levelSourceId2: "",
  };
  const saves: readonly (readonly [string, Record<string, string>, Record<string, string>])[] = [
    ["mystery", { enabled: "true", revealStyle: "true" }, { enabled: "false" }],
    ["authority", second, noSource],
    [
      "detector-config",
      { "detector.minimumPourMl": "2", units: "us" },
      { "detector.minimumPourMl": "3", units: "us" },
    ],
    [
      "health-config",
      { "health.low_keg.fixedThresholdMl": "64", units: "us" },
      { "health.low_keg.fixedThresholdMl": "32", units: "us" },
    ],
  ];
  for (const [action, mine, theirs] of saves) {
    const opened = revision();
    await new Promise((resolve) => setTimeout(resolve, 2));
    const saved = await act(action, mine, opened);
    assert.equal(saved.status, 200, `${action}: ${saved.body}`);
    assert.notEqual(revision(), opened, `${action} moves the revision`);
    const answered = (JSON.parse(saved.body) as { revision?: string }).revision;
    if (answered !== undefined) assert.equal(answered, revision(), action);
    const stale = await act(action, theirs, opened);
    assert.equal(stale.status, 409, `${action}: ${stale.body}`);
    assert.equal(
      (JSON.parse(stale.body) as { error: { code: string } }).error.code,
      "tap.stale_revision",
      action,
    );
  }
  assert.equal(taps.getAssignmentMystery(tap.id).enabled, true);

  // A refused save of the Tap's details learns all of them.
  const late = await act("update", { tapNumber: "9", enabled: "true", units: "us" }, "2020-01-01");
  assert.equal(late.status, 409, late.body);
  assert.deepEqual((JSON.parse(late.body) as { error: { current: unknown } }).error.current, {
    tapNumber: 6,
    name: null,
    enabled: true,
    gasType: null,
    servingPressureKpa: null,
    lineLengthMm: null,
    lineDiameterMm: null,
    notes: null,
    updatedAt: revision(),
  });

  // The Filled Keg page changes the same Mystery setting, so it moves the revision too.
  const opened = revision();
  await new Promise((resolve) => setTimeout(resolve, 2));
  await admin.post(`/admin/fills/${fill.id}/mystery`, { mystery: "false" });
  assert.equal((await act("mystery", { enabled: "true" }, opened)).status, 409);
  assert.equal(taps.getAssignmentMystery(tap.id).enabled, false);
});

void test("putting a keg on, taking it off, moving it and resetting its level move the revision", async (context) => {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const beverages = createBeverageService(database);
  const fills = createFillService(database, { assignmentPort: taps.asFillAssignmentPort() });
  const [first, second] = [1, 2].map((kegNumber) => {
    const { beverage } = beverages.createCustomBeverage({ name: `Beer ${kegNumber}` });
    const keg = createKegService(database).createKeg({ kegNumber, capacityMl: 19_000 });
    return fills.createFill({ beverageId: beverage.id, kegId: keg.id });
  });
  const tap = taps.createTap({ tapNumber: 6 });
  const other = taps.createTap({ tapNumber: 7 });
  const admin = await adminApp(context, database);
  const revision = (id = tap.id) => taps.getTap(id).updatedAt;
  const act = async (action: string, values: Record<string, string>, updatedAt = revision()) => {
    const path = `/api/admin/taps/${tap.id}/actions/${action}`;
    return (await admin.api("POST", path, { ...values, updatedAt })).status;
  };
  const onTap = (id = tap.id) => taps.getTap(id).activeAssignment?.fillId;
  /** A page opened before `change` can neither take the keg off nor reset its level. */
  const moves = async (what: string, change: () => unknown, ids = [tap.id]) => {
    const opened = ids.map((id) => [id, revision(id)] as const);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const status = await change();
    if (typeof status === "number") assert.equal(status, 200, what);
    for (const [id, before] of opened) assert.notEqual(revision(id), before, what);
    const keg = onTap();
    for (const action of ["unassign", "rebaseline"])
      assert.equal(await act(action, {}, opened[0]![1]), 409, `${action} after ${what}`);
    assert.equal(onTap(), keg, what);
  };

  await moves("a first keg", () => act("assign", { fillId: first!.id }));
  await moves("a level reset", () => act("rebaseline", {}));
  await moves("taking it off", () => act("unassign", {}));
  await moves("another keg", () => act("assign", { fillId: second!.id }));
  await moves("a move away", () => act("move", { targetTapId: other.id }), [tap.id, other.id]);
  assert.deepEqual([onTap(), onTap(other.id)], [undefined, second!.id]);
  // Its first keg moves a Tap's revision by itself, so this goes to one that had a keg before.
  await moves("a move back", () => taps.moveFill({ fillId: second!.id }, { targetTapId: tap.id }), [
    tap.id,
    other.id,
  ]);
  assert.equal(onTap(), second!.id);
  await moves("taking that off", () => act("unassign", {}));
  await moves("a keg put back", () => act("assign", { fillId: first!.id }));
  await moves("the end of its keg", () =>
    admin.post(`/admin/fills/${first!.id}/kick`, { confirmKick: "true" }),
  );
  assert.equal(onTap(), undefined);

  await moves("its own card", () => act("display", { showAbv: "hide" }));
  const same = revision();
  assert.equal(await act("display", { showAbv: "hide" }), 200);
  assert.equal(revision(), same, "a save that changes nothing");
  await moves("the shared card", () => act("display", { showAbv: "inherit" }));
});
