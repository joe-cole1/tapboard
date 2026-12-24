import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createDefaultOutboundRuntime } from "../src/application.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import type { StateMessage } from "../src/features/outbound/messages.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { equipmentFor } from "./fixtures/equipment.ts";
import { startFakeBroker, toFakeBroker, type FakeBrokerOptions } from "./fixtures/fake-broker.ts";

const SECRET_KEY = Buffer.alloc(32, 9).toString("base64url");
const PASSWORD = "PRIVATE-PASSWORD";
const ADD = "/admin/connections/new/mqtt";

const unescaped = (html: string) =>
  html
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
const text = (html: string) =>
  unescaped(html.replace(/<(script|style|option)[\s\S]*?<\/\1>/gu, " ").replace(/<[^>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
const error = (html: string) =>
  text(/<p class="error"[^>]*>([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? "");
const values = (html: string, name: RegExp) =>
  [...html.matchAll(/<input[^>]*>/gu)]
    .map(([tag]) => tag)
    .filter((tag) => name.test(/ name="([^"]*)"/u.exec(tag)?.[1] ?? ""))
    .map((tag) => unescaped(/ value="([^"]*)"/u.exec(tag)?.[1] ?? ""));

async function until(what: string, holds: () => boolean | Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await holds()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Never happened: ${what}`);
}

/** The whole application with a Tap, a CO2 tank and a broker on the network. */
async function taproom(context: TestContext, brokerOptions: FakeBrokerOptions = {}) {
  const broker = await startFakeBroker(brokerOptions);
  const network = toFakeBroker(broker);
  const database = openDatabase(":memory:");
  const tap = createTapService(database).createTap({ tapNumber: 1, name: "Left" });
  const equipment = equipmentFor(
    database,
    new TelemetryService({ database, machineKeyService: createMachineKeyService(database) }),
  );
  const tank = equipment.create({ name: "CO2 tank", kind: "co2_tank" });
  const admin = await adminApp(context, database, {
    secretKey: SECRET_KEY,
    mqttListenMs: 150,
    createOutboundRuntime: (options) =>
      createDefaultOutboundRuntime(options, {
        mqtt: { ...network, timeoutMs: 1_000, firstRetryMs: 20 },
      }),
  });
  context.after(() => broker.close());
  const add = async (more: Record<string, string> = {}) => {
    const location = await admin.post(ADD, {
      label: "Cellar",
      url: "mqtt://broker.lan",
      username: "tapboard",
      password: PASSWORD,
      allowPrivateNetwork: "on",
      enabled: "on",
      ...more,
    });
    return /\/admin\/connections\/[0-9a-f-]{36}/u.exec(location)![0];
  };
  const revision = async (page: string) =>
    /name="revision" value="([^"]*)"/u.exec(await admin.get(page))![1]!;
  const save = async (page: string, form: Record<string, string>) =>
    admin.submit(page, { revision: await revision(page), ...form });
  const badge = async (page: string) =>
    text(
      /<section aria-labelledby="connection-status-heading">([\s\S]*?)<form/u.exec(
        await admin.get(page),
      )![1]!,
    );
  return { admin, broker, network, database, tap, tank, add, save, badge };
}

const WEIGHT = {
  row_0_field: "scales/keg-1.kg",
  row_0_is: "total_weight:kg",
  row_0_scale: "1",
  row_0_offset: "0",
  row_0_belongs: "tap:1",
};
const LIVE = {
  enabled: "on",
  units: "metric",
  minPercent: "1",
  minTemperature: "0.5",
  minGap: "10",
  repeat: "15",
  topicWord: "tapboard",
};

void test("a broker is added, and nothing connects before there is something to do", async (context) => {
  const { admin, broker, add, badge } = await taproom(context);
  assert.match(
    text(await admin.get("/admin/connections/new")),
    /MQTT broker Reads sensors from a broker you run, sends live state to it, or both\./u,
  );
  const form = await admin.get(ADD);
  assert.doesNotMatch(text(form), /Pour|Extra headers/u, "a broker gets no events");
  const page = await add();
  assert.equal(
    await badge(page),
    "Status Waiting for first data Nothing to do yet. Choose topics to read, or turn on live state.",
  );
  const shown = await admin.get(page);
  assert.deepEqual(values(shown, /^url$/u), ["mqtt://broker.lan:1883"]);
  assert.deepEqual(values(shown, /^username$/u), ["tapboard"]);
  assert.deepEqual(values(shown, /^password$/u), [""]);
  assert.doesNotMatch(shown, /PRIVATE/u);
  assert.match(text(await admin.get("/admin/connections")), /Cellar MQTT broker · Gets nothing/u);
  assert.equal(broker.logins.length, 0);
  assert.match(await admin.post(`${page}/test`, {}), /Test%20worked|Test\+worked/u);
  assert.deepEqual(broker.logins, [{ username: "tapboard", password: PASSWORD }]);
  assert.deepEqual(broker.published, []);
});

void test("the add form refuses what a broker can't have", async (context) => {
  const { admin } = await taproom(context);
  const refused = async (more: Record<string, string>) =>
    decodeURIComponent(
      (await admin.post(ADD, { label: "Cellar", url: "mqtt://broker.lan", ...more })).replaceAll(
        "+",
        " ",
      ),
    );
  assert.match(await refused({ url: "" }), /error=Enter the broker's address/u);
  assert.match(await refused({ url: "http://broker.lan" }), /error=/u);
  const inAddress = await refused({ url: `mqtt://tapboard:${PASSWORD}@broker.lan` });
  assert.match(inAddress, /error=/u);
  assert.doesNotMatch(inAddress, /PRIVATE/u);
  assert.match(await refused({ password: PASSWORD }), /error=.*user name/u);
});

void test("topics are found, chosen and then feed the Tap", async (context) => {
  const { admin, broker, add, save, badge } = await taproom(context);
  const page = await add();
  assert.match(text(await admin.get(page)), /Choose topics No topics chosen yet\./u);
  const mapping = `${page}/mapping`;
  const wrong = await admin.submit(`${mapping}/find`, { ...WEIGHT, topicFilter: "scales#" });
  assert.match(error(wrong.body), /Enter a topic, such as scale\/#/u);

  broker.publish("scales/keg-1", '{"kg":20.5,"name":"PRIVATE"}', true);
  broker.publish("scales/keg-2", "18", true);
  const found = await admin.submit(`${mapping}/find`, {
    ...WEIGHT,
    row_0_field: "typed/before",
    row_1_field: "",
    row_1_is: "",
    topicFilter: "scales/#",
  });
  assert.equal(found.status, 200);
  assert.match(
    text(found.body),
    /scales\/keg-1\.kg 20\.5 Stored by the broker, not counted scales\/keg-1\.name Text .*scales\/keg-2 18/u,
  );
  assert.doesNotMatch(found.body, /PRIVATE/u);
  assert.deepEqual(values(found.body, /^row_\d_field$/u).slice(0, 3), [
    "typed/before",
    "scales/keg-1.kg",
    "scales/keg-2",
  ]);
  const preview = await admin.submit(`${mapping}/preview`, WEIGHT);
  assert.match(
    text(preview.body),
    /20\.5 → .* → Tap 1 level\. The broker had stored this message, so Tapboard waits for the next one\./u,
  );

  assert.equal((await save(mapping, WEIGHT)).status, 303);
  assert.deepEqual(values(await admin.get(mapping), /^row_0_field$/u), ["scales/keg-1.kg"]);
  await until("only that topic is read", () => broker.subscriptions.at(-1)?.[0] === "scales/keg-1");
  assert.deepEqual(broker.subscriptions.at(-1), ["scales/keg-1"]);
  await until("the stored message is shown", async () =>
    /scales\/keg-1\.kg 20\.5, stored by the broker, not counted Nothing/u.test(
      text(await admin.get(page)),
    ),
  );
  assert.match(await badge(page), /Waiting for first data No readings yet\./u);

  broker.publish("scales/keg-1", '{"kg":19.5}', true);
  await until("the reading arrived", async () => /Status Working/u.test(await badge(page)));
  const shown = text(await admin.get(page));
  assert.match(shown, /Status Working Last reading/u);
  assert.match(shown, /First reading for Tap 1.*Connected to the broker/u);
  assert.match(text(await admin.get("/admin/connections")), /MQTT broker · Gives Tap 1 level/u);
  assert.doesNotMatch(await admin.get(page), /PRIVATE/u);
});

void test("a mapping refuses the topics Tapboard sends to", async (context) => {
  const { admin, add, save } = await taproom(context);
  const page = await add();
  const own = await save(`${page}/mapping`, {
    ...WEIGHT,
    row_0_field: "tapboard/tap/1/state.level.percent",
    row_0_is: "fill_percentage:percent",
  });
  assert.equal(own.status, 200);
  assert.match(error(own.body), /Not saved\. Tapboard itself sends to tapboard\/tap\/1\/state/u);
  const wild = await save(`${page}/mapping`, { ...WEIGHT, row_0_field: "scales/+" });
  assert.match(error(wild.body), /stands for more than one topic/u);
  assert.match(text(await admin.get(page)), /No topics chosen yet/u);
});

void test("live state goes to one topic for each Tap and chosen Equipment, and is cleaned up", async (context) => {
  const { admin, broker, tap, tank, add, save } = await taproom(context);
  const page = await add();
  const live = `${page}/live-state`;
  assert.match(text(await admin.get(live)), /Turn on live state and save to see them/u);
  const bad = await save(live, { ...LIVE, topicWord: "two words" });
  assert.match(error(bad.body), /Not saved\..*topic word/iu);
  const saved = await save(live, {
    ...LIVE,
    discovery: "on",
    [`equipment_${tank.id}`]: "on",
  });
  assert.equal(saved.status, 303);
  const state = `tapboard/tap/${tap.id}/state`;
  const tankState = `tapboard/equipment/${tank.id}/state`;
  await until(
    "both are stored",
    () => broker.retained.has(state) && broker.retained.has(tankState),
  );
  const message = JSON.parse(broker.retained.get(state)!) as StateMessage;
  assert.equal(message.type, "tapboard.state");
  assert.equal(message.target, "tap");
  assert.ok(broker.retained.has(`homeassistant/device/tapboard_${tap.id}/config`));
  const shown = text(await admin.get(live));
  assert.ok(shown.includes(`Tap 1: Left ${state}`) && shown.includes(`CO2 tank ${tankState}`));
  assert.match(text(await admin.get(page)), /Status Working/u);

  // The filter only has Taps, because a broker gets no events.
  assert.doesNotMatch(text(await admin.get(`${page}/filter`)), /Health warnings/u);
  assert.equal((await save(`${page}/filter`, { taps: "chosen" })).status, 303);
  await until("the Tap is gone", () => !broker.retained.has(state));
  assert.ok(broker.retained.has(tankState), "and the Equipment isn't");
  assert.equal(broker.retained.has(`homeassistant/device/tapboard_${tap.id}/config`), false);

  assert.match(text(await admin.get(page)), /deletes what it stored on the broker/u);
  await admin.post(`${page}/remove`, {});
  await until("nothing is left", () => broker.retained.size === 0);
  await until("it left", () => broker.connected === 0);
  assert.match(text(await admin.get(page)), /Removed\./u);
});

void test("saving a setting doesn't tell the broker that Tapboard was gone", async (context) => {
  const { broker, tap, add, save } = await taproom(context);
  const page = await add();
  await save(`${page}/live-state`, LIVE);
  const state = `tapboard/tap/${tap.id}/state`;
  await until("it is stored", () => broker.retained.has(state));
  const before = broker.logins.length;
  assert.equal((await save(`${page}/filter`, { taps: "chosen" })).status, 303);
  await until("the Tap is gone", () => !broker.retained.has(state));
  await until("the old connection left", () => broker.connected === 1);
  assert.equal(broker.logins.length, before + 1);
  assert.equal(
    broker.published.some(({ payload }) => payload === "offline"),
    false,
  );
  assert.equal(broker.retained.get("tapboard/status"), "online");
});

void test("a broker that lost everything gets it again, also when it refuses a topic", async (context) => {
  const { broker, tap, add, save, badge } = await taproom(context);
  const page = await add();
  broker.behaviour.forbidden.add("scales/keg-1");
  await save(`${page}/mapping`, WEIGHT);
  await save(`${page}/live-state`, LIVE);
  const state = `tapboard/tap/${tap.id}/state`;
  await until("it is stored", () => broker.retained.has(state));
  assert.match(await badge(page), /Needs attention/u);
  broker.retained.clear();
  broker.drop();
  await until("it is stored again", () => broker.retained.has(state));
});

void test("a topic word is refused when a mapped topic lies below it", async (context) => {
  const { admin, add, save } = await taproom(context);
  const page = await add();
  assert.equal((await save(`${page}/mapping`, WEIGHT)).status, 303);
  const taken = await save(`${page}/live-state`, { ...LIVE, topicWord: "scales" });
  assert.match(
    error(taken.body),
    /Not saved\. This connection reads scales\/keg-1, .*Choose another topic word\./u,
  );
  assert.equal((await save(`${page}/live-state`, LIVE)).status, 303);
  assert.equal((await save(`${page}/mapping`, WEIGHT)).status, 303);
  assert.deepEqual(values(await admin.get(`${page}/live-state`), /^topicWord$/u), ["tapboard"]);
});

void test("the readings have no key to replace, and stop only with their connection", async (context) => {
  const { admin, add, save } = await taproom(context);
  const page = await add();
  await save(`${page}/mapping`, WEIGHT);
  const refused = decodeURIComponent(await admin.post(`${page}/rotate`, {}));
  assert.match(refused, /it has no key to replace/u);
  const id = page.split("/").at(-1)!;
  const disabled = await admin.api("POST", `/api/admin/telemetry/sources/${id}/disable`);
  assert.equal(disabled.status, 409);
});

void test("a broker with nothing left to do keeps no old status", async (context) => {
  const { broker, add, save, badge } = await taproom(context);
  const page = await add();
  const live = `${page}/live-state`;
  const off = { ...LIVE, enabled: "" };
  const idle = /Waiting for first data Nothing to do yet\./u;
  await save(live, LIVE);
  await until("it works", async () => /Status Working/u.test(await badge(page)));
  assert.equal((await save(live, off)).status, 303);
  await until("it has nothing to do", async () => idle.test(await badge(page)));

  await broker.close();
  await save(live, LIVE);
  await until("it can't be reached", async () => /Needs attention/u.test(await badge(page)));
  await save(live, off);
  await until("it has nothing to do", async () => idle.test(await badge(page)));
});

void test("two connections can't send to the same topics", async (context) => {
  const { add, save } = await taproom(context);
  const first = await add();
  const second = await add({ label: "Other" });
  assert.equal((await save(`${first}/live-state`, LIVE)).status, 303);
  const taken = await save(`${second}/live-state`, LIVE);
  assert.match(error(taken.body), /Cellar already sends live state to tapboard/u);
  assert.equal((await save(`${second}/live-state`, { ...LIVE, topicWord: "bar" })).status, 303);
});

void test("the password stays with its broker, and a refused one says so", async (context) => {
  const { admin, broker, add, save, badge } = await taproom(context, {
    login: { username: "tapboard", password: PASSWORD },
  });
  const page = await add();
  await save(`${page}/live-state`, LIVE);
  await until("it works", async () => /Status Working/u.test(await badge(page)));
  const signIn = (more: Record<string, string>) =>
    admin.post(`${page}/endpoint`, { url: "mqtt://broker.lan", username: "tapboard", ...more });

  await signIn({});
  await until("it signed in again", () => broker.connected === 1);
  const before = broker.logins.length;
  await signIn({ url: "mqtt://other.lan" });
  assert.match(await badge(page), /Needs attention The password is missing/u);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(broker.logins.length, before, "nobody else is told the password");
  assert.doesNotMatch(await admin.get(page), /placeholder="Saved"/u);

  await signIn({ password: "wrong" });
  assert.match(await badge(page), /Off Tapboard stopped it while something was missing/u);
  await admin.post(`${page}/enabled`, { enabled: "true" });
  await until("it was refused", async () =>
    /Needs attention The broker refused the user name or password/u.test(await badge(page)),
  );
  await signIn({ password: PASSWORD });
  await until("it works again", async () => /Status Working/u.test(await badge(page)));
  assert.doesNotMatch(await admin.get(page), /PRIVATE|wrong/u);
});
