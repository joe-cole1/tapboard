import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { ConnectionTestResult } from "../src/features/connectors/types.ts";
import { listConnectionLog } from "../src/features/connectors/repository.ts";
import type { MqttReceived } from "../src/features/outbound/transports/mqtt.ts";
import { isTopicFilter, MqttSensors } from "../src/features/signals/mqtt.ts";
import type { MappingRow } from "../src/features/signals/mapping.ts";
import { canonicalPath } from "../src/features/signals/message.ts";
import { insertConnection } from "../src/features/connectors/repository.ts";
import { row, signalTaproom } from "./fixtures/signal-taproom.ts";

const ID = "00000000-0000-4000-8000-00000000000b";
const BROKER = { id: ID, name: "Broker" };

const said = (topic: string, value: unknown, stored = false): MqttReceived => ({
  topic,
  payload: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)),
  stored,
});
/** A field as an operator types it. */
const field = (typed: string) => canonicalPath(typed)!;
const scale = (values: Partial<MappingRow> = {}) =>
  row({ field: field("scales/keg-1"), ...values });

function setup(context: TestContext) {
  const taproom = signalTaproom(context);
  insertConnection(taproom.database, ID, "mqtt", taproom.now().toISOString());
  const link = {
    word: "tapboard",
    changed: [] as string[],
    result: { outcome: "ok" } as ConnectionTestResult,
    found: [] as MqttReceived[],
    filters: [] as string[],
  };
  const sensors: MqttSensors = new MqttSensors({
    database: taproom.database,
    telemetryService: taproom.telemetry,
    signalService: taproom.signals,
    clock: taproom.now,
    link: {
      topicsChanged: (id) => link.changed.push(id),
      topicWord: () => link.word,
      listen: (_id, filter, _forMs, onMessage) => {
        link.filters.push(filter);
        link.found.forEach(onMessage);
        return Promise.resolve(link.result);
      },
    },
  });
  const save = (...rows: readonly MappingRow[]) =>
    sensors.saveMapping(
      BROKER,
      { timeField: null, rows },
      { revision: sensors.getInput(ID).revision, taken: {} },
    );
  const level = () => {
    const reading = taproom.telemetry
      .listLatestReadings(ID)
      .find(({ metric }) => metric === "total_weight");
    return reading && { grams: reading.value, at: reading.receivedAt };
  };
  return { ...taproom, link, sensors, save, level };
}

void test("a topic's plain number or JSON becomes a Tap's reading", (context) => {
  const r = setup(context);
  assert.deepEqual(r.sensors.topics(ID), []);
  r.save(
    scale(),
    row({ field: field("zigbee2mqtt/cellar.temperature"), metric: "temperature", unit: "c" }),
  );
  assert.deepEqual(r.sensors.topics(ID), ["scales/keg-1", "zigbee2mqtt/cellar"]);
  assert.deepEqual(r.link.changed, [ID]);
  r.sensors.receive(ID, said("scales/keg-1", "20.5"));
  r.sensors.receive(ID, said("zigbee2mqtt/cellar", { temperature: 4.5, battery: 90 }));
  assert.deepEqual(
    r.telemetry.listLatestReadings(ID).map(({ metric, value }) => [metric, value]),
    [
      ["temperature", 4.5],
      ["total_weight", 20500],
    ],
  );
});

void test("a stored message is shown, but never becomes a reading", (context) => {
  const r = setup(context);
  r.save(scale());
  r.sensors.receive(ID, said("scales/keg-1", "20.5", true));
  assert.equal(r.level(), undefined);
  const [shown] = r.sensors.latest(ID);
  assert.equal(shown?.stored, true);
  assert.equal(shown?.fields.get(field("scales/keg-1"))?.number, 20.5);
  assert.deepEqual(listConnectionLog(r.database, ID), []);
  r.sensors.receive(ID, said("scales/keg-1", "19.5"));
  assert.equal(r.level()?.grams, 19500);
  assert.equal(r.sensors.latest(ID)[0]?.stored, false);
  // A reconnect brings the stored one again.
  r.sensors.receive(ID, said("scales/keg-1", "25", true));
  assert.equal(r.level()?.grams, 19500);
});

void test("live state is never read back, whichever Tapboard sent it", (context) => {
  const r = setup(context);
  const own = [
    "tapboard/tap/1/state.level.percent",
    '["tapboard"]',
    "homeassistant/device/tapboard_1/config.origin",
  ];
  for (const typed of own)
    assert.throws(() => r.save(scale({ field: field(typed) })), /Tapboard itself sends to/u, typed);
  assert.throws(() => r.save(scale({ field: field("scales/+") })), /more than one topic/u);
  assert.deepEqual(r.sensors.topics(ID), []);

  // Another Tapboard, or something that repeats what this one sent under another name.
  r.save(
    scale({
      field: field("garage/tap/1/state.level.percent"),
      metric: "fill_percentage",
      unit: "percent",
    }),
  );
  const state = { type: "tapboard.state", version: 1, level: { percent: 40 } };
  r.sensors.receive(ID, said("garage/tap/1/state", state));
  assert.deepEqual(r.telemetry.listLatestReadings(ID), []);
  assert.deepEqual(r.sensors.latest(ID), []);
  r.sensors.receive(ID, said("garage/tap/1/state", { level: { percent: 40 } }));
  assert.equal(r.telemetry.listLatestReadings(ID)[0]?.value, 40);
});

void test("every message is passed on once, when it arrives", async (context) => {
  const r = setup(context);
  r.save(scale());
  const at: (string | undefined)[] = [];
  await r.pass(12, () => {
    const second = r.now().getSeconds();
    if (second % 5 === 0) r.sensors.receive(ID, said("scales/keg-1", "20"));
    const { at: received } = r.level() ?? {};
    if (received !== undefined && received !== at.at(-1)) at.push(received);
  });
  assert.deepEqual(at, ["2026-12-24T15:00:05.000Z", "2026-12-24T15:00:10.000Z"]);
});

void test("a device's own time counts, so a late message doesn't replace a newer one", (context) => {
  const r = setup(context);
  r.sensors.saveMapping(
    BROKER,
    { timeField: field("scales/keg-1.time"), rows: [scale({ field: field("scales/keg-1.kg") })] },
    { revision: "", taken: {} },
  );
  const at = (seconds: number) => new Date(r.now().getTime() + seconds * 1_000).toISOString();
  r.sensors.receive(ID, said("scales/keg-1", { kg: 20, time: at(-10) }));
  r.sensors.receive(ID, said("scales/keg-1", { kg: 25, time: at(-60) }));
  assert.equal(r.level()?.grams, 20000);
  assert.equal(
    listConnectionLog(r.database, ID).some(({ code }) => code === "telemetry.out_of_order"),
    true,
  );
});

void test("what isn't a reading is told as a code, never with its text", (context) => {
  const r = setup(context);
  r.save(scale(), row({ field: field("fridge.c"), metric: "temperature", unit: "c" }));
  r.sensors.receive(ID, said("scales/keg-1", ""));
  assert.deepEqual(r.sensors.latest(ID), [], "an empty message only deletes a stored one");
  for (let count = 0; count < 3; count += 1)
    r.sensors.receive(ID, said("scales/keg-1", "PRIVATE offline"));
  r.sensors.receive(ID, said("fridge", { other: 1 }));
  r.sensors.tooLarge(ID);
  r.sensors.receive(ID, said("somewhere/else", "5"));
  const log = listConnectionLog(r.database, ID);
  assert.deepEqual(log.map(({ code }) => code).sort(), [
    "signal.message_too_large",
    "signal.no_match",
    "signal.not_a_number.total_weight",
  ]);
  assert.equal(JSON.stringify([log, r.sensors.latest(ID)]).includes("PRIVATE"), false);
});

void test("one busy topic doesn't use up the turn of what another topic feeds", (context) => {
  const r = setup(context);
  const tank = r.equipment.create({ name: "CO2 tank", kind: "co2_tank" });
  r.save(scale(), {
    field: field("tank"),
    metric: "total_weight",
    unit: "kg",
    scale: 1,
    offset: 0,
    equipment: tank.name,
  });
  const burst = r.telemetry.getSettings().rateLimitBurstSamples;
  for (let count = 0; count <= burst; count += 1) r.sensors.receive(ID, said("scales/keg-1", "20"));
  r.sensors.receive(ID, said("tank", "4"));
  assert.equal(r.equipment.get(tank.id)?.readings[0]?.value, 4_000);
  assert.equal(
    listConnectionLog(r.database, ID).some(({ code }) => code === "signal.rate_limited"),
    true,
  );
});

void test("Find topics shows names and numbers, leaves out Tapboard's own, and uses nothing", async (context) => {
  const r = setup(context);
  r.link.found = [
    said("scales/keg-2", "18.5", true),
    said("scales/keg-1", { kg: 20, name: "PRIVATE" }),
    said("tapboard/status", "online"),
    said("garage/tap/1/state", { type: "tapboard.state" }),
    ...Array.from({ length: 60 }, (_, index) => said(`z/${index}`, "1")),
    said("scales/keg-1", { kg: 21 }),
  ];
  assert.deepEqual(await r.sensors.findTopics(ID, "scales/#"), { outcome: "ok" });
  const topics = r.sensors.found(ID)!;
  assert.deepEqual(r.link.filters, ["scales/#"]);
  assert.equal(topics.length, 50);
  assert.deepEqual(
    topics
      .slice(0, 2)
      .map(({ topic, stored, fields }) => [
        topic,
        stored,
        [...fields].map(([name, { number }]) => [name, number]),
      ]),
    [
      ["scales/keg-1", false, [[field("scales/keg-1.kg"), 21]]],
      ["scales/keg-2", true, [[field("scales/keg-2"), 18.5]]],
    ],
  );
  assert.equal(JSON.stringify(topics.map(({ fields }) => [...fields])).includes("PRIVATE"), false);
  assert.deepEqual(r.sensors.latest(ID), []);
  assert.deepEqual(listConnectionLog(r.database, ID), []);
  r.link.result = { outcome: "problem", code: "mqtt_unreachable" };
  assert.equal((await r.sensors.findTopics(ID, "#")).outcome, "problem");
  assert.equal(r.sensors.found(ID), topics, "the last list stays while the broker is away");
  await assert.rejects(r.sensors.findTopics(ID, "scales#"), /Enter a topic/u);
  await r.pass(600, () => undefined);
  assert.equal(r.sensors.found(ID), undefined);
});

void test("a filter to listen on has its signs only where MQTT allows them", () => {
  for (const filter of ["#", "scales/#", "+/temperature", "scales/+/kg", "scale"])
    assert.equal(isTopicFilter(filter), true, filter);
  for (const filter of ["", "scales#", "#/scales", "sca+les", "a\u0000b", "x".repeat(257)])
    assert.equal(isTopicFilter(filter), false, filter);
});
