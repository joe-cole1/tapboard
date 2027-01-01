import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import type { StateMessage, TapStateMessage } from "../src/features/outbound/messages.ts";
import { ClientKeyService, type ReadScope } from "../src/features/read-api/service.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { act, addKey, connectionList, connectionPage } from "./fixtures/connection-views.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const START = Date.parse("2026-12-25T18:00:00.000Z");
const contract = JSON.parse(
  readFileSync(new URL("../openapi/state-v1.json", import.meta.url), "utf8"),
) as { readonly paths: Record<string, Record<string, { readonly responses: object }>> };

const EVERYTHING: ReadScope = { tapIds: null, equipmentIds: [], showMysteryNames: false };

/** A running application: Tap 1 with beer, Tap 2 a Mystery, Tap 3 empty, and a CO₂ tank. */
async function taproom(context: TestContext) {
  context.mock.timers.enable({ apis: ["Date"], now: START });
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const taps = createTapService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const machineKeyService = createMachineKeyService(database);
  const telemetry = new TelemetryService({ database, machineKeyService });
  const scale = telemetry.createSource({ name: "Scale" });
  const made = [1, 2, 3].map((tapNumber) =>
    taps.createTap({ tapNumber, name: tapNumber === 2 ? "Secret name" : `Name ${tapNumber}` }),
  );
  for (const [index, name] of ["Pale Ale", "Secret Stout"].entries()) {
    const { beverage } = beverages.createCustomBeverage({
      name,
      style: `${name} style`,
      beverageType: "beer",
      abv: 5.2,
    });
    const keg = kegs.createKeg({ kegNumber: index + 1, capacityMl: 19_000 });
    const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
    taps.assignFill(made[index]!.id, { fillId: fill.id });
    telemetry.setTapInputs(made[index]!.id, {
      level: [scale.source.id],
      condition: [],
      flow: [],
    });
    if (index === 1) taps.setFillMystery(fill.id, { mystery: true });
  }
  const equipment = equipmentFor(database, telemetry);
  const tank = equipment.create({ name: "CO₂ tank", kind: "co2_tank" });
  const signals = new SignalService({
    database,
    telemetryService: telemetry,
    detectorService: { onInputRemapped: () => undefined },
    equipmentService: equipment,
  });
  const webhook = signals.createWebhook({ name: "Webhook", keyInAddress: false });
  const admin = await adminApp(context, database);
  // Stands beside the application's own, as another request does.
  const keys = new ClientKeyService({ database, machineKeyService, kind: "read-key" });
  const get = async (bearer?: string, path = "/api/v1/state", method = "GET") => {
    const { status, body } = await admin.request(method, path, {
      headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
    });
    if (method === "GET")
      assert.ok(
        String(status) in contract.paths["/api/v1/state"]!.get!.responses,
        `${status} is documented`,
      );
    return { status, text: body, body: JSON.parse(body) as Record<string, unknown> };
  };
  const post = (tapNumber: number, bearer: string, liters: number) =>
    admin.request("POST", `/api/v1/telemetry/taps/${tapNumber}`, {
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({
        client_sample_id: `${tapNumber}-${Date.now()}`,
        measured_at: new Date().toISOString(),
        readings: [{ metric: "remaining_volume", value: liters, unit: "l" }],
      }),
    });
  /** The scales report for long enough that every level is steady. */
  const settle = async () => {
    for (let step = 0; step < 12; step += 1) {
      context.mock.timers.tick(5_000);
      for (const [tapNumber, liters] of [
        [1, 12],
        [2, 9],
      ] as const)
        assert.equal((await post(tapNumber, scale.initialToken, liters)).status, 200);
    }
  };
  return {
    database,
    admin,
    keys,
    taps,
    made,
    tank,
    equipment,
    get,
    post,
    settle,
    scaleKey: scale.initialToken,
    webhook,
    tick: (ms: number) => context.mock.timers.tick(ms),
    key: (scope: Partial<ReadScope> = {}, name = "Display") =>
      keys.create({ name, scope: { ...EVERYTHING, ...scope } }),
    history: (id: string) =>
      database
        .prepare<[string], { line: string }>(
          "SELECT kind || ' ' || outcome || ' ' || code AS line FROM connection_log WHERE connection_id = ? ORDER BY id",
        )
        .all(id)
        .map(({ line }) => line),
  };
}

const statesOf = (body: Record<string, unknown>) => body.states as readonly StateMessage[];
const tapOf = (body: Record<string, unknown>, number: number) =>
  statesOf(body).find(
    (state): state is TapStateMessage => state.target === "tap" && state.tap.number === number,
  );

void test("a program with a read key gets every Tap that is on, in the shape live state has", async (context) => {
  const t = await taproom(context);
  await t.settle();
  const { token } = t.key();
  const { status, body } = await t.get(token);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ["version", "sent_at", "states"]);
  assert.equal(body.version, 1);
  assert.equal(body.sent_at, new Date().toISOString());
  assert.deepEqual(statesOf(body)[0], {
    type: "tapboard.state",
    version: 1,
    target: "tap",
    id: t.made[0]!.id,
    status: "ok",
    tap: { number: 1, name: "Name 1" },
    beverage: { name: "Pale Ale", style: "Pale Ale style", abv: 5.2, mystery: false },
    level: { percent: 63.2, volume_ml: 12_000, capacity_ml: 19_000, servings: 33 },
    temperature_c: null,
    measured_at: new Date().toISOString(),
    line_cleaned_at: null,
    line_cleaning_due_at: null,
    sent_at: new Date().toISOString(),
  });
  assert.deepEqual(
    statesOf(body).map((state) => [state.target === "tap" && state.tap.number, state.status]),
    [
      [1, "ok"],
      [2, "ok"],
      [3, "empty"],
    ],
    "no Equipment unless it is chosen",
  );
});

void test("a Mystery Tap keeps its secret, unless this key may know it", async (context) => {
  const t = await taproom(context);
  await t.settle();
  const hidden = await t.get(t.key().token);
  assert.doesNotMatch(hidden.text, /Secret/u);
  const mystery = tapOf(hidden.body, 2)!;
  assert.equal(mystery.beverage?.mystery, true);
  assert.equal(mystery.tap.name, null);
  assert.equal(mystery.level?.volume_ml, 9_000, "its level is no secret");
  const shown = await t.get(t.key({ showMysteryNames: true }, "Trusted").token);
  assert.equal(tapOf(shown.body, 2)!.beverage?.name, "Secret Stout");
  assert.equal(tapOf(shown.body, 2)!.beverage?.mystery, true);
});

void test("a key reads only the Taps and Equipment chosen for it", async (context) => {
  const t = await taproom(context);
  const { token, client } = t.key({ tapIds: [t.made[2]!.id], equipmentIds: [t.tank.id] });
  const targets = async () =>
    statesOf((await t.get(token)).body).map((state) =>
      state.target === "tap" ? state.tap.number : state.equipment.name,
    );
  assert.deepEqual(await targets(), [3, "CO₂ tank"]);
  t.keys.update(
    client.id,
    { name: "Display", scope: { ...EVERYTHING, tapIds: [] } },
    client.updatedAt,
  );
  assert.deepEqual(await targets(), []);
});

void test("a removed Tap, one that is off and removed Equipment are not in the answer", async (context) => {
  const t = await taproom(context);
  const { token } = t.key({
    tapIds: t.made.map(({ id }) => id),
    equipmentIds: [t.tank.id],
  });
  assert.equal(statesOf((await t.get(token)).body).length, 4);
  t.taps.unassign(t.made[0]!.id);
  t.taps.retireTap(t.made[0]!.id);
  t.taps.updateTap(t.made[2]!.id, { enabled: false });
  t.equipment.remove(t.tank.id);
  const { text, body } = await t.get(token);
  assert.equal(statesOf(body).length, 1);
  assert.equal(tapOf(body, 2)!.status, "waiting");
  assert.doesNotMatch(text, /CO₂|Name 1|removed/u);
});

void test("a keg first seen in the middle of a pour is waiting, without a level", async (context) => {
  const t = await taproom(context);
  await t.settle();
  const { token } = t.key();
  for (let step = 1; step <= 4; step += 1) {
    t.tick(1_000);
    await t.post(1, t.scaleKey, 12 - step * 0.05);
  }
  const first = tapOf((await t.get(token)).body, 1)!;
  assert.equal(first.status, "waiting");
  assert.deepEqual(first.level, {
    percent: null,
    volume_ml: null,
    capacity_ml: null,
    servings: null,
  });
  assert.equal(first.measured_at, null);
  assert.equal(first.beverage?.name, "Pale Ale");
  await t.settle();
  assert.equal(tapOf((await t.get(token)).body, 1)!.status, "ok");
});

void test("each key works for its own job only, on every machine route", async (context) => {
  const t = await taproom(context);
  const read = t.key().token;
  const refused = await Promise.all([
    t.get(),
    t.get("nonsense"),
    t.get(t.scaleKey),
    t.get(t.webhook.token),
    t.get(undefined, `/api/v1/state?key=${read}`),
    t.get(undefined, `/api/v1/state?access_token=${read}`),
  ]);
  for (const { status, body } of refused) {
    assert.equal(status, 401);
    assert.equal((body.error as { code: string }).code, "auth.unauthorized");
  }
  assert.equal((await t.post(1, read, 12)).status, 401);
  const headers = { "content-type": "application/json", authorization: `Bearer ${read}` };
  const sample = {
    tap_number: 1,
    measured_at: new Date().toISOString(),
    readings: [{ metric: "temperature", value: 4, unit: "c" }],
  };
  for (const [path, body] of [
    ["/api/v1/telemetry/batch", JSON.stringify({ samples: [sample] })],
    [`/api/v1/webhooks/${t.webhook.source.id}`, "{}"],
  ] as const)
    assert.equal((await t.admin.request("POST", path, { headers, body })).status, 401, path);
  assert.equal(
    (await t.admin.request("POST", `/api/v1/webhooks/${t.webhook.source.id}/${read}`)).status,
    401,
  );
  // And each still does its own.
  assert.equal((await t.get(read)).status, 200);
  assert.equal((await t.post(1, t.scaleKey, 12)).status, 200);
  assert.equal(
    (
      await t.admin.request("POST", `/api/v1/webhooks/${t.webhook.source.id}`, {
        headers: { authorization: `Bearer ${t.webhook.token}` },
        body: '{"a":1}',
      })
    ).status,
    202,
  );
});

void test("nothing can be changed through the read API", async (context) => {
  const t = await taproom(context);
  const { token } = t.key();
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const { status } = await t.get(token, "/api/v1/state", method);
    assert.ok(status === 404 || status === 405, `${method} ${status}`);
  }
});

void test("a replaced key and a removed one stop working at once", async (context) => {
  const t = await taproom(context);
  const { client, token } = t.key();
  const next = t.keys.replaceKey(client.id);
  assert.equal((await t.get(token)).status, 401);
  assert.equal((await t.get(next)).status, 200);
  t.keys.remove(client.id);
  assert.equal((await t.get(next)).status, 401);
  assert.throws(() => t.keys.replaceKey(client.id), /removed/iu);
  assert.throws(
    () => t.keys.update(client.id, { name: "Again", scope: EVERYTHING }, client.updatedAt),
    /removed/iu,
  );
});

void test("a key that asks too often is told to wait, and the others aren't", async (context) => {
  const t = await taproom(context);
  const { client, token } = t.key();
  const other = t.key({}, "Other").token;
  for (let request = 0; request < 60; request += 1)
    assert.equal((await t.get(token)).status, 200, `request ${request}`);
  const refused = await t.get(token);
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, {
    error: { code: "state.rate_limited", message: "Too many requests. Ask less often." },
  });
  assert.equal((await t.get(other)).status, 200);
  t.tick(1_000);
  assert.equal((await t.get(token)).status, 200);
  assert.deepEqual(t.history(client.id), [
    "read ok read.answered",
    "read problem read.rate_limited",
  ]);
});

void test("the history holds codes only, and not one line for each request", async (context) => {
  const t = await taproom(context);
  const { client, token } = t.key({ showMysteryNames: true });
  for (let request = 0; request < 20; request += 1) {
    t.tick(60_000);
    await t.get(token);
  }
  const rows = t.database
    .prepare<[string], Record<string, unknown>>(
      "SELECT * FROM connection_log WHERE connection_id = ?",
    )
    .all(client.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.repeat_count, 4, "every five minutes at most");
  assert.doesNotMatch(JSON.stringify(rows), /Secret|Pale|tbk_/u);
});

void test("a stored choice that can't be read shows nothing", async (context) => {
  const t = await taproom(context);
  const { client, token } = t.key();
  t.database
    .prepare<[string, string]>("UPDATE read_clients SET config_json = ? WHERE connection_id = ?")
    .run('{"tapIds":"all"}', client.id);
  assert.deepEqual(statesOf((await t.get(token)).body), []);
});

void test("a change from an older page is refused, and names are unique", async (context) => {
  const t = await taproom(context);
  const { client } = t.key();
  t.keys.update(client.id, { name: "Bar", scope: EVERYTHING }, client.updatedAt);
  assert.throws(
    () => t.keys.update(client.id, { name: "Old", scope: EVERYTHING }, client.updatedAt),
    /changed since/u,
  );
  assert.throws(() => t.key({}, "Bar"), /already/u);
  assert.throws(() => t.key({}, "  "), /name/iu);
});

void test("a read key is added, changed, replaced and removed in Admin", async (context) => {
  const t = await taproom(context);
  const shown = await addKey(t.admin, "read-key", {
    name: "Kitchen display",
    taps: "chosen",
    [`tap_${t.made[0]!.id}`]: "true",
    [`equipment_${t.tank.id}`]: "true",
  });
  const token = shown.key;
  assert.match(token, /^tbk_[A-Za-z0-9_-]{60}$/u);
  assert.equal(shown.endpointUrl, "http://127.0.0.1:3000/api/v1/state");
  const { id } = t.keys.list()[0]!;
  const path = `/admin/connections/${id}`;
  assert.equal(shown.href, path);
  const names = async (key = token) =>
    statesOf((await t.get(key)).body).map((state) =>
      state.target === "tap" ? state.tap.number : state.equipment.name,
    );
  const before = await connectionPage(t.admin, path);
  assert.equal(before.statusNote, "Not used yet.");
  assert.equal(before.canTest, false);
  assert.equal(JSON.stringify(before).includes(token), false, "the key is shown once");
  assert.deepEqual(await names(), [1, "CO₂ tank"]);
  const used = await connectionPage(t.admin, path);
  assert.match(used.statusNote, /^Last used .+\.$/u);
  assert.match(used.history[0]!.sentence, /Answered with the current state/u);
  assert.match(
    (await connectionList(t.admin)).connections[0]!.about,
    /Read key · Reads the current state, for 1 Tap/u,
  );

  const updatedAt = t.keys.get(id).updatedAt;
  const saved = await act(t.admin, `${path}/scope`, {
    name: "Bar display",
    taps: "all",
    showMysteryNames: "true",
    updatedAt,
  });
  assert.equal(saved.status, 200, saved.said);
  assert.deepEqual(await names(), [1, 2, 3]);
  assert.match((await t.get(token)).text, /Secret Stout/u);
  const stale = await act(t.admin, `${path}/scope`, { name: "Old", taps: "all", updatedAt });
  assert.equal(stale.status, 409);
  assert.match(stale.said, /changed.since/u);
  assert.equal(t.keys.get(id).name, "Bar display");

  const next = (await act(t.admin, `${path}/rotate`)).key!.key;
  assert.equal((await t.get(token)).status, 401);
  assert.deepEqual(await names(next), [1, 2, 3]);
  assert.equal((await act(t.admin, `${path}/remove`)).status, 200);
  assert.equal((await t.get(next)).status, 401);
  const removed = await connectionPage(t.admin, path);
  assert.deepEqual([removed.statusNote, removed.access], ["Removed.", null]);
  const activity = await t.admin.get(adminViewPath("/admin/logs")!);
  for (const sentence of [
    "Bar display added as a key",
    "Bar display settings changed",
    "Bar display key replaced",
    "Bar display removed",
  ])
    assert.ok(activity.includes(sentence), sentence);
});
