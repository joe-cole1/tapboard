import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { insertConnection } from "../src/features/connectors/repository.ts";
import type { HomeAssistantEntity } from "../src/features/outbound/transports/home-assistant.ts";
import { canGiveNumbers, HomeAssistantSensors } from "../src/features/signals/home-assistant.ts";
import { LinkedReadings } from "../src/features/signals/linked-readings.ts";
import type { MappingRow } from "../src/features/signals/mapping.ts";
import { validateExternalTelemetryPayload } from "../src/features/telemetry/telemetry-validation.ts";
import { isApplicationError } from "../src/shared/errors.ts";
import { row, signalTaproom } from "./fixtures/signal-taproom.ts";

const WEIGHT = "sensor.keg_1_weight";
const POURED = "sensor.keg_1_poured";
const OWN_STATE = "sensor.tapboard_tap_1_volume";
const scale = (values: Partial<MappingRow> = {}) => row({ field: WEIGHT, ...values });
const meter = (values: Partial<MappingRow> = {}) =>
  row({ field: POURED, metric: "dispensed_volume", unit: "ml", ...values });

/** The taproom with a Home Assistant connection; `states` is what Home Assistant shows now. */
function taproom(context: TestContext, name = "Home Assistant") {
  const room = signalTaproom(context);
  const id = randomUUID();
  insertConnection(room.database, id, "home-assistant", room.now().toISOString());
  const states = new Map<string, string>();
  const calls = { connected: true, watched: [] as (readonly string[])[], lists: 0 };
  let entities: readonly HomeAssistantEntity[] = [];
  const sensors: HomeAssistantSensors = new HomeAssistantSensors({
    database: room.database,
    telemetryService: room.telemetry,
    signalService: room.signals,
    link: {
      entityStates: () => (calls.connected ? states : undefined),
      listEntities: () => {
        calls.lists += 1;
        return Promise.resolve(calls.connected ? entities : undefined);
      },
      isFromTapboard: (_id, entity) => entity === OWN_STATE,
      watchedEntitiesChanged: (changed) => calls.watched.push(sensors.watchedEntities(changed)),
    },
    clock: room.now,
  });
  const messages = () =>
    room.database
      .prepare<[], { n: number }>("SELECT count(*) AS n FROM telemetry_measurements")
      .get()!.n;
  return {
    ...room,
    id,
    states,
    calls,
    sensors,
    readings: new LinkedReadings({
      database: room.database,
      telemetryService: room.telemetry,
      signalService: room.signals,
    }),
    messages,
    offers: (next: readonly HomeAssistantEntity[]) => {
      entities = next;
    },
    map: (...rows: MappingRow[]) =>
      sensors.saveMapping(
        { id, name },
        { timeField: null, rows },
        { revision: sensors.getInput(id).revision, taken: {} },
      ),
    /** `change` says what Home Assistant shows in each second. */
    pass: (seconds: number, change: (second: number) => void = () => undefined) => {
      let second = 0;
      return room.pass(seconds, () => {
        change((second += 1));
        sensors.tick();
      });
    },
    history: () =>
      room.database
        .prepare<[], { code: string }>("SELECT code FROM connection_log ORDER BY id")
        .all()
        .map(({ code }) => code),
  };
}

void test("the first mapping makes the connection a source, with a key that works nowhere", (context) => {
  const room = taproom(context);
  assert.equal(room.sensors.getInput(room.id).revision, "");
  assert.deepEqual(room.sensors.watchedEntities(room.id), []);
  room.map(scale());
  const source = room.telemetry.getSourceById(room.id)!;
  assert.equal(source.name, "Home Assistant");
  assert.equal(room.telemetry.getTapAuthority(room.tapId).level?.sourceId, room.id);
  assert.deepEqual(room.calls.watched, [[WEIGHT]], "Home Assistant is asked for it at once");
  assert.throws(() => room.telemetry.rotateSourceKey(room.id), /no key to replace/u);

  // Someone else's first save, from a page opened before this one.
  assert.throws(
    () =>
      room.sensors.saveMapping(
        { id: room.id, name: "Home Assistant" },
        { timeField: null, rows: [scale({ unit: "lb" })] },
        { revision: "", taken: {} },
      ),
    /changed since you opened/u,
  );
});

void test("a name another scale has is refused, and nothing is saved", (context) => {
  const room = taproom(context);
  room.telemetry.createSource({ name: "Home Assistant" });
  assert.throws(() => room.map(scale()), /called Home Assistant/u);
  assert.equal(room.telemetry.getSourceById(room.id), undefined);
  assert.equal(room.sensors.getInput(room.id).revision, "");
});

void test("a full keg stays current, though Home Assistant says nothing new", async (context) => {
  const room = taproom(context);
  room.map(scale());
  room.states.set(WEIGHT, "23");
  await room.pass(1);
  assert.equal(room.messages(), 1);
  await room.pass(600);
  assert.equal(room.messages(), 121, "every 5 seconds");
  const [reading] = room.telemetry.listLatestReadings(room.id);
  assert.ok(room.now().getTime() - Date.parse(reading!.receivedAt) < 5_000);
  assert.deepEqual(room.history(), ["readings_started"]);
  assert.deepEqual(room.pours(), []);
});

void test("nothing is repeated while Home Assistant isn't connected", async (context) => {
  const room = taproom(context);
  room.map(scale());
  room.states.set(WEIGHT, "23");
  await room.pass(1);
  room.calls.connected = false;
  await room.pass(400);
  assert.equal(room.messages(), 1);
  // A pour in between is found from the level when it's back.
  room.calls.connected = true;
  await room.pass(30);
  assert.deepEqual(room.history(), ["readings_started", "readings_resumed"]);
});

void test("one pour from a scale in kg", async (context) => {
  const room = taproom(context);
  room.map(scale());
  room.states.set(WEIGHT, "23");
  await room.pass(120);
  await room.pass(12, (second) => room.states.set(WEIGHT, (23 - 0.03 * second).toFixed(2)));
  await room.pass(120);
  assert.equal(room.pours().length, 1);
  assert.ok(Math.abs(room.pours()[0]! - 357) < 12, `${room.pours()[0]} ml`);
});

/** 40 seconds of beer at 30 ml a second, as a meter that reports every `every` seconds shows it. */
const pourFor = (room: ReturnType<typeof taproom>, every: number, before: number) => {
  let poured = 0;
  return room.pass(90, (second) => {
    if (second <= 40) poured += 30;
    if (second % every === 0) room.states.set(POURED, String(before + poured));
  });
};

for (const every of [1, 10, 30])
  // Tapboard repeats the count once a minute, at any moment before the pour.
  for (const idle of [58, 95, 119, 150])
    void test(`one pour from a counter that rises every ${every} s, after ${idle} s`, async (context) => {
      const room = taproom(context);
      room.map(meter());
      room.states.set(POURED, "1000");
      await room.pass(idle);
      await pourFor(room, every, 1000);
      await room.pass(120);
      assert.deepEqual(room.pours(), [1200]);
      await room.pass(600);
      assert.deepEqual(room.pours(), [1200], "repeating the count adds nothing");
      await pourFor(room, every, 2200);
      await room.pass(120);
      assert.deepEqual(room.pours(), [1200, 1200]);
    });

for (const starts of [1, 3, 5])
  void test(`the right volume from a flow rate that starts ${starts} s after a repeat`, async (context) => {
    const room = taproom(context);
    room.map(row({ field: "sensor.flow", metric: "flow_rate", unit: "l_min" }));
    room.states.set("sensor.flow", "0");
    await room.pass(60);
    // 12 seconds at 2 litres a minute; Home Assistant says nothing while the rate stays the same.
    await room.pass(60, (second) => {
      if (second === starts) room.states.set("sensor.flow", "2");
      if (second === starts + 12) room.states.set("sensor.flow", "0");
    });
    assert.deepEqual(room.pours(), [400]);
  });

void test("a Tap with only a counter stays current", async (context) => {
  const room = taproom(context);
  room.map(meter());
  room.states.set(POURED, "1000");
  await room.pass(1200);
  const [reading] = room.telemetry.listLatestReadings(room.id);
  assert.ok(room.now().getTime() - Date.parse(reading!.receivedAt) <= 60_000);
  assert.deepEqual(room.history(), ["readings_started"]);
});

void test("a counter that is gone is no problem while another sensor still reports", async (context) => {
  const room = taproom(context);
  room.map(scale({ tapNumber: 1 }), meter());
  room.states.set(WEIGHT, "23").set(POURED, "1000");
  await room.pass(7);
  room.states.set(POURED, "1100");
  await room.pass(1);
  room.states.delete(POURED);
  await room.pass(120);
  assert.deepEqual(room.signals.status(room.id), {});
  assert.ok(!room.history().includes("signal.no_match"));
});

void test("unavailable is skipped, and three in a row need attention", async (context) => {
  const room = taproom(context);
  room.map(scale());
  room.states.set(WEIGHT, "23");
  await room.pass(1);
  room.states.set(WEIGHT, "unavailable");
  await room.pass(10);
  assert.deepEqual(room.signals.status(room.id), {});
  await room.pass(5);
  assert.equal(room.signals.status(room.id).problem?.code, "signal.not_a_number.total_weight");
  assert.equal(room.messages(), 1);
  room.states.set(WEIGHT, "23");
  await room.pass(5);
  assert.deepEqual(room.signals.status(room.id), {});
});

void test("a sensor that is missing gets a minute, as when Home Assistant starts", async (context) => {
  const room = taproom(context);
  room.map(scale());
  await room.pass(55);
  assert.deepEqual(room.signals.status(room.id), {});
  await room.pass(10);
  assert.equal(room.signals.status(room.id).problem?.code, "signal.no_match");
  room.states.set(WEIGHT, "23");
  await room.pass(5);
  assert.deepEqual(room.signals.status(room.id), {});
});

void test("only the mapped fields that can be entities are asked for", (context) => {
  const room = taproom(context);
  room.map(
    scale(),
    row({ field: "readings[0].value", metric: "temperature", unit: "c" }),
    row({ field: "sensor.Line-psi", metric: "pressure", unit: "psi" }),
  );
  assert.deepEqual(room.sensors.watchedEntities(room.id), [WEIGHT]);
});

void test("a name JavaScript gives a meaning to is only a name", async (context) => {
  const room = taproom(context);
  room.map(
    scale({ field: "constructor.weight" }),
    row({ field: "sensor.__proto__", metric: "temperature", unit: "c" }),
  );
  room.states.set("constructor.weight", "23").set("sensor.__proto__", "4");
  await room.pass(1);
  assert.equal(room.telemetry.listLatestReadings(room.id).length, 2);
  assert.equal(Object.hasOwn(Object, "weight"), false);
});

void test("removing is refused while a Tap uses it, and then stops the readings", async (context) => {
  const room = taproom(context);
  room.readings.removed(room.id);
  room.map(scale());
  room.states.set(WEIGHT, "23");
  assert.throws(() => room.readings.removed(room.id), /assigned to a Tap/u);
  room.map();
  assert.equal(room.telemetry.getTapAuthority(room.tapId).level, null);
  room.readings.removed(room.id);
  room.readings.renamed(room.id, "Something else");
  await room.pass(30);
  assert.equal(room.messages(), 0);
  assert.deepEqual(room.sensors.watchedEntities(room.id), []);
});

void test("the source keeps the connection's name", (context) => {
  const room = taproom(context);
  room.readings.renamed(room.id, "Not a source yet");
  room.map(scale());
  room.telemetry.createSource({ name: "Kitchen" });
  room.readings.renamed(room.id, "Home");
  assert.equal(room.telemetry.getSourceById(room.id)!.name, "Home");
  assert.throws(() => room.readings.renamed(room.id, "Kitchen"), /called Kitchen/u);
});

void test("only what can be a number is suggested, and the list is kept for a minute", async (context) => {
  const room = taproom(context);
  const entity = (id: string, state: string, unit = ""): HomeAssistantEntity => ({
    id,
    name: id,
    state,
    unit,
    fromTapboard: id === OWN_STATE,
  });
  room.offers([
    entity(WEIGHT, "23", "kg"),
    entity("sensor.keg_2_weight", "unavailable", "kg"),
    entity("input_number.tare", "4.2"),
    entity("sensor.washer", "idle"),
    entity("light.bar", "on"),
    entity("sensor.Odd-name", "1", "kg"),
    entity(OWN_STATE, "11.8", "L"),
  ]);
  const ids = async () => {
    const entities = await room.sensors.entities(room.id);
    return entities === undefined
      ? ["not connected"]
      : [...entities.values()].filter(canGiveNumbers).map(({ id }) => id);
  };
  assert.deepEqual(await ids(), [WEIGHT, "sensor.keg_2_weight", "input_number.tare"]);
  await ids();
  assert.equal(room.calls.lists, 1);
  await room.pass(60);
  room.calls.connected = false;
  assert.deepEqual(await ids(), ["not connected"]);
});

void test("a sensor that shows Tapboard's own live state can't feed a Tap", (context) => {
  const room = taproom(context);
  assert.throws(
    () => room.map(scale(), row({ field: OWN_STATE, metric: "temperature", unit: "c" })),
    (error) =>
      isApplicationError(error) &&
      error.code === "signals.own_state" &&
      error.clientMessage.includes(OWN_STATE),
  );
  assert.equal(room.sensors.getInput(room.id).rows.length, 0, "nothing was saved");
});

void test("a sensor can belong to Equipment, and warns through the same limits", async (context) => {
  const room = taproom(context);
  const { equipment } = room;
  const keezer = equipment.create({ name: "Keezer", kind: "fridge" });
  room.map({
    field: "sensor.keezer",
    metric: "temperature",
    unit: "f",
    scale: 1,
    offset: 0,
    equipment: "Keezer",
  });
  room.states.set("sensor.keezer", "39.2");
  await room.pass(1);
  assert.equal(equipment.get(keezer.id).readings[0]?.value, 4);
  equipment.setLimits(
    keezer.id,
    "temperature",
    { low: null, high: 7, durationMs: 60_000 },
    equipment.get(keezer.id).updatedAt,
  );
  await room.pass(300);
  assert.deepEqual(room.events, []);
  // Home Assistant says a change once; the value is repeated, so the wait still runs out.
  room.states.set("sensor.keezer", "50");
  await room.pass(90);
  assert.deepEqual(room.events, [["equipment_temperature", "active", "warning"]]);
  assert.equal(room.messages(), 0, "no Tap has a reading from it");
  assert.throws(() => room.readings.removed(room.id), /Equipment/u);
});

void test("Home Assistant turned off gives way to the second choice, and returns when it is on", async (context) => {
  const room = taproom(context);
  room.map(scale());
  const { source: spare } = room.telemetry.createSource({ name: "Spare" });
  const inputs = [room.id, spare.id];
  room.telemetry.setTapInputs(room.tapId, { level: inputs, condition: [], flow: [] });
  const inUse = () => room.telemetry.getTapAuthority(room.tapId).level?.sourceId;
  room.states.set(WEIGHT, "23");
  const run = (seconds: number) =>
    room.pass(seconds, (second) => {
      if (second % 10 !== 0) return;
      room.telemetry.ingestSingle(
        spare,
        1,
        validateExternalTelemetryPayload({
          measured_at: room.now().toISOString(),
          // Two scales never agree.
          readings: [{ metric: "total_weight", value: 22_400, unit: "g" }],
        }),
      );
    });
  await run(660);
  assert.equal(inUse(), room.id);
  room.calls.connected = false;
  await run(90);
  assert.equal(inUse(), spare.id);
  // Neither can be removed while the Tap still lists it.
  assert.throws(() => room.readings.removed(room.id), /assigned to a Tap/u);
  assert.throws(() => room.telemetry.disableSource(spare.id), /assigned to a Tap/u);
  room.calls.connected = true;
  await run(240);
  assert.equal(inUse(), spare.id, "not before five steady minutes");
  await run(90);
  assert.equal(inUse(), room.id);
  assert.deepEqual(room.pours(), []);
  // A value or a key never reaches the history.
  const history = room.database
    .prepare<[], object>("SELECT * FROM connection_log")
    .all()
    .map((entry) => JSON.stringify(entry))
    .join();
  assert.doesNotMatch(history, /22400|22_400|"23"|tbk_/u);
});
