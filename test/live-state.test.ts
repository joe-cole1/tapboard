import assert from "node:assert/strict";
import test from "node:test";

import { NO_FILTER } from "../src/features/outbound/filter.ts";
import {
  LiveStateQueue,
  LiveStateReader,
  type LiveStateItem,
  type LiveStateOptions,
} from "../src/features/outbound/live-state.ts";
import type { StateMessage } from "../src/features/outbound/messages.ts";
import { DEFAULT_LIVE_STATE } from "../src/features/outbound/outbound-validation.ts";
import type { StoryTapState } from "../src/features/story/service.ts";

const START = Date.parse("2026-12-25T18:00:00.000Z");
const MINUTE = 60;
const FULL = 19_000;
const PALE = { name: "Hazy Pale", style: "American Pale Ale", abv: 5.4, mystery: false };

type Tap = { -readonly [Key in keyof StoryTapState]: StoryTapState[Key] };

/** Taps, Equipment and one receiver, on a clock that only a test moves. Times are in seconds. */
function bar(options: Partial<LiveStateOptions["liveState"]> & { tapIds?: string[] | null } = {}) {
  const { tapIds = null, ...liveState } = options;
  let nowMs = START;
  const taps = new Map<string, Tap>();
  const equipment = new Map<
    string,
    {
      name: string;
      kind: "co2_tank";
      readings: { metric: "total_weight"; value: number; measuredAtMs: number }[];
    }
  >();
  const reader = new LiveStateReader({
    tapIds: () => [...taps.keys()],
    tap: (id) => taps.get(id),
    equipment: (id) => equipment.get(id),
    equipmentOldAfterMs: () => 5 * MINUTE * 1_000,
  });
  const make = () =>
    new LiveStateQueue(reader, {
      filter: { ...NO_FILTER, tapIds },
      showMysteryNames: false,
      liveState: { ...DEFAULT_LIVE_STATE, ...liveState },
    });
  let queue = make();
  let answer: "arrived" | "failed" | "refused" | ((item: LiveStateItem) => string) = "arrived";
  let tried: StateMessage[] = [];
  /** Sends everything that is due at this moment. */
  const settle = (): void => {
    for (let item = queue.next(nowMs); item !== undefined; item = queue.next(nowMs)) {
      tried.push(item.message);
      assert.ok(tried.length < 500, "it never stops sending");
      const result = typeof answer === "function" ? answer(item) : answer;
      if (result === "arrived") queue.arrived(item, nowMs);
      else if (result === "failed") queue.failed(nowMs);
      else queue.refused(item, nowMs);
    }
  };
  /** Runs for this many seconds, as the worker's poll does; `every` changes things first. */
  const run = (seconds: number, every: (second: number) => void = () => undefined) => {
    tried = [];
    for (let second = 1; second <= seconds; second += 1) {
      nowMs += 1_000;
      every(second);
      settle();
    }
    return tried;
  };
  const tap = (id: string, change: Partial<Tap> = {}): Tap => {
    const current = taps.get(id) ?? {
      tap: { number: 3, name: "Left" },
      beverage: PALE,
      fillId: "fill-1",
      settled: true,
      fillPercent: 62,
      remainingVolumeMl: 11_780,
      capacityMl: FULL,
      servingsRemaining: 33.7,
      temperatureC: 4.2,
      measuredAt: null,
      oldAfterMs: 5 * MINUTE * 1_000,
      lineCleaning: { cleanedAt: null, dueAt: null },
    };
    const next = { ...current, measuredAt: new Date(nowMs).toISOString(), ...change };
    if (change.fillPercent != null)
      next.remainingVolumeMl = change.remainingVolumeMl ?? (change.fillPercent * FULL) / 100;
    taps.set(id, next);
    queue.tapChanged(id);
    return next;
  };
  return {
    tap,
    taps,
    equipment,
    run,
    now: () => nowMs,
    back: (seconds: number) => {
      nowMs -= seconds * 1_000;
    },
    onSend: (next: typeof answer) => {
      answer = next;
    },
    get queue() {
      return queue;
    },
    restart: () => {
      queue = make();
    },
  };
}

const status = (messages: readonly StateMessage[]) => messages.map((message) => message.status);
const percent = (messages: readonly StateMessage[]) =>
  messages.map((message) => (message.target === "tap" ? message.level?.percent : null));
/** How long after the start each message was made, in seconds. */
const at = (messages: readonly StateMessage[], from: number) =>
  messages.map((message) => (Date.parse(message.sent_at) - from) / 1_000);

void test("the exact messages for a Tap: normal, empty, waiting, old and removed", () => {
  const b = bar();
  b.tap("t1");
  const measured = new Date(b.now()).toISOString();
  const [first] = b.run(1);
  const normal = {
    type: "tapboard.state",
    version: 1,
    sent_at: "2026-12-25T18:00:01.000Z",
    target: "tap",
    id: "t1",
    status: "ok",
    tap: { number: 3, name: "Left" },
    beverage: PALE,
    level: { percent: 62, volume_ml: 11_780, capacity_ml: FULL, servings: 33 },
    temperature_c: 4.2,
    measured_at: measured,
    line_cleaned_at: null,
    line_cleaning_due_at: null,
  };
  assert.deepEqual(first, normal);
  assert.doesNotMatch(JSON.stringify(first), /fill-1/u, "the keg's ID isn't sent");

  b.tap("t1", { temperatureC: null, measuredAt: measured });
  const old = b.run(6 * MINUTE).at(-1)!;
  assert.deepEqual(old, { ...normal, status: "old", temperature_c: null, sent_at: old.sent_at });

  const nothing = { percent: null, volume_ml: null, capacity_ml: null, servings: null };
  b.tap("t1", {
    fillId: null,
    beverage: null,
    fillPercent: null,
    remainingVolumeMl: null,
    capacityMl: null,
    servingsRemaining: null,
    measuredAt: null,
  });
  const [empty] = b.run(10);
  assert.deepEqual(empty, {
    ...normal,
    status: "empty",
    beverage: null,
    level: nothing,
    temperature_c: null,
    measured_at: null,
    sent_at: empty!.sent_at,
  });
  b.tap("t1", { fillId: "fill-2", beverage: PALE });
  b.tap("t1", { fillPercent: null, remainingVolumeMl: null, capacityMl: FULL, measuredAt: null });
  const [waiting] = b.run(10);
  assert.deepEqual(waiting, {
    ...normal,
    status: "waiting",
    level: nothing,
    temperature_c: null,
    measured_at: null,
    sent_at: waiting!.sent_at,
  });
  b.taps.delete("t1");
  const gone = b.run(20 * MINUTE);
  assert.equal(gone.length, 1, "removed is sent once");
  assert.deepEqual(gone[0], {
    ...normal,
    status: "removed",
    beverage: null,
    level: null,
    temperature_c: null,
    measured_at: null,
    sent_at: gone[0]!.sent_at,
  });
});

void test("the exact message for Equipment, and an old reading beside a new one", () => {
  const b = bar({ equipmentIds: ["e1"] });
  const reading = (value: number) => ({
    metric: "total_weight" as const,
    value,
    measuredAtMs: b.now(),
  });
  b.equipment.set("e1", { name: "CO2 tank", kind: "co2_tank", readings: [] });
  assert.deepEqual(status(b.run(1)), ["waiting"]);
  b.equipment.get("e1")!.readings = [
    reading(9_100.4),
    { metric: "pressure" as never, value: 82.72, measuredAtMs: b.now() - 600_000 },
  ];
  const [message] = b.run(40);
  assert.deepEqual(message, {
    type: "tapboard.state",
    version: 1,
    sent_at: message!.sent_at,
    target: "equipment",
    id: "e1",
    status: "ok",
    equipment: { name: "CO2 tank", kind: "co2_tank" },
    readings: { weight_g: 9_100, percent: null, temperature_c: null, pressure_kpa: null },
    measured_at: new Date(START + 1_000).toISOString(),
  });
  const [old] = b.run(6 * MINUTE);
  assert.equal(old!.status, "old");
  assert.deepEqual(old!.target === "equipment" && old!.readings, {
    weight_g: 9_100,
    percent: null,
    temperature_c: null,
    pressure_kpa: 82.7,
  });
  b.equipment.delete("e1");
  assert.deepEqual(status(b.run(20 * MINUTE)), ["removed"]);
});

void test("Equipment is only sent when it is chosen, and Taps only when the filter allows it", () => {
  const b = bar({ tapIds: ["t1"] });
  b.equipment.set("e1", { name: "CO2 tank", kind: "co2_tank", readings: [] });
  b.tap("t1");
  b.tap("t2");
  const ids = b.run(2 * MINUTE, () => b.tap("t2", { fillPercent: 10 })).map(({ id }) => id);
  assert.deepEqual([...new Set(ids)], ["t1"]);
});

void test("small changes wait for the shortest gap, and nothing changing is repeated", () => {
  const b = bar();
  b.tap("t1");
  const start = b.now();
  // 0.05 % every second: 1 % takes 20 seconds.
  const pouring = b.run(3 * MINUTE, (second) => b.tap("t1", { fillPercent: 62 - second / 20 }));
  assert.deepEqual(at(pouring, start), [1, 61, 121]);
  assert.deepEqual(percent(pouring), [62, 59, 56], "the newest value, not one from the gap");
  const steady = b.run(40 * MINUTE, () => b.tap("t1"));
  assert.equal(steady.length, 3, "once for the rest of the change, then every 15 minutes");
});

void test("a change below the limits is not worth a message", () => {
  const b = bar();
  b.tap("t1");
  b.run(1);
  assert.deepEqual(
    b.run(10 * MINUTE, (second) =>
      b.tap("t1", { fillPercent: 62 - (second % 2) * 0.9, temperatureC: 4.2 + (second % 2) * 0.4 }),
    ),
    [],
  );
  b.tap("t1", { temperatureC: 4.7 });
  assert.equal(b.run(5).length, 1, "half a degree is");
});

void test("a new keg and a new name go out within seconds, as one message", () => {
  const b = bar();
  b.tap("t1");
  b.run(10);
  const start = b.now();
  // Another keg of the same beer that is just as full.
  const swap = b.run(30, (second) => {
    if (second === 1) b.tap("t1", { fillId: "fill-2" });
    if (second === 3) b.tap("t1", { beverage: { ...PALE, name: "Other" }, fillPercent: 100 });
    if (second === 4) b.tap("t1", { tap: { number: 3, name: "Right" } });
  });
  assert.deepEqual(at(swap, start), [6]);
  assert.equal(swap[0]!.target === "tap" && swap[0]!.beverage?.name, "Other");
  assert.equal(swap[0]!.target === "tap" && swap[0]!.tap.name, "Right");
  assert.deepEqual(percent(swap), [100]);
  // Changed and changed back: there is nothing to say.
  assert.deepEqual(
    b.run(30, (second) => {
      if (second === 1) b.tap("t1", { tap: { number: 3, name: "Wrong" } });
      if (second === 3) b.tap("t1", { tap: { number: 3, name: "Right" } });
    }),
    [],
  );
});

void test("a pour sends the steady level before and after, never one in between", () => {
  const b = bar({ minGapSeconds: 5 });
  b.tap("t1");
  b.run(10);
  const pour = b.run(60, (second) => {
    if (second <= 20)
      b.tap("t1", { settled: false, fillPercent: 62 - second * 0.3, temperatureC: 4.2 });
    else b.tap("t1", { settled: true, fillPercent: 55 });
  });
  assert.deepEqual(percent(pour), [55]);
  // The rest still goes out while beer is poured, beside the last steady level.
  b.tap("t1", { settled: false, fillPercent: 50, temperatureC: 6 });
  const [warm] = b.run(5);
  assert.deepEqual(warm!.target === "tap" && [warm!.level?.percent, warm!.temperature_c], [55, 6]);
});

void test("started in the middle of a pour, a Tap waits for its steady level", () => {
  const b = bar();
  b.tap("t1", { settled: false, fillPercent: 60 });
  assert.deepEqual(
    b.run(20, () => b.tap("t1", { settled: false })),
    [],
  );
  b.tap("t1", { settled: true, fillPercent: 55 });
  assert.deepEqual(percent(b.run(2)), [55]);
});

void test("after a switch to another sensor the last level stands until the next reading, but not for ever", () => {
  const b = bar();
  b.tap("t1");
  b.run(10);
  const before = b.taps.get("t1")!.measuredAt!;
  const blank = {
    fillPercent: null,
    remainingVolumeMl: null,
    servingsRemaining: null,
    measuredAt: null,
  };
  b.tap("t1", blank);
  assert.deepEqual(
    b.run(60, () => b.tap("t1", blank)),
    [],
    "nothing blank is sent",
  );
  b.tap("t1", { fillPercent: 61.9, servingsRemaining: 33 });
  assert.deepEqual(b.run(60), []);
  b.tap("t1", blank);
  const [waiting] = b.run(6 * MINUTE);
  assert.equal(waiting!.status, "waiting");
  assert.ok(Date.parse(waiting!.sent_at) - Date.parse(before) >= 5 * MINUTE * 1_000);
  // The last level of one keg says nothing about the next.
  const c = bar();
  c.tap("t1");
  c.run(10);
  c.tap("t1", { ...blank, fillId: "fill-2" });
  assert.deepEqual(status(c.run(10)), ["waiting"]);
});

void test("a Tap that goes quiet is old once, and fresh again once", () => {
  const b = bar();
  b.tap("t1");
  b.run(1);
  const quiet = b.run(14 * MINUTE);
  assert.deepEqual(status(quiet), ["old"]);
  assert.ok(Date.parse(quiet[0]!.sent_at) - START <= (5 * MINUTE + 36) * 1_000);
  b.tap("t1");
  assert.deepEqual(status(b.run(MINUTE)), ["ok"]);
});

void test("a dead receiver gets a try now and then, and everything once when it is back", () => {
  const b = bar();
  for (const id of ["t1", "t2", "t3"]) b.tap(id);
  b.run(1);
  b.onSend("failed");
  const start = b.now();
  const level = (second: number) => 62 - (second % 600) / 20;
  const tries = b.run(60 * MINUTE, (second) => {
    for (const id of ["t1", "t2", "t3"]) b.tap(id, { fillPercent: level(second) });
  });
  assert.deepEqual(
    at(tries, start).map((second, index, all) => (index === 0 ? 0 : second - all[index - 1]!)),
    [0, 30, 60, 120, 240, 480, 900, 900],
  );
  b.onSend("arrived");
  const back = b.run(15 * MINUTE, () => {
    for (const id of ["t1", "t2", "t3"]) b.tap(id, { fillPercent: 40 });
  });
  assert.deepEqual(back.map(({ id }) => id).sort(), ["t1", "t2", "t3"], "one each, no backlog");
  assert.deepEqual(percent(back), [40, 40, 40]);
});

void test("after a short break the receiver also gets what didn't change, in case it lost it", () => {
  const b = bar();
  for (const id of ["t1", "t2", "t3"]) b.tap(id);
  assert.equal(b.run(2 * MINUTE).length, 3);
  b.onSend("failed");
  b.tap("t1", { fillPercent: 40 });
  assert.deepEqual(
    b.run(5).map(({ id }) => id),
    ["t1"],
  );
  b.onSend("arrived");
  const back = b.run(MINUTE);
  assert.deepEqual(back.map(({ id }) => id).sort(), ["t1", "t2", "t3"]);
});

void test("a message the receiver refuses doesn't hold up the others", () => {
  const b = bar();
  b.tap("t1");
  b.tap("t2");
  b.onSend(({ body }) => (body.id === "t1" ? "refused" : "arrived"));
  const tried = b.run(10 * MINUTE, (second) => {
    b.tap("t1");
    b.tap("t2", { fillPercent: 62 - second / 20 });
  });
  const count = (id: string) => tried.filter((message) => message.id === id).length;
  assert.equal(count("t1"), 5, "after 0.5, 1.5, 3.5 and 7.5 minutes");
  assert.equal(count("t2"), 10);
  assert.equal(b.queue.isWell, false);
  b.onSend("arrived");
  b.tap("t1", { fillId: null, beverage: null });
  assert.equal(
    b.run(3).filter(({ id }) => id === "t1").length,
    1,
    "another keg is another message",
  );
  assert.equal(b.queue.isWell, true);
});

void test("a restart, a reconnect and a clock that was set back each send the current state once", () => {
  const b = bar();
  b.tap("t1");
  b.tap("t2");
  b.run(1);
  b.restart();
  assert.equal(b.run(5 * MINUTE, () => [b.tap("t1"), b.tap("t2")]).length, 2);
  b.queue.sendAll();
  assert.equal(b.run(5 * MINUTE, () => [b.tap("t1"), b.tap("t2")]).length, 2);
  b.back(3_600);
  b.tap("t1", { tap: { number: 3, name: "Later" } });
  b.tap("t2");
  assert.equal(b.run(MINUTE, () => [b.tap("t1"), b.tap("t2")]).length, 1);
});
