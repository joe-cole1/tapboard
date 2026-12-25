import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { MappingRow } from "../src/features/signals/mapping.ts";
import { signalTaproom } from "./fixtures/signal-taproom.ts";

const MINUTE = 60;
const TANK = "CO₂ tank";

/** A CO₂ tank on a scale that posts its own JSON, with 4.6 kg of empty weight taken off. */
const tankRow: MappingRow = {
  field: "weight",
  metric: "total_weight",
  unit: "kg",
  scale: 1,
  offset: -4.6,
  equipment: TANK,
};

function room(context: TestContext) {
  const taproom = signalTaproom(context);
  const { signals, equipment, health } = taproom;
  const tank = equipment.create({ name: TANK, kind: "co2_tank" });
  const { source } = signals.createWebhook({ name: "Tank scale", keyInAddress: false });
  const map = (rows: readonly MappingRow[], id = source.id) =>
    signals.saveMapping(
      id,
      { timeField: "at", rows },
      { revision: signals.getInput(id).revision, taken: {} },
    );
  map([tankRow]);
  const send = (weight: unknown, values: Readonly<Record<string, unknown>> = {}) =>
    signals.receive(source, JSON.stringify({ weight, ...values }));
  const checks = () => taproom.equipment.get(tank.id).problems;
  let elapsed = 0;
  return {
    ...taproom,
    tank,
    source,
    map,
    send,
    checks,
    limits: (metric: "total_weight" | "temperature", low: number | null, high: number | null) =>
      equipment.setLimits(
        tank.id,
        metric,
        low === null && high === null ? null : { low, high, durationMs: 10 * MINUTE * 1_000 },
        equipment.get(tank.id).updatedAt,
      ),
    /** Passes time with a reading every minute, or none, and the regular check every 30 s. */
    minutes: (count: number, weight?: number) =>
      taproom.pass(count * MINUTE, () => {
        elapsed += 1;
        if (elapsed % 30 === 0) health.runSweepOnce();
        if (weight !== undefined && elapsed % 60 === 0) send(weight);
      }),
  };
}

void test("a mapped CO₂ tank warns when it is nearly empty, once, and says when it is full again", async (context) => {
  const { equipment, tank, send, limits, minutes, checks, events, database, pours } = room(context);
  assert.deepEqual(send(12.6), {
    outcome: "read",
    taps: [],
    equipment: [
      { name: TANK, outcome: "accepted", code: "telemetry.accepted", metrics: ["total_weight"] },
    ],
    skipped: [],
  });
  assert.equal(equipment.get(tank.id).readings[0]?.value, 8_000);

  limits("total_weight", 1_000, null);
  await minutes(20, 12.6);
  assert.deepEqual(events, []);

  // A short dip, such as someone leaning on it, is no warning.
  await minutes(5, 5);
  await minutes(5, 12.6);
  assert.deepEqual(events, []);

  await minutes(9, 5);
  assert.deepEqual(checks(), []);
  await minutes(20, 5);
  assert.deepEqual(checks(), ["equipment_weight"]);
  assert.deepEqual(events, [["equipment_weight", "active", "warning"]]);

  await minutes(2, 12.6);
  assert.deepEqual(checks(), []);
  assert.deepEqual(events.at(-1), ["equipment_weight", "healthy", "none"]);
  assert.equal(events.length, 2);
  const [incident] = equipment.incidents(tank.id);
  assert.equal(incident?.openEvidence?.value, 400);
  assert.notEqual(incident?.resolvedAtMs, null);

  // Equipment never reaches a Tap, its measurements or the pour detectors.
  const count = (table: string) =>
    database.prepare<[], { n: number }>(`SELECT count(*) AS n FROM ${table}`).get()!.n;
  for (const table of ["telemetry_measurements", "telemetry_ingest_receipts"])
    assert.equal(count(table), 0, table);
  assert.deepEqual(pours(), []);
});

void test("an empty tank that weighs a little less than expected is empty, not refused", async (context) => {
  const { equipment, tank, send, limits, minutes, checks } = room(context);
  limits("total_weight", 1_000, null);
  send(4.5);
  assert.equal(equipment.get(tank.id).readings[0]?.value, 0);
  await minutes(12, 4.5);
  assert.deepEqual(checks(), ["equipment_weight"]);
});

void test("a temperature can have a high limit, a low one, or both", async (context) => {
  const { equipment, tank, map, limits, send, pass, health, events, checks } = room(context);
  map([{ ...tankRow, field: "temp", metric: "temperature", unit: "c", offset: 0 }]);
  const hold = (temp: number) => {
    let step = 0;
    return pass(12 * MINUTE, () => {
      if (step++ % 60 === 0) send(undefined, { temp });
      if (step % 30 === 0) health.runSweepOnce();
    });
  };
  limits("temperature", null, 7);
  await hold(-3);
  assert.deepEqual(checks(), []);
  await hold(9);
  assert.deepEqual(checks(), ["equipment_temperature"]);
  await hold(4);
  assert.deepEqual(checks(), []);

  limits("temperature", 0, 7);
  await hold(-3);
  assert.deepEqual(checks(), ["equipment_temperature"]);
  // A new limit is judged at once, against the value it already has.
  limits("temperature", -5, 7);
  assert.deepEqual(checks(), []);
  await hold(9);
  limits("temperature", null, null);
  assert.deepEqual(checks(), []);
  assert.equal(events.length, 6);
  assert.equal(equipment.incidents(tank.id).length, 3);
});

void test("a device that reports only every ten minutes still warns", async (context) => {
  const { limits, send, pass, health, checks } = room(context);
  limits("total_weight", 1_000, null);
  let step = 0;
  await pass(25 * MINUTE, () => {
    if (step++ % (10 * MINUTE) === 0) send(5);
    if (step % 30 === 0) health.runSweepOnce();
  });
  assert.deepEqual(checks(), ["equipment_weight"]);
});

void test("a long silence is never counted as time outside the limits", async (context) => {
  const { equipment, tank, send, minutes, checks } = room(context);
  equipment.setLimits(
    tank.id,
    "total_weight",
    { low: 1_000, high: null, durationMs: 60 * MINUTE * 1_000 },
    tank.updatedAt,
  );
  send(5);
  // Nothing says that it is still low after an hour, only that nothing is heard.
  await minutes(70);
  assert.deepEqual(checks(), ["equipment_availability"]);
  await minutes(50, 5);
  assert.deepEqual(checks(), [], "the hour starts with the readings that came back");
  await minutes(15, 5);
  assert.deepEqual(checks(), ["equipment_weight"]);
});

void test("readings that stop are a warning of their own, and end when they return", async (context) => {
  const { limits, minutes, send, checks, events } = room(context);
  // Mapped but never heard: there is nothing to miss yet.
  await minutes(40);
  assert.deepEqual(events, []);

  limits("total_weight", 1_000, null);
  await minutes(12, 5);
  assert.deepEqual(checks(), ["equipment_weight"]);
  await minutes(25);
  assert.deepEqual(checks(), ["equipment_weight"]);
  await minutes(10);
  // Nobody knows whether the tank was changed, so the first warning stays.
  assert.deepEqual(checks(), ["equipment_availability", "equipment_weight"]);

  send(12.6);
  assert.deepEqual(checks(), []);
  assert.deepEqual(events.slice(-2), [
    ["equipment_weight", "healthy", "none"],
    ["equipment_availability", "healthy", "none"],
  ]);
});

void test("late, future and repeated readings never replace the latest one", (context) => {
  const { equipment, tank, send, now, connections, source } = room(context);
  const at = (seconds: number) => new Date(now().getTime() + seconds * 1_000).toISOString();
  const value = () => equipment.get(tank.id).readings[0]?.value;
  const code = (weight: number, seconds: number) => {
    const result = send(weight, { at: at(seconds) });
    assert.equal(result.outcome, "read");
    return result.outcome === "read" ? result.equipment[0]?.code : undefined;
  };
  assert.equal(code(12.6, -10), "telemetry.accepted");
  assert.equal(code(12.6, -10), "telemetry.accepted");
  assert.equal(code(5, -20), "telemetry.out_of_order");
  assert.equal(code(5, 3_600), "telemetry.future_timestamp");
  assert.equal(code(5, -30 * 24 * 3_600), "telemetry.stale_timestamp");
  assert.equal(value(), 8_000);

  // The history names the Equipment and never a value.
  const history = connections.history(source.id);
  assert.deepEqual(
    history
      .map((entry) => [entry.code, entry.equipment, entry.tapNumber])
      .sort((left, right) => String(left).localeCompare(String(right))),
    [
      ["readings_started", TANK, null],
      ["telemetry.future_timestamp", TANK, null],
      ["telemetry.out_of_order", TANK, null],
      ["telemetry.stale_timestamp", TANK, null],
    ],
  );
  assert.doesNotMatch(JSON.stringify(history), /12\.6|8000|"5"/u);
});

void test("one connection gives a reading of Equipment, and a second is refused by name", (context) => {
  const { signals, equipment, tank, map, source } = room(context);
  const { source: other } = signals.createWebhook({ name: "Other scale", keyInAddress: false });
  assert.throws(() => map([tankRow], other.id), {
    code: "signals.equipment_taken",
    message: /Tank scale already gives CO₂ tank this reading/u,
  });
  // Another reading of the same Equipment is fine.
  map([{ ...tankRow, field: "temp", metric: "temperature", unit: "c" }], other.id);
  assert.deepEqual(
    [...equipment.get(tank.id).inputs].map(([metric, input]) => [metric, input.connectionName]),
    [
      ["temperature", "Other scale"],
      ["total_weight", "Tank scale"],
    ],
  );
  // Renaming it doesn't break the mapping.
  equipment.update(tank.id, { name: "Gas", kind: "other" }, equipment.get(tank.id).updatedAt);
  const [row] = signals.getInput(source.id).rows;
  assert.equal(row !== undefined && "equipment" in row && row.equipment, "Gas");
});

void test("taking a reading out of the mapping forgets it and ends its warning", async (context) => {
  const { equipment, tank, limits, minutes, map, checks, events, send } = room(context);
  limits("total_weight", 1_000, null);
  await minutes(12, 5);
  assert.deepEqual(checks(), ["equipment_weight"]);

  // The same number from the same field stays; a new offset means something else.
  map([tankRow]);
  assert.equal(equipment.get(tank.id).readings.length, 1);
  map([{ ...tankRow, offset: 0 }]);
  assert.equal(equipment.get(tank.id).readings.length, 0);
  assert.deepEqual(checks(), []);
  assert.deepEqual(events.at(-1), ["equipment_weight", "healthy", "none"]);

  send(5);
  map([]);
  assert.equal(equipment.get(tank.id).readings.length, 0);
  await minutes(60);
  assert.deepEqual(checks(), []);
});

void test("Equipment and its connection can be removed only once nothing uses them", async (context) => {
  const { equipment, telemetry, database, tank, source, limits, minutes, map, events } =
    room(context);
  limits("total_weight", 1_000, null);
  await minutes(12, 5);
  assert.throws(() => equipment.remove(tank.id), { code: "equipment.in_use" });
  assert.throws(() => telemetry.disableSource(source.id), {
    code: "telemetry.source_feeds_equipment",
  });

  map([]);
  equipment.remove(tank.id);
  assert.deepEqual(equipment.list(), []);
  assert.deepEqual(events, [
    ["equipment_weight", "active", "warning"],
    ["equipment_weight", "healthy", "none"],
  ]);
  const left = (table: string) =>
    database
      .prepare<[], { n: number }>(
        `SELECT count(*) AS n FROM ${table} WHERE equipment_id IS NOT NULL`,
      )
      .get()!.n;
  for (const table of ["health_incidents", "equipment_readings", "equipment_alerts"])
    assert.equal(left(table), 0, table);
  telemetry.disableSource(source.id);
});

void test("names, kinds and limits are checked, and an old page can't overwrite a newer one", (context) => {
  const { equipment, tank, limits } = room(context);
  for (const input of [
    { name: "", kind: "other" },
    { name: "x".repeat(61), kind: "other" },
    { name: "Tap 1", kind: "other" },
    { name: "two\nlines", kind: "other" },
    { name: "Keezer", kind: "keg" },
  ])
    assert.throws(() => equipment.create(input), { category: "validation" }, input.name);
  assert.throws(() => equipment.create({ name: "co₂ TANK", kind: "other" }), {
    code: "equipment.name_taken",
  });
  const revision = equipment.get(tank.id).updatedAt;
  limits("total_weight", 1_000, null);
  assert.throws(() => equipment.update(tank.id, { name: "Gas", kind: "other" }, revision), {
    code: "equipment.changed",
  });
  assert.throws(() => limits("total_weight", 2_000, 1_000), { category: "validation" });
  assert.throws(() => limits("total_weight", Number.NaN, null), { category: "validation" });
  assert.throws(() => limits("temperature", -400, null), { category: "validation" });
  assert.deepEqual([...equipment.get(tank.id).limits.keys()], ["total_weight"]);
});

void test("a connection for Equipment alone has a status and says when it went quiet", async (context) => {
  const { connections, source, minutes } = room(context);
  assert.equal(connections.get(source.id).status.word, "waiting");
  await minutes(2, 12.6);
  const working = connections.get(source.id);
  assert.equal(working.status.word, "working");
  assert.deepEqual(
    working.equipment.map(({ name, metrics }) => [name, metrics]),
    [[TANK, ["total_weight"]]],
  );
  assert.deepEqual(
    working.readings.map((reading) => "equipment" in reading && [reading.equipment, reading.value]),
    [[TANK, 8_000]],
  );
  await minutes(6);
  const { status } = connections.get(source.id);
  assert.equal(status.word, "attention");
  assert.equal(status.problem?.code, "telemetry.silent");
  assert.equal(status.problem?.equipment, TANK);
});
