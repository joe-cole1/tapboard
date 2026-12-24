import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { FetchJsonResult, FetchJsonTarget } from "../src/features/signals/fetch-json.ts";
import type { MappingRow } from "../src/features/signals/mapping.ts";
import {
  POLL_INTERVALS,
  PollingService,
  type PollingInput,
} from "../src/features/signals/polling.ts";
import { row, signalTaproom } from "./fixtures/signal-taproom.ts";

const input = (values: Partial<PollingInput> = {}): PollingInput => ({
  url: "http://192.168.1.50/status",
  intervalSeconds: 10,
  allowPrivateNetwork: true,
  headerName: "",
  headerValue: "",
  ...values,
});
/** The taproom with JSON addresses that a fake device answers. */
function taproom(context: TestContext) {
  const room = signalTaproom(context, { testPolling: (id) => polling.test(id) });
  const reads: FetchJsonTarget[] = [];
  let answer: () => FetchJsonResult | Promise<FetchJsonResult> = () => ({ text: '{"weight":23}' });
  const polling = new PollingService({
    database: room.database,
    telemetryService: room.telemetry,
    signalService: room.signals,
    secretsService: room.secrets,
    clock: room.now,
    fetch: async (target) => {
      reads.push(target);
      return answer();
    },
  });
  context.after(() => polling.stop());
  /** Lets every read that was started finish. */
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    ...room,
    polling,
    reads,
    settle,
    add: (values: Partial<PollingInput> = {}, name = "Kitchen scale") =>
      polling.create({ name, ...input(values) }).id,
    change: (id: string, values: Partial<PollingInput>) =>
      polling.change(id, input(values), polling.getSettings(id).revision),
    map: (id: string, ...rows: MappingRow[]) =>
      room.signals.saveMapping(
        id,
        { timeField: null, rows },
        { revision: room.signals.getInput(id).revision, taken: {} },
      ),
    answers: (next: typeof answer) => {
      answer = next;
    },
    pass: (seconds: number) =>
      room.pass(seconds, async () => {
        polling.tick();
        await settle();
      }),
  };
}

const NOT_FOUND: FetchJsonResult = { problem: "polling.http_404" };

void test("each address is read at its own pace, and never twice at once", async (context) => {
  const room = taproom(context);
  room.add({ url: "http://10.0.0.1/", intervalSeconds: 5 }, "Fast");
  room.add({ url: "http://10.0.0.2/", intervalSeconds: 30 }, "Slow");
  await room.pass(60);
  const count = (url: string) => room.reads.filter((read) => read.url === url).length;
  assert.equal(count("http://10.0.0.1/"), 12);
  assert.equal(count("http://10.0.0.2/"), 2);

  let finish = (_result: FetchJsonResult): void => undefined;
  room.answers(() => new Promise((resolve) => (finish = resolve)));
  await room.pass(5);
  const before = count("http://10.0.0.1/");
  await room.pass(20);
  assert.equal(count("http://10.0.0.1/"), before, "the last read hasn't finished");
  finish({ text: "{}" });
});

void test("at every interval, readings stay fresh with the default settings, even if one read fails", async (context) => {
  for (const intervalSeconds of POLL_INTERVALS) {
    const room = taproom(context);
    const id = room.add({ intervalSeconds });
    room.map(id, row({}));
    await room.pass(1);
    let reads = 0;
    room.answers(() => ((reads += 1) % 3 === 0 ? NOT_FOUND : { text: '{"weight":23}' }));
    for (let minute = 0; minute < 12; minute += 1) {
      await room.pass(60);
      assert.equal(room.connections.get(id).status.word, "working", `${intervalSeconds} s`);
    }
    assert.deepEqual(
      room.connections.history(id).map((entry) => entry.code),
      ["readings_started"],
      `${intervalSeconds} s`,
    );
  }
});

void test("at most four addresses are read at the same time", async (context) => {
  const room = taproom(context);
  for (let index = 1; index <= 6; index += 1)
    room.add({ url: `http://10.0.0.${index}/` }, `Scale ${index}`);
  const waiting: (() => void)[] = [];
  room.answers(() => new Promise((resolve) => waiting.push(() => resolve({ text: "{}" }))));
  await room.pass(3);
  assert.equal(room.reads.length, 4);
  waiting.shift()!();
  await room.settle();
  await room.pass(1);
  assert.equal(room.reads.length, 5);
  assert.equal(new Set(room.reads.map((read) => read.url)).size, 5, "the waiting ones go first");
  for (const finish of waiting) finish();
});

void test("a device that doesn't answer is asked once, and doesn't hold up the others", async (context) => {
  const room = taproom(context);
  room.add({ url: "http://10.0.0.9/slow" }, "Slow");
  room.answers(() =>
    room.reads.at(-1)!.url.endsWith("/slow") ? new Promise(() => undefined) : { text: "{}" },
  );
  await room.pass(1);
  for (let index = 1; index <= 3; index += 1)
    room.add({ url: `http://10.0.0.${index}/` }, `Scale ${index}`);
  await room.pass(1);
  assert.equal(room.reads.length, 4);
  // The slow one is overdue by now, but leaves the three free places to the others.
  await room.pass(10);
  assert.equal(room.reads.length, 7);
  assert.equal(room.reads.filter((read) => read.url.endsWith("/slow")).length, 1);
});

void test("three failures in a row need attention, then it is read once a minute until it works", async (context) => {
  const room = taproom(context);
  const id = room.add();
  room.map(id, row({}));
  await room.pass(1);
  assert.equal(room.connections.get(id).status.word, "working");

  room.answers(() => NOT_FOUND);
  await room.pass(20);
  assert.equal(room.connections.get(id).status.word, "working", "two failures say nothing yet");
  await room.pass(10);
  assert.deepEqual(room.connections.get(id).status, {
    word: "attention",
    problem: { code: "polling.http_404", since: "2026-12-24T15:00:11.000Z" },
  });
  const slow = room.reads.length;
  await room.pass(180);
  assert.equal(room.reads.length - slow, 3);

  room.answers(() => ({ text: '{"weight":23}' }));
  await room.pass(60);
  assert.equal(room.connections.get(id).status.word, "working");
  const usual = room.reads.length;
  await room.pass(60);
  assert.equal(room.reads.length - usual, 6);
  const codes = room.connections.history(id).map((entry) => entry.code);
  assert.deepEqual(codes, ["readings_started", "polling.http_404"].toReversed());
});

void test("an answer that isn't JSON is refused like a posted message", async (context) => {
  const room = taproom(context);
  const id = room.add();
  room.answers(() => ({ text: "<html>" }));
  assert.deepEqual(await room.connections.test(id), {
    outcome: "problem",
    code: "signal.message_unreadable",
  });
  assert.equal(room.connections.get(id).status.word, "attention");
});

void test("Test reads now, is kept in the history, and doesn't delay the next reads", async (context) => {
  const room = taproom(context);
  const id = room.add({ intervalSeconds: 60 });
  await room.pass(1);
  for (let press = 0; press < 5; press += 1)
    assert.deepEqual(await room.connections.test(id), { outcome: "ok" });
  assert.equal(room.connections.history(id)[0]!.code, "tested");
  assert.deepEqual(room.connections.get(id).status, { word: "waiting", unmapped: true });
  const before = room.reads.length;
  await room.pass(60);
  assert.equal(room.reads.length - before, 1);
});

void test("an answer that arrives after Remove or a change is dropped", async (context) => {
  for (const change of ["remove", "settings"] as const) {
    const room = taproom(context);
    const id = room.add();
    let finish = (_result: FetchJsonResult): void => undefined;
    room.answers(() => new Promise((resolve) => (finish = resolve)));
    await room.pass(1);
    if (change === "remove") room.polling.remove(id);
    else room.change(id, { url: "http://192.168.1.51/" });
    finish({ text: '{"weight":23}' });
    await room.settle();
    assert.equal(room.signals.lastMessage(id), undefined, change);
    room.answers(() => ({ text: "{}" }));
    const before = room.reads.length;
    await room.pass(20);
    assert.equal(room.reads.length - before, change === "remove" ? 0 : 2, change);
  }
});

void test("stopping ends the reads for good", async (context) => {
  const room = taproom(context);
  const id = room.add();
  let finish = (_result: FetchJsonResult): void => undefined;
  room.answers(() => new Promise((resolve) => (finish = resolve)));
  await room.pass(1);
  room.polling.stop();
  finish({ text: '{"weight":23}' });
  await room.settle();
  assert.equal(room.signals.lastMessage(id), undefined);
  room.polling.start();
});

void test("the header's value goes only to the host it was entered for", async (context) => {
  const room = taproom(context);
  const secret = { headerName: "X-API-Key", headerValue: "fake-secret-value" };
  const id = room.add(secret);
  const headers = async () => {
    const result = await room.connections.test(id);
    return result.outcome === "ok" ? room.reads.at(-1)!.headers : result;
  };
  assert.deepEqual(await headers(), { "X-API-Key": "fake-secret-value" });

  room.change(id, { headerName: "X-API-Key", url: "http://192.168.1.50/other" });
  assert.deepEqual(await headers(), { "X-API-Key": "fake-secret-value" }, "the same host keeps it");

  for (const url of [
    "https://192.168.1.50/other",
    "http://192.168.1.51/other",
    "http://192.168.1.50:81/other",
  ]) {
    room.change(id, { ...secret });
    const before = room.reads.length;
    room.change(id, { headerName: "X-API-Key", url });
    assert.equal(room.polling.getSettings(id).headerValueSaved, false, url);
    assert.deepEqual(await headers(), { outcome: "problem", code: "secret_missing" });
    assert.equal(room.reads.length, before, "nothing is sent without the header");
  }

  room.change(id, { ...secret });
  room.change(id, {});
  assert.equal(room.secrets.list().length, 0, "no header, no value");
  assert.deepEqual(await headers(), {});
  room.change(id, { ...secret });
  room.polling.remove(id);
  assert.equal(room.secrets.list().length, 0, "Remove discards it");
  await assert.rejects(room.connections.test(id), /can't be tested/u);
});

void test("its thrown-away key works nowhere, and can't be replaced", (context) => {
  const room = taproom(context);
  const id = room.add();
  assert.throws(() => room.telemetry.rotateSourceKey(id), /no key to replace/u);
  assert.throws(() => room.signals.replaceKey(id, true), /no key to replace/u);
  const { source, initialToken } = room.telemetry.createSource({ name: "x" }, {}, "json-polling");
  assert.equal(
    room.telemetry.authenticateSourceToken(initialToken, "tapboard-telemetry"),
    undefined,
  );
  assert.equal(room.signals.authenticate(source.id, initialToken, "header"), undefined);
});

void test("settings that can't be used are refused, and nothing is saved", (context) => {
  const room = taproom(context);
  for (const [values, message] of [
    [{ url: "192.168.1.50" }, /http:\/\//u],
    [{ url: "file:///etc/passwd" }, /http:\/\//u],
    [{ url: "http://user:fake@192.168.1.50/" }, /user name/u],
    [{ intervalSeconds: 1 }, /how often/u],
    [{ headerValue: "fake" }, /header's name/u],
    [{ headerName: "X-Key" }, /header's value/u],
    [{ headerName: "Host", headerValue: "fake" }, /can't be sent/u],
    [{ headerName: "X-Key", headerValue: "a\nb" }, /can't be sent/u],
    [{ headerName: "X-Key", headerValue: "\u201cfake\u201d" }, /can't be sent/u],
  ] as const)
    assert.throws(() => room.add(values), { message });
  assert.equal(room.connections.list().filter((entry) => entry.name !== "Brewfather").length, 0);

  const id = room.add();
  const { revision } = room.polling.getSettings(id);
  room.change(id, { intervalSeconds: 30 });
  assert.throws(() => room.polling.change(id, input(), revision), /changed since/u);
  assert.equal(room.polling.getSettings(id).intervalSeconds, 30);
});

void test("a pour is found from a scale read every 10 seconds, in kilograms", async (context) => {
  const room = taproom(context);
  let weight = 23;
  room.answers(() => ({ text: JSON.stringify({ scales: [{ kg: weight }] }) }));
  const id = room.add();
  await room.pass(1);
  assert.deepEqual([...room.signals.lastMessage(id)!.fields.keys()], ["scales[0].kg"]);
  room.map(id, row({ field: "scales[0].kg" }));
  await room.pass(300);
  weight = 22.5;
  await room.pass(300);
  assert.equal(room.pours().length, 1);
  assert.ok(Math.abs(room.pours()[0]! - 495) < 15, String(room.pours()));
});

void test("a pour is found from a pulse counter read every 10 seconds", async (context) => {
  const room = taproom(context);
  let pulses = 1_000;
  room.answers(() => ({ text: JSON.stringify({ pulses }) }));
  const id = room.add();
  room.map(id, row({ field: "pulses", metric: "pulses", unit: "ml", scale: 2.25 }));
  await room.pass(120);
  for (let second = 0; second < 25; second += 1) {
    pulses += 8;
    await room.pass(1);
  }
  await room.pass(120);
  assert.deepEqual(room.pours(), [450]);
});

void test("a tank read from its address gives Equipment its weight", async (context) => {
  const { equipment, ...room } = taproom(context);
  const tank = equipment.create({ name: "CO₂ tank", kind: "co2_tank" });
  room.map(room.add(), {
    field: "weight",
    metric: "total_weight",
    unit: "kg",
    scale: 1,
    offset: -4.6,
    equipment: "CO₂ tank",
  });
  room.answers(() => ({ text: '{"weight":12.6}' }));
  await room.pass(30);
  const [reading] = equipment.get(tank.id).readings;
  assert.equal(reading?.value, 8_000);
  assert.ok(room.now().getTime() - Date.parse(reading.receivedAt) <= 10_000);
});

void test("an address that stops answering gives way to the second choice, and returns", async (context) => {
  const room = taproom(context);
  const [first, second] = [
    room.add({ url: "http://192.168.1.50/first" }, "First"),
    room.add({ url: "http://192.168.1.51/second" }, "Second"),
  ];
  room.map(first, row({}));
  room.map(second);
  const mapping = { timeField: null, rows: [row({})] };
  const taken = room.signals.takenRoles(second, mapping);
  room.signals.saveMapping(second, mapping, {
    revision: room.signals.getInput(second).revision,
    taken: Object.fromEntries(taken.map(({ key }) => [key, "add" as const])),
  });
  const inUse = () => room.telemetry.getTapAuthority(room.tapId).level?.sourceId;
  await room.pass(660);
  assert.equal(inUse(), first);
  room.answers(() =>
    room.reads.at(-1)!.url.toString().endsWith("first") ? NOT_FOUND : { text: '{"weight":22.4}' },
  );
  await room.pass(90);
  assert.equal(inUse(), second);
  room.answers(() => ({ text: '{"weight":23}' }));
  await room.pass(240);
  assert.equal(inUse(), second, "not before five steady minutes");
  // A failing address is read once a minute until it works, so its first answer may be late.
  await room.pass(150);
  assert.equal(inUse(), first);
  assert.deepEqual(room.pours(), []);
});
