import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { InputFreshness } from "../src/features/telemetry/input-freshness.ts";
import { readOpenTelemetryEpochForTap } from "../src/features/telemetry/repositories/detector.ts";
import { validateExternalTelemetryPayload } from "../src/features/telemetry/telemetry-validation.ts";
import type { TapInputs, TelemetrySource } from "../src/features/telemetry/types.ts";
import { inputNotes } from "../src/features/web/admin/tap-sensors.ts";
import { signalTaproom } from "./fixtures/signal-taproom.ts";

const MINUTE = 60;
const TARE_G = 4_000;

type Reading = { readonly metric: string; readonly value: number; readonly unit: string };
const weight = (beerMl: number): Reading => ({
  metric: "total_weight",
  value: TARE_G + beerMl,
  unit: "g",
});
const count = (ml: number): Reading => ({ metric: "dispensed_volume", value: ml, unit: "ml" });
const warmth = (value: number): Reading => ({ metric: "temperature", value, unit: "c" });

/** A Tap whose sensors a test switches off and on. */
function fallbackRoom(context: TestContext) {
  const room = signalTaproom(context);
  const source = (name: string) => room.telemetry.createSource({ name }).source;
  const send = (from: TelemetrySource, readings: readonly Reading[], measuredAgoMs = 0) =>
    room.telemetry.ingestSingle(
      from,
      1,
      validateExternalTelemetryPayload({
        measured_at: new Date(room.now().getTime() - measuredAgoMs).toISOString(),
        readings,
      }),
    );
  return {
    ...room,
    source,
    send,
    setInputs: (inputs: Partial<TapInputs>) =>
      room.telemetry.setTapInputs(room.tapId, { level: [], condition: [], flow: [], ...inputs }),
    inUse: (role: keyof TapInputs) =>
      room.telemetry.getTapInputs(room.tapId)[role].find((input) => input.inUse)?.sourceId,
    epoch: () => readOpenTelemetryEpochForTap(room.database, room.tapId)?.id,
    stored: (from: TelemetrySource) =>
      ["telemetry_measurements", "telemetry_ingest_receipts", "telemetry_source_tap_status"].map(
        (table) =>
          room.database
            .prepare<[string], { count: number }>(
              `SELECT COUNT(*) AS count FROM ${table} WHERE source_id = ?`,
            )
            .get(from.id)!.count,
      ),
  };
}

type Sent = readonly (readonly [TelemetrySource, readonly Reading[]])[];

/** Runs the Tap for a while; each source given sends its readings every `everyS` seconds. */
async function run(
  room: ReturnType<typeof fallbackRoom>,
  seconds: number,
  readings: (elapsed: number) => Sent,
  everyS = 1,
) {
  let elapsed = 0;
  await room.pass(seconds, () => {
    elapsed += 1;
    if (elapsed % everyS !== 0) return;
    for (const [from, values] of readings(elapsed)) room.send(from, values);
  });
}

const JOBS = [
  ["level", weight(15_000)],
  ["condition", warmth(4)],
  ["flow", count(1_000)],
] as const;

for (const [role, reading] of JOBS)
  void test(`${role}: the next choice takes over when the first goes quiet, and gives way after five steady minutes`, async (context) => {
    const room = fallbackRoom(context);
    const [first, second] = [room.source("First"), room.source("Second")];
    room.setInputs({ [role]: [first.id, second.id] });

    // Watched for over ten minutes at 10 s, so a minute without a reading is a dropout.
    await run(
      room,
      11 * MINUTE,
      () => [
        [first, [reading]],
        [second, [reading]],
      ],
      10,
    );
    assert.equal(room.inUse(role), first.id);
    assert.deepEqual(room.stored(second), [0, 0, 0], "a waiting choice stores nothing");
    const standby = room.send(second, [reading]);
    assert.deepEqual(
      [standby.outcome, standby.code, standby.acceptedMeasurementId],
      ["accepted", "telemetry.standby", undefined],
    );

    await run(room, 60, () => [[second, [reading]]], 10);
    assert.equal(room.inUse(role), first.id, "not before three intervals and a minute");
    await run(room, 10, () => [[second, [reading]]], 10);
    assert.equal(room.inUse(role), second.id);
    assert.ok(room.stored(second)[0]! > 0, "the reading that took over is stored");

    await run(
      room,
      4 * MINUTE + 50,
      () => [
        [first, [reading]],
        [second, [reading]],
      ],
      10,
    );
    assert.equal(room.inUse(role), second.id, "not before five steady minutes");
    await run(
      room,
      20,
      () => [
        [first, [reading]],
        [second, [reading]],
      ],
      10,
    );
    assert.equal(room.inUse(role), first.id);
    assert.deepEqual(room.pours(), []);
  });

void test("a first choice that drops out again starts its five minutes over", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ condition: [first.id, second.id] });
  const both = () =>
    [
      [first, [warmth(4)]],
      [second, [warmth(5)]],
    ] as const;
  const onlySecond = () => [[second, [warmth(5)]]] as const;
  await run(room, 11 * MINUTE, both, 10);
  await run(room, 70, onlySecond, 10);
  await run(room, 4 * MINUTE, both, 10);
  await run(room, 6 * MINUTE, onlySecond, 10);
  await run(room, 4 * MINUTE, both, 10);
  assert.equal(room.inUse("condition"), second.id);
  await run(room, 70, both, 10);
  assert.equal(room.inUse("condition"), first.id);
});

void test("the highest choice that reports takes over, not the first to speak", async (context) => {
  const room = fallbackRoom(context);
  const [first, second, third] = [room.source("1"), room.source("2"), room.source("3")];
  room.setInputs({ condition: [first.id, second.id, third.id] });
  const all = [first, second, third].map((from) => [from, [warmth(4)]] as const);
  await run(room, 11 * MINUTE, () => all, 10);
  // The third one speaks first each time.
  await run(room, 70, () => [all[2]!, all[1]!], 10);
  assert.equal(room.inUse("condition"), second.id);
  await run(room, 70, () => [all[2]!], 10);
  assert.equal(room.inUse("condition"), third.id);
});

void test("a choice that only sends old readings doesn't take over", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ condition: [first.id, second.id] });
  room.send(first, [warmth(4)]);
  await run(room, 6 * MINUTE, () => [], 10);
  assert.equal(room.send(second, [warmth(9)], 6 * MINUTE * 1_000).code, "telemetry.standby");
  assert.equal(room.inUse("condition"), first.id);
  room.send(second, [warmth(9)]);
  assert.equal(room.inUse("condition"), second.id);
});

void test("a switch between working sensors is no health event", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ level: [first.id, second.id], condition: [first.id, second.id] });
  const readings = [weight(15_000), warmth(4)];
  // A device's clock is always a little behind, so the reading that takes over isn't current yet.
  const pass = async (seconds: number, senders: readonly TelemetrySource[]) => {
    let elapsed = 0;
    await room.pass(seconds, () => {
      elapsed += 1;
      if (elapsed % 30 === 0) room.health.runSweepOnce(room.now());
      if (elapsed % 10 === 0) for (const from of senders) room.send(from, readings, 400);
    });
  };
  const watched = () =>
    room.tapEvents.filter((event) =>
      ["scale_availability", "serving_temperature"].includes((event as string[])[0]!),
    );
  await pass(11 * MINUTE, [first, second]);
  room.tapEvents.length = 0;

  await pass(2 * MINUTE, [second]);
  assert.equal(room.inUse("level"), second.id);
  await pass(6 * MINUTE, [first, second]);
  assert.equal(room.inUse("level"), first.id);
  assert.deepEqual(watched(), []);

  // One that is chosen by hand and never reports is still found out.
  room.setInputs({ level: [room.source("Dead").id], condition: [first.id] });
  await pass(4 * MINUTE, [first]);
  assert.deepEqual(watched(), []);
  await pass(2 * MINUTE, [first]);
  assert.deepEqual(watched(), [["scale_availability", "healthy", "degraded"]]);
});

void test("a reading that is refused as out of order switches nothing", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ level: [second.id] });
  await run(room, 10, () => [[second, [weight(15_000)]]]);
  room.setInputs({ level: [first.id, second.id] });
  await run(room, 11 * MINUTE, () => [[first, [weight(15_000)]]], 10);
  // The second is used once more, and then the first again.
  room.setInputs({ level: [second.id, first.id] });
  await run(room, 10, () => [[second, [weight(15_000)]]]);
  room.setInputs({ level: [first.id, second.id] });
  await run(room, 10, () => [[first, [weight(15_000)]]], 10);
  await run(room, 100, () => []);
  const epoch = room.epoch();

  // Measured between two readings that were stored already.
  room.send(second, [weight(14_000)], 115_500);
  assert.equal(room.inUse("level"), first.id);
  assert.equal(room.epoch(), epoch);
  room.send(second, [weight(14_900)]);
  assert.equal(room.inUse("level"), second.id, "one in order takes over");
});

void test("with one input nothing changes: silence never clears it", async (context) => {
  const room = fallbackRoom(context);
  const [only, stranger] = [room.source("Only"), room.source("Stranger")];
  room.setInputs({ level: [only.id] });
  await run(room, 30, () => [[only, [weight(15_000)]]]);
  await run(room, 20 * MINUTE, () => [], 10);
  assert.equal(room.inUse("level"), only.id);
  assert.equal(room.send(stranger, [weight(1)]).code, "telemetry.not_authoritative");
});

void test("a pour is never cut in two: a returning scale waits until it is over", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ level: [first.id, second.id] });
  // The two scales never agree: the second reads 300 g more.
  const levels = (beer: number) =>
    [
      [first, [weight(beer)]],
      [second, [weight(beer + 300)]],
    ] as const;
  await run(room, 11 * MINUTE, () => levels(15_000), 5);
  await run(room, 70, () => [levels(15_000)[1]]);
  assert.equal(room.inUse("level"), second.id);
  await run(room, 4 * MINUTE + 50, () => levels(15_000));
  const before = room.epoch();
  // The five minutes are up in the middle of this 20 s pour.
  await run(room, 20, (at) => levels(15_000 - at * 25));
  assert.equal(room.inUse("level"), second.id, "beer is flowing");
  assert.equal(room.epoch(), before);
  await run(room, 60, () => levels(14_500));
  assert.equal(room.inUse("level"), first.id);
  assert.notEqual(room.epoch(), before, "a new baseline");
  await run(room, 2 * MINUTE, () => levels(14_500));
  assert.equal(room.pours().length, 1);
  assert.ok(Math.abs(room.pours()[0]! - 500) < 25, String(room.pours()));
});

void test("a scale that dies mid-pour: the pour is recorded once, and late readings change nothing", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ level: [first.id, second.id] });
  const full: Sent = [
    [first, [weight(15_000)]],
    [second, [weight(15_300)]],
  ];
  await run(room, 11 * MINUTE, () => full, 5);
  await run(room, 10, () => full);
  // It poured 400 ml of 500 when the first scale lost its network.
  await run(room, 16, (at) => [
    [first, [weight(15_000 - at * 25)]],
    [second, [weight(15_300 - at * 25)]],
  ]);
  await run(room, 4, (at) => [[second, [weight(14_900 - at * 25)]]]);
  assert.deepEqual(room.pours(), []);
  await run(room, 90, () => [[second, [weight(14_800)]]]);
  assert.equal(room.inUse("level"), second.id);
  assert.equal(room.pours().length, 1);
  assert.ok(Math.abs(room.pours()[0]! - 400) < 30, String(room.pours()));

  const live = () => room.telemetry.getCurrentTapReading(room.tapId, "total_weight")?.value;
  const level = live();
  assert.equal(level, TARE_G + 14_800);
  // Back on the network, it first sends what it measured during the pour.
  for (let ago = 110; ago > 90; ago -= 1) room.send(first, [weight(14_600 + ago)], ago * 1_000);
  assert.equal(live(), level);
  await run(room, 6 * MINUTE, () => [
    [first, [weight(14_500)]],
    [second, [weight(14_800)]],
  ]);
  assert.equal(room.inUse("level"), first.id);
  assert.equal(live(), TARE_G + 14_500);
  assert.equal(room.pours().length, 1);
});

void test("two flow meters: neither switch counts a pour twice or a meter's total as beer", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("First"), room.source("Second")];
  room.setInputs({ flow: [first.id, second.id] });
  // Their totals are far apart, and the second counts 2% more.
  const poured = { ml: 0 };
  const meters = (): Sent => [
    [first, [count(50_000 + poured.ml)]],
    [second, [count(900_000 + poured.ml * 1.02)]],
  ];
  const pour = (which: (all: Sent) => Sent) =>
    run(room, 10, () => {
      poured.ml += 50;
      return which(meters());
    });
  const idle = (seconds: number, which: (all: Sent) => Sent) =>
    run(room, seconds, () => which(meters()), 5);
  const near = (expected: readonly number[]) => {
    assert.equal(room.pours().length, expected.length, String(room.pours()));
    for (const [index, ml] of expected.entries())
      assert.ok(Math.abs(room.pours()[index]! - ml) < 15, String(room.pours()));
  };

  await idle(11 * MINUTE, (all) => all);
  await pour((all) => all);
  await idle(MINUTE, (all) => all);
  near([500]);
  // The first meter dies while beer flows; the pour ends with what it had counted.
  await run(room, 5, () => {
    poured.ml += 50;
    return meters();
  });
  await run(room, 5, () => {
    poured.ml += 50;
    return [meters()[1]!];
  });
  await idle(2 * MINUTE, (all) => [all[1]!]);
  assert.equal(room.inUse("flow"), second.id);
  near([500, 250]);
  await pour((all) => [all[1]!]);
  await idle(MINUTE, (all) => [all[1]!]);
  near([500, 250, 510]);
  // The first one returns with a total that kept counting.
  await idle(6 * MINUTE, (all) => all);
  assert.equal(room.inUse("flow"), first.id);
  near([500, 250, 510]);
  await pour((all) => all);
  await idle(MINUTE, (all) => all);
  near([500, 250, 510, 500]);
});

void test("switching the scale leaves the flow meter's count alone", async (context) => {
  const room = fallbackRoom(context);
  const [first, second, meter] = [room.source("1"), room.source("2"), room.source("Meter")];
  room.setInputs({ level: [first.id, second.id], flow: [meter.id] });
  let total = 7_000;
  await run(
    room,
    11 * MINUTE,
    () => [
      [first, [weight(15_000)]],
      [second, [weight(15_300)]],
      [meter, [count(total)]],
    ],
    5,
  );
  await run(room, 58, () => [
    [second, [weight(15_300)]],
    [meter, [count(total)]],
  ]);
  // The scale's minute is up while the meter counts.
  await run(room, 10, () => {
    total += 40;
    return [
      [second, [weight(15_300)]],
      [meter, [count(total)]],
    ];
  });
  assert.equal(room.inUse("level"), first.id, "beer is flowing");
  await run(room, 60, () => [
    [second, [weight(14_900)]],
    [meter, [count(total)]],
  ]);
  assert.equal(room.inUse("level"), second.id);
  assert.equal(room.pours().length, 1);
  assert.ok(Math.abs(room.pours()[0]! - 400) < 15, String(room.pours()));
});

void test("a device that does two jobs keeps the one it has while it waits for the other", (context) => {
  const room = fallbackRoom(context);
  const [scale, both] = [room.source("Scale"), room.source("Both")];
  room.setInputs({ level: [scale.id, both.id], condition: [both.id] });
  room.send(scale, [weight(15_000)]);
  const answer = room.send(both, [weight(1), warmth(4)]);
  assert.equal(answer.code, "telemetry.accepted");
  const value = (metric: "total_weight" | "temperature") =>
    room.telemetry.getCurrentTapReading(room.tapId, metric)?.value;
  assert.deepEqual([value("total_weight"), value("temperature")], [TARE_G + 15_000, 4]);
});

void test("a restart blames nobody for the time Tapboard was off", (context) => {
  const room = fallbackRoom(context);
  const freshness = new InputFreshness(room.now().getTime());
  const limitMs = 5 * MINUTE * 1_000;
  const start = room.now().getTime();
  assert.equal(freshness.isSilent("a", start + limitMs, limitMs, start - 3_600_000), false);
  assert.equal(freshness.isSilent("a", start + limitMs + 1, limitMs, start - 3_600_000), true);
});

void test("how long is too long follows how often an input reports", () => {
  const limitMs = 5 * MINUTE * 1_000;
  for (const [everyS, silentAfterS] of [
    [1, 60],
    [10, 60],
    [60, 180],
    [120, 300],
  ] as const) {
    const freshness = new InputFreshness(0);
    let at = 0;
    for (; at <= 12 * MINUTE * 1_000; at += everyS * 1_000) freshness.note("a", at, limitMs);
    const last = freshness.lastAt("a")!;
    assert.equal(freshness.isSilent("a", last + silentAfterS * 1_000, limitMs), false);
    assert.equal(freshness.isSilent("a", last + silentAfterS * 1_000 + 1, limitMs), true);
  }
  // A meter that reports every second during a pour and every minute without one.
  const meter = new InputFreshness(0);
  let at = 0;
  for (; at < 9 * MINUTE * 1_000; at += MINUTE * 1_000) meter.note("m", at, limitMs);
  for (; at < 11 * MINUTE * 1_000; at += 1_000) meter.note("m", at, limitMs);
  assert.equal(meter.isSilent("m", at + 2 * MINUTE * 1_000, limitMs), false);
});

void test("a new first choice is used at once; other changes to the list leave the one in use", (context) => {
  const room = fallbackRoom(context);
  const [first, second, third] = [room.source("1"), room.source("2"), room.source("3")];
  room.setInputs({ level: [first.id] });
  const epoch = room.epoch();
  assert.equal(room.setInputs({ level: [first.id, second.id] }).requiresFreshBaseline, false);
  assert.equal(room.epoch(), epoch, "adding a second choice doesn't touch the detector");
  assert.equal(room.setInputs({ level: [third.id, first.id] }).requiresFreshBaseline, true);
  assert.equal(room.inUse("level"), third.id);
  assert.throws(() => room.telemetry.disableSource(first.id), /while assigned to a Tap/u);
  assert.throws(() => room.setInputs({ level: [first.id, first.id] }), /invalid value/u);
  room.setInputs({ level: [third.id] });
  room.telemetry.disableSource(first.id);
  assert.throws(
    () => room.setInputs({ level: [third.id, first.id] }),
    /Disabled telemetry sources/u,
  );
});

void test("the Sensors tab says which choice is used, and why", async (context) => {
  const room = fallbackRoom(context);
  const [first, second] = [room.source("Keg scale 1"), room.source("Backup scale")];
  const note = () =>
    inputNotes(
      {
        displayService: { getSettings: () => ({ timeZone: "UTC" }) } as never,
        telemetryService: room.telemetry,
      },
      room.tapId,
    ).levelNote;
  room.setInputs({ level: [first.id] });
  assert.equal(note(), "", "one choice needs no note");
  room.setInputs({ level: [first.id, second.id] });
  const both = (): Sent => [
    [first, [weight(15_000)]],
    [second, [weight(15_000)]],
  ];
  await run(room, 11 * MINUTE, both, 10);
  assert.equal(note(), "Using Keg scale 1, the first choice.");
  await run(room, 100, () => [[second, [weight(15_000)]]], 10);
  assert.match(
    note()!,
    /^Using Backup scale since .+, because Keg scale 1 went quiet\. Keg scale 1 returns after five steady minutes/u,
  );
  await room.pass(6 * MINUTE, () => undefined);
  assert.equal(note(), "Using Backup scale, but none of these is reporting now.");
});
