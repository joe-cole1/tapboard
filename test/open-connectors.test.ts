import assert from "node:assert/strict";
import test from "node:test";

import {
  ChannelDiscovery,
  CHANNELS_PER_SOURCE,
  DISCOVERY_BYTES,
} from "../src/features/signals/discovery.ts";
import type { MessageField } from "../src/features/signals/message.ts";
import type { MappingRow } from "../src/features/signals/mapping.ts";
import { signalTaproom, row } from "./fixtures/signal-taproom.ts";

function connect(room: ReturnType<typeof signalTaproom>, name: string) {
  const { source } = room.signals.createWebhook({ name, keyInAddress: false });
  const save = (rows: readonly MappingRow[], timeField: string | null = null) =>
    room.signals.saveMapping(
      source.id,
      { timeField, rows },
      {
        revision: room.signals.getInput(source.id).revision,
        taken: {},
      },
    );
  const receive = (payload: Record<string, unknown>) =>
    room.signals.receive(source, JSON.stringify(payload));
  return {
    source,
    save,
    receive,
    last: (position = 0) => room.signals.lastValues(source.id).get(position)?.reading,
  };
}

void test("ADR-0010 a and c: discover and bind a new scale and a standalone CO₂ tank", async (context) => {
  const room = signalTaproom(context);
  const scale = connect(room, "New kg scale");
  assert.equal(
    scale.receive({ keg: { kg: 21 }, token: "sample-private-text" }).outcome,
    "unmapped",
  );
  scale.receive({ volts: 3.2 });
  const snapshot = room.signals.discoverChannels(scale.source.id);
  assert.deepEqual(
    snapshot.map(({ channel }) => channel),
    ["keg.kg", "token", "volts"],
  );
  assert.equal(snapshot[0]?.field.number, 21);
  assert.equal(snapshot[0]?.reading, null);
  assert.doesNotMatch(JSON.stringify(snapshot), /sample-private-text/u);
  assert.equal(room.telemetry.listLatestReadings(scale.source.id).length, 0);
  assert.equal(room.telemetry.getTapInputs(room.tapId).level.length, 0);
  assert.deepEqual(room.pours(), []);

  scale.save([row({ field: "keg.kg" })]);
  assert.equal(
    room.signals.discoverChannels(scale.source.id).some(({ channel }) => channel === "keg.kg"),
    false,
  );
  await room.pass(1, () => {
    assert.equal(scale.receive({ keg: { kg: 20 } }).outcome, "read");
  });
  assert.deepEqual(scale.last(), {
    sourceId: scale.source.id,
    channel: "keg.kg",
    quantity: "mass",
    unit: "g",
    value: 20_000,
    measuredAtMs: room.now().getTime(),
    receivedAtMs: room.now().getTime(),
    quality: "ok",
    target: { kind: "tap", tapId: room.tapId },
  });

  const cylinder = connect(room, "Cylinder input");
  const gross = { field: "gross_kg", metric: "total_weight", unit: "kg", scale: 1, offset: -3 };
  cylinder.save([{ ...gross, unbound: true }], "ts");
  const ts = room.now().getTime() - 100;
  assert.equal(cylinder.receive({ gross_kg: 4.2, ts }).outcome, "unmapped");
  const [unbound] = room.signals.discoverChannels(cylinder.source.id);
  assert.equal(unbound?.reading?.value, 1200);
  assert.equal(unbound?.reading?.measuredAtMs, ts);
  assert.equal(unbound?.reading?.receivedAtMs, room.now().getTime());
  assert.deepEqual(unbound?.reading?.target, { kind: "unbound" });

  const tank = room.equipment.create({ name: "Tank", kind: "co2_tank" });
  cylinder.save([{ ...gross, equipment: tank.name }]);
  const result = cylinder.receive({ gross_kg: 4.1 });
  assert.ok(result.outcome === "read");
  assert.deepEqual(result.taps, []);
  assert.equal(result.equipment[0]?.outcome, "accepted");
  assert.equal(cylinder.last()?.value, 1100);
  assert.deepEqual(cylinder.last()?.target, { kind: "equipment", equipmentId: tank.id });
  assert.deepEqual(room.telemetry.listLatestReadings(cylinder.source.id), []);
});

void test("discovery keeps the latest sample within per-source and total retention limits", () => {
  const buffer = new ChannelDiscovery();
  const field = (number: number): MessageField => ({ type: "number", number, timeMs: null });
  const fields = new Map(
    Array.from({ length: CHANNELS_PER_SOURCE }, (_, n) => [`field_${n}`, field(n)]),
  );
  buffer.capture("a", fields, 1, 1, new Map());
  buffer.capture(
    "a",
    new Map([
      ["field_1", field(999)],
      ["extra", field(30)],
    ]),
    2,
    2,
    new Map(),
  );
  assert.equal(buffer.latest("a").length, CHANNELS_PER_SOURCE);
  assert.equal(
    buffer.latest("a").some(({ channel }) => channel === "field_0"),
    false,
  );
  assert.equal(buffer.latest("a").find(({ channel }) => channel === "field_1")?.field.number, 999);
  assert.deepEqual([...buffer.lastMessage("a")!.fields.keys()], ["field_1", "extra"]);
  for (let n = 0; n < DISCOVERY_BYTES / 128 / CHANNELS_PER_SOURCE + 2; n += 1)
    buffer.capture(`other_${n}`, fields, n, n, new Map());
  assert.deepEqual(buffer.latest("a"), []);
});

void test("ADR-0010 d: line temperature and pressure stay bound to their Tap in canonical units", async (context) => {
  const room = signalTaproom(context);
  const line = connect(room, "Serving line");
  for (const [unit, value] of [
    ["psi", 10],
    ["bar", 0.6894757293168],
    ["kpa", 68.94757293168],
  ] as const) {
    line.save([
      row({ field: "temp", metric: "temperature", unit: unit === "psi" ? "f" : "c", line: true }),
      row({ field: "pressure", metric: "pressure", unit, line: true }),
    ]);
    await room.pass(1, () => {
      line.receive({ temp: unit === "psi" ? 41 : 5, pressure: value });
      assert.equal(line.last()?.value, 5);
      assert.equal(line.last()?.unit, "c");
      assert.equal(line.last(1)?.value, 68.947573);
      assert.equal(line.last(1)?.unit, "kpa");
      assert.equal(line.last(1)?.quality, "ok");
      assert.deepEqual(line.last(1)?.target, { kind: "line", tapId: room.tapId });
    });
  }
});

for (const mode of ["pulses", "pulses_delta"] as const) {
  void test(`ADR-0010 b, e and f: ${mode} owns pours, scale owns remaining level, stale packets cannot rewind`, async (context) => {
    const room = signalTaproom(context);
    const meter = connect(room, "Pulse meter");
    const scale = connect(room, "Scale");
    meter.save([row({ field: "count", metric: mode, unit: "ml", scale: 10 })], "ts");
    scale.save([row({ field: "pct", metric: "fill_percentage", unit: "percent" })], "ts");
    const start = room.now().getTime();
    for (const [index, count] of (mode === "pulses"
      ? [100, 120, 140, 140]
      : [0, 20, 20, 0]
    ).entries()) {
      await room.pass(1, () => {
        const ts = room.now().getTime();
        meter.receive({ ts, count });
        scale.receive({ ts, pct: 80 - index });
        // A retry after an intervening delta must still deduplicate by packet volume.
        if (index === 2) {
          const retry = meter.receive({ ts: ts - 1000, count: mode === "pulses" ? 120 : 20 });
          assert.ok(retry.outcome === "read");
          assert.equal(retry.taps[0]?.code, "telemetry.accepted");
        }
      });
    }
    for (const channel of [meter, scale]) {
      const values = channel === meter ? { count: 9 } : { pct: 50 };
      for (const [ts, code] of [
        [start + 1500, "telemetry.out_of_order"],
        [start - 86_400_000, "telemetry.stale_timestamp"],
      ] as const) {
        const result = channel.receive({ ts, ...values });
        assert.ok(result.outcome === "read");
        assert.equal(result.taps[0]?.code, code);
        assert.equal(channel.last()?.quality, "stale");
      }
    }
    await room.pass(12, () => {
      const ts = room.now().getTime();
      meter.receive({ ts, count: mode === "pulses" ? 140 : 0 });
      scale.receive({ ts, pct: 77 });
    });
    assert.deepEqual(room.pours(), [400]);
    assert.equal(scale.last()?.quantity, "fill_ratio");
    assert.equal(scale.last()?.value, 0.77);
    assert.equal(room.telemetry.getCurrentTapReading(room.tapId, "fill_percentage")?.value, 77);
    if (mode === "pulses") {
      await room.pass(1, () => {
        meter.receive({ ts: room.now().getTime(), count: 1 });
      });
      await room.pass(12, () => {
        meter.receive({ ts: room.now().getTime(), count: 1 });
      });
      assert.deepEqual(room.pours(), [400], "a cumulative meter reset does not create a pour");
    }
  });
}
