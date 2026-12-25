import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import test, { type TestContext } from "node:test";

import {
  MqttConnections,
  type MqttBroker,
  type MqttConnectionsOptions,
  type MqttReceived,
  type MqttTargets,
} from "../src/features/outbound/transports/mqtt.ts";
import type { StateMessage } from "../src/features/outbound/messages.ts";
import { startFakeBroker, toFakeBroker, type FakeBrokerOptions } from "./fixtures/fake-broker.ts";

const SECRET = "PRIVATE-PASSWORD";
const LEFT = "00000000-0000-4000-8000-000000000001";
const RIGHT = "00000000-0000-4000-8000-000000000002";
const TANK = "00000000-0000-4000-8000-000000000003";

const LIVE: MqttBroker = {
  destinationId: "d1",
  destinationVersionId: "v1",
  bindingGeneration: "1",
  url: "mqtt://broker.test:1883",
  username: null,
  allowPrivateNetwork: true,
  sending: { word: "tapboard", discovery: false },
};
const READING: MqttBroker = { ...LIVE, sending: null };

const state = (id: string, percent = 50): StateMessage => ({
  type: "tapboard.state",
  version: 1,
  sent_at: "2026-12-25T18:00:00.000Z",
  target: "tap",
  id,
  status: "ok",
  tap: { number: 1, name: "Left" },
  beverage: { name: "Mystery", style: null, abv: null, mystery: true },
  level: { percent, volume_ml: 9000, capacity_ml: 18000, servings: 25 },
  temperature_c: 4,
  measured_at: "2026-12-25T18:00:00.000Z",
  line_cleaned_at: null,
  line_cleaning_due_at: null,
});
const removed = (id: string): StateMessage =>
  ({ ...state(id), status: "removed", beverage: null, level: null }) as StateMessage;

async function until(what: string, holds: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    if (holds()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Never happened: ${what}`);
}

async function setup(
  context: TestContext,
  brokerOptions: FakeBrokerOptions = {},
  options: MqttConnectionsOptions = {},
) {
  const broker = await startFakeBroker(brokerOptions);
  const events: string[] = [];
  const received: MqttReceived[] = [];
  const errors: unknown[] = [];
  const wanted = {
    topics: [] as string[],
    targets: { known: [], sent: [] } as MqttTargets,
    tooLarge: 0,
  };
  const connections = new MqttConnections({
    ...toFakeBroker(broker),
    timeoutMs: 1_000,
    firstRetryMs: 5,
    topics: () => wanted.topics,
    targets: () => wanted.targets,
    equipmentMetrics: () => ["total_weight"],
    onMessage: (_id, message) => received.push(message),
    onTooLarge: () => {
      wanted.tooLarge += 1;
    },
    onConnectionStateChanged: ({ result }) =>
      events.push(result.outcome === "success" ? "ok" : result.errorCode!),
    onError: (error) => errors.push(error),
    ...options,
  });
  context.after(async () => {
    connections.stop();
    await broker.close();
    assert.deepEqual(errors, []);
  });
  return { broker, connections, events, received, wanted };
}

const topics = (published: readonly { readonly topic: string }[]) =>
  published.map(({ topic }) => topic);

void test("a connection opens only when something is read or sent over it", async (context) => {
  const { broker, connections, wanted } = await setup(context);
  assert.equal(await connections.connect(READING), undefined);
  assert.equal(broker.logins.length, 0);
  wanted.topics = ["scale/1"];
  assert.deepEqual(await connections.connect(READING), { outcome: "success" });
  assert.deepEqual(broker.subscriptions, [["scale/1"]]);
  assert.deepEqual(broker.published, [], "a connection that only reads publishes nothing");
  wanted.topics = [];
  assert.equal(await connections.connect(READING), undefined);
  await until("the connection closed", () => broker.connected === 0);
  assert.deepEqual(broker.published, [], "nor does it leave a last will");
});

void test("only exact topics are read, and a new mapping changes them on the open connection", async (context) => {
  const { broker, connections, received, wanted } = await setup(context);
  wanted.topics = ["scale/1", "scale/2"];
  await connections.connect(READING);
  wanted.topics = ["scale/2", "fridge"];
  await connections.connect(READING);
  assert.deepEqual(broker.subscriptions, [["scale/1", "scale/2"], ["fridge"]]);
  assert.equal(broker.logins.length, 1);
  for (const topic of ["scale/1", "scale/2", "fridge", "scale/3"]) broker.publish(topic, "1");
  await until("both arrived", () => received.length === 2);
  assert.deepEqual(topics(received), ["scale/2", "fridge"]);
});

void test("a stored message is marked, also after every reconnect, and a live one never is", async (context) => {
  const { broker, connections, received, wanted } = await setup(context);
  wanted.topics = ["scale/1"];
  broker.publish("scale/1", "old", true);
  await connections.connect(READING);
  await until("the stored one arrived", () => received.length === 1);
  broker.publish("scale/1", "new", true);
  await until("the live one arrived", () => received.length === 2);
  broker.drop();
  await until("the stored one arrived again", () => received.length === 3);
  assert.deepEqual(
    received.map(({ payload, stored }) => [payload.toString(), stored]),
    [
      ["old", true],
      ["new", false],
      ["new", true],
    ],
  );
});

void test("a message that is too large is left out, and the rest still arrives", async (context) => {
  const { broker, connections, events, received, wanted } = await setup(context);
  wanted.topics = ["camera", "scale/1"];
  await connections.connect(READING);
  broker.publish("camera", "x".repeat(300_000));
  broker.publish("camera", "x".repeat(16 * 1024 + 1));
  broker.publish("scale/1", "x".repeat(16 * 1024));
  broker.publish("scale/1", "5");
  await until("the others arrived", () => received.length === 2);
  assert.equal(wanted.tooLarge, 2);
  assert.deepEqual(topics(received), ["scale/1", "scale/1"]);
  assert.deepEqual(events, ["ok"], "the connection stayed open");
});

void test("a broker that is away is tried again, later and later, and gets everything when it returns", async (context) => {
  const { broker, connections, events, wanted } = await setup(context);
  await connections.connect(LIVE);
  assert.deepEqual(await connections.sendState(LIVE, state(LEFT)), { outcome: "success" });
  await broker.close();
  await until("three attempts failed", () => events.length >= 4);
  assert.deepEqual(new Set(events.slice(2)), new Set(["mqtt_unreachable"]));
  const { outcome, errorCode } = await connections.sendState(LIVE, state(LEFT));
  assert.deepEqual([outcome, errorCode], ["retryable_failure", "mqtt_unreachable"]);
  // A Tap was removed meanwhile.
  wanted.targets = {
    known: [
      { kind: "tap", id: LEFT },
      { kind: "tap", id: RIGHT },
    ],
    sent: [{ kind: "tap", id: RIGHT }],
  };
  await broker.reopen();
  await until("it came back", () => events.at(-1) === "ok");
  assert.equal(broker.retained.has(`tapboard/tap/${LEFT}/state`), false);
  assert.equal(broker.retained.get("tapboard/status"), "online");
});

void test("the wait between attempts doubles", async (context) => {
  const at: number[] = [];
  const { connections } = await setup(
    context,
    {},
    {
      firstRetryMs: 40,
      onConnectionStateChanged: () => at.push(performance.now()),
      lookup: () => Promise.resolve([]),
    },
  );
  await connections.connect(LIVE);
  await until("four attempts", () => at.length === 4);
  const [first, second, third] = [1, 2, 3].map((index) => at[index]! - at[index - 1]!);
  assert.ok(first! >= 38 && second! >= 78 && third! >= 158, `${first} ${second} ${third}`);
});

void test("a refused password isn't tried again until it changes", async (context) => {
  const login = { username: "tapboard", password: SECRET };
  const { broker, connections, events } = await setup(context, { login });
  const wrong = { ...LIVE, username: "tapboard", password: "wrong" };
  assert.deepEqual(await connections.connect(wrong), {
    outcome: "permanent_failure",
    errorCode: "mqtt_auth_refused",
  });
  await connections.sendState(wrong, state(LEFT));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(broker.logins.length, 1);
  assert.deepEqual(events, ["mqtt_auth_refused"]);
  const right = { ...wrong, password: SECRET, bindingGeneration: "2" };
  assert.deepEqual(await connections.connect(right), { outcome: "success" });
  assert.equal(JSON.stringify(events).includes(SECRET), false);
});

void test("a slow broker is given up on, and a send it never confirms counts as failed", async (context) => {
  const { broker, connections } = await setup(context, {}, { timeoutMs: 60 });
  broker.behaviour.silent = true;
  assert.equal((await connections.connect(LIVE))!.errorCode, "mqtt_timeout");
  broker.behaviour.silent = false;
  await until("it signed in", () => broker.connected === 1);
  await until("it said so", () => broker.retained.get("tapboard/status") === "online");
  broker.behaviour.unconfirmed = true;
  assert.equal((await connections.sendState(LIVE, state(LEFT))).errorCode, "mqtt_timeout");
  broker.behaviour.unconfirmed = false;
  assert.equal((await connections.sendState(LIVE, state(LEFT))).outcome, "success");
});

void test("a send that the connection is lost under fails at once", async (context) => {
  const { broker, connections } = await setup(context, {}, { timeoutMs: 60_000 });
  await connections.connect(LIVE);
  broker.behaviour.unconfirmed = true;
  const sending = connections.sendState(LIVE, state(LEFT));
  await until("it arrived", () => topics(broker.published).includes(`tapboard/tap/${LEFT}/state`));
  broker.behaviour.unconfirmed = false;
  broker.drop();
  assert.equal((await sending).errorCode, "mqtt_closed");
});

void test("a topic the broker doesn't allow is a problem, but the others are still read", async (context) => {
  const { broker, connections, events, received, wanted } = await setup(context);
  broker.behaviour.forbidden.add("secret/1");
  wanted.topics = ["secret/1", "scale/1"];
  assert.equal((await connections.connect(LIVE))!.errorCode, "mqtt_topic_refused");
  assert.deepEqual(events, ["mqtt_topic_refused"]);
  broker.publish("scale/1", "5");
  await until("it arrived", () => received.length === 1);
  assert.equal((await connections.sendState(LIVE, state(LEFT))).outcome, "success");
  assert.equal((await connections.test(LIVE)).errorCode, "mqtt_topic_refused");
});

void test("states are stored at the broker, which marks them offline when Tapboard is gone", async (context) => {
  const { broker, connections } = await setup(context);
  await connections.connect(LIVE);
  await connections.sendState(LIVE, state(LEFT, 50));
  await connections.sendState(LIVE, state(LEFT, 40));
  const stored = JSON.parse(broker.retained.get(`tapboard/tap/${LEFT}/state`)!) as StateMessage;
  assert.deepEqual(stored, state(LEFT, 40));
  assert.equal(broker.retained.get("tapboard/status"), "online");
  connections.stop();
  await until("offline", () => broker.retained.get("tapboard/status") === "offline");
  assert.equal(broker.retained.has(`tapboard/tap/${LEFT}/state`), true);
});

void test("a removed Tap is announced to who listens, and nothing of it stays stored", async (context) => {
  const { broker, connections } = await setup(context);
  const broadcast = { ...LIVE, sending: { word: "tapboard", discovery: true } };
  await connections.sendState(broadcast, state(LEFT));
  assert.equal(broker.retained.has(`homeassistant/device/tapboard_${LEFT}/config`), true);
  broker.published.length = 0;
  assert.equal((await connections.sendState(broadcast, removed(LEFT))).outcome, "success");
  assert.deepEqual(
    broker.published.map(({ topic, payload, retain }) => [
      topic,
      payload === "" ? "" : (JSON.parse(payload) as StateMessage).status,
      retain,
    ]),
    [
      [`tapboard/tap/${LEFT}/state`, "removed", false],
      [`homeassistant/device/tapboard_${LEFT}/config`, "", true],
      [`tapboard/tap/${LEFT}/state`, "", true],
    ],
  );
  assert.deepEqual([...broker.retained.keys()], ["tapboard/status"]);
});

void test("new settings delete what they no longer send, and nothing else", async (context) => {
  const { broker, connections, wanted } = await setup(context);
  const sending = (word: string, discovery: boolean): MqttBroker => ({
    ...LIVE,
    sending: { word, discovery },
  });
  const all = [
    { kind: "tap" as const, id: LEFT },
    { kind: "equipment" as const, id: TANK },
  ];
  wanted.targets = { known: all, sent: all };
  const stored = () => [...broker.retained.keys()].sort();
  const both = sending("tapboard", true);
  await connections.connect(both);
  await connections.sendState(both, state(LEFT));

  // The same topics: another version, or a restart, leaves them alone.
  const kept = stored();
  assert.equal(kept.length, 3);
  connections.close("d1", both);
  await connections.connect({ ...both, destinationVersionId: "v2" });
  assert.deepEqual(stored(), kept);

  const quiet = sending("tapboard", false);
  connections.close("d1", quiet);
  await connections.connect(quiet);
  await until("the device is gone", () => stored().length === 2);
  assert.deepEqual(stored(), ["tapboard/status", `tapboard/tap/${LEFT}/state`]);

  const moved = sending("garage", false);
  connections.close("d1", moved);
  await connections.sendState(moved, state(LEFT));
  await until("the old word is gone", () => !stored().some((topic) => /^tapboard/u.test(topic)));
  assert.deepEqual(stored(), ["garage/status", `garage/tap/${LEFT}/state`]);

  connections.close("d1", null);
  await until("nothing is left", () => stored().length === 0);
  await until("it left", () => broker.connected === 0);
  assert.deepEqual(stored(), [], "leaving adds no last will");
});

void test("changed settings take over without telling anyone Tapboard was gone", async (context) => {
  const { broker, connections, wanted } = await setup(context);
  const all = [{ kind: "tap" as const, id: LEFT }];
  wanted.targets = { known: all, sent: all };
  const both = { ...LIVE, sending: { word: "tapboard", discovery: true } };
  await connections.connect(both);
  await connections.sendState(both, state(LEFT));
  const status = () =>
    broker.published
      .filter(({ topic }) => topic === "tapboard/status")
      .map(({ payload }) => payload);
  // Two at once: the second one takes over from the first before that is ready.
  void connections.connect({ ...both, destinationVersionId: "v2" });
  const quiet = {
    ...both,
    destinationVersionId: "v3",
    sending: { word: "tapboard", discovery: false },
  };
  assert.deepEqual(await connections.connect(quiet), { outcome: "success" });
  await until("only the new one is left", () => broker.connected === 1);
  await until("the device is gone", () => broker.retained.size === 2);
  assert.deepEqual(new Set(status()), new Set(["online"]));
  assert.deepEqual([...broker.retained.keys()].sort(), [
    "tapboard/status",
    `tapboard/tap/${LEFT}/state`,
  ]);

  // A connection that never gets its answers must not stay open for that.
  broker.behaviour.unconfirmed = true;
  void connections.sendState(quiet, state(LEFT, 40));
  await until("it arrived", () => broker.published.at(-1)?.topic.endsWith("/state") === true);
  broker.behaviour.unconfirmed = false;
  await connections.connect({ ...quiet, destinationVersionId: "v4" });
  await until("only the new one is left", () => broker.connected === 1);
});

void test("the states go offline when the new settings can't sign in", async (context) => {
  const login = { username: "tapboard", password: SECRET };
  const { broker, connections } = await setup(context, { login });
  const right = { ...LIVE, username: "tapboard", password: SECRET };
  await connections.connect(right);
  const wrong = { ...right, password: "wrong", bindingGeneration: "2" };
  assert.equal((await connections.connect(wrong))?.errorCode, "mqtt_auth_refused");
  await until("offline", () => broker.retained.get("tapboard/status") === "offline");
  assert.equal(broker.connected, 0);
});

void test("a connection removed in the middle of a send or its start adds nothing afterwards", async (context) => {
  for (const during of ["start", "send"] as const) {
    const { broker, connections, wanted } = await setup(context);
    const left = { kind: "tap" as const, id: LEFT };
    wanted.targets = { known: [left], sent: during === "start" ? [] : [left] };
    const settings = { ...LIVE, sending: { word: "tapboard", discovery: true } };
    if (during === "send") await connections.connect(settings);
    broker.published.length = 0;
    // The broker has the first message, and Tapboard doesn't know that yet.
    broker.published.push = function (...messages) {
      broker.published.push = Array.prototype.push.bind(broker.published);
      connections.close("d1", null);
      return Array.prototype.push.apply(this, messages);
    };
    if (during === "start") await connections.connect(settings);
    else await connections.sendState(settings, state(LEFT));
    await until("it left", () => broker.connected === 0);
    assert.deepEqual([...broker.retained.keys()], [], during);
  }
});

void test("settings that change while it connects win", async (context) => {
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let lookups = 0;
  const { broker, connections, events } = await setup(
    context,
    {},
    {
      lookup: async () => {
        if (++lookups === 1) await waiting;
        return [{ address: "192.168.1.20", family: 4 }];
      },
    },
  );
  const old = connections.connect({ ...LIVE, username: "old", password: SECRET });
  const current = await connections.connect({ ...LIVE, username: "new", password: "other" });
  answer();
  assert.equal(current?.outcome, "success");
  assert.equal((await old)?.errorCode, "mqtt_closed_here");
  assert.deepEqual(
    broker.logins.map(({ username }) => username),
    ["new"],
  );
  assert.deepEqual(events, ["ok"], "nothing is said about the settings that are gone");
});

void test("Test signs in and asks for the topics, but publishes nothing", async (context) => {
  const { broker, connections, events, wanted } = await setup(context);
  wanted.topics = ["scale/1"];
  assert.deepEqual(await connections.test(LIVE), { outcome: "success" });
  assert.deepEqual(broker.subscriptions, [["scale/1"]]);
  await until("it left", () => broker.connected === 0);
  assert.deepEqual(broker.published, []);
  assert.deepEqual(events, []);
});

void test("a broker with a certificate must have the right one", async (context) => {
  const pem = execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"],
      ...["-nodes", "-days", "2", "-subj", "/CN=broker.test"],
      ...["-addext", "subjectAltName=DNS:broker.test", "-keyout", "-", "-out", "-"],
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  const cert = /-----BEGIN CERTIFICATE[\s\S]+/u.exec(pem)![0];
  const { broker, connections } = await setup(context, { tls: { key: pem, cert } });
  const secure = { ...LIVE, url: "mqtts://broker.test:8883", username: "a", password: SECRET };
  assert.equal((await connections.test(secure)).errorCode, "mqtt_certificate");
  const trusted = getCACertificates("default");
  setDefaultCACertificates([...trusted, cert]);
  context.after(() => setDefaultCACertificates(trusted));
  assert.equal((await connections.test(secure)).outcome, "success");
  const elsewhere = { ...secure, url: "mqtts://other.test:8883" };
  assert.equal((await connections.test(elsewhere)).errorCode, "mqtt_certificate");
  assert.equal(broker.logins.length, 1, "the password goes nowhere without the right certificate");
});
