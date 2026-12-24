import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { startFakeHomeAssistant } from "./fixtures/fake-home-assistant.ts";

const text = (html: string) =>
  html
    .replace(/<(script|style|datalist)[\s\S]*?<\/\1>/gu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replace(/\s+/gu, " ");

const TOKEN = "fake-ha-token";
const WEIGHT = "sensor.keg_1_weight";

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string) {
  for (const deadline = Date.now() + 8_000; ;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) assert.fail(`${what}: ${text(String(value)).slice(-1500)}`);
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
  const location = await admin.post("/admin/connections/new/home-assistant", {
    label: name,
    baseUrl: fake.baseUrl,
    token: TOKEN,
    enabled: "on",
  });
  const page = /\/admin\/connections\/[0-9a-f-]{36}/u.exec(location)?.[0] ?? "";
  assert.notEqual(page, "", decodeURIComponent(location));
  await until(
    () => admin.get(page),
    (html) => /Working/u.test(text(html)),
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
  const revision = async () =>
    /name="revision" value="([^"]*)"/u.exec(await admin.get(`${page}/mapping`))![1]!;
  return {
    fake,
    database,
    admin,
    page,
    id: page.split("/").at(-1)!,
    rows,
    revision,
    save: async (...values: readonly (readonly [string, string, string])[]) =>
      admin.post(`${page}/mapping`, { revision: await revision(), ...rows(...values) }),
  };
}

void test("a sensor is picked by name and its readings arrive", async (context) => {
  const { fake, admin, page, save, rows } = await taproom(context);
  const before = text(await admin.get(page));
  assert.match(before, /Choose sensors No sensors chosen yet\. Home Assistant can give a Tap/u);
  assert.deepEqual(fake.subscriptions, [], "nothing is read before a sensor is chosen");

  const choose = await admin.get(`${page}/mapping`);
  assert.match(choose, /<h1[^>]*>\s*Choose sensors/u);
  assert.match(choose, /<option value="sensor\.keg_1_weight">Keg 1 weight, 23\.5 kg<\/option>/u);
  assert.doesNotMatch(choose, /light\.bar|Time field/u);

  const preview = await admin.submit(`${page}/mapping/preview`, {
    revision: "",
    ...rows([WEIGHT, "total_weight:lb", "1"], ["sensor.nothing", "pressure:psi", "1"]),
  });
  assert.match(text(preview.body), /23\.5 → .* → Tap 1 level\. Home Assistant gives this in kg\./u);
  assert.match(text(preview.body), /Not in Home Assistant\./u);

  assert.equal(
    await save([WEIGHT, "total_weight:kg", "1"], ["sensor.keg_1_temp", "temperature:f", "2"]),
    `${page}?notice=Mapping%20saved.`,
  );
  await until(
    () => fake.subscriptions.length,
    (n) => n === 1,
    "Home Assistant is asked",
  );
  assert.deepEqual(fake.subscriptions, [[WEIGHT, "sensor.keg_1_temp"]]);
  const working = text(
    await until(
      () => admin.get(page),
      (html) => /Last reading/u.test(text(html)),
      "the first reading arrives",
    ),
  );
  assert.match(working, /Edit mapping/u);
  assert.match(working, /sensor\.keg_1_weight 23\.5/u);
  assert.match(working, /First reading for Tap 1/u);
  const list = text(await admin.get("/admin/connections"));
  assert.match(list, /Home Assistant · Gives Tap 1 level, Tap 2 temperature and pressure/u);
});

void test("only entity IDs are accepted, and a time field has no meaning here", async (context) => {
  const { admin, page, rows, id, database } = await taproom(context);
  const refused = await admin.submit(`${page}/mapping`, {
    revision: "",
    ...rows(["Keg 1 weight", "total_weight:kg", "1"]),
  });
  assert.match(
    text(refused.body),
    /Not saved\..*Enter an entity ID, such as sensor\.keg_1_weight\./u,
  );
  const loaded = await admin.submit(`${page}/mapping/load`, {
    mapping: JSON.stringify({
      tapboard_mapping: 1,
      time_field: "sensor.time",
      rows: [{ field: WEIGHT, metric: "total_weight", unit: "kg", scale: 1, offset: 0, tap: 1 }],
    }),
  });
  assert.match(text(loaded.body), /Not loaded\. Home Assistant's values are always the current/u);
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
  await admin.post(`${page}/enabled`, { enabled: "false" });
  const stopped = count();
  await new Promise((resolve) => setTimeout(resolve, 5_500));
  assert.equal(count(), stopped);
  assert.match(text(await admin.get(page)), /Turned off\./u);
});

void test("it is renamed and removed as one connection", async (context) => {
  const { admin, page, id, save, database } = await taproom(context);
  await admin.post("/admin/connections/new/scale", { name: "Kitchen" }).catch(() => "");
  await save([WEIGHT, "total_weight:kg", "1"]);
  const source = () =>
    database
      .prepare<[string], { name: string; disabled_at: string | null }>(
        "SELECT name, disabled_at FROM telemetry_sources WHERE id = ?",
      )
      .get(id)!;
  const settings = (label: string, events: Record<string, string> = {}) =>
    admin.post(`${page}/settings`, { label, ...events });
  await settings("Cellar");
  assert.equal(source().name, "Cellar");
  await settings("Basement", { subscription_keg_low: "on" });
  assert.equal(source().name, "Basement", "also when its events change with it");
  await settings("Cellar");
  assert.match(decodeURIComponent(await settings("Kitchen")), /called Kitchen/u);
  assert.equal(source().name, "Cellar");
  assert.match(await admin.get(page), /<h1[^>]*>\s*Cellar/u, "neither name changed");

  assert.match(decodeURIComponent(await admin.post(`${page}/remove`, {})), /assigned to a Tap/u);
  assert.equal(source().disabled_at, null);
  await save();
  assert.match(await admin.post(`${page}/remove`, {}), /Connection%20removed/u);
  assert.notEqual(source().disabled_at, null);
  assert.match(text(await admin.get(page)), /Removed\./u);
});

void test("names from Home Assistant are escaped, and no value or token is kept", async (context) => {
  const { fake, admin, page, save, database, id } = await taproom(context);
  fake.set("sensor.hostile", {
    state: '5"><script>alert(1)</script>',
    name: '"><img src=x onerror=alert(1)>',
    unit: "<b>kg</b>",
  });
  fake.set("sensor.__proto__", { state: "7", name: "Proto", unit: "kg" });
  const html = await admin.get(`${page}/mapping`);
  assert.doesNotMatch(html, /<img src=x|<script>alert|<b>kg/u);
  assert.match(html, /sensor\.__proto__/u);

  fake.set(WEIGHT, { state: "unavailable-private-value", unit: "kg" });
  await save([WEIGHT, "total_weight:kg", "1"], ["sensor.__proto__", "pressure:psi", "1"]);
  const shown = text(
    await until(
      () => admin.get(page),
      (page_) => /Last reading/u.test(text(page_)),
      "the other sensor's reading",
    ),
  );
  assert.match(shown, /sensor\.keg_1_weight Not a number/u);
  assert.match(shown, /sensor\.__proto__ 7/u, "an odd name is only a name");
  assert.doesNotMatch(shown, /private-value|fake-ha-token/u);
  const stored = JSON.stringify([
    database.prepare("SELECT * FROM connection_log WHERE connection_id = ?").all(id),
    database.prepare("SELECT * FROM activity_log").all(),
    database.prepare("SELECT * FROM signal_mappings").all(),
  ]);
  assert.doesNotMatch(stored, /private-value|fake-ha-token|Keg 1/u);
  assert.doesNotMatch(await admin.get(`${page}/mapping.json`), /private-value|token/u);
});

void test("live state reaches Home Assistant, and its sensors can't feed a Tap", async (context) => {
  const { fake, admin, page, save, rows, revision } = await taproom(context);
  const OWN = "sensor.tapboard_tap_2_level";
  fake.set(OWN, { state: "62", name: "Tapboard Tap 2 level", unit: "%", fromTapboard: true });
  assert.equal(
    await admin.post(`${page}/live-state`, {
      revision: /name="revision" value="([^"]*)"/u.exec(await admin.get(`${page}/live-state`))![1]!,
      enabled: "on",
      units: "metric",
      minPercent: "1",
      minTemperature: "0.5",
      minGap: "60",
      repeat: "15",
    }),
    `${page}?notice=Live%20state%20saved.`,
  );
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
  assert.match(text(await admin.get(page)), /Live state On, last sent/u);
  assert.match(text(await admin.get(page)), /Live state sent/u);

  // After a restart of Home Assistant it gets them once more.
  fake.drop();
  await until(
    () => fake.states.length,
    (n) => n === 4,
    "both arrive again",
  );

  const choose = await admin.get(`${page}/mapping`);
  assert.match(choose, new RegExp(WEIGHT.replaceAll(".", "\\."), "u"));
  assert.doesNotMatch(choose, /tapboard_tap_2_level/u);
  const typed = [OWN, "fill_percentage:percent", "1"] as const;
  const preview = await admin.submit(`${page}/mapping/preview`, { revision: "", ...rows(typed) });
  assert.match(text(preview.body), /shows what Tapboard itself sends to Home Assistant/u);
  const refused = await admin.submit(`${page}/mapping`, {
    revision: await revision(),
    ...rows(typed),
  });
  assert.equal(refused.status, 200);
  assert.match(
    text(refused.body),
    /Not saved\. sensor\.tapboard_tap_2_level shows what Tapboard sends/u,
  );

  // A sensor that turns into one later is no longer read.
  await save([WEIGHT, "total_weight:kg", "1"]);
  await until(
    () => admin.get(page),
    (html) => /Last reading/u.test(text(html)),
    "the scale is read",
  );
  fake.set(WEIGHT, null);
  fake.set(WEIGHT, { state: "11", unit: "kg", fromTapboard: true });
  await until(
    () => admin.get(page),
    (html) => /Not in Home Assistant|sensor\.keg_1_weight (?!11)/u.test(text(html)),
    "it is gone",
  );
  assert.doesNotMatch(text(await admin.get(page)), /sensor\.keg_1_weight 11 /u);
});
