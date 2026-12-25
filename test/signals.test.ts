import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { ConnectionService } from "../src/features/connectors/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import type { MappingRow } from "../src/features/signals/mapping.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../src/features/telemetry/telemetry-validation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const row = (values: Partial<MappingRow>): MappingRow => ({
  field: "weight",
  metric: "total_weight",
  unit: "kg",
  scale: 1,
  offset: 0,
  tapNumber: 1,
  ...values,
});

/** Two Taps with full kegs and one JSON webhook, on fakes; time moves only when a test says so. */
function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  let time = Date.parse("2026-12-24T15:00:00.000Z");
  const now = () => new Date(time);
  const detector = new DetectorService(database, { now });
  const health = createHealthService(database, { now });
  const taps = createTapService(database, { extensionPort: detector, now });
  const kegs = createKegService(database, { now });
  const beverages = createBeverageService(database, { now });
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
    now,
  });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
    authorityExtensionPort: detector,
    acceptedExtensionPort: detector,
    readingFreshnessMs: (tapId) => health.readingFreshnessMs(tapId),
    clock: now,
  });
  /** The service of a new process on the same database: it remembers no message. */
  const equipment = equipmentFor(database, telemetry, now);
  const start = () => {
    const signals = new SignalService({
      database,
      telemetryService: telemetry,
      detectorService: detector,
      equipmentService: equipment,
      clock: now,
    });
    const connections = new ConnectionService({
      readKeyService: { list: () => [] },
      maintenanceKeyService: { list: () => [] },
      database,
      telemetryService: telemetry,
      signalService: signals,
      equipmentService: equipment,
      tapService: taps,
      healthService: health,
      beverageService: beverages,
      outboundService: { list: () => [] },
      now,
    });
    return { signals, connections };
  };
  const { signals, connections } = start();
  const { beverage } = beverages.createCustomBeverage({ name: "Beer", beverageType: "beer" });
  for (const number of [1, 2]) {
    const tap = taps.createTap({ tapNumber: number });
    const keg = kegs.createKeg({ kegNumber: number, capacityMl: 19_000, currentTareG: 4_000 });
    const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
    taps.assignFill(tap.id, { fillId: fill.id });
  }
  const { source, token } = signals.createWebhook({ name: "Kitchen scale", keyInAddress: false });
  const id = source.id;
  const save = (rows: readonly MappingRow[], timeField: string | null = null, replace = false) =>
    signals.saveMapping(
      id,
      { timeField, rows },
      {
        revision: signals.getInput(id).revision,
        taken: replace
          ? Object.fromEntries(
              signals.takenRoles(id, { timeField, rows }).map(({ key }) => [key, "instead"]),
            )
          : {},
      },
    );
  return {
    database,
    detector,
    taps,
    telemetry,
    signals,
    connections,
    restarted: start,
    source,
    id,
    token,
    save,
    now,
    pass: (milliseconds: number) => {
      time += milliseconds;
      detector.processDue();
    },
    send: (message: unknown) =>
      signals.receive(source, typeof message === "string" ? message : JSON.stringify(message)),
    status: () => connections.get(id).status,
    history: () =>
      connections
        .history(id)
        .map((entry) => [entry.outcome, entry.code, entry.tapNumber, entry.repeatCount]),
    authority: (tapNumber: number) => {
      const tap = taps.listTaps().find((candidate) => candidate.tapNumber === tapNumber)!;
      const { level, condition, flow } = telemetry.getTapAuthority(tap.id);
      return [level?.sourceId, condition?.sourceId, flow?.sourceId];
    },
    pours: () =>
      database
        .prepare<[], { ml: number }>("SELECT canonical_volume_ml AS ml FROM pours ORDER BY rowid")
        .all()
        .map(({ ml }) => Math.round(ml)),
    readings: () =>
      Object.fromEntries(
        connections
          .get(id)
          .readings.map((reading) => [
            `${"equipment" in reading ? reading.equipment : reading.tapNumber} ${reading.metric}`,
            reading.value,
          ]),
      ),
  };
}

void test("a key works only on its own connection, in the place chosen for it", (context) => {
  const { signals, telemetry, token, id } = taproom(context);
  const other = signals.createWebhook({ name: "Fridge", keyInAddress: true });
  const scale = telemetry.createSource({ name: "Old scale" });

  assert.equal(signals.authenticate(id, token, "header")?.id, id);
  assert.equal(signals.authenticate(id, token, "address"), undefined);
  assert.equal(signals.authenticate(other.source.id, other.token, "address")?.name, "Fridge");
  assert.equal(signals.authenticate(other.source.id, other.token, "header"), undefined);

  // Another connection's key, a scale's key, and a key on the telemetry address.
  assert.equal(signals.authenticate(other.source.id, token, "address"), undefined);
  assert.equal(signals.authenticate(id, other.token, "header"), undefined);
  assert.equal(signals.authenticate(id, scale.initialToken, "header"), undefined);
  assert.equal(signals.authenticate(scale.source.id, scale.initialToken, "header"), undefined);
  assert.equal(telemetry.authenticateSourceToken(token), undefined);
  assert.equal(telemetry.authenticateSourceToken(other.token), undefined);
  assert.equal(telemetry.authenticateSourceToken(scale.initialToken)?.name, "Old scale");
  assert.equal(signals.authenticate(id, "tbk_wrong", "header"), undefined);
  assert.equal(signals.authenticate("not-an-id", token, "header"), undefined);

  // Replacing a key can move it, and the old one stops at once.
  const replacement = signals.replaceKey(id, true);
  assert.equal(signals.authenticate(id, token, "header"), undefined);
  assert.equal(signals.authenticate(id, replacement, "header"), undefined);
  assert.equal(signals.authenticate(id, replacement, "address")?.id, id);
  telemetry.disableSource(id);
  assert.equal(signals.authenticate(id, replacement, "address"), undefined);
});

void test("an unmapped webhook waits and shows what arrived, without its values", (context) => {
  const room = taproom(context);
  assert.deepEqual(room.status().word, "waiting");
  assert.equal(room.status().unmapped, undefined);
  assert.deepEqual(room.send({ weight: 12.4, name: "SECRET_TEXT" }), { outcome: "unmapped" });
  assert.equal(room.status().word, "waiting");
  assert.equal(room.status().unmapped, true);
  assert.deepEqual([...room.signals.lastMessage(room.id)!.fields.keys()], ["weight", "name"]);
  assert.deepEqual(room.history(), [["ok", "signal.message_arrived", null, 1]]);
});

void test("saving a mapping makes the webhook the Tap's sensor, and removing rows frees it", (context) => {
  const room = taproom(context);
  room.save([row({}), row({ field: "temp", metric: "temperature", unit: "c", tapNumber: 2 })]);
  assert.deepEqual(room.authority(1), [room.id, undefined, undefined]);
  assert.deepEqual(room.authority(2), [undefined, room.id, undefined]);
  room.save([row({ field: "pulses", metric: "pulses", unit: "ml" })]);
  assert.deepEqual(room.authority(1), [undefined, undefined, room.id]);
  assert.deepEqual(room.authority(2), [undefined, undefined, undefined]);
  // Only jobs it is mapped to can be given to it on the Tap's own page.
  const [tap] = room.taps.listTaps();
  assert.deepEqual(room.signals.mappedRoles(tap!.id), new Map([[room.id, new Set(["flow"])]]));
});

void test("another connection's job is taken only when the operator says so", (context) => {
  const room = taproom(context);
  const scale = room.telemetry.createSource({ name: "Old scale" }).source;
  const tap = room.taps.listTaps()[0]!;
  room.telemetry.setTapInputs(tap.id, {
    level: [scale.id],
    condition: [scale.id],
    flow: [],
  });
  const mapping = { timeField: null, rows: [row({})] };
  assert.deepEqual(room.signals.takenRoles(room.id, mapping), [
    { key: `1:level:${scale.id}`, tapNumber: 1, role: "level", sourceNames: ["Old scale"] },
  ]);
  assert.throws(() => room.save([row({})]), { code: "signals.role_taken" });
  assert.deepEqual(room.signals.getInput(room.id).rows, []);
  assert.deepEqual(room.authority(1), [scale.id, scale.id, undefined]);

  room.save([row({})], null, true);
  assert.deepEqual(room.authority(1), [room.id, scale.id, undefined]);
  // Freeing it leaves the other connection's jobs alone.
  room.save([]);
  assert.deepEqual(room.authority(1), [undefined, scale.id, undefined]);
});

void test("a mapping saved from an outdated page is refused", (context) => {
  const { signals, id, save } = taproom(context);
  const { revision } = signals.getInput(id);
  save([row({})]);
  assert.throws(
    () => signals.saveMapping(id, { timeField: null, rows: [] }, { revision, taken: {} }),
    { code: "signals.mapping_changed" },
  );
  assert.equal(signals.getInput(id).rows.length, 1);
  assert.throws(() => save([row({ tapNumber: 9 })]), { code: "signals.tap_not_found" });
});

void test("one message feeds several Taps, and a missing field stops only its own row", (context) => {
  const room = taproom(context);
  room.save([
    row({ field: "a.weight" }),
    row({ field: "a.temp", metric: "temperature", unit: "f" }),
    row({ field: "b.weight", tapNumber: 2, scale: 0.001, unit: "kg" }),
  ]);
  const result = room.send({ a: { weight: 16, temp: 41 }, b: { weight: 15_000 } });
  assert.deepEqual(result, {
    outcome: "read",
    taps: [
      {
        tapNumber: 1,
        outcome: "accepted",
        code: "telemetry.accepted",
        metrics: ["total_weight", "temperature"],
      },
      { tapNumber: 2, outcome: "accepted", code: "telemetry.accepted", metrics: ["total_weight"] },
    ],
    equipment: [],
    skipped: [],
  });
  assert.deepEqual(room.readings(), {
    "1 total_weight": 16_000,
    "1 temperature": 5,
    "2 total_weight": 15_000,
  });
  assert.equal(room.status().word, "working");
  room.pass(SECOND);
  const partial = room.send({ a: { temp: 50 } });
  assert.ok(partial.outcome === "read");
  assert.deepEqual(partial.skipped, [
    { field: "a.weight", tapNumber: 1, reason: "missing" },
    { field: "b.weight", tapNumber: 2, reason: "missing" },
  ]);
  assert.equal(room.readings()["1 temperature"], 10);
  assert.equal(room.status().word, "working");
});

void test("a value that isn't a number needs attention only after three in a row", (context) => {
  const room = taproom(context);
  room.save([row({}), row({ field: "temp", metric: "temperature", unit: "c" })]);
  const send = (temp: unknown) => {
    room.pass(SECOND);
    return room.send({ weight: 16, temp });
  };
  send(5);
  send("unavailable");
  send(null);
  assert.equal(room.status().word, "working");
  send(6);
  send("unknown");
  send("unknown");
  assert.equal(room.status().word, "working");
  send("unknown");
  const since = room.now().toISOString();
  send("unknown");
  assert.deepEqual(room.status(), {
    word: "attention",
    problem: { code: "signal.not_a_number.temperature", since, tapNumber: 1 },
  });
  assert.deepEqual(room.history()[0], ["problem", "signal.not_a_number.temperature", 1, 1]);
  assert.equal(room.readings()["1 total_weight"], 16_000, "the weight kept arriving");
  send("7.5");
  assert.equal(room.status().word, "working");
});

void test("a value outside the bounds is refused and needs attention until a good one", (context) => {
  const room = taproom(context);
  room.save([row({}), row({ field: "temp", metric: "temperature", unit: "c" })]);
  room.send({ weight: 16, temp: 5 });
  room.pass(SECOND);
  const result = room.send({ weight: 16, temp: 900 });
  assert.ok(result.outcome === "read");
  assert.deepEqual(result.skipped, [{ field: "temp", tapNumber: 1, reason: "out_of_bounds" }]);
  assert.equal(room.status().problem?.code, "signal.out_of_bounds.temperature");
  assert.equal(room.readings()["1 temperature"], 5);
  room.pass(SECOND);
  room.send({ weight: 16, temp: 6 });
  assert.equal(room.status().word, "working");
  assert.deepEqual(room.history().slice(0, 1), [
    ["problem", "signal.out_of_bounds.temperature", 1, 1],
  ]);
});

void test("messages Tapboard can't use are refused, logged in words and forgotten once one works", (context) => {
  const room = taproom(context);
  room.save([row({})], "ts");
  const good = () => room.send({ weight: 16, ts: room.now().toISOString() });
  good();
  for (const [message, code] of [
    ["not json", "signal.message_unreadable"],
    [`${'{"a":'.repeat(9)}1${"}".repeat(9)}`, "signal.message_too_large"],
    [{ weight: 16, ts: "yesterday" }, "signal.time_unreadable"],
    [{ other: 1, ts: "2026-12-24T15:00:00Z" }, "signal.no_match"],
  ] as const) {
    room.pass(MINUTE);
    assert.deepEqual(room.send(message), { outcome: "problem", code });
    assert.deepEqual(room.status(), {
      word: "attention",
      problem: { code, since: room.now().toISOString() },
    });
    assert.deepEqual(room.history()[0], ["problem", code, null, 1]);
    room.pass(SECOND);
    good();
    assert.equal(room.status().word, "working");
  }
  // A body over the limit never reaches the service as text.
  room.signals.refuse(room.id, "signal.message_too_large");
  assert.equal(room.status().problem?.code, "signal.message_too_large");
  // A device that sends nothing but bad messages fills one line, not the history.
  const lines = room.history().length;
  for (let count = 0; count < 100; count += 1) {
    room.pass(100);
    room.send("nope");
  }
  assert.ok(room.history().length <= lines + 1);
});

void test("the message's own time is used, so late readings keep their order", (context) => {
  const room = taproom(context);
  room.save([row({})], "ts");
  const start = room.now().getTime();
  room.pass(10 * MINUTE);
  for (const [ts, outcome, code] of [
    [start / 1000, "accepted", "telemetry.accepted"],
    [start + MINUTE, "accepted", "telemetry.accepted"],
    [new Date(start + 2 * MINUTE).toISOString(), "accepted", "telemetry.accepted"],
    [start + MINUTE + 1, "rejected", "telemetry.out_of_order"],
    [start - 7 * 60 * MINUTE, "rejected", "telemetry.stale_timestamp"],
    // Without a time, or with an empty one, the time received counts.
    [null, "accepted", "telemetry.accepted"],
  ] as const) {
    const result = room.send({ weight: 16, ts });
    assert.ok(result.outcome === "read", JSON.stringify(result));
    assert.deepEqual([result.taps[0]!.outcome, result.taps[0]!.code], [outcome, code], String(ts));
  }
  assert.equal(room.connections.get(room.id).readings[0]!.receivedAt, room.now().toISOString());
});

void test("messages are limited per connection before they are read", (context) => {
  const room = taproom(context);
  let admitted = 0;
  while (room.signals.admit(room.id) && admitted < 5000) admitted += 1;
  assert.equal(admitted, room.telemetry.getSettings().rateLimitBurstSamples);
  assert.equal(room.signals.admit(room.id), false);
  assert.deepEqual(room.history(), [["problem", "signal.rate_limited", null, 1]]);
  const other = room.signals.createWebhook({ name: "Fridge", keyInAddress: false });
  assert.equal(room.signals.admit(other.source.id), true);
  room.pass(MINUTE);
  assert.equal(room.signals.admit(room.id), true);
});

/** Plays a keg on Tap 1: `ml(at)` of beer poured so far, reported every `everyMs`. */
function play(
  room: ReturnType<typeof taproom>,
  everyMs: number,
  forMs: number,
  message: (pouredMl: number, flowing: boolean) => unknown,
  pours: readonly { readonly fromMs: number; readonly seconds: number }[],
) {
  const poured = (at: number) =>
    pours.reduce(
      (sum, pour) => sum + 59 * Math.min(pour.seconds, Math.max(0, (at - pour.fromMs) / SECOND)),
      0,
    );
  for (let at = 0; at <= forMs; at += everyMs) {
    const flowing = pours.some(
      ({ fromMs, seconds }) => at >= fromMs && at < fromMs + seconds * SECOND,
    );
    const result = room.send(message(poured(at), flowing));
    assert.ok(result.outcome === "read" && result.taps[0]?.outcome === "accepted");
    for (let step = 0; step < everyMs; step += Math.min(everyMs, SECOND))
      room.pass(Math.min(everyMs, SECOND));
  }
}

void test("scenario 1: a new scale posting kilograms every 10 seconds records its pour", (context) => {
  const room = taproom(context);
  room.save([row({ field: "weight" })]);
  play(room, 10 * SECOND, 8 * MINUTE, (ml) => ({ weight: 20 - (ml * 1.01) / 1000 }), [
    { fromMs: 3 * MINUTE + 3 * SECOND, seconds: 25 },
  ]);
  const [pour, ...rest] = room.pours();
  assert.deepEqual(rest, []);
  assert.ok(Math.abs(pour! - 25 * 59) < 25, String(pour));
});

void test("scenario 3: a flow meter's raw pulses, with the volume of one pulse as the scale", (context) => {
  const room = taproom(context);
  const mlPerPulse = 1000 / 5400;
  room.save([row({ field: "count", metric: "pulses", unit: "ml", scale: mlPerPulse })]);
  play(room, SECOND, MINUTE, (ml) => ({ count: Math.round(ml / mlPerPulse) }), [
    { fromMs: 20 * SECOND, seconds: 8 },
  ]);
  const [pour, ...rest] = room.pours();
  assert.deepEqual(rest, []);
  assert.ok(Math.abs(pour! - 8 * 59) <= 2, String(pour));
});

void test("a flow meter that reports a rate records the poured volume", (context) => {
  const room = taproom(context);
  room.save([row({ field: "lpm", metric: "flow_rate", unit: "l_min" })]);
  play(room, SECOND, MINUTE, (_ml, flowing) => ({ lpm: flowing ? 3.54 : 0 }), [
    { fromMs: 20 * SECOND, seconds: 8 },
  ]);
  const [pour, ...rest] = room.pours();
  assert.deepEqual(rest, []);
  assert.ok(Math.abs(pour! - 8 * 59) <= 2, String(pour));
});

void test("scenario 4: a commercial device's nested JSON, untouched, feeds a Tap", (context) => {
  const room = taproom(context);
  room.save(
    [
      row({ field: "payload.ports[1].amount_left", metric: "remaining_volume", unit: "l" }),
      row({ field: "payload.ports[1].beer_temperature", metric: "temperature", unit: "c" }),
    ],
    "payload.timestamp",
  );
  play(
    room,
    5 * SECOND,
    4 * MINUTE,
    (ml) => ({
      device: { model: "Example Keg 3", firmware: "1.2.3" },
      payload: {
        timestamp: room.now().getTime(),
        ports: [
          { amount_left: null, beer_temperature: "unavailable" },
          { amount_left: (18 - ml / 1000).toFixed(3), beer_temperature: "4.4" },
        ],
      },
    }),
    [{ fromMs: 2 * MINUTE, seconds: 8 }],
  );
  const [pour, ...rest] = room.pours();
  assert.deepEqual(rest, []);
  assert.ok(Math.abs(pour! - 8 * 59) < 15, String(pour));
  assert.equal(room.readings()["1 temperature"], 4.4);
});

void test("changing the mapping is never a pour", (context) => {
  for (const [before, after, value] of [
    [row({}), row({ scale: 0.95 }), 20],
    [row({}), row({ offset: -0.6 }), 20],
    [row({ unit: "lb", scale: 2.2 }), row({ unit: "lb", scale: 2 }), 20],
    [
      row({ metric: "pulses", unit: "ml", scale: 1 }),
      row({ metric: "pulses", unit: "ml", scale: 1.2 }),
      3000,
    ],
  ] as const) {
    const room = taproom(context);
    const settle = () => {
      for (let count = 0; count < 40; count += 1) {
        const result = room.send({ weight: value });
        assert.ok(result.outcome === "read" && result.taps[0]?.outcome === "accepted");
        room.pass(SECOND);
      }
    };
    room.save([before]);
    settle();
    room.save([after]);
    settle();
    assert.deepEqual(room.pours(), [], JSON.stringify(after));
  }
});

void test("a new pulse size saved together with a new level row is not a pour", (context) => {
  const room = taproom(context);
  const pulses = row({ field: "pulses", metric: "pulses", unit: "ml" });
  const settle = () => {
    for (let count = 0; count < 40; count += 1) {
      room.send({ pulses: 3000, weight: 20 });
      room.pass(SECOND);
    }
  };
  room.save([pulses]);
  settle();
  room.save([{ ...pulses, scale: 1.2 }, row({})]);
  settle();
  assert.deepEqual(room.pours(), []);
});

void test("removing a row whose job another scale has now leaves that scale alone", (context) => {
  const room = taproom(context);
  room.save([row({}), row({ tapNumber: 2 })]);
  const { source: scale } = room.telemetry.createSource({ name: "Bar scale" });
  const tap = room.taps.listTaps().find(({ tapNumber }) => tapNumber === 1)!;
  room.telemetry.setTapInputs(tap.id, {
    level: [scale.id],
    condition: [],
    flow: [],
  });
  const epoch = () => room.detector.diagnostics(tap.id).epoch!.id;
  const before = epoch();
  room.pass(SECOND);
  room.save([row({ tapNumber: 2 })]);
  assert.equal(epoch(), before);
});

void test("after a restart the mapping still works, and a rate's count starts over", (context) => {
  const room = taproom(context);
  room.save([row({ field: "lpm", metric: "flow_rate", unit: "l_min" })]);
  play(room, SECOND, 30 * SECOND, (_ml, flowing) => ({ lpm: flowing ? 3.54 : 0 }), [
    { fromMs: 5 * SECOND, seconds: 8 },
  ]);
  assert.equal(room.pours().length, 1);
  const { signals, connections } = room.restarted();
  assert.equal(signals.lastMessage(room.id), undefined);
  assert.equal(connections.get(room.id).status.word, "working");
  for (let count = 0; count < 30; count += 1) {
    signals.receive(room.source, JSON.stringify({ lpm: count >= 5 && count < 13 ? 3.54 : 0 }));
    room.pass(SECOND);
  }
  const pours = room.pours();
  assert.equal(pours.length, 2);
  assert.ok(Math.abs(pours[1]! - 8 * 59) <= 60, String(pours[1]));
});

void test("history and activity hold no key, value or text from a message", (context) => {
  const room = taproom(context);
  const address = room.signals.replaceKey(room.id, true);
  room.save([row({ field: "SECRET_FIELD" })], "ts");
  room.send({ SECRET_FIELD: 98_765.4321, note: "SECRET_TEXT", ts: "SECRET_TIME" });
  room.pass(SECOND);
  room.send({ SECRET_FIELD: -98_765.4321, note: "SECRET_TEXT" });
  room.pass(SECOND);
  room.send({ note: "SECRET_TEXT" });
  const stored = ["connection_log", "activity_log", "signal_inputs", "telemetry_ingest_receipts"]
    .map((table) => JSON.stringify(room.database.prepare(`SELECT * FROM ${table}`).all()))
    .join("\n");
  assert.doesNotMatch(stored, /SECRET|98765/u);
  assert.ok(!stored.includes(room.token) && !stored.includes(address));
  assert.doesNotMatch(
    JSON.stringify([...room.signals.lastMessage(room.id)!.fields]),
    /_TEXT|_TIME/u,
  );
});

void test("scales keep working as they did beside a webhook", (context) => {
  const room = taproom(context);
  const { source } = room.telemetry.createSource({ name: "Old scale" });
  const tap = room.taps.listTaps()[1]!;
  room.telemetry.setTapInputs(tap.id, {
    level: [source.id],
    condition: [],
    flow: [],
  });
  room.telemetry.ingestSingle(
    source,
    2,
    validateExternalTelemetryPayload({
      measured_at: room.now().toISOString(),
      readings: [{ metric: "remaining_volume", value: 12_400, unit: "ml" }],
    }),
  );
  assert.deepEqual(
    room.connections.list().map((entry) => [entry.name, entry.connectorId, entry.status.word]),
    [
      ["Kitchen scale", "json-webhook", "waiting"],
      ["Old scale", "tapboard-telemetry", "working"],
    ],
  );
});
