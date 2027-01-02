import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import test, { type TestContext } from "node:test";

import { createApplication } from "../src/application.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { createOutboundWorker } from "../src/features/outbound/worker.ts";
import { HomeAssistantConnectionManager } from "../src/features/outbound/transports/home-assistant.ts";
import {
  WebhookTransport,
  type WebhookRequestLike,
  type WebhookResponseLike,
} from "../src/features/outbound/transports/webhook.ts";
import type { TransportAttemptResult } from "../src/features/outbound/transport-types.ts";
import type { OutboundTransportRouter } from "../src/features/outbound/types.ts";
import type { DnsLookupAddress } from "../src/infrastructure/network-address.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { isApplicationError } from "../src/shared/errors.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import { startFakeHomeAssistant } from "./fixtures/fake-home-assistant.ts";

const START = Date.parse("2026-08-17T12:00:00.000Z");
const ROOT_KEY = Buffer.alloc(32, 8).toString("base64url");
const SUCCESS = { outcome: "success" } as const;

const destinationId = (index: number): string =>
  `11111111-1111-4111-8111-${index.toString(16).padStart(12, "0")}`;
const eventId = (index: number): string =>
  `33333333-3333-4333-8333-${index.toString(16).padStart(12, "0")}`;

function pour(id: string, occurredAt: string) {
  return {
    schema_version: 1 as const,
    event_id: id,
    event_type: "pour.completed" as const,
    occurred_at: occurredAt,
    identifiers: { tap_id: "55555555-5555-4555-8555-555555555555" },
    data: { volume_ml: 355 },
  };
}

/** A real service and worker on a throwaway database, with a hand-driven clock and poll timer. */
function harness(send: OutboundTransportRouter["send"], closeDestination?: (id: string) => void) {
  const database = openDatabase(":memory:");
  const time = { current: START };
  const now = (): Date => new Date(time.current);
  const secrets = createSecretsService(database, { rootKey: ROOT_KEY, now });
  const service = createOutboundService(database, { secrets, now });
  const timers = new Map<number, () => void>();
  const errors: unknown[] = [];
  const worker = createOutboundWorker({
    database,
    secrets,
    transports: { send, ...(closeDestination === undefined ? {} : { closeDestination }) },
    clock: {
      now,
      setInterval: (callback) => {
        timers.set(timers.size + 1, callback);
        return timers.size;
      },
      clearInterval: (handle) => void timers.delete(handle as number),
    },
    onError: (error) => errors.push(error),
    onStatusChanged: (executor, context) => {
      service.integrationStatusChanged(executor, context);
    },
  });
  return {
    database,
    time,
    secrets,
    service,
    worker,
    errors,
    webhook: (index: number) =>
      service.create({
        id: destinationId(index),
        label: `Hook ${index}`,
        transport: "webhook",
        webhookUrl: `https://hook-${index}.example.test/`,
        subscriptions: ["pour.completed"],
      }),
    admit: (index: number) =>
      assert.equal(
        service.admit(database, pour(eventId(index), now().toISOString())).status,
        "queued",
      ),
    /** Let the running worker's poll timer fire `times` times, one second apart. */
    tick: async (times = 1) => {
      for (let index = 0; index < times; index += 1) {
        time.current += 1_000;
        for (const callback of [...timers.values()]) callback();
        await setImmediate();
      }
    },
    close: () => {
      worker.stop();
      database.close();
    },
  };
}

function deliveryStates(database: DatabaseConnection, destination = destinationId(1)) {
  return database
    .prepare<
      [string],
      { readonly event_id: string; readonly state: string; readonly last_error_code: string | null }
    >(
      `SELECT event_id, state, last_error_code FROM outbound_deliveries
       WHERE destination_id = ? ORDER BY event_id`,
    )
    .all(destination);
}

function statusEvents(database: DatabaseConnection): readonly unknown[] {
  return database
    .prepare<[], { readonly envelope_json: string }>(
      "SELECT envelope_json FROM outbound_events WHERE event_type = 'integration.status_changed'",
    )
    .all()
    .map((row) => (JSON.parse(row.envelope_json) as { readonly data: unknown }).data);
}

void test("a slow destination never delays the others, however many are slow", async () => {
  const received: string[] = [];
  const slowCount = 12;
  const h = harness((input) => {
    if (input.destination.id !== destinationId(1)) return new Promise(() => undefined);
    received.push(input.envelope.event_id);
    return SUCCESS;
  });
  try {
    // The slow ones are older, so they are first in line for every poll.
    for (let index = 2; index < 2 + slowCount; index += 1) h.webhook(index);
    h.webhook(1);
    h.worker.start();
    for (let index = 1; index <= 3; index += 1) {
      h.admit(index);
      await h.tick();
    }
    assert.deepEqual(received, [eventId(1), eventId(2), eventId(3)]);
  } finally {
    h.close();
  }
});

void test("a destination works through its queue without waiting a poll per event", async () => {
  const received: string[] = [];
  const h = harness((input) => {
    received.push(input.envelope.event_id);
    return SUCCESS;
  });
  try {
    h.webhook(1);
    for (let index = 1; index <= 5; index += 1) h.admit(index);
    h.worker.start();
    await sleep(20);
    assert.equal(received.length, 5);
  } finally {
    h.close();
  }
});

void test("a destination that is down gets one attempt per poll, not its whole backlog at once", async () => {
  let attempts = 0;
  const h = harness(() => {
    attempts += 1;
    return { outcome: "retryable_failure", errorCode: "connection_refused" };
  });
  try {
    h.webhook(1);
    for (let index = 1; index <= 20; index += 1) h.admit(index);
    h.worker.start();
    await sleep(20);
    assert.equal(attempts, 1);
    await h.tick(3);
    assert.equal(attempts, 4);
  } finally {
    h.close();
  }
});

void test("a destination switched off and on during a slow send keeps its next event's attempts", async () => {
  const h = harness(() => new Promise(() => undefined));
  try {
    h.webhook(1);
    h.admit(1);
    h.worker.start();
    await h.tick();
    h.service.setEnabled(destinationId(1), false);
    h.time.current += 1_000;
    h.service.setEnabled(destinationId(1), true);
    await h.tick(30);
    assert.equal(h.service.listDeliveries(destinationId(1))[0]?.attemptCount, 1);
  } finally {
    h.close();
  }
});

void test("events arrive in the order they happened, also after a pause", async () => {
  const received: string[] = [];
  const h = harness((input) => {
    received.push(input.envelope.event_id);
    return SUCCESS;
  });
  const expected = Array.from({ length: 12 }, (_, index) => eventId(index + 1));
  try {
    h.webhook(1);
    // The first six share one millisecond; the pause gives all of them one due time.
    for (let index = 1; index <= 6; index += 1) h.admit(index);
    for (let index = 7; index <= 12; index += 1) {
      h.time.current += 1;
      h.admit(index);
    }
    h.service.setEnabled(destinationId(1), false);
    h.time.current += 60_000;
    h.service.setEnabled(destinationId(1), true);
    for (let index = 0; index < 12; index += 1) await h.worker.pollOnce();
    assert.deepEqual(received, expected);
  } finally {
    h.close();
  }
});

void test("a stored event that can't be read fails alone and the rest are delivered", async () => {
  const received: string[] = [];
  const h = harness((input) => {
    received.push(`${input.destination.label} ${input.envelope.event_id}`);
    return SUCCESS;
  });
  try {
    h.webhook(1);
    for (const index of [1, 2, 3]) {
      h.admit(index);
      h.time.current += 1;
    }
    h.webhook(2);
    h.admit(4);
    // What a rollback leaves behind: an event type only the newer release knows.
    h.database
      .prepare<[string]>(
        `UPDATE outbound_events SET event_type = 'tap.renamed',
           envelope_json = replace(envelope_json, 'pour.completed', 'tap.renamed'),
           envelope_bytes = length(CAST(replace(envelope_json, 'pour.completed', 'tap.renamed') AS BLOB))
         WHERE id = ?`,
      )
      .run(eventId(2));
    h.worker.start();
    await h.tick(5);
    assert.deepEqual(
      received.filter((item) => item.startsWith("Hook 1")),
      [1, 3, 4].map((index) => `Hook 1 ${eventId(index)}`),
    );
    assert.deepEqual(
      received.filter((item) => item.startsWith("Hook 2")),
      [`Hook 2 ${eventId(4)}`],
    );
    assert.deepEqual(h.errors, []);
    // Admin's delivery history shows the failure and offers Retry, which works after upgrading.
    const failed = h.service
      .listDeliveries(destinationId(1))
      .find((row) => row.eventId === eventId(2));
    assert.equal(failed?.state, "terminal");
    assert.equal(failed?.lastErrorCode, "event_unreadable");
    // The destination did nothing wrong.
    assert.equal(h.service.get(destinationId(1))?.state, "healthy");
  } finally {
    h.close();
  }
});

void test("a webhook send that takes almost the whole limit, DNS included, is recorded once", async () => {
  let resolveDns!: (value: readonly DnsLookupAddress[]) => void;
  let respond!: (response: WebhookResponseLike) => void;
  let requests = 0;
  const webhook = new WebhookTransport({
    // The test advances the worker's clock instead; no timer may fire on its own.
    schedule: () => 0,
    cancel: () => undefined,
    dnsLookup: () => new Promise((resolve) => (resolveDns = resolve)),
    request: (_options, onResponse) => {
      requests += 1;
      respond = onResponse;
      const request: WebhookRequestLike = { on: () => request, end: () => undefined };
      return request;
    },
  });
  const h = harness((input) => webhook.sendEvent({ endpoint: input.endpoint! }, input.envelope));
  try {
    h.webhook(1);
    h.admit(1);
    const poll = h.worker.pollOnce();
    h.time.current += 9_999; // DNS and connecting may take 10 s
    resolveDns([{ address: "93.184.216.34", family: 4 }]);
    await setImmediate();
    h.time.current += 29_999; // and the request 30 s more
    const response: WebhookResponseLike = {
      statusCode: 204,
      on: (event, listener) => {
        if (event === "end") listener();
        return response;
      },
    };
    respond(response);
    await poll;
    assert.deepEqual(deliveryStates(h.database), [
      { event_id: eventId(1), state: "succeeded", last_error_code: null },
    ]);
    h.time.current += 3_600_000;
    assert.equal(await h.worker.pollOnce(), 0);
    assert.equal(requests, 1);
  } finally {
    h.close();
  }
});

void test("a Home Assistant that accepts the connection but never answers times out", async () => {
  const timers: { readonly handler: () => void; readonly timeoutMs: number }[] = [];
  const manager = new HomeAssistantConnectionManager({
    webSocketFactory: () => ({
      addEventListener: () => undefined,
      send: () => undefined,
      close: () => undefined,
    }),
    schedule: (handler, timeoutMs) => timers.push({ handler, timeoutMs }),
    cancel: () => undefined,
  });
  const attempt = manager.ensureAuthenticated({
    destinationId: destinationId(1),
    baseUrl: "http://ha.example.test:8123",
    token: "fake-ha-token",
  });
  assert.equal(timers.length, 1);
  timers[0]!.handler();
  assert.equal((await attempt).outcome, "retryable_failure");
  manager.stop();
});

void test("a send cut off by a restart is sent again first, once, after its lease ends", async () => {
  const sends: { readonly id: string; readonly finish: (value: TransportAttemptResult) => void }[] =
    [];
  const h = harness(
    (input) => new Promise((finish) => sends.push({ id: input.envelope.event_id, finish })),
  );
  try {
    h.webhook(1);
    for (const index of [1, 2, 3]) {
      h.admit(index);
      h.time.current += 1;
    }
    h.worker.start();
    await setImmediate();
    assert.deepEqual(
      sends.map((send) => send.id),
      [eventId(1)],
    );
    h.worker.stop();
    h.worker.start();
    sends[0]!.finish(SUCCESS); // the stopped worker's late answer is ignored
    await h.tick(5);
    assert.equal(sends.length, 1, "the interrupted send still holds the destination");
    h.time.current += 3_600_000;
    for (let index = 1; index <= 3; index += 1) {
      await h.tick();
      assert.equal(sends.length, index + 1);
      sends[index]!.finish(SUCCESS);
      await setImmediate();
    }
    assert.deepEqual(
      sends.map((send) => send.id),
      [eventId(1), eventId(1), eventId(2), eventId(3)],
    );
  } finally {
    h.close();
  }
});

/** The real application's own outbound runtime on a throwaway database file. */
async function runApplication(
  context: TestContext,
  prepare: (
    service: ReturnType<typeof createOutboundService>,
    secrets: ReturnType<typeof createSecretsService>,
    database: DatabaseConnection,
  ) => void,
): Promise<DatabaseConnection> {
  const root = mkdtempSync(join(tmpdir(), "tapboard-delivery-"));
  const databasePath = join(root, "tapboard-v2.sqlite3");
  const seed = openDatabase(databasePath);
  const secrets = createSecretsService(seed, { rootKey: ROOT_KEY });
  prepare(createOutboundService(seed, { secrets }), secrets, seed);
  seed.close();
  const application = createApplication({
    config: { host: "127.0.0.1", port: 0, databasePath, shutdownGraceMs: 100, secretKey: ROOT_KEY },
    logger: createLogger({ sink: () => undefined }),
  });
  await application.start();
  const reader = openDatabase(databasePath);
  context.after(async () => {
    reader.close();
    await application.stop();
    rmSync(root, { recursive: true, force: true });
  });
  return reader;
}

async function eventually(check: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail(message);
}

const HEADERS = {
  staticHeaders: [{ name: "X-Site", value: "cellar" }],
  secretHeaders: [
    { name: "Authorization", slot: "proxy_login", value: "Basic fake-proxy-login" },
    { name: "X-Proxy-Key", slot: "proxy_key", value: "fake-proxy-key" },
  ],
} as const;

void test("Home Assistant receives the headers saved for it, and one connection serves all events", async (context) => {
  const fake = await startFakeHomeAssistant();
  context.after(() => fake.close());
  await runApplication(context, (service, _secrets, database) => {
    service.create({
      id: destinationId(1),
      label: "Fake Home Assistant",
      transport: "home_assistant",
      baseUrl: fake.baseUrl,
      token: "fake-ha-token",
      ...HEADERS,
    });
    service.updateSettings(destinationId(1), { subscriptions: ["pour.completed"] });
    service.admit(database, pour(eventId(1), new Date().toISOString()));
    service.admit(database, pour(eventId(2), new Date().toISOString()));
  });
  await eventually(() => fake.eventIds.length === 2, "both events should arrive");
  assert.deepEqual(fake.eventIds, [eventId(1), eventId(2)]);
  assert.equal(fake.upgrades.length, 1);
  assert.equal(fake.upgrades[0]!["x-site"], "cellar");
  assert.equal(fake.upgrades[0]!["x-proxy-key"], "fake-proxy-key");
  assert.equal(fake.upgrades[0]!.authorization, "Basic fake-proxy-login");
});

void test("events queued before a Home Assistant header is corrected go out with the new headers", async (context) => {
  const fake = await startFakeHomeAssistant();
  context.after(() => fake.close());
  await runApplication(context, (service, _secrets, database) => {
    service.create({
      id: destinationId(1),
      label: "Fake Home Assistant",
      transport: "home_assistant",
      baseUrl: fake.baseUrl,
      token: "fake-ha-token",
      ...HEADERS,
    });
    service.admit(database, pour(eventId(1), new Date().toISOString()));
    service.admit(database, pour(eventId(2), new Date().toISOString()));
    const corrected = service.replaceHeaders(destinationId(1), {
      staticHeaders: [{ name: "X-Site", value: "taproom" }],
      secretHeaders: [{ name: "X-Proxy-Key", slot: "proxy_key", value: "fake-right-key" }],
    });
    assert.equal(corrected.enabled, true);
  });
  await eventually(() => fake.eventIds.length === 2, "both events should arrive");
  assert.equal(fake.upgrades.length, 1);
  assert.equal(fake.upgrades[0]!["x-site"], "taproom");
  assert.equal(fake.upgrades[0]!["x-proxy-key"], "fake-right-key");
  assert.equal(fake.upgrades[0]!.authorization, undefined);
});

void test("secret headers never reach a Home Assistant at a new address", async (context) => {
  const [oldHost, newHost] = [await startFakeHomeAssistant(), await startFakeHomeAssistant()];
  context.after(() => Promise.all([oldHost.close(), newHost.close()]));
  await runApplication(context, (service, _secrets, database) => {
    service.create({
      id: destinationId(1),
      label: "Fake Home Assistant",
      transport: "home_assistant",
      baseUrl: oldHost.baseUrl,
      token: "fake-ha-token",
      ...HEADERS,
    });
    service.admit(database, pour(eventId(1), new Date().toISOString()));
    // Moving discards the secret values; the operator then enters one new header and carries on.
    service.changeEndpoint(destinationId(1), { url: newHost.baseUrl, token: "fake-new-token" });
    assert.equal(service.get(destinationId(1))?.enabled, false);
    service.replaceHeaders(destinationId(1), {
      staticHeaders: [],
      secretHeaders: [{ name: "X-Proxy-Key", slot: "proxy_key", value: "fake-new-key" }],
    });
    service.setEnabled(destinationId(1), true);
    service.admit(database, pour(eventId(2), new Date().toISOString()));
  });
  await eventually(() => newHost.eventIds.includes(eventId(2)), "the new address gets its event");
  assert.equal(newHost.eventIds.includes(eventId(1)), false, "the old address's event is dropped");
  assert.deepEqual(oldHost.upgrades, []);
  assert.equal(newHost.upgrades[0]!["x-proxy-key"], "fake-new-key");
  assert.equal(newHost.upgrades[0]!.authorization, undefined);
});

void test("a Home Assistant whose secret header is gone is disabled, never sent without it", async (context) => {
  const fake = await startFakeHomeAssistant();
  context.after(() => fake.close());
  const reader = await runApplication(context, (service, secrets) => {
    service.create({
      id: destinationId(1),
      label: "Fake Home Assistant",
      transport: "home_assistant",
      baseUrl: fake.baseUrl,
      token: "fake-ha-token",
      ...HEADERS,
    });
    service.create({
      id: destinationId(2),
      label: "Listener",
      transport: "home_assistant",
      baseUrl: "http://127.0.0.1:9",
      token: "fake-ha-token",
    });
    secrets.remove("outbound", destinationId(1), "proxy_key");
  });
  await eventually(
    () =>
      createOutboundService(reader, {}).get(destinationId(1))?.disabledReason === "secret_missing",
    "the start-up check should disable it",
  );
  assert.deepEqual(fake.upgrades, []);
});

for (const [transport, slot, reason] of [
  ["home_assistant", "token_current", "token_missing"],
  ["home_assistant", "proxy_key", "secret_missing"],
  ["webhook", "proxy_key", "secret_missing"],
] as const) {
  void test(`a ${transport} destination disabled for a missing ${slot} reports its new status`, async () => {
    const h = harness(() => assert.fail("nothing may be sent without the secret"));
    try {
      h.service.create({
        id: destinationId(1),
        label: "Destination",
        transport,
        ...(transport === "webhook"
          ? { webhookUrl: "https://hook-1.example.test/" }
          : { baseUrl: "http://ha.example.test:8123", token: "fake-ha-token" }),
        ...HEADERS,
      });
      h.webhook(2);
      h.service.updateSettings(destinationId(2), {
        subscriptions: ["integration.status_changed"],
      });
      h.admit(1);
      h.secrets.remove("outbound", destinationId(1), slot);
      await h.worker.pollOnce();
      assert.equal(h.service.get(destinationId(1))?.disabledReason, reason);
      assert.deepEqual(statusEvents(h.database), [
        { integration_type: transport, state: "disabled", reason_code: reason },
      ]);
    } finally {
      h.close();
    }
  });
}

void test("Activity records destination and credential edits as Admin", () => {
  const h = harness(() => SUCCESS);
  try {
    const hook = h.service.create({
      id: destinationId(1),
      label: "Destination",
      transport: "webhook",
      webhookUrl: "https://hook-1.example.test/",
      ...HEADERS,
    });
    h.service.updateSettings(hook.id, { label: "Renamed" });
    h.service.setHeaderSecret(hook.id, "proxy_key", "fake-other-key");
    h.service.removeHeaderSecret(hook.id, "proxy_key");
    h.service.retire(hook.id);
    const actors = h.database
      .prepare<[], { readonly action: string; readonly actor_type: string }>(
        `SELECT DISTINCT action, actor_type FROM activity_log
         WHERE action IN ('configuration_changed', 'secret_configured', 'secret_removed')
         ORDER BY action, actor_type`,
      )
      .all();
    assert.deepEqual(actors, [
      { action: "configuration_changed", actor_type: "admin" },
      { action: "secret_configured", actor_type: "admin" },
      { action: "secret_removed", actor_type: "admin" },
    ]);
  } finally {
    h.close();
  }
});

void test("operator mistakes get a clear message instead of a generic failure", () => {
  const h = harness(() => SUCCESS);
  try {
    h.webhook(1);
    const homeAssistant = {
      label: "Fake Home Assistant",
      transport: "home_assistant",
      baseUrl: "http://ha.example.test:8123",
      token: "fake-ha-token",
    } as const;
    const mistakes: readonly (readonly [string, () => unknown, string])[] = [
      ["a token on a webhook", () => h.service.setToken(destinationId(1), "x"), "validation"],
      [
        "an unknown header slot",
        () => h.service.setHeaderSecret(destinationId(1), "nope", "x"),
        "validation",
      ],
      [
        "a header the Home Assistant connection sets itself",
        () =>
          h.service.create({
            ...homeAssistant,
            staticHeaders: [{ name: "Sec-WebSocket-Key", value: "x" }],
          }),
        "validation",
      ],
      [
        "a header value HTTP can't carry",
        () =>
          h.service.create({
            ...homeAssistant,
            staticHeaders: [{ name: "X-Key", value: "pass€" }],
          }),
        "validation",
      ],
      [
        "a secret header value HTTP can't carry",
        () =>
          h.service.create({
            ...homeAssistant,
            secretHeaders: [{ name: "X-Key", slot: "key", value: "pass€" }],
          }),
        "validation",
      ],
      ["a missing destination", () => h.service.setEnabled(destinationId(9), true), "not_found"],
      [
        "a missing delivery",
        () => h.service.retryDelivery(destinationId(1), eventId(9)),
        "not_found",
      ],
      [
        "too many destinations",
        () => {
          for (let index = 2; index <= 33; index += 1) h.webhook(index);
        },
        "conflict",
      ],
      [
        "an edit to a retired destination",
        () => {
          h.service.retire(destinationId(1));
          h.service.setRequired(destinationId(1), true);
        },
        "conflict",
      ],
    ];
    for (const [label, attempt, category] of mistakes) {
      assert.throws(
        attempt,
        (error: unknown) => {
          assert.ok(isApplicationError(error), `${label}: ${String(error)}`);
          assert.equal(error.category, category, label);
          return true;
        },
        label,
      );
    }
  } finally {
    h.close();
  }
});
