import assert from "node:assert/strict";
import test from "node:test";

import {
  HomeAssistantConnectionManager,
  type WebSocketEventLike,
  type WebSocketLike,
} from "../src/features/outbound/transports/home-assistant.ts";
import { SAMPLES } from "../src/features/outbound/samples.ts";

type Listener = (event: WebSocketEventLike) => void;
type Message = Readonly<Record<string, unknown>> & { readonly id: number };

class FakeSocket implements WebSocketLike {
  readyState = 0;
  closed = false;
  readonly sent: Message[] = [];
  readonly #listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener): void {
    this.#listeners.set(type, (this.#listeners.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Message);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  emit(type: string, event: WebSocketEventLike = {}): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
  receive(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }
  signIn(): void {
    this.readyState = 1;
    this.emit("open");
    this.receive({ type: "auth_required" });
    this.receive({ type: "auth_ok" });
  }
  last(type: string): Message {
    const message = this.sent.findLast((candidate) => candidate.type === type);
    assert.ok(message, `${type} was sent`);
    return message;
  }
  count(type: string): number {
    return this.sent.filter((message) => message.type === type).length;
  }
}

/** A manager with one connection that is signed in and wants `entities`. */
async function connected(entities: readonly string[]) {
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, { readonly run: () => void; readonly ms: number }>();
  let next = 0;
  let watched = entities;
  const manager = new HomeAssistantConnectionManager({
    watchedEntities: () => watched,
    webSocketFactory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    schedule: (run: () => void, ms: number) => {
      timers.set((next += 1), { run, ms });
      return next;
    },
    cancel: (id: unknown) => void timers.delete(id as number),
  });
  const ready = manager.ensureAuthenticated({
    destinationId: "ha",
    baseUrl: "http://ha.example:8123",
    token: "secret-token",
  });
  sockets[0]!.signIn();
  assert.deepEqual(await ready, { outcome: "success" });
  return {
    manager,
    sockets,
    timers,
    states: () => {
      const states = manager.entityStates("ha");
      return states === undefined ? undefined : Object.fromEntries(states);
    },
    watch: (ids: readonly string[]) => {
      watched = ids;
      manager.watchedEntitiesChanged("ha");
    },
    /** Runs the timers that wait `ms`, and lets their promises settle. */
    after: async (ms: number) => {
      for (const [id, timer] of [...timers]) if (timer.ms === ms && timers.delete(id)) timer.run();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

void test("asks for the mapped entities only, and never for all of them", async () => {
  const none = await connected([]);
  assert.equal(none.sockets[0]!.count("subscribe_entities"), 0, "an empty list means every entity");
  assert.equal(none.states(), undefined);

  const { sockets, watch } = await connected(["sensor.a", "sensor.b"]);
  const [socket] = sockets as [FakeSocket];
  const first = socket.last("subscribe_entities");
  assert.deepEqual(first.entity_ids, ["sensor.a", "sensor.b"]);
  watch(["sensor.c"]);
  assert.equal(socket.last("unsubscribe_events").subscription, first.id);
  assert.deepEqual(socket.last("subscribe_entities").entity_ids, ["sensor.c"]);
  watch([]);
  assert.equal(socket.count("subscribe_entities"), 2);
  assert.equal(socket.count("unsubscribe_events"), 2);
});

void test("keeps what Home Assistant shows now: added, changed and removed", async () => {
  const { sockets, states, watch } = await connected(["sensor.a", "sensor.b"]);
  const [socket] = sockets as [FakeSocket];
  const { id } = socket.last("subscribe_entities");
  const event = (value: unknown, subscription = id) =>
    socket.receive({ id: subscription, type: "event", event: value });
  assert.equal(states(), undefined, "nothing is known before the first states");
  socket.receive({ id, type: "result", success: true, result: null });
  event({ a: { "sensor.a": { s: "1", a: {} }, "sensor.b": { s: "2", a: {} } } });
  assert.deepEqual(states(), { "sensor.a": "1", "sensor.b": "2" });
  event({ c: { "sensor.a": { "+": { s: "1.5" } }, "sensor.b": { "+": { a: { icon: "x" } } } } });
  assert.deepEqual(states(), { "sensor.a": "1.5", "sensor.b": "2" });
  event({ r: ["sensor.b"] });
  assert.deepEqual(states(), { "sensor.a": "1.5" });

  for (const strange of [
    null,
    [],
    "x",
    { a: null },
    { a: { "sensor.a": 5 } },
    { c: [1] },
    { r: 7 },
  ])
    event(strange);
  assert.deepEqual(states(), { "sensor.a": "1.5" });

  watch(["sensor.b"]);
  assert.equal(states(), undefined);
  event({ a: { "sensor.a": { s: "9" } } });
  assert.equal(states(), undefined, "the old subscription no longer counts");
});

void test("forgets the states when the connection is lost, and asks again after it", async () => {
  const { sockets, states, timers } = await connected(["sensor.a"]);
  const { id } = sockets[0]!.last("subscribe_entities");
  sockets[0]!.receive({ id, type: "event", event: { a: { "sensor.a": { s: "1" } } } });
  assert.deepEqual(states(), { "sensor.a": "1" });
  sockets[0]!.emit("close");
  assert.equal(states(), undefined);

  const [reconnect] = [...timers.values()];
  reconnect!.run();
  assert.equal(sockets.length, 2);
  sockets[1]!.signIn();
  assert.deepEqual(sockets[1]!.last("subscribe_entities").entity_ids, ["sensor.a"]);
  assert.equal(states(), undefined);
});

void test("a connection that died silently is found within the next check", async () => {
  const { sockets, after, states } = await connected(["sensor.a"]);
  const [socket] = sockets as [FakeSocket];
  const { id } = socket.last("subscribe_entities");
  socket.receive({ id, type: "result", success: true, result: null });
  socket.receive({ id, type: "event", event: { a: { "sensor.a": { s: "1" } } } });
  await after(30_000);
  socket.receive({ id: socket.last("ping").id, type: "pong" });
  await after(10_000);
  assert.deepEqual(states(), { "sensor.a": "1" }, "an answer keeps the connection");
  await after(30_000);
  assert.equal(socket.count("ping"), 2);
  await after(10_000);
  assert.equal(states(), undefined);
  assert.equal(socket.closed, true);
});

void test("a refused subscription is asked for again", async () => {
  const { sockets, after } = await connected(["sensor.a"]);
  const [socket] = sockets as [FakeSocket];
  socket.receive({ id: socket.last("subscribe_entities").id, type: "result", success: false });
  await after(0);
  await after(30_000);
  assert.equal(socket.count("subscribe_entities"), 2);
  assert.equal(socket.count("ping"), 0);
});

void test("lists every entity, however long the answer", { timeout: 5_000 }, async () => {
  const { manager, sockets } = await connected([]);
  const [socket] = sockets as [FakeSocket];
  const listing = manager.listEntities("ha");
  const result = Array.from({ length: 1_000 }, (_, index) => ({
    entity_id: `sensor.number_${index}`,
    state: String(index),
    attributes: { friendly_name: `Number ${index}`, unit_of_measurement: "kg" },
  }));
  assert.ok(JSON.stringify(result).length > 32_768);
  socket.receive({
    id: socket.last("get_states").id,
    type: "result",
    success: true,
    result: [...result, { entity_id: 5 }, null, { entity_id: "sun.sun", state: "up" }],
  });
  const entities = await listing;
  assert.equal(entities?.length, 1_001);
  assert.deepEqual(entities[1], {
    id: "sensor.number_1",
    name: "Number 1",
    state: "1",
    unit: "kg",
    fromTapboard: false,
  });
  assert.deepEqual(entities.at(-1), {
    id: "sun.sun",
    name: "",
    state: "up",
    unit: "",
    fromTapboard: false,
  });
  assert.equal(await manager.listEntities("another"), undefined);
});

void test("sends events over the same connection", async () => {
  const { manager, sockets } = await connected(["sensor.a"]);
  const [socket] = sockets as [FakeSocket];
  const sending = manager.sendEvent(
    { destinationId: "ha", baseUrl: "http://ha.example:8123", token: "secret-token" },
    {
      schema_version: 1,
      event_id: "33333333-3333-4333-8333-333333333333",
      event_type: "pour.completed",
      occurred_at: "2026-12-24T12:00:00.000Z",
      identifiers: { tap_id: "11111111-1111-4111-8111-111111111111" },
      data: { volume_ml: 355 },
    },
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  socket.receive({ id: socket.last("fire_event").id, type: "result", success: true });
  assert.deepEqual(await sending, { outcome: "success" });
  assert.equal(sockets.length, 1);
});

void test("live state goes out as its own event, beside a sensor that is read", async () => {
  const { manager, sockets } = await connected(["sensor.a"]);
  const [socket] = sockets as [FakeSocket];
  const destination = {
    destinationId: "ha",
    baseUrl: "http://ha.example:8123",
    token: "secret-token",
  };
  const sending = manager.sendState(destination, SAMPLES.tap.state);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const { id, event_type: type, event_data: data } = socket.last("fire_event");
  assert.equal(type, "tapboard_state");
  assert.deepEqual(data, SAMPLES.tap.state);
  socket.receive({ id, type: "result", success: true });
  assert.deepEqual(await sending, { outcome: "success" });
  assert.equal(sockets.length, 1);
});

void test("a sensor that shows Tapboard's own live state is never read", async () => {
  const { manager, sockets, states } = await connected(["sensor.a", "sensor.own", "sensor.late"]);
  const [socket] = sockets as [FakeSocket];
  const { id } = socket.last("subscribe_entities");
  const event = (value: unknown) => socket.receive({ id, type: "event", event: value });
  event({
    a: {
      "sensor.a": { s: "1", a: { tapboard_state: false } },
      "sensor.own": { s: "62", a: { tapboard_state: true } },
      "sensor.late": { s: "3", a: {} },
    },
  });
  assert.deepEqual(states(), { "sensor.a": "1", "sensor.late": "3" });
  event({ c: { "sensor.own": { "+": { s: "61" } } } });
  assert.deepEqual(states(), { "sensor.a": "1", "sensor.late": "3" });
  // A template in Home Assistant can turn true into text.
  event({ c: { "sensor.late": { "+": { a: { tapboard_state: "True" } } } } });
  event({ c: { "sensor.late": { "+": { s: "4" } } } });
  assert.deepEqual(states(), { "sensor.a": "1" });
  assert.equal(manager.isFromTapboard("ha", "sensor.own"), true);
  assert.equal(manager.isFromTapboard("ha", "sensor.a"), false);
  assert.equal(manager.isFromTapboard("another", "sensor.own"), false);

  const listing = manager.listEntities("ha");
  socket.receive({
    id: socket.last("get_states").id,
    type: "result",
    success: true,
    result: [
      { entity_id: "sensor.new", state: "5", attributes: { tapboard_state: "true" } },
      { entity_id: "sensor.own", state: "5", attributes: {} },
    ],
  });
  assert.deepEqual(
    (await listing)?.map((entity) => entity.fromTapboard),
    [true, false],
  );
  assert.equal(manager.isFromTapboard("ha", "sensor.new"), true, "also one that isn't mapped yet");
  assert.equal(manager.isFromTapboard("ha", "sensor.own"), false);
});
