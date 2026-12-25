import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { BrewfatherSyncCoordinator } from "../src/features/beverages/brewfather/sync.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import {
  CONNECTION_LOG_LIMIT,
  recordConnectionResult,
} from "../src/features/connectors/repository.ts";
import { ConnectionService } from "../src/features/connectors/service.ts";
import type { ConnectionLogEntry } from "../src/features/connectors/types.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { OutboundService } from "../src/features/outbound/service.ts";
import type { TransportAttemptResult } from "../src/features/outbound/transport-types.ts";
import { WebhookTransport } from "../src/features/outbound/transports/webhook.ts";
import type { OutboundTransportSendInput } from "../src/features/outbound/types.ts";
import { OutboundWorker } from "../src/features/outbound/worker.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import type { TelemetrySource } from "../src/features/telemetry/types.ts";
import { validateExternalTelemetryPayload } from "../src/features/telemetry/telemetry-validation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
type TestInput = Omit<OutboundTransportSendInput, "envelope">;

/** A taproom on fakes: no request leaves the process, and time moves only when a test says so. */
function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  let time = Date.parse("2026-12-24T15:00:00.000Z");
  const now = () => new Date(time);
  const secrets = createSecretsService(database, {
    rootKey: Buffer.alloc(32, 3).toString("base64url"),
  });
  const health = createHealthService(database, { now });
  const taps = createTapService(database, { now });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
    readingFreshnessMs: (tapId) => health.readingFreshnessMs(tapId),
    clock: now,
  });
  let brewfather: () => Promise<Response> = () =>
    Promise.resolve(new Response("[]", { headers: { "content-type": "application/json" } }));
  const requests: { url: string; authorization: string | null }[] = [];
  const beverageService = () =>
    createBeverageService(database, {
      now,
      secretsService: secrets,
      syncCoordinator: new BrewfatherSyncCoordinator({
        fetchFn: (input, init) => {
          requests.push({
            url: input as string,
            authorization: new Headers(init?.headers).get("authorization"),
          });
          return brewfather();
        },
      }),
    });
  const beverages = beverageService();
  const outbound = new OutboundService(database, { secrets, now });
  const tested: TestInput[] = [];
  let answer: (
    input: TestInput,
  ) => TransportAttemptResult | Promise<TransportAttemptResult> = () => ({
    outcome: "success",
  });
  let delivery: TransportAttemptResult = { outcome: "success" };
  const worker = new OutboundWorker({
    database,
    secrets,
    clock: { now },
    transports: {
      send: () => delivery,
      test: (input) => {
        tested.push(input);
        return answer(input);
      },
    },
  });
  const equipment = equipmentFor(database, telemetry, now);
  const signals = new SignalService({
    database,
    telemetryService: telemetry,
    detectorService: { onInputRemapped: () => undefined },
    equipmentService: equipment,
    clock: now,
  });
  const connect = (beverageService = beverages) =>
    new ConnectionService({
      readKeyService: { list: () => [] },
      maintenanceKeyService: { list: () => [] },
      database,
      telemetryService: telemetry,
      signalService: signals,
      equipmentService: equipment,
      tapService: taps,
      healthService: health,
      beverageService,
      outboundService: outbound,
      testDestination: (id) => worker.testDestination(id),
      now,
    });
  const connections = connect();
  let sample = 0;
  return {
    database,
    taps,
    telemetry,
    beverages,
    outbound,
    secrets,
    connections,
    tested,
    requests,
    pass: (milliseconds: number) => {
      time += milliseconds;
    },
    now,
    onTest: (next: typeof answer) => {
      answer = next;
    },
    onBrewfather: (next: typeof brewfather) => {
      brewfather = next;
    },
    /** The Brewfather service of a new process on the same database. */
    restarted: () => connect(beverageService()),
    read: (source: TelemetrySource, tapNumber: number, ageMs = 0) =>
      telemetry.ingestSingle(
        source,
        tapNumber,
        validateExternalTelemetryPayload({
          client_sample_id: `sample-${++sample}`,
          measured_at: new Date(time - ageMs).toISOString(),
          readings: [{ metric: "remaining_volume", value: 12_400, unit: "ml" }],
        }),
      ),
    deliver: async (result: TransportAttemptResult) => {
      delivery = result;
      time += 1_000;
      database.withTransaction(() =>
        outbound.pourCompleted(database, {
          tapId: "11111111-1111-4111-8111-111111111111",
          fillId: "22222222-2222-4222-8222-222222222222",
          canonicalVolumeMl: 473,
          completedAt: now().toISOString(),
        }),
      );
      await worker.pollOnce();
    },
    word: (id: string) => connections.get(id).status.word,
    problem: (id: string) => connections.get(id).status.problem?.code,
  };
}

const useFor = (room: ReturnType<typeof taproom>, tapNumber: number, sourceId: string) => {
  const tap =
    room.taps.listTaps().find((candidate) => candidate.tapNumber === tapNumber) ??
    room.taps.createTap({ tapNumber });
  room.telemetry.setTapInputs(tap.id, {
    level: [sourceId],
    condition: [],
    flow: [],
  });
  return tap;
};
const summary = (entries: readonly ConnectionLogEntry[]) =>
  entries.map((entry) => [entry.outcome, entry.code, entry.tapNumber, entry.repeatCount]);

void test("a scale waits, works, needs attention when silent or refused, and is off once removed", (context) => {
  const room = taproom(context);
  const { source } = room.telemetry.createSource({ name: "Kitchen scale" });
  const { id } = source;
  assert.equal(room.word(id), "waiting", "no Tap uses it");

  useFor(room, 1, id);
  assert.equal(room.word(id), "waiting", "no reading yet");
  room.read(source, 1);
  assert.equal(room.word(id), "working");
  assert.deepEqual(room.connections.get(id).taps, [
    { tapNumber: 1, roles: [{ role: "level", choice: 1, inUse: true }], retired: false },
  ]);
  assert.equal(room.connections.get(id).readings[0]?.value, 12_400);

  // A second choice that is heard works, though the Tap doesn't use its readings.
  const { source: spare } = room.telemetry.createSource({ name: "Spare scale" });
  room.telemetry.setTapInputs(room.taps.listTaps()[0]!.id, {
    level: [id, spare.id],
    condition: [],
    flow: [],
  });
  assert.equal(room.word(spare.id), "waiting");
  room.read(spare, 1);
  assert.equal(room.word(spare.id), "working");
  assert.deepEqual(room.connections.get(spare.id).taps[0]!.roles, [
    { role: "level", choice: 2, inUse: false },
  ]);
  assert.deepEqual(room.connections.get(spare.id).readings, []);

  // Silent for as long as Tap 1 allows, and fine again with the next reading.
  room.pass(5 * MINUTE - 1);
  assert.equal(room.word(id), "working");
  room.pass(1);
  assert.equal(room.word(id), "attention");
  assert.equal(room.problem(id), "telemetry.silent");
  assert.equal(room.connections.get(id).status.problem?.tapNumber, 1);
  room.read(source, 1);
  assert.equal(room.word(id), "working");

  // Refused for a Tap that doesn't use it, even while Tap 1 keeps working.
  room.taps.createTap({ tapNumber: 2 });
  room.pass(1_000);
  assert.equal(room.read(source, 2).code, "telemetry.not_authoritative");
  room.pass(1_000);
  room.read(source, 1);
  assert.equal(room.word(id), "attention");
  assert.deepEqual(room.connections.get(id).status.problem, {
    code: "telemetry.not_authoritative",
    since: new Date(room.now().getTime() - 1_000).toISOString(),
    tapNumber: 2,
  });
  // Nobody sent more for Tap 2, so an hour later it no longer matters.
  room.pass(HOUR);
  room.read(source, 1);
  assert.equal(room.word(id), "working");

  room.telemetry.setTapInputs(room.taps.listTaps()[0]!.id, {
    level: [],
    condition: [],
    flow: [],
  });
  room.pass(10 * HOUR);
  assert.equal(room.word(id), "waiting", "a spare on the shelf raises no alarm");
  room.telemetry.disableSource(id);
  assert.equal(room.word(id), "off");
  assert.equal(room.connections.get(id).removed, true);
});

void test("a retired Tap raises no alarm about its silent scale, but still blocks removing it", (context) => {
  const room = taproom(context);
  const { source } = room.telemetry.createSource({ name: "Old scale" });
  const tap = useFor(room, 1, source.id);
  room.read(source, 1);
  room.taps.retireTap(tap.id);
  room.pass(10 * HOUR);
  assert.equal(room.word(source.id), "waiting");
  assert.deepEqual(room.connections.get(source.id).taps, [
    { tapNumber: 1, roles: [{ role: "level", choice: 1, inUse: true }], retired: true },
  ]);
  useFor(room, 2, source.id);
  room.read(source, 2);
  assert.equal(room.word(source.id), "working");
});

void test("a scale's history keeps what changed, not every reading", (context) => {
  const room = taproom(context);
  const { source } = room.telemetry.createSource({ name: "Fast scale" });
  useFor(room, 1, source.id);
  room.taps.createTap({ tapNumber: 2 });
  const history = () => summary(room.connections.history(source.id));
  for (let reading = 0; reading < 20; reading += 1) {
    room.pass(100);
    room.read(source, 1);
  }
  assert.deepEqual(history(), [["ok", "readings_started", 1, 1]]);
  for (let reading = 0; reading < 20; reading += 1) {
    room.pass(100);
    room.read(source, 2);
  }
  assert.deepEqual(history()[0], ["problem", "telemetry.not_authoritative", 2, 20]);
  room.pass(2 * HOUR);
  room.read(source, 1);
  room.pass(100);
  assert.throws(() => room.read(source, 9), /Tap #9 not found/u);
  assert.deepEqual(history(), [
    ["problem", "taps.tap_not_found", 9, 1],
    ["ok", "readings_resumed", 1, 1],
    ["problem", "telemetry.not_authoritative", 2, 20],
    ["ok", "readings_started", 1, 1],
  ]);
  assert.equal(room.problem(source.id), "taps.tap_not_found");
});

void test("Brewfather is off, waiting, working or needs attention, and remembers across a restart", async (context) => {
  const room = taproom(context);
  assert.deepEqual(room.connections.list(), [], "not listed before it is set up");
  room.beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "fake-key" });
  assert.equal(room.word("default"), "waiting");

  room.pass(1_000);
  await room.beverages.syncBrewfather();
  assert.equal(room.word("default"), "working");
  assert.equal(room.restarted().get("default").status.word, "working");

  room.pass(1_000);
  room.onBrewfather(() => Promise.resolve(new Response("{}", { status: 401 })));
  await room.beverages.syncBrewfather();
  assert.equal(room.word("default"), "attention");
  assert.equal(room.problem("default"), "brewfather.auth");
  assert.equal(room.restarted().get("default").status.problem?.code, "brewfather.auth");

  // A new key has not been checked, whatever the old one's history says.
  room.pass(1_000);
  room.beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "new-key" });
  assert.equal(room.word("default"), "waiting");
  assert.equal(room.restarted().get("default").status.word, "waiting");

  room.beverages.setBrewfatherSyncEnabled(false);
  assert.equal(room.word("default"), "off");
  room.beverages.setBrewfatherSyncEnabled(true);
  room.beverages.removeBrewfatherApiKey();
  assert.equal(room.word("default"), "attention");
  assert.equal(room.problem("default"), "brewfather.key_missing");
});

void test("Brewfather keeps its last result when only a switch or a batch status changes", async (context) => {
  const room = taproom(context);
  room.beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "fake-key" });
  room.pass(1_000);
  await room.beverages.syncBrewfather();
  room.pass(1_000);
  room.beverages.setBrewfatherDiscoveryStatuses(["Fermenting"]);
  assert.equal(room.word("default"), "working");
  room.beverages.setBrewfatherSyncEnabled(false);
  room.beverages.setBrewfatherSyncEnabled(true);
  assert.equal(room.word("default"), "working");
  assert.equal(room.restarted().get("default").status.word, "working");
  // Another account or key was never checked.
  room.beverages.setBrewfatherAccount({ userId: "other-user" });
  room.beverages.setBrewfatherDiscoveryStatuses([]);
  assert.equal(room.word("default"), "waiting");
  assert.equal(room.restarted().get("default").status.word, "waiting");
});

void test("the Brewfather test is one request, works while off, and drops an outdated answer", async (context) => {
  const room = taproom(context);
  room.beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "fake-key" });
  room.beverages.setBrewfatherSyncEnabled(false);
  room.pass(1_000);
  assert.deepEqual(await room.connections.test("default"), { outcome: "ok" });
  assert.equal(room.requests.length, 1);
  assert.equal(new URL(room.requests[0]!.url).origin, "https://api.brewfather.app");
  assert.equal(room.word("default"), "off", "a test never turns it on");

  room.beverages.setBrewfatherSyncEnabled(true);
  room.pass(1_000);
  await room.connections.test("default");
  assert.equal(room.word("default"), "working");

  room.pass(1_000);
  room.onBrewfather(() => Promise.reject(new TypeError("fetch failed: fake-key")));
  const failed = await room.connections.test("default");
  assert.deepEqual(failed, { outcome: "problem", code: "brewfather.network" });
  assert.equal(room.word("default"), "attention");

  // The save itself is history; the answer to the old key is not.
  const results = () =>
    room.connections.history("default").filter((entry) => entry.code !== "account_saved");
  const before = results();
  room.onBrewfather(() => {
    room.beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "replaced-key" });
    return Promise.resolve(new Response("[]", { headers: { "content-type": "application/json" } }));
  });
  assert.deepEqual(await room.connections.test("default"), { outcome: "changed" });
  assert.deepEqual(results(), before);

  room.beverages.removeBrewfatherApiKey();
  const sent = room.requests.length;
  assert.deepEqual(await room.connections.test("default"), {
    outcome: "problem",
    code: "brewfather.key_missing",
  });
  assert.equal(room.requests.length, sent, "nothing is sent without a key");
});

for (const [kind, input] of [
  [
    "Home Assistant",
    { transport: "home_assistant", baseUrl: "http://ha.test:8123", token: "FAKE_TOKEN" },
  ],
  ["webhook", { transport: "webhook", webhookUrl: "https://hooks.test/FAKE_PATH" }],
  [
    "Discord",
    { transport: "webhook", payloadFormat: "discord", webhookUrl: "https://discord.test/FAKE" },
  ],
] as const) {
  void test(`${kind} is waiting, working, needs attention or off`, async (context) => {
    const room = taproom(context);
    const { id } = room.outbound.create({ label: kind, ...input });
    assert.equal(room.connections.get(id).discord, kind === "Discord");
    assert.equal(room.word(id), "waiting");
    await room.deliver({ outcome: "success" });
    assert.equal(room.word(id), "working");
    await room.deliver({ outcome: "permanent_failure", errorCode: "webhook_dns_failed" });
    assert.equal(room.word(id), "attention");
    assert.equal(room.problem(id), "webhook_dns_failed");
    assert.deepEqual(
      room.connections.history(id).map((entry) => [entry.kind, entry.code, entry.eventType]),
      [
        ["delivery", "webhook_dns_failed", "pour.completed"],
        ["delivery", "delivered", "pour.completed"],
      ],
    );

    room.outbound.setEnabled(id, false);
    assert.equal(room.word(id), "off");
    // Tapboard stopping it for a missing secret is not the operator turning it off.
    room.outbound.replaceHeaders(id, {
      staticHeaders: [],
      secretHeaders: [{ name: "X-Key", slot: "key", value: "FAKE_HEADER" }],
    });
    room.outbound.setEnabled(id, true);
    room.outbound.removeHeaderSecret(id, "key");
    assert.equal(room.word(id), "attention");
    room.outbound.retire(id);
    assert.equal(room.word(id), "off");
    await assert.rejects(room.connections.test(id), /can't be tested/u);
  });

  void test(`testing ${kind} reports success, failure and an edit made meanwhile`, async (context) => {
    const room = taproom(context);
    const { id } = room.outbound.create({ label: kind, enabled: false, ...input });
    assert.deepEqual(await room.connections.test(id), { outcome: "ok" });
    assert.equal(room.word(id), "off", "a test never turns it on");
    const address = "baseUrl" in input ? input.baseUrl : input.webhookUrl;
    assert.equal(room.tested[0]!.endpoint?.replace(/\/$/u, ""), address);

    room.outbound.setEnabled(id, true);
    room.pass(1_000);
    await room.connections.test(id);
    assert.equal(room.word(id), "working");
    room.pass(1_000);
    room.onTest(() => ({ outcome: "permanent_failure", errorCode: "webhook_timeout" }));
    assert.deepEqual(await room.connections.test(id), {
      outcome: "problem",
      code: "webhook_timeout",
    });
    assert.equal(room.word(id), "attention");
    const before = room.connections.history(id);
    assert.deepEqual(
      before.map((entry) => [entry.kind, entry.code]),
      [
        ["test", "webhook_timeout"],
        ["test", "tested"],
      ],
    );

    // The address changes while the test is on its way: its answer is about the old one.
    room.onTest(() => {
      room.outbound.changeEndpoint(id, { url: "https://elsewhere.test/new" });
      return { outcome: "success" };
    });
    const oldSecrets = room.tested.length;
    assert.deepEqual(await room.connections.test(id), { outcome: "changed" });
    assert.deepEqual(room.connections.history(id), before);

    // The new address never receives what was entered for the old one.
    room.onTest(() => ({ outcome: "success" }));
    const after = await room.connections.test(id);
    if (kind === "Home Assistant") {
      assert.deepEqual(after, { outcome: "problem", code: "token_missing" });
      assert.equal(room.tested.length, oldSecrets + 1);
    } else assert.equal(room.tested.at(-1)!.endpoint, "https://elsewhere.test/new");
  });
}

void test("a stopped connection names what is missing, and nothing once it is saved", (context) => {
  const room = taproom(context);
  const house = room.outbound.create({
    label: "House",
    transport: "home_assistant",
    baseUrl: "http://ha.test:8123",
  });
  assert.equal(room.problem(house.id), "token_missing");
  room.outbound.setToken(house.id, "FAKE_TOKEN");
  assert.deepEqual(room.connections.get(house.id).status, { word: "off", stopped: true });
  room.outbound.setEnabled(house.id, true);
  assert.equal(room.word(house.id), "waiting");

  const hook = room.outbound.create({
    label: "Hook",
    transport: "webhook",
    webhookUrl: "https://hooks.test/FAKE_PATH",
    secretHeaders: [{ name: "X-Key", slot: "key", value: "FAKE_HEADER" }],
  });
  room.outbound.removeHeaderSecret(hook.id, "key");
  assert.equal(room.problem(hook.id), "secret_missing");
  room.outbound.setHeaderSecret(hook.id, "key", "FAKE_HEADER_2");
  assert.equal(room.word(hook.id), "off");
});

void test("a webhook stopped over an unreadable address blames the key, not a header", async (context) => {
  const room = taproom(context);
  const { id } = room.outbound.create({
    label: "Hook",
    transport: "webhook",
    webhookUrl: "https://hooks.test/FAKE_PATH",
  });
  // As after a changed TAPBOARD_SECRET_KEY: the address is stored but can't be decrypted.
  room.database.execute("UPDATE encrypted_secrets SET auth_tag = zeroblob(16)");
  await room.deliver({ outcome: "success" });
  assert.equal(room.outbound.get(id)!.enabled, false, "Tapboard stopped it");
  assert.equal(room.problem(id), "secrets.key_unusable");
});

void test("an undelivered event stays listed however many came after it", async (context) => {
  const room = taproom(context);
  const { id } = room.outbound.create({
    label: "Hook",
    transport: "webhook",
    webhookUrl: "https://hooks.test/FAKE_PATH",
  });
  await room.deliver({ outcome: "permanent_failure", errorCode: "webhook_http_400" });
  const [failed] = room.outbound.listDeliveries(id, 100, "terminal");
  for (let event = 0; event < 101; event += 1) await room.deliver({ outcome: "success" });
  assert.deepEqual(
    room.outbound.listDeliveries(id, 100, "terminal").map((delivery) => delivery.id),
    [failed!.id],
  );
  room.outbound.setEnabled(id, false);
  assert.equal(room.outbound.countWaiting(id), 0);
});

void test("a token replaced or removed in Home Assistant's settings counts at once", async (context) => {
  const room = taproom(context);
  const { id } = room.outbound.create({
    label: "House",
    transport: "home_assistant",
    baseUrl: "http://ha.test:8123",
    token: "FAKE_OLD_TOKEN",
  });
  // The token is replaced while the test is on its way: the answer is about the old one.
  room.onTest(() => {
    room.outbound.setToken(id, "FAKE_NEW_TOKEN");
    return { outcome: "success" };
  });
  assert.deepEqual(await room.connections.test(id), { outcome: "changed" });
  assert.deepEqual(room.connections.history(id), []);
  assert.equal(room.word(id), "waiting");
  // Tapboard stops a connection without a token, which is not the operator turning it off.
  room.outbound.removeToken(id);
  assert.equal(room.word(id), "attention");
  assert.equal(room.problem(id), "token_missing");
});

void test("a second test waits for the first, and an exception is an ordinary failure", async (context) => {
  const room = taproom(context);
  const { id } = room.outbound.create({
    label: "Slow",
    transport: "webhook",
    webhookUrl: "https://slow.test/hook",
  });
  let finish!: (outcome: TransportAttemptResult) => void;
  room.onTest(() => new Promise((resolve) => (finish = resolve)));
  const first = room.connections.test(id);
  await assert.rejects(room.connections.test(id), /already running/u);
  finish({ outcome: "success" });
  assert.deepEqual(await first, { outcome: "ok" });
  room.onTest(() => Promise.reject(new Error("FAKE_SECRET in a stack trace")));
  assert.deepEqual(await room.connections.test(id), {
    outcome: "problem",
    code: "transport_exception",
  });
});

void test("the test message is a connection.test event or a short Discord message", async () => {
  const bodies: string[] = [];
  const transport = new WebhookTransport({
    dnsLookup: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
    request: (_options, onResponse) => {
      queueMicrotask(() =>
        onResponse({
          statusCode: 204,
          headers: {},
          on(event: string, listener: () => void) {
            if (event === "end") queueMicrotask(listener);
            return this;
          },
        } as unknown as Parameters<typeof onResponse>[0]),
      );
      return {
        on: () => undefined,
        end: (body?: string) => void bodies.push(body ?? ""),
        destroy: () => undefined,
      } as never;
    },
  });
  const at = "2026-12-24T15:00:00.000Z";
  const eventId = "33333333-3333-4333-8333-333333333333";
  const endpoint = "https://hooks.test/hook";
  assert.equal((await transport.sendTest({ endpoint }, eventId, at)).outcome, "success");
  await transport.sendTest({ endpoint, payloadFormat: "discord" }, eventId, at);
  assert.deepEqual(
    bodies.map((body) => JSON.parse(body) as unknown),
    [
      {
        schema_version: 1,
        event_id: eventId,
        event_type: "connection.test",
        occurred_at: at,
        identifiers: {},
        data: {},
      },
      { allowed_mentions: { parse: [] }, content: "Tapboard test: this connection works." },
    ],
  );
  const inside = new WebhookTransport({
    dnsLookup: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
    request: () => assert.fail("a test must not reach an address an event can't"),
  });
  assert.equal(
    (await inside.sendTest({ endpoint, allowPrivateNetwork: true }, eventId, at)).errorCode,
    "webhook_dns_unsafe",
  );
  transport.stop();
});

void test("history keeps the newest 200 results and stores nothing but codes", (context) => {
  const room = taproom(context);
  const { id } = room.outbound.create({
    label: "Busy",
    transport: "webhook",
    webhookUrl: "https://busy.test/FAKE_PATH",
  });
  const add = (code: string) => {
    room.pass(1_000);
    recordConnectionResult(room.database, {
      connectionId: id,
      kind: "delivery",
      outcome: "problem",
      code,
      at: room.now().toISOString(),
    });
  };
  for (let index = 1; index <= CONNECTION_LOG_LIMIT + 5; index += 1) add(`code_${index}`);
  const codes = room.connections.history(id).map((entry) => entry.code);
  assert.equal(codes.length, 200);
  assert.equal(codes[0], "code_205");
  assert.equal(codes.at(-1), "code_6");
  assert.equal(
    room.database
      .prepare<[], { readonly count: number }>("SELECT count(*) AS count FROM connection_log")
      .get()?.count,
    200,
  );

  // The same result again within an hour is counted; later it starts a new line.
  add("code_205");
  assert.equal(room.connections.history(id)[0]?.repeatCount, 2);
  room.pass(HOUR + 1);
  add("code_205");
  assert.deepEqual(
    room.connections
      .history(id)
      .slice(0, 2)
      .map((entry) => entry.repeatCount),
    [1, 2],
  );

  add('{"token":"FAKE_SECRET"}');
  assert.equal(room.connections.history(id)[0]?.code, "unknown");
  assert.throws(
    () =>
      room.database.execute(
        `INSERT INTO connection_log (connection_id, kind, outcome, code, first_at, last_at)
         VALUES ('${id}', 'delivery', 'problem', 'https://FAKE_SECRET', 'x', 'x')`,
      ),
    /CHECK constraint failed/u,
  );
  // An unknown connection can't break the work whose result it is.
  recordConnectionResult(room.database, {
    connectionId: "nobody",
    kind: "delivery",
    outcome: "ok",
    code: "delivered",
    at: room.now().toISOString(),
  });
});

void test("no secret, address or reading ends up in the history", async (context) => {
  const room = taproom(context);
  room.beverages.setBrewfatherAccount({ userId: "FAKE_USER", apiKey: "FAKE_KEY" });
  room.onBrewfather(() => Promise.reject(new Error("FAKE_KEY refused")));
  await room.beverages.syncBrewfather();
  await room.connections.test("default");
  const { id } = room.outbound.create({
    label: "Leaky",
    transport: "webhook",
    webhookUrl: "https://hooks.test/FAKE_PATH",
    secretHeaders: [{ name: "X-Key", slot: "key", value: "FAKE_HEADER" }],
  });
  room.onTest(() => ({
    outcome: "permanent_failure",
    errorCode: "FAKE_HEADER https://hooks.test",
  }));
  await room.connections.test(id);
  await room.deliver({ outcome: "permanent_failure", errorCode: "FAKE_PATH" });
  const { source } = room.telemetry.createSource({ name: "FAKE_SCALE" });
  room.taps.createTap({ tapNumber: 1 });
  room.read(source, 1);
  const stored = JSON.stringify(
    room.database
      .prepare("SELECT kind, outcome, code, event_type, tap_number FROM connection_log")
      .all(),
  );
  assert.equal((JSON.parse(stored) as unknown[]).length, 6, stored);
  assert.doesNotMatch(stored, /fake|hooks|12400/iu);
});

void test("connections sort by name as people count", (context) => {
  const room = taproom(context);
  for (const name of ["Scale 10", "scale 2", "Scale 1", "Cellar"])
    room.telemetry.createSource({ name });
  assert.deepEqual(
    room.connections.list().map((connection) => connection.name),
    ["Cellar", "Scale 1", "scale 2", "Scale 10"],
  );
  assert.throws(() => room.connections.get("missing"), /Connection not found/u);
});
