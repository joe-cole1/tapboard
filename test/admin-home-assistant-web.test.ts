import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  addConnection,
  addKey,
  connectionList,
  connectionPage,
  mappingPage,
  previewMapping,
  saveConnection,
  statusOf,
} from "./fixtures/connection-views.ts";
import { startFakeHomeAssistant } from "./fixtures/fake-home-assistant.ts";

const TOKEN = "fake-ha-token";
const WEIGHT = "sensor.keg_1_weight";

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string) {
  for (const deadline = Date.now() + 8_000; ;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) assert.fail(`${what}: ${JSON.stringify(value).slice(-1500)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Two Taps, and a fake Home Assistant that a connection was added for. */
async function taproom(context: TestContext, name = "Home Assistant") {
  const fake = await startFakeHomeAssistant();
  context.after(() => fake.close());
  fake.set(WEIGHT, { state: "23.5", name: "Keg 1 weight", unit: "kg" });
  fake.set("sensor.keg_1_temp", { state: "39.2", name: "Keg 1 temperature", unit: "°F" });
  fake.set("light.bar", { state: "on", name: "Bar light" });
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  taps.createTap({ tapNumber: 1 });
  taps.createTap({ tapNumber: 2 });
  const admin = await adminApp(context, database, {
    secretKey: Buffer.alloc(32, 7).toString("base64url"),
  });
  const page = await addConnection(admin, "home-assistant", {
    label: name,
    baseUrl: fake.baseUrl,
    token: TOKEN,
    enabled: "on",
  });
  await until(
    () => statusOf(admin, page),
    (status) => status.startsWith("Working"),
    "it signs in",
  );
  const rows = (...values: readonly (readonly [string, string, string])[]) =>
    Object.fromEntries(
      values.flatMap(([field, is, tap], index) => [
        [`row_${index}_field`, field],
        [`row_${index}_is`, is],
        [`row_${index}_scale`, ""],
        [`row_${index}_offset`, ""],
        [`row_${index}_belongs`, `tap:${tap}`],
      ]),
    );
  return {
    fake,
    database,
    admin,
    page,
    id: page.split("/").at(-1)!,
    rows,
    save: (...values: readonly (readonly [string, string, string])[]) =>
      saveConnection(admin, page, "mapping", rows(...values)),
  };
}

void test("a sensor is picked by name and its readings arrive", async (context) => {
  const { fake, admin, page, save, rows } = await taproom(context);
  const before = (await connectionPage(admin, page)).latest!;
  assert.equal(before.mapping.label, "Choose sensors");
  assert.match(before.nothingYet, /^No sensors chosen yet\. Home Assistant can give a Tap/u);
  assert.deepEqual(fake.subscriptions, [], "nothing is read before a sensor is chosen");

  const choose = await mappingPage(admin, page);
  assert.equal(choose.title, "Choose sensors");
  assert.ok(
    choose.fieldNames.some(
      ({ value, label }) => value === WEIGHT && label === "Keg 1 weight, 23.5 kg",
    ),
  );
  assert.doesNotMatch(JSON.stringify(choose), /light\.bar/u);
  assert.deepEqual([choose.timeField, choose.received], [null, null]);

  const preview = await previewMapping(
    admin,
    page,
    rows([WEIGHT, "total_weight:lb", "1"], ["sensor.nothing", "pressure:psi", "1"]),
  );
  assert.match(
    preview.rows[0]!.preview,
    /^23\.5 → .* → Tap 1 level\. Home Assistant gives this in kg\.$/u,
  );
  assert.equal(preview.rows[1]!.preview, "Not in Home Assistant.");
  // A pulse has no unit of its own: the scale says how much one is.
  for (const pulses of ["pulses:ml", "pulses_delta:ml"])
    assert.doesNotMatch(
      (await previewMapping(admin, page, rows([WEIGHT, pulses, "1"]))).rows[0]!.preview,
      /Home Assistant gives this in/u,
      pulses,
    );

  const saved = await save(
    [WEIGHT, "total_weight:kg", "1"],
    ["sensor.keg_1_temp", "temperature:f", "2"],
  );
  assert.deepEqual([saved.path, saved.said], [page, "Mapping saved."]);
  await until(
    () => fake.subscriptions.length,
    (n) => n === 1,
    "Home Assistant is asked",
  );
  assert.deepEqual(fake.subscriptions, [[WEIGHT, "sensor.keg_1_temp"]]);
  const working = await until(
    () => connectionPage(admin, page),
    ({ statusNote }) => statusNote.startsWith("Last reading"),
    "the first reading arrives",
  );
  assert.equal(working.latest!.mapping.label, "Edit mapping");
  const [weight] = working.latest!.rows;
  assert.deepEqual([weight?.field, weight?.received], [WEIGHT, "23.5"]);
  assert.ok(working.history.some(({ sentence }) => sentence.startsWith("First reading for Tap 1")));
  assert.match(
    (await connectionList(admin)).connections[0]!.about,
    /^Home Assistant · Gives Tap 1 level, Tap 2 temperature and pressure/u,
  );
});

void test("only entity IDs are accepted, and a time field has no meaning here", async (context) => {
  const { admin, page, rows, save, id, database } = await taproom(context);
  const name = ["Keg 1 weight", "total_weight:kg", "1"] as const;
  const refused = await save(name);
  assert.deepEqual([refused.status, /^Not saved\./u.test(refused.said)], [400, true]);
  assert.deepEqual((await previewMapping(admin, page, rows(name))).rows[0]!.problems, [
    "Enter an entity ID, such as sensor.keg_1_weight.",
  ]);
  const loaded = await act(admin, `${page}/mapping/load`, {
    mapping: JSON.stringify({
      tapboard_mapping: 1,
      time_field: "sensor.time",
      rows: [{ field: WEIGHT, metric: "total_weight", unit: "kg", scale: 1, offset: 0, tap: 1 }],
    }),
  });
  assert.equal(loaded.status, 400);
  assert.match(loaded.said, /Home Assistant's values are always the current/u);
  assert.equal(
    database
      .prepare<[string], { n: number }>("SELECT count(*) AS n FROM telemetry_sources WHERE id = ?")
      .get(id)!.n,
    0,
  );
});

void test("turning it off stops the readings, and after a restart they come back", async (context) => {
  const { fake, admin, page, save, database } = await taproom(context);
  await save([WEIGHT, "total_weight:kg", "1"]);
  const count = () =>
    database.prepare<[], { n: number }>("SELECT count(*) AS n FROM telemetry_measurements").get()!
      .n;
  await until(count, (n) => n > 0, "the first reading");
  fake.drop();
  await until(
    () => fake.subscriptions.length,
    (n) => n === 2,
    "it asks again after Home Assistant restarts",
  );
  assert.equal((await saveConnection(admin, page, "enabled", { enabled: "false" })).status, 200);
  const stopped = count();
  await new Promise((resolve) => setTimeout(resolve, 5_500));
  assert.equal(count(), stopped);
  assert.equal(await statusOf(admin, page), "Off: Turned off.");
});

void test("it is renamed and removed as one connection", async (context) => {
  const { admin, page, id, save, database } = await taproom(context);
  await addKey(admin, "scale", { name: "Kitchen" });
  await save([WEIGHT, "total_weight:kg", "1"]);
  const source = () =>
    database
      .prepare<[string], { name: string; disabled_at: string | null }>(
        "SELECT name, disabled_at FROM telemetry_sources WHERE id = ?",
      )
      .get(id)!;
  const settings = (label: string, events: Record<string, string> = {}) =>
    saveConnection(admin, page, "settings", { label, ...events });
  await settings("Cellar");
  assert.equal(source().name, "Cellar");
  await settings("Basement", { subscription_keg_low: "on" });
  assert.equal(source().name, "Basement", "also when its events change with it");
  await settings("Cellar");
  const taken = await settings("Kitchen");
  assert.notEqual(taken.status, 200);
  assert.match(taken.said, /called Kitchen/u);
  assert.equal(source().name, "Cellar");
  assert.equal((await connectionPage(admin, page)).name, "Cellar", "neither name changed");

  assert.match((await act(admin, `${page}/remove`)).said, /assigned to a Tap/u);
  assert.equal(source().disabled_at, null);
  await save();
  assert.equal((await act(admin, `${page}/remove`)).said, "Connection removed.");
  assert.notEqual(source().disabled_at, null);
  assert.equal((await connectionPage(admin, page)).statusNote, "Removed.");
});

void test("names from Home Assistant stay out of the page's markup, and no value or token is kept", async (context) => {
  const { fake, admin, page, save, database, id } = await taproom(context);
  fake.set("sensor.hostile", {
    state: '5"><script>alert(1)</script>',
    name: '"><img src=x onerror=alert(1)>',
    unit: "<b>kg</b>",
  });
  fake.set("sensor.__proto__", { state: "7", name: "Proto", unit: "kg" });
  assert.doesNotMatch(await admin.get(`${page}/mapping`), /<img src=x|<script>alert|<b>kg/u);
  assert.ok(
    (await mappingPage(admin, page)).fieldNames.some(({ value }) => value === "sensor.__proto__"),
  );

  fake.set(WEIGHT, { state: "unavailable-private-value", unit: "kg" });
  await save([WEIGHT, "total_weight:kg", "1"], ["sensor.__proto__", "pressure:psi", "1"]);
  const shown = await until(
    () => connectionPage(admin, page),
    ({ statusNote }) => statusNote.startsWith("Last reading"),
    "the other sensor's reading",
  );
  assert.deepEqual(
    shown.latest!.rows.map(({ field, received }) => [field, received]),
    [
      [WEIGHT, "Not a number"],
      ["sensor.__proto__", "7"],
    ],
    "an odd name is only a name",
  );
  assert.doesNotMatch(JSON.stringify(shown), /private-value|fake-ha-token/u);
  const stored = JSON.stringify([
    database.prepare("SELECT * FROM connection_log WHERE connection_id = ?").all(id),
    database.prepare("SELECT * FROM activity_log").all(),
    database.prepare("SELECT * FROM signal_mappings").all(),
  ]);
  assert.doesNotMatch(stored, /private-value|fake-ha-token|Keg 1/u);
  assert.doesNotMatch(await admin.get(`${page}/mapping.json`), /private-value|token/u);
});

void test("live state reaches Home Assistant, and its sensors can't feed a Tap", async (context) => {
  const { fake, admin, page, save, rows } = await taproom(context);
  const OWN = "sensor.tapboard_tap_2_level";
  fake.set(OWN, { state: "62", name: "Tapboard Tap 2 level", unit: "%", fromTapboard: true });
  const live = await saveConnection(admin, page, "live-state", {
    enabled: "on",
    units: "metric",
    minPercent: "1",
    minTemperature: "0.5",
    minGap: "60",
    repeat: "15",
  });
  assert.deepEqual([live.path, live.said], [page, "Live state saved."]);
  await until(
    () => fake.states.length,
    (n) => n === 2,
    "both Taps arrive",
  );
  assert.deepEqual(
    fake.states.map(({ type, status, tap }) => [type, status, (tap as { number: number }).number]),
    [
      ["tapboard.state", "empty", 1],
      ["tapboard.state", "empty", 2],
    ],
  );
  assert.deepEqual(fake.eventIds, [], "and no event with it");
  const sent = await connectionPage(admin, page);
  assert.match(
    sent.destination!.outputs.find(({ label }) => label === "Live state")!.value,
    /^On, last sent/u,
  );
  assert.ok(sent.history.some(({ sentence }) => sentence.startsWith("Live state sent")));

  // After a restart of Home Assistant it gets them once more.
  fake.drop();
  await until(
    () => fake.states.length,
    (n) => n === 4,
    "both arrive again",
  );

  const choose = (await mappingPage(admin, page)).fieldNames.map(({ value }) => value);
  assert.deepEqual([choose.includes(WEIGHT), choose.includes(OWN)], [true, false]);
  const typed = [OWN, "fill_percentage:percent", "1"] as const;
  const preview = await previewMapping(admin, page, rows(typed));
  assert.match(preview.rows[0]!.preview, /shows what Tapboard itself sends to Home Assistant/u);
  const refused = await save(typed);
  assert.notEqual(refused.status, 200);
  assert.match(refused.said, /sensor\.tapboard_tap_2_level shows what Tapboard sends/u);

  // A sensor that turns into one later is no longer read.
  await save([WEIGHT, "total_weight:kg", "1"]);
  await until(
    () => statusOf(admin, page),
    (status) => /Last reading/u.test(status),
    "the scale is read",
  );
  fake.set(WEIGHT, null);
  fake.set(WEIGHT, { state: "11", unit: "kg", fromTapboard: true });
  const received = async () => (await connectionPage(admin, page)).latest!.rows[0]!.received;
  // Its last real value stays, and the new one never arrives.
  for (let tries = 0; tries < 10; tries += 1) {
    assert.equal(await received(), "23.5");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
});
