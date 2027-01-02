import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { addKey, saveConnection } from "./fixtures/connection-views.ts";
import { keg, kegWeigh, newKeg } from "./fixtures/keg-room-views.ts";
import { tapScale, tapTab } from "./fixtures/tap-views.ts";

const LB = 453.59237;
/** Tap 1 has a keg on a webhook's scale; Tap 2 is free and has a telemetry scale. */
async function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const one = <T>(sql: string) => database.prepare<[], T>(sql).get()!;
  for (const tapNumber of ["1", "2"])
    await admin.post("/admin/taps/create", { tapNumber, enabled: "true", units: "us" });
  const tapId = (number: number) =>
    one<{ id: string }>(`SELECT id FROM taps WHERE tap_number = ${number}`).id;
  const kegs = createKegService(database);
  const full = kegs.createKeg({ kegNumber: 1, capacityMl: 18_927, currentTareG: 4_309 });
  const empty = kegs.createKeg({ kegNumber: 2, capacityMl: 18_927, currentTareG: 4_309 });
  await admin.post("/admin/beverages/create", { name: "Porter", beverageType: "beer" });
  const beverageId = one<{ id: string }>("SELECT id FROM beverages").id;
  await admin.post("/admin/fills/create", { beverageId, kegId: full.id });
  const fillId = one<{ id: string }>("SELECT id FROM fills").id;

  const { endpointUrl, href: webhook } = await addKey(admin, "json-webhook", {
    name: "Garage scale",
    keyPlace: "address",
  });
  const address = new URL(endpointUrl).pathname;
  const map = async (scale: string) => {
    const { status, said } = await saveConnection(admin, webhook, "mapping", {
      timeField: "",
      row_0_field: "w",
      row_0_is: "total_weight:kg",
      row_0_belongs: "tap:1",
      row_0_scale: scale,
    });
    assert.equal(status, 200, said);
  };
  await map("1");
  const { source, initialToken } = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  }).createSource({ name: "Bench scale" });
  await admin.post(`/admin/taps/${tapId(2)}/authority`, {
    levelSourceId: source.id,
    conditionSourceId: "",
    flowSourceId: "",
    updatedAt: one<{ at: string }>("SELECT updated_at AS at FROM taps WHERE tap_number = 2").at,
  });
  let sample = 0;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 3));
  return {
    admin,
    database,
    one,
    tapId,
    full,
    empty,
    fillId,
    map,
    /** What the webhook's device sends, three times unless told otherwise. */
    async garage(this: void, w: number, times = 3) {
      for (let index = 0; index < times; index += 1) {
        // A weight below zero is refused as a reading, and still counts for a check.
        const { status } = await admin.request("POST", address, { body: JSON.stringify({ w }) });
        assert.equal(status, w < 0 ? 422 : 200);
        await pause();
      }
    },
    async bench(...grams: number[]) {
      for (const value of grams) {
        sample += 1;
        const { status, body } = await admin.request("POST", "/api/v1/telemetry/taps/2", {
          headers: {
            authorization: `Bearer ${initialToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            client_sample_id: `bench-${sample}`,
            measured_at: new Date().toISOString(),
            measurement: { kind: "total_weight", value, unit: "g" },
          }),
        });
        assert.ok(status < 300, body);
        await pause();
      }
    },
  };
}

void test("an empty keg is weighed on a free Tap's scale", async (context) => {
  const f = await taproom(context);
  const tap = f.tapId(2);
  const page = `/admin/keg-room/kegs/${f.empty.id}/weigh?tap=${tap}`;
  const reading = async () => (await kegWeigh(f.admin, page)).reading;
  const tare = () => createKegService(f.database).getKeg(f.empty.id).keg.currentTareG;

  assert.match((await reading())!.detail!, /has not sent a weight yet/u);
  assert.match(
    (await f.admin.refused(`/api/admin/kegs/${f.empty.id}/actions/weigh-read`, { tap })).message,
    /sent no weight/u,
  );
  await f.bench(0, 4_700, 4_400);
  assert.equal((await reading())!.state, "Not steady yet");
  assert.match(
    (await f.admin.refused(`/api/admin/kegs/${f.empty.id}/actions/weigh-read`, { tap })).message,
    /not steady/u,
  );
  assert.match(
    await f.admin.post(`/api/admin/kegs/${f.empty.id}/actions/weigh-read`, { tap, anyway: "true" }),
    /weight=4400&rough=1/u,
  );
  await f.bench(4_400, 4_410);
  assert.equal((await reading())!.state, "Steady");

  const found = await f.admin.post(`/api/admin/kegs/${f.empty.id}/actions/weigh-read`, { tap });
  assert.match(found, /weight=4400&notice/u);
  const review = await kegWeigh(f.admin, found);
  assert.equal(review.reading, null, "nothing listens to the scale any more");
  assert.equal(review.found?.label, "9.7 lb");
  assert.equal(review.saved.label, "9.5 lb");
  assert.deepEqual([review.found?.mustConfirm, review.found?.refusal], [false, null]);
  assert.equal(tare(), 4_309, "reading a scale saves nothing");
  const saved = await f.admin.post(`/admin/kegs/${f.empty.id}/weigh`, {
    tap,
    weight: "4400",
    saved: "4309",
  });
  assert.match(saved, new RegExp(`^/admin/keg-room/kegs/${f.empty.id}\\?`, "u"));
  assert.equal(tare(), 4_400);
  const history = createKegService(f.database).getKeg(f.empty.id).tareHistory;
  assert.ok(history.some(({ reason }) => reason === "Weighed on Tap 2"));
  assert.equal(f.one<{ n: number }>("SELECT count(*) AS n FROM pours").n, 0);
});

void test("a surprising weight needs a tick, an impossible one is refused, and an old page saves nothing", async (context) => {
  const f = await taproom(context);
  const tap = f.tapId(2);
  const weigh = `/admin/kegs/${f.empty.id}/weigh`;
  const refusal = async (values: Record<string, string>) =>
    (await f.admin.refused(weigh, { tap, saved: "4309", ...values })).message;
  assert.match(await refusal({ weight: "6350" }), /Tick the box/u);
  assert.match(await refusal({ weight: "18000", confirmed: "true" }), /too heavy/u);
  assert.match(await refusal({ weight: "12", confirmed: "true" }), /too light/u);
  assert.match(await refusal({ weight: "", confirmed: "true" }), /again/u);
  const kegs = createKegService(f.database);
  const opened = kegs.getKeg(f.empty.id).keg.updatedAt;
  await new Promise((resolve) => setTimeout(resolve, 2));
  const { updatedAt } = kegs.updateKeg(f.empty.id, { currentTareG: 4_000 });
  const stale = await f.admin.refused(weigh, {
    tap,
    saved: "4309",
    weight: "4400",
    updatedAt: opened,
  });
  assert.match(stale.message, /changed/u);
  assert.deepEqual([stale.status, stale.revision], [409, updatedAt]);
  assert.deepEqual(stale.current, { currentTareG: 4_000 });
  kegs.updateKeg(f.empty.id, { currentTareG: 4_309 });
  assert.equal(createKegService(f.database).getKeg(f.empty.id).keg.currentTareG, 4_309);
  await f.admin.post(weigh, { tap, saved: "4309", weight: "6350", confirmed: "true" });
  assert.equal(createKegService(f.database).getKeg(f.empty.id).keg.currentTareG, 6_350);
});

void test("only free scales and the keg's own are offered", async (context) => {
  const f = await taproom(context);
  await f.admin.post(`/admin/taps/${f.tapId(1)}/assign`, { fillId: f.fillId });
  const other = await kegWeigh(f.admin, `/admin/keg-room/kegs/${f.empty.id}/weigh`);
  assert.deepEqual(
    other.choices.map(({ label }) => label),
    ["Tap 2"],
  );
  const own = await kegWeigh(f.admin, `/admin/keg-room/kegs/${f.full.id}/weigh`);
  assert.deepEqual(
    own.choices.map(({ detail }) => detail),
    ["Garage scale, where this keg is", "Bench scale"],
  );
  assert.equal(own.scale, null, "two scales are free, so the page asks which");
  assert.equal(own.holds, "Porter");
  assert.match(
    (await f.admin.refused(`/api/admin/kegs/${f.empty.id}/actions/weigh-read`, { tap: f.tapId(1) }))
      .message,
    /not free/u,
  );
});

void test("a wrong scale under a keg is corrected without a pour, and guests see the pause", async (context) => {
  const f = await taproom(context);
  const tap = f.tapId(1);
  const page = `/admin/taps/${tap}/scale`;
  await f.admin.post(`/admin/taps/${tap}/assign`, { fillId: f.fillId });
  await f.garage(20);
  const card = async () => {
    const { body } = await f.admin.request("GET", `/api/public/dashboard/taps/${tap}`);
    return JSON.parse(body) as { health: string; fillPercent: number | null };
  };
  const before = await card();
  assert.notEqual(before.fillPercent, null);

  assert.equal((await tapScale(f.admin, page)).step, "start");
  assert.match((await f.admin.refused(`/api${page}/empty`, {})).message, /Start the check first/u);
  await f.admin.post(`/api${page}/start`, {});
  assert.equal((await card()).health, "degraded");
  assert.match(await f.admin.get("/api/admin/overview"), /Scale is being checked/u);
  assert.equal((await tapTab(f.admin, tap, "sensors")).tap.identity.levelPaused, true);

  // Empty, this scale says −0.8 kg, and 20 lb weighs 8 kg on it.
  await f.garage(-0.8);
  const emptied = await tapScale(f.admin, page);
  assert.equal(emptied.reading?.state, "Steady");
  const { key } = emptied.scale!;
  const known = await f.admin.post(`/api${page}/empty`, { on: key });
  assert.match(known, /empty=-0\.8/u);
  assert.equal((await tapScale(f.admin, known)).step, "known");
  assert.match(
    (
      await f.admin.refused(`/api${page}/known`, {
        on: key,
        empty: "-0.8",
        known: "20",
        units: "us",
      })
    ).message,
    /hardly noticed/u,
    "the weight was never put on",
  );
  await f.garage(8);
  const result = await f.admin.post(`/api${page}/known`, {
    on: key,
    empty: "-0.8",
    known: "20",
    units: "us",
  });
  const wrong = await tapScale(f.admin, result);
  assert.equal(wrong.step, "result");
  assert.equal(wrong.result?.isRight, false);
  const params = new URL(result, "http://x").searchParams;
  const corrected = await f.admin.post(`/api${page}/correct`, {
    on: key,
    empty: params.get("empty")!,
    loaded: params.get("loaded")!,
    known: params.get("known")!,
  });
  assert.match(corrected, /saved=1/u);
  await f.garage(8);
  const verify = await tapScale(f.admin, corrected);
  assert.equal(verify.step, "verify");
  assert.equal(verify.reading?.weight, "20 lb");
  assert.match(
    (await f.admin.refused(`/api${page}/empty`, { on: key })).message,
    /changed since/u,
    "the old half of a check doesn't mix with the new mapping",
  );
  assert.equal((await card()).fillPercent, before.fillPercent, "the last level stays");

  const { pausedAt } = (await tapScale(f.admin, page)).tap;
  await f.admin.post(`/api${page}/done`, { pause: pausedAt! });
  const factor = (20 * LB) / 1_000 / 8.8;
  await f.garage(20 / factor - 0.8);
  const after = await card();
  assert.notEqual(after.health, "degraded");
  assert.ok(Math.abs(after.fillPercent! - before.fillPercent!) < 1);
  assert.equal(f.one<{ n: number }>("SELECT count(*) AS n FROM pours").n, 0);
});

void test("a mapping edited during a check, or a device with its own calibration, is not overwritten", async (context) => {
  const f = await taproom(context);
  const page = `/admin/taps/${f.tapId(1)}/scale`;
  await f.garage(1);
  const { key } = (await tapScale(f.admin, page)).scale!;
  await f.map("2");
  assert.match(
    (
      await f.admin.refused(`/api${page}/correct`, {
        on: key,
        empty: "1",
        loaded: "9",
        known: "9000",
      })
    ).message,
    /changed since/u,
  );
  assert.equal(f.one<{ scale: number }>("SELECT scale FROM signal_mappings").scale, 2);

  const bench = `/admin/taps/${f.tapId(2)}/scale`;
  await f.bench(500, 500, 500);
  const benchKey = (await tapScale(f.admin, bench)).scale!.key;
  await f.admin.post(`/api${bench}/empty`, { on: benchKey });
  await f.bench(9_500, 9_500, 9_500);
  const { result } = await tapScale(
    f.admin,
    await f.admin.post(`/api${bench}/known`, {
      on: benchKey,
      empty: "500",
      known: "10",
      units: "metric",
    }),
  );
  // A device that converts its own numbers has no mapping to correct, only a factor to apply.
  assert.equal(result?.before, null);
  assert.equal(result.factor.toFixed(4), "1.1111");
});

void test("a typical keg fills in its size and weight, marked as an estimate until it is weighed", async (context) => {
  const f = await taproom(context);
  const { preset } = await newKeg(f.admin, "?type=ball-lock");
  await f.admin.post("/admin/kegs/create", {
    kegNumber: "9",
    units: "us",
    capacityMl: preset!.capacity,
    currentTareG: preset!.emptyWeight,
  });
  const { id } = f.one<{ id: string }>("SELECT id FROM kegs WHERE keg_number = 9");
  assert.equal((await keg(f.admin, id)).keg.isEstimate, true);
  createKegService(f.database).updateKeg(id, { currentTareG: 4_400, reason: "Weighed" });
  assert.equal((await keg(f.admin, id)).keg.isEstimate, false);
});

void test("Scale Check rejects missing weight and captures from an interrupted check", async (context) => {
  const { admin, tapId, fillId, garage } = await taproom(context);
  const tap = tapId(1);
  await admin.post(`/admin/taps/${tap}/assign`, { fillId });
  const path = `/api/admin/taps/${tap}/scale`;
  const view = async () => {
    const response = await admin.api("GET", path);
    assert.equal(response.status, 200);
    return JSON.parse(response.body) as import("../src/shared/web/admin-taps.ts").TapScaleView;
  };
  const start = async () => {
    const before = await view();
    const response = await admin.api("POST", path + "/start", {
      on: before.scale!.key,
      source: before.scale!.sourceId,
    });
    assert.equal(response.status, 200, response.body);
    const after = await view();
    assert.equal(after.step, "empty");
    assert.ok(after.tap.pausedAt);
    return after;
  };
  const first = await start();
  const selection = { on: first.scale!.key, source: first.scale!.sourceId };
  assert.equal(first.reading?.state, "No reading");
  const missing = await admin.api("POST", path + "/empty", { ...selection, anyway: "true" });
  assert.equal(missing.status, 409);
  assert.equal(
    (JSON.parse(missing.body) as { error: { code: string } }).error.code,
    "scales.silent",
  );

  await garage(0);
  const empty = await admin.api("POST", path + "/empty", { ...selection, anyway: "true" });
  assert.equal(empty.status, 200, empty.body);
  const bookmarked = new URL((JSON.parse(empty.body) as { path: string }).path, "http://localhost");
  const finished = await admin.api("POST", path + "/done", { pause: first.tap.pausedAt! });
  assert.equal(finished.status, 200, finished.body);
  const second = await start();
  assert.notEqual(second.scale!.key, first.scale!.key);
  const stale = await admin.api("POST", path + "/known", {
    ...selection,
    empty: bookmarked.searchParams.get("empty"),
    known: "10",
    units: "us",
    anyway: "true",
  });
  assert.equal(stale.status, 409);
  assert.equal(
    (JSON.parse(stale.body) as { error: { code: string } }).error.code,
    "scales.changed",
  );
  assert.equal(
    (await admin.api("POST", path + "/done", { pause: first.tap.pausedAt! })).status,
    409,
  );
  assert.equal((await view()).tap.pausedAt, second.tap.pausedAt);
});

void test("a check step that is sent again after a timeout answers as it did the first time", async (context) => {
  const { admin, tapId, fillId, garage } = await taproom(context);
  const tap = tapId(1);
  await admin.post(`/admin/taps/${tap}/assign`, { fillId });
  const page = `/admin/taps/${tap}/scale`;
  const step = async (name: string, values: Record<string, string>) => {
    const key = { "idempotency-key": randomUUID() };
    const send = () => admin.api("POST", `/api${page}/${name}`, values, key);
    const first = await send();
    assert.equal(first.status, 200, first.body);
    assert.deepEqual(await send(), first, name);
    return new URL((JSON.parse(first.body) as { path: string }).path, "http://x").searchParams;
  };
  const scale = async () => (await tapScale(admin, page)).scale!;
  await step("start", { on: (await scale()).key });
  const on = (await scale()).key;
  await garage(0);
  const empty = (await step("empty", { on })).get("empty")!;
  await garage(8);
  const known = await step("known", { on, empty, known: "10", units: "metric" });
  // Both of these change what a second run would be checked against.
  await step("correct", {
    on,
    empty,
    loaded: known.get("loaded")!,
    known: known.get("known")!,
  });
  await step("done", { pause: (await tapScale(admin, page)).tap.pausedAt! });
});

void test("a scale that shows a keg's weight counts as empty only when the operator says so", async (context) => {
  const { admin, tapId, garage } = await taproom(context);
  const page = `/admin/taps/${tapId(1)}/scale`;
  await garage(22);
  const { reading, scale } = await tapScale(admin, page);
  assert.equal(reading?.couldBeKeg, true);
  const refused = await admin.api("POST", `/api${page}/empty`, { on: scale!.key });
  assert.equal(refused.status, 400);
  const { error } = JSON.parse(refused.body) as { error: { fields: Record<string, string> } };
  assert.match(error.fields.nothingOn!, /as heavy as a keg/u);
  const confirmed = await admin.api("POST", `/api${page}/empty`, {
    on: scale!.key,
    nothingOn: "true",
  });
  assert.equal(confirmed.status, 200, confirmed.body);
  await garage(0.4);
  assert.equal((await tapScale(admin, page)).reading?.couldBeKeg, false);
});
