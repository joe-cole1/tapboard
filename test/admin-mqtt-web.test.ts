import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createDefaultOutboundRuntime } from "../src/application.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import type { StateMessage } from "../src/features/outbound/messages.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  addConnection,
  connectionKinds,
  connectionList,
  connectionPage,
  filterPage,
  liveStatePage,
  mappingPage,
  previewMapping,
  saveConnection,
  statusOf,
} from "./fixtures/connection-views.ts";
import { equipmentFor } from "./fixtures/equipment.ts";
import { startFakeBroker, toFakeBroker, type FakeBrokerOptions } from "./fixtures/fake-broker.ts";

const SECRET_KEY = Buffer.alloc(32, 9).toString("base64url");
const PASSWORD = "PRIVATE-PASSWORD";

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
  const add = (more: Record<string, string> = {}) =>
    addConnection(admin, "mqtt", {
      label: "Cellar",
      url: "mqtt://broker.lan",
      username: "tapboard",
      password: PASSWORD,
      allowPrivateNetwork: "on",
      enabled: "on",
      ...more,
    });
  const save = (page: string, action: string, form: Record<string, string>) =>
    saveConnection(admin, page, action, form);
  const badge = (page: string) => statusOf(admin, page);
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
  assert.equal(
    (await connectionKinds(admin)).kinds.find(({ label }) => label === "MQTT broker")?.text,
    "Reads sensors from a broker you run, sends live state to it, or both.",
  );
  const page = await add();
  assert.equal(
    await badge(page),
    "Waiting for first data: Nothing to do yet. Choose topics to read, or turn on live state.",
  );
  const shown = await connectionPage(admin, page);
  assert.deepEqual(shown.destination!.broker, {
    url: "mqtt://broker.lan:1883",
    username: "tapboard",
    isPasswordSaved: true,
  });
  assert.doesNotMatch(JSON.stringify(shown), /PRIVATE/u);
  const [listed] = (await connectionList(admin)).connections;
  assert.deepEqual([listed?.name, listed?.about], ["Cellar", "MQTT broker · Gets nothing"]);
  assert.equal(broker.logins.length, 0);
  assert.equal((await act(admin, `${page}/test`)).said, "Test worked.");
  assert.deepEqual(broker.logins, [{ username: "tapboard", password: PASSWORD }]);
  assert.deepEqual(broker.published, []);
});

void test("the add form refuses what a broker can't have", async (context) => {
  const { admin } = await taproom(context);
  const refused = async (more: Record<string, string>) => {
    const answer = await act(admin, "/admin/connections/new/mqtt", {
      label: "Cellar",
      url: "mqtt://broker.lan",
      ...more,
    });
    assert.equal(answer.status, 400, answer.said);
    return answer;
  };
  assert.match((await refused({ url: "" })).fields!.url!, /Enter the broker's address/u);
  await refused({ url: "http://broker.lan" });
  const inAddress = await refused({ url: `mqtt://tapboard:${PASSWORD}@broker.lan` });
  assert.doesNotMatch(inAddress.raw, /PRIVATE/u);
  assert.match((await refused({ password: PASSWORD })).said, /user name/u);
});

void test("topics are found, chosen and then feed the Tap", async (context) => {
  const { admin, broker, add, save, badge } = await taproom(context);
  const page = await add();
  const before = (await connectionPage(admin, page)).latest!;
  assert.equal(before.mapping.label, "Choose topics");
  assert.match(before.nothingYet, /^No topics chosen yet\./u);
  const find = (topicFilter: string) => act(admin, `${page}/mapping/find`, { topicFilter });
  assert.match((await find("scales#")).said, /Enter a topic, such as scale\/#/u);

  broker.publish("scales/keg-1", '{"kg":20.5,"name":"PRIVATE"}', true);
  broker.publish("scales/keg-2", "18", true);
  const found = await find("scales/#");
  assert.deepEqual([found.status, found.said], [200, "Choose a field above to map it."]);
  const view = await mappingPage(admin, page);
  assert.deepEqual(
    view
      .received!.fields.map(({ field, type, value, note }) => [field, type, value, note])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
    [
      ["scales/keg-1.kg", "Number", "20.5", "Stored by the broker, not counted"],
      ["scales/keg-1.name", "Text", "", "Stored by the broker, not counted"],
      ["scales/keg-2", "Number", "18", "Stored by the broker, not counted"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE/u);
  assert.match(
    (await previewMapping(admin, page, WEIGHT)).rows[0]!.preview,
    /^20\.5 → .* → Tap 1 level\. The broker had stored this message, so Tapboard waits for the next one\.$/u,
  );

  assert.equal((await save(page, "mapping", WEIGHT)).status, 200);
  assert.equal((await mappingPage(admin, page)).rows[0]?.field, "scales/keg-1.kg");
  await until("only that topic is read", () => broker.subscriptions.at(-1)?.[0] === "scales/keg-1");
  assert.deepEqual(broker.subscriptions.at(-1), ["scales/keg-1"]);
  await until("the stored message is shown", async () => {
    const [row] = (await connectionPage(admin, page)).latest!.rows;
    return (
      row?.field === "scales/keg-1.kg" &&
      row.received === "20.5, stored by the broker, not counted" &&
      row.becomes === null
    );
  });
  assert.equal(await badge(page), "Waiting for first data: No readings yet.");

  broker.publish("scales/keg-1", '{"kg":19.5}', true);
  await until("the reading arrived", async () => /^Working/u.test(await badge(page)));
  const shown = await connectionPage(admin, page);
  assert.match(shown.statusNote, /^Last reading/u);
  const sentences = shown.history.map(({ sentence }) => sentence);
  const first = sentences.findIndex((sentence) => sentence.startsWith("First reading for Tap 1"));
  const connected = sentences.findIndex((sentence) =>
    sentence.startsWith("Connected to the broker"),
  );
  assert.ok(first >= 0 && connected > first, sentences.join(" | "));
  assert.equal(
    (await connectionList(admin)).connections[0]?.about,
    "MQTT broker · Gives Tap 1 level",
  );
  assert.doesNotMatch(JSON.stringify(shown), /PRIVATE/u);
});

void test("a mapping refuses the topics Tapboard sends to", async (context) => {
  const { admin, add, save } = await taproom(context);
  const page = await add();
  const own = await save(page, "mapping", {
    ...WEIGHT,
    row_0_field: "tapboard/tap/1/state.level.percent",
    row_0_is: "fill_percentage:percent",
  });
  assert.notEqual(own.status, 200);
  assert.match(own.said, /Tapboard itself sends to tapboard\/tap\/1\/state/u);
  const wild = await save(page, "mapping", { ...WEIGHT, row_0_field: "scales/+" });
  assert.notEqual(wild.status, 200);
  assert.match(wild.said, /stands for more than one topic/u);
  assert.match((await connectionPage(admin, page)).latest!.nothingYet, /No topics chosen yet/u);
});

void test("live state goes to one topic for each Tap and chosen Equipment, and is cleaned up", async (context) => {
  const { admin, broker, tap, tank, add, save } = await taproom(context);
  const page = await add();
  assert.deepEqual((await liveStatePage(admin, page)).broker?.topics, []);
  const bad = await save(page, "live-state", { ...LIVE, topicWord: "two words" });
  assert.equal(bad.status, 400);
  assert.match(bad.said, /topic word/iu);
  const saved = await save(page, "live-state", {
    ...LIVE,
    discovery: "on",
    [`equipment_${tank.id}`]: "on",
  });
  assert.equal(saved.status, 200, saved.said);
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
  const { topics } = (await liveStatePage(admin, page)).broker!;
  assert.deepEqual(
    topics.filter(({ topic }) => topic === state || topic === tankState),
    [
      { label: "Tap 1: Left", topic: state },
      { label: "CO2 tank", topic: tankState },
    ],
  );
  assert.match(await statusOf(admin, page), /^Working/u);

  // The filter only has Taps, because a broker gets no events.
  assert.equal((await filterPage(admin, page)).events, null);
  assert.equal((await save(page, "filter", { taps: "chosen" })).status, 200);
  await until("the Tap is gone", () => !broker.retained.has(state));
  assert.ok(broker.retained.has(tankState), "and the Equipment isn't");
  assert.equal(broker.retained.has(`homeassistant/device/tapboard_${tap.id}/config`), false);

  assert.match(
    (await connectionPage(admin, page)).remove!.impact,
    /deletes what it stored on the broker/u,
  );
  await act(admin, `${page}/remove`);
  await until("nothing is left", () => broker.retained.size === 0);
  await until("it left", () => broker.connected === 0);
  assert.equal((await connectionPage(admin, page)).statusNote, "Removed.");
});

void test("saving a setting doesn't tell the broker that Tapboard was gone", async (context) => {
  const { broker, tap, add, save } = await taproom(context);
  const page = await add();
  await save(page, "live-state", LIVE);
  const state = `tapboard/tap/${tap.id}/state`;
  await until("it is stored", () => broker.retained.has(state));
  const before = broker.logins.length;
  assert.equal((await save(page, "filter", { taps: "chosen" })).status, 200);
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
  await save(page, "mapping", WEIGHT);
  await save(page, "live-state", LIVE);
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
  assert.equal((await save(page, "mapping", WEIGHT)).status, 200);
  const taken = await save(page, "live-state", { ...LIVE, topicWord: "scales" });
  assert.match(taken.said, /This connection reads scales\/keg-1, .*Choose another topic word\./u);
  assert.equal((await save(page, "live-state", LIVE)).status, 200);
  assert.equal((await save(page, "mapping", WEIGHT)).status, 200);
  assert.equal((await liveStatePage(admin, page)).broker?.topicWord, "tapboard");
});

void test("the readings have no key to replace, and stop only with their connection", async (context) => {
  const { admin, add, save } = await taproom(context);
  const page = await add();
  await save(page, "mapping", WEIGHT);
  assert.match((await act(admin, `${page}/rotate`)).said, /it has no key to replace/u);
  const id = page.split("/").at(-1)!;
  const disabled = await admin.api("POST", `/api/admin/telemetry/sources/${id}/disable`);
  assert.equal(disabled.status, 409);
});

void test("a broker with nothing left to do keeps no old status", async (context) => {
  const { broker, add, save, badge } = await taproom(context);
  const page = await add();
  const off = { ...LIVE, enabled: "" };
  const idle = /Waiting for first data: Nothing to do yet\./u;
  await save(page, "live-state", LIVE);
  await until("it works", async () => /^Working/u.test(await badge(page)));
  assert.equal((await save(page, "live-state", off)).status, 200);
  await until("it has nothing to do", async () => idle.test(await badge(page)));

  await broker.close();
  await save(page, "live-state", LIVE);
  await until("it can't be reached", async () => /Needs attention/u.test(await badge(page)));
  await save(page, "live-state", off);
  await until("it has nothing to do", async () => idle.test(await badge(page)));
});

void test("two connections can't send to the same topics", async (context) => {
  const { add, save } = await taproom(context);
  const first = await add();
  const second = await add({ label: "Other" });
  assert.equal((await save(first, "live-state", LIVE)).status, 200);
  const taken = await save(second, "live-state", LIVE);
  assert.match(taken.said, /Cellar already sends live state to tapboard/u);
  assert.equal((await save(second, "live-state", { ...LIVE, topicWord: "bar" })).status, 200);
});

void test("the password stays with its broker, and a refused one says so", async (context) => {
  const { admin, broker, add, save, badge } = await taproom(context, {
    login: { username: "tapboard", password: PASSWORD },
  });
  const page = await add();
  await save(page, "live-state", LIVE);
  await until("it works", async () => /^Working/u.test(await badge(page)));
  const signIn = (more: Record<string, string>) =>
    save(page, "endpoint", { url: "mqtt://broker.lan", username: "tapboard", ...more });

  await signIn({});
  await until("it signed in again", () => broker.connected === 1);
  const before = broker.logins.length;
  await signIn({ url: "mqtt://other.lan" });
  assert.match(await badge(page), /Needs attention: The password is missing/u);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(broker.logins.length, before, "nobody else is told the password");
  assert.equal((await connectionPage(admin, page)).destination!.broker!.isPasswordSaved, false);

  await signIn({ password: "wrong" });
  assert.match(await badge(page), /Off: Tapboard stopped it while something was missing/u);
  await save(page, "enabled", { enabled: "true" });
  await until("it was refused", async () =>
    /Needs attention: The broker refused the user name or password/u.test(await badge(page)),
  );
  await signIn({ password: PASSWORD });
  await until("it works again", async () => /^Working/u.test(await badge(page)));
  assert.doesNotMatch(JSON.stringify(await connectionPage(admin, page)), /PRIVATE|wrong/u);
});
