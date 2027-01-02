import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import type { TapStateMessage, StateMessage } from "../src/features/outbound/messages.ts";
import { DEFAULT_LIVE_STATE } from "../src/features/outbound/outbound-validation.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import type { LiveStateSettings, OutboundSettingsInput } from "../src/features/outbound/types.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { connectionList, connectionPage } from "./fixtures/connection-views.ts";
import { equipmentFor } from "./fixtures/equipment.ts";
import { fakeReceivers, type ReceivedMessage } from "./fixtures/fake-receivers.ts";

const ROOT_KEY = Buffer.alloc(32, 9).toString("base64url");
const START = Date.parse("2026-12-25T18:00:00.000Z");
const CAPACITY = 19_000;

/**
 * A whole application with two Taps and two scales, whose clock and timers only a test moves.
 * Every receiver is in memory.
 */
async function bar(context: TestContext) {
  context.mock.timers.enable({ apis: ["Date", "setInterval"], now: START });
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const taps = createTapService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  });
  const filled = (kegNumber: number, name: string) => {
    const { beverage } = beverages.createCustomBeverage({
      name,
      style: `${name} style`,
      beverageType: "beer",
      abv: 5.4,
    });
    const keg = kegs.createKeg({ kegNumber, capacityMl: CAPACITY });
    return fills.createFill({ beverageId: beverage.id, kegId: keg.id }).id;
  };
  const scales = [1, 2].map((n) => telemetry.createSource({ name: `Scale ${n}` }));
  const made = [1, 2].map((tapNumber) => {
    const tap = taps.createTap({ tapNumber, name: `Tap ${tapNumber}` });
    taps.assignFill(tap.id, { fillId: filled(tapNumber, `Beer ${tapNumber}`) });
    return tap;
  });
  telemetry.setTapInputs(made[0]!.id, {
    level: scales.map(({ source }) => source.id),
    condition: [],
    flow: [],
  });
  telemetry.setTapInputs(made[1]!.id, { level: [scales[1]!.source.id], condition: [], flow: [] });
  const receivers = fakeReceivers();
  const admin = await adminApp(context, database, {
    secretKey: ROOT_KEY,
    createOutboundRuntime: (options) => receivers.createOutboundRuntime(options, { start: true }),
  });
  // Stands beside the application's own, as another request does.
  const outbound = createOutboundService(database, {
    secrets: createSecretsService(database, { rootKey: ROOT_KEY }),
  });
  const quiet = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1)
      await new Promise<void>((resolve) => setImmediate(resolve));
  };
  let sample = 0;
  /** What each scale reads, in millilitres; nothing when it is quiet. */
  const levels = new Map<string, number>([
    ["1:0", 12_000],
    ["2:1", 9_000],
  ]);
  const read = async (tapNumber: number, scale: number, value: number): Promise<number> => {
    const { status } = await admin.request("POST", `/api/v1/telemetry/taps/${tapNumber}`, {
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${scales[scale]!.initialToken}`,
      },
      body: JSON.stringify({
        client_sample_id: `sample-${(sample += 1)}`,
        measured_at: new Date().toISOString(),
        readings: [{ metric: "remaining_volume", value, unit: "ml" }],
      }),
    });
    return status;
  };
  /** Runs for this many seconds. In a long run the scales report every 5 seconds, to save time. */
  const run = async (
    seconds: number,
    each: (second: number) => void | Promise<unknown> = () => undefined,
  ): Promise<readonly ReceivedMessage[]> => {
    receivers.received.length = 0;
    for (let second = 1; second <= seconds; second += 1) {
      await each(second);
      const due = seconds < 280 || second % 5 === 0;
      for (const [key, value] of due ? levels : []) {
        const [tap, scale] = key.split(":").map(Number) as [number, number];
        await read(tap, scale, value);
      }
      context.mock.timers.tick(1_000);
      await quiet();
    }
    return receivers.received.slice();
  };
  return {
    database,
    admin,
    outbound,
    receivers,
    taps: made,
    tapService: taps,
    telemetry,
    filled,
    levels,
    run,
    quiet,
    hook(
      name: string,
      settings: OutboundSettingsInput = {},
      liveState: Partial<LiveStateSettings> | null = {},
    ): string {
      const { id } = outbound.create({
        label: name,
        transport: "webhook",
        webhookUrl: `https://hooks.example.test/${name}`,
        payloadFormat: "standard",
        subscriptions: settings.subscriptions ?? [],
      });
      outbound.updateSettings(id, {
        ...settings,
        liveState: liveState && { ...DEFAULT_LIVE_STATE, ...liveState },
      });
      return id;
    },
    history: (id: string) =>
      database
        .prepare<[string], { line: string }>(
          "SELECT kind || ' ' || code AS line FROM connection_log WHERE connection_id = ? ORDER BY id",
        )
        .all(id)
        .map(({ line }) => line),
  };
}

const states = (messages: readonly ReceivedMessage[], name?: string): StateMessage[] =>
  messages
    .filter(
      ({ to, body }) =>
        (name === undefined || to.endsWith(`/${name}`)) && body.includes("tapboard.state"),
    )
    .map(({ body }) => JSON.parse(body) as StateMessage);
const ofTap = (messages: readonly StateMessage[], number: number): TapStateMessage[] =>
  messages.filter(
    (message): message is TapStateMessage =>
      message.target === "tap" && message.tap.number === number,
  );
const volumes = (messages: readonly TapStateMessage[]) =>
  messages.map(({ level }) => level?.volume_ml ?? null);

void test("each Tap is sent once at the start, and again on the schedule", async (context) => {
  const b = await bar(context);
  await b.run(10);
  const id = b.hook("taps", {}, { repeatSeconds: 300 });
  const first = states(await b.run(5));
  assert.deepEqual(
    first.map(({ status }) => status),
    ["ok", "ok"],
  );
  assert.deepEqual(volumes(ofTap(first, 1)), [12_000]);
  assert.equal(ofTap(first, 1)[0]!.beverage?.name, "Beer 1");
  assert.equal((await b.run(280)).length, 0, "nothing changed");
  assert.equal(states(await b.run(30)).length, 2);
  assert.deepEqual(b.history(id), ["state state_sent"], "one line, not one a message");
});

void test("a pour is one event, and the level before and after it", async (context) => {
  const b = await bar(context);
  await b.run(60);
  b.hook("taps", { subscriptions: ["pour.completed"] }, { minGapSeconds: 5 });
  assert.deepEqual(volumes(ofTap(states(await b.run(10)), 1)), [12_000]);
  const received = await b.run(120, (second) => {
    if (second <= 10) b.levels.set("1:0", 12_000 - second * 50);
  });
  assert.equal(
    received.filter(({ body }) => body.includes("pour.completed")).length,
    1,
    "the pour itself",
  );
  assert.deepEqual(volumes(ofTap(states(received), 1)), [11_500], "never a level in between");
});

void test("a new keg and a Mystery change are one message each, within seconds and never revealing", async (context) => {
  const b = await bar(context);
  await b.run(60);
  b.hook("taps", {}, { minGapSeconds: 600 });
  b.hook("open", { showMysteryNames: true }, { minGapSeconds: 600 });
  await b.run(10);
  const [tap] = b.taps;
  const hidden = await b.run(20, async (second) => {
    if (second === 1) await b.admin.post(`/admin/taps/${tap!.id}/mystery`, { enabled: "true" });
  });
  const [message, ...more] = ofTap(states(hidden, "taps"), 1);
  assert.deepEqual(more, []);
  assert.deepEqual(message!.tap, { number: 1, name: null });
  assert.deepEqual(message!.beverage, {
    name: "Mystery Tap",
    style: null,
    abv: null,
    mystery: true,
  });
  assert.ok(Date.parse(message!.sent_at) - Date.now() > -16_000);
  assert.deepEqual(ofTap(states(hidden, "open"), 1)[0]?.beverage, {
    name: "Beer 1",
    style: "Beer 1 style",
    abv: 5.4,
    mystery: true,
  });

  const fillId = b.filled(7, "Beer 7");
  const swapped = await b.run(90, async (second) => {
    if (second === 1) await b.admin.post(`/admin/taps/${tap!.id}/unassign`, {});
    if (second === 3) await b.admin.post(`/admin/taps/${tap!.id}/assign`, { fillId });
    if (second === 3) b.levels.set("1:0", 18_900);
  });
  const swap = ofTap(states(swapped, "taps"), 1);
  assert.equal(swap[0]!.beverage?.name, "Beer 7", "never the old keg's level with the new name");
  assert.ok(swap.length <= 2, `${swap.length} messages`);
  for (const { beverage, level } of swap) {
    assert.equal(beverage?.name, "Beer 7");
    assert.ok(level?.volume_ml === 18_900 || level?.volume_ml === null);
  }
  assert.deepEqual(volumes(swap.slice(-1)), [18_900]);
});

void test("a switch to the second scale sends nothing blank, and a waiting scale nothing at all", async (context) => {
  const b = await bar(context);
  b.levels.set("1:1", 11_990);
  await b.run(60);
  b.hook("taps", { filter: { tapIds: [b.taps[0]!.id], equipmentIds: null, minSeverity: null } });
  assert.deepEqual(volumes(ofTap(states(await b.run(5)), 1)), [12_000]);
  assert.equal((await b.run(60)).length, 0, "the waiting scale's readings");
  b.levels.delete("1:0");
  const switched = ofTap(states(await b.run(420)), 1);
  assert.deepEqual(switched, [], "the same level from another scale is no news");
  b.levels.delete("1:1");
  const silent = ofTap(states(await b.run(600)), 1);
  assert.deepEqual(
    silent.map(({ status }) => status),
    ["old"],
  );
  b.levels.set("1:1", 11_990);
  const again = ofTap(states(await b.run(60)), 1);
  assert.deepEqual(
    again.map(({ status }) => status),
    ["ok"],
  );
});

void test("a dead receiver keeps its events in order, gets each state once when back, and disturbs nobody", async (context) => {
  const b = await bar(context);
  await b.run(60);
  const dead = b.hook("dead", { subscriptions: ["pour.completed"] });
  b.hook("well", { subscriptions: ["pour.completed"] });
  b.receivers.onMessage(({ to }) => (to.endsWith("/dead") ? undefined : 204));
  const received = await b.run(600, (second) => {
    if (second % 60 < 20) b.levels.set("1:0", b.levels.get("1:0")! - 20);
  });
  const well = ofTap(states(received, "well"), 1).length;
  assert.ok(well >= 9 && well <= 11, `${well}: at the start, and about once a minute`);
  const tried = states(received, "dead");
  assert.ok(tried.length <= 6, `${tried.length} tries`);
  const pours = b.outbound.countWaiting(dead);
  assert.ok(pours > 3);
  assert.equal(
    b.database
      .prepare<[], { n: number }>(
        "SELECT count(*) AS n FROM outbound_events WHERE event_type NOT IN ('pour.completed')",
      )
      .get()!.n,
    0,
    "a state never enters the outbox",
  );
  assert.match(b.history(dead).join("\n"), /^state webhook_request_error$/mu);
  assert.doesNotMatch(b.history(dead).join("\n"), /state_sent/u);

  b.receivers.onMessage(() => 204);
  const back = (await b.run(1_800)).filter(({ to }) => to.endsWith("/dead"));
  assert.equal(back.filter(({ body }) => body.includes("pour.completed")).length, pours);
  const first = states(back).slice(0, 2);
  assert.deepEqual(first.map(({ id }) => id).sort(), b.taps.map(({ id }) => id).sort());
  assert.deepEqual(volumes(ofTap(first, 1)), [b.levels.get("1:0")]);
  assert.ok(states(back).length <= 2 + 2 * 2, "no backlog");
});

void test("a state that hangs delays no event, and no other receiver", async (context) => {
  const b = await bar(context);
  await b.run(60);
  b.hook("slow", { subscriptions: ["pour.completed"] });
  b.hook("fast");
  let release: ((status: number) => void) | undefined;
  b.receivers.onMessage(({ to, body }) =>
    to.endsWith("/slow") && body.includes("tapboard.state")
      ? new Promise<number>((resolve) => {
          release = resolve;
        })
      : 204,
  );
  const received = await b.run(90, (second) => {
    if (second <= 10) b.levels.set("1:0", 12_000 - second * 50);
  });
  assert.equal(states(received, "slow").length, 1, "one at a time");
  assert.equal(states(received, "fast").length, 3);
  assert.equal(
    received.filter(({ to, body }) => to.endsWith("/slow") && body.includes("pour.completed"))
      .length,
    1,
  );
  b.receivers.onMessage(() => 204);
  release!(204);
  const after = states(await b.run(70), "slow");
  assert.deepEqual(volumes(ofTap(after, 2)), [9_000]);
  assert.deepEqual(volumes(ofTap(after, 1)), [11_500], "the newest level, once");
});

void test("an event that hangs delays no state", async (context) => {
  const b = await bar(context);
  await b.run(60);
  b.hook("slow", { subscriptions: ["pour.completed"] });
  const answers: ((status: number) => void)[] = [];
  b.receivers.onMessage(({ body }) =>
    body.includes("pour.completed") ? new Promise<number>((resolve) => answers.push(resolve)) : 204,
  );
  const received = await b.run(90, (second) => {
    if (second >= 5 && second < 15) b.levels.set("1:0", 12_000 - (second - 4) * 50);
  });
  assert.equal(answers.length, 1);
  assert.deepEqual(volumes(ofTap(states(received, "slow"), 1)), [12_000, 11_500]);
  answers[0]!(204);
  await b.quiet();
});

void test("settings changed while a state is on its way start over, and a removed destination ends", async (context) => {
  const b = await bar(context);
  await b.run(60);
  const id = b.hook("slow");
  const answers: ((status: number) => void)[] = [];
  b.receivers.onMessage(() => new Promise<number>((resolve) => answers.push(resolve)));
  assert.equal((await b.run(3)).length, 1);
  b.outbound.updateSettings(id, {
    filter: { tapIds: [b.taps[1]!.id], equipmentIds: null, minSeverity: null },
  });
  answers.shift()!(500);
  await b.quiet();
  assert.deepEqual(b.history(id), [], "that answer says nothing about the new settings");
  b.receivers.onMessage(() => 204);
  const next = states(await b.run(30));
  assert.deepEqual(
    next.map((message) => message.id),
    [b.taps[1]!.id],
    "only what the new filter allows",
  );
  b.outbound.setEnabled(id, false);
  assert.equal((await b.run(60)).length, 0);
  b.outbound.setEnabled(id, true);
  assert.equal((await b.run(5)).length, 1);
  b.outbound.retire(id);
  b.levels.set("2:1", 4_000);
  assert.equal((await b.run(120)).length, 0);
});

void test("a retired Tap is said to be removed once, and Equipment is only sent where chosen", async (context) => {
  const b = await bar(context);
  await b.run(30);
  const tank = equipmentFor(b.database, b.telemetry).create({ name: "CO2 tank", kind: "co2_tank" });
  b.hook("taps");
  b.hook("tank", {}, { equipmentIds: [tank.id] });
  const first = await b.run(10);
  assert.equal(states(first, "taps").length, 2);
  assert.deepEqual(
    states(first, "tank")
      .filter(({ target }) => target === "equipment")
      .map(({ status }) => status),
    ["waiting"],
  );
  await b.admin.post(`/admin/taps/${b.taps[1]!.id}/unassign`, {});
  await b.admin.post(`/admin/taps/${b.taps[1]!.id}/retire`, { reason: "gone" });
  b.levels.delete("2:1");
  const gone = states(await b.run(120), "taps").filter(({ id }) => id === b.taps[1]!.id);
  assert.deepEqual(
    gone.map(({ status }) => status),
    ["removed"],
  );
  equipmentFor(b.database, b.telemetry).remove(tank.id);
  const removed = states(await b.run(120), "tank").filter(({ id }) => id === tank.id);
  assert.deepEqual(
    removed.map(({ status }) => status),
    ["removed"],
  );
});

void test("the history and the outbox never hold a value, a name or an address", async (context) => {
  const b = await bar(context);
  await b.run(30);
  const id = b.hook("private-path");
  b.receivers.onMessage(() => 400);
  await b.run(60);
  b.receivers.onMessage(() => 204);
  await b.run(120);
  assert.deepEqual(b.history(id), ["state webhook_http_400", "state state_sent"]);
  const stored = JSON.stringify(b.database.prepare("SELECT * FROM connection_log").all());
  assert.doesNotMatch(stored, /12000|63\.2|Beer|private-path|hooks\.example/u);
  const { history } = await connectionPage(b.admin, `/admin/connections/${id}`);
  const sentences = history.map(({ sentence }) => sentence).join("\n");
  assert.match(sentences, /Live state sent/u);
  assert.match(sentences, /Live state not sent: The receiver answered with an error \(400\)/u);
});

void test("a receiver that refuses states needs attention, though its events arrive", async (context) => {
  const b = await bar(context);
  await b.run(30);
  const id = b.hook("half", { subscriptions: ["pour.completed", "integration.status_changed"] });
  b.receivers.onMessage(({ body }) => (body.includes("tapboard.state") ? 400 : 204));
  await b.run(90, (second) => {
    if (second <= 10) b.levels.set("1:0", 12_000 - second * 50);
  });
  const { connections } = await connectionList(b.admin, "?status=attention");
  assert.ok(connections.some(({ name }) => name === "half"));
  assert.equal(b.outbound.list().find((destination) => destination.id === id)!.state, "healthy");
  assert.equal(b.outbound.countWaiting(id), 0, "and nobody is told its status changed");
});

void test("ADR-0010 g: versioned PUT and PATCH send templated live state to the Tap's path", async (context) => {
  const h = await bar(context);
  const route = "https://hooks.example.test/taps/{{tap.number}}/current-keg?api=v2";
  const destination = h.outbound.create({
    label: "REST tap list",
    transport: "webhook",
    webhookUrl: route,
    webhookMethod: "PUT",
    secretHeaders: [{ name: "X-Api-Key", slot: "taplist_key", value: "fixture-key" }],
  });
  h.outbound.updateSettings(destination.id, {
    filter: { tapIds: [h.taps[0]!.id], equipmentIds: null, minSeverity: null },
    payloadFormat: "template",
    liveState: DEFAULT_LIVE_STATE,
    templates: {
      event: null,
      state: '{"tap":"{{tap.number}}","remaining_ml":"{{level.volume_ml}}"}',
      omitEmpty: false,
    },
  });
  const delivered = await h.run(5);
  const put = delivered.find(({ method }) => method === "PUT");
  assert.ok(put);
  assert.equal(put.to, "hooks.example.test/taps/1/current-keg?api=v2");
  assert.deepEqual(JSON.parse(put.body), { tap: 1, remaining_ml: 12_000 });
  assert.equal(put.headers["x-api-key"], "fixture-key");
  assert.doesNotMatch(JSON.stringify(h.outbound.get(destination.id)), /fixture-key|current-keg/u);

  h.outbound.updateSettings(destination.id, { webhookMethod: "PATCH" });
  const tested = await h.receivers.worker.testDestination(destination.id);
  assert.equal(tested.outcome, "ok");
  const patch = h.receivers.received.at(-1)!;
  assert.equal(patch.method, "PATCH");
  assert.equal(patch.to, "hooks.example.test/taps/99/current-keg?api=v2");
  assert.equal(patch.headers["x-api-key"], "fixture-key");
  assert.equal(
    h.outbound.changeEndpoint(destination.id, { url: route.replace("hooks.", "elsewhere.") })
      .enabled,
    false,
  );
  assert.equal((await h.receivers.worker.testDestination(destination.id)).outcome, "problem");
  assert.equal(
    h.receivers.received.at(-1),
    patch,
    "credentials must never reach a different origin",
  );
});
