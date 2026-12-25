import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createApplication } from "../src/application.ts";
import { createAuthService } from "../src/features/auth/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { WebhookTransport } from "../src/features/outbound/transports/webhook.ts";
import type { OutboundTransportSendInput } from "../src/features/outbound/types.ts";
import { OutboundWorker } from "../src/features/outbound/worker.ts";
import { ClientKeyService } from "../src/features/read-api/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
  type DatabaseExecutor,
} from "../src/infrastructure/database/connection.ts";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from "../src/infrastructure/database/migrations.ts";
import { fakeReceivers, type ReceivedMessage } from "./fixtures/fake-receivers.ts";

const fixture = (version: number) =>
  readFileSync(new URL(`./fixtures/schema-${version}.sql`, import.meta.url), "utf8");
const FIXTURE = fixture(34);
const ROOT_KEY = Buffer.alloc(32, 7).toString("base64url");
const machineKey = (name: string) => new RegExp(`${name} = (tbk_\\S+)`, "u").exec(FIXTURE)![1]!;
/** Everything the three outbound tables were rebuilt from, and everything the upgrade must not touch. */
const UNCHANGED = [
  "brewfather_accounts",
  "encrypted_secrets",
  "machine_api_keys",
  "outbound_deliveries",
  "outbound_destination_configs",
  "outbound_destination_profiles",
  "outbound_destination_subscriptions",
  "outbound_destination_versions",
  "outbound_destinations",
  "outbound_events",
  "tap_telemetry_authority",
  "taps",
  "telemetry_source_tap_readings",
  "telemetry_sources",
];

const rows = (database: DatabaseExecutor, sql: string) =>
  JSON.parse(JSON.stringify(database.prepare(sql).all())) as Record<string, unknown>[];
/** Rows of a table that version 38 gave an `equipment_id`: nothing older belongs to Equipment. */
const targetRows = (database: DatabaseExecutor, sql: string) =>
  rows(database, sql).map(({ equipment_id: equipmentId = null, ...row }) => {
    assert.equal(equipmentId, null);
    return row;
  });
const withoutAlerts = (database: DatabaseExecutor, table: string, order = "") =>
  rows(database, `SELECT * FROM ${table} ${order}`).flatMap((row) => {
    if (table === "outbound_destination_subscriptions")
      return row.event_type === "keg.empty_soon" ? [] : [row];
    if (table === "brewfather_accounts") {
      const { discovery_statuses_json: statuses, ...account } = row;
      assert.equal(typeof statuses, "string");
      return [account];
    }
    if (table === "telemetry_settings") {
      const { receipt_retention_seconds: receipts, updated_at: _at, ...settings } = row;
      assert.ok(receipts === 86_400 || receipts === 21_600);
      return [settings];
    }
    if (table !== "health_global_config") return [row];
    const { low_keg_empty_soon_days: days = 3, slow_leak_enabled: leaks = 1, ...config } = row;
    assert.deepEqual([days, leaks], [3, 1]);
    return [config];
  });
/**
 * The rows of a table. Version 40 gave keys a permission, and `write` to each older one; version 43
 * remembers a scale check, which no older Tap has. Version 44 has two new settings, tells who gets
 * low kegs about nearly empty ones too, and keeps receipts for six hours. Version 45 no longer
 * offers batches that aren't fermenting yet.
 */
const tableRows = (database: DatabaseExecutor, table: string, order = "") =>
  withoutAlerts(database, table, order).map((row) => {
    if (table === "taps") {
      const { level_paused_at: pausedAt = null, ...tap } = row;
      return pausedAt === null ? tap : row;
    }
    if (table !== "machine_api_keys") return row;
    const { permission = "write", ...key } = row;
    return permission === "write" ? key : row;
  });
const snapshot = (database: DatabaseExecutor) =>
  Object.fromEntries(
    UNCHANGED.map((table) => [table, tableRows(database, table, "ORDER BY 1, 2, 3")]),
  );
const idOf = (database: DatabaseExecutor, label: string) =>
  rows(database, `SELECT id FROM outbound_destinations WHERE label = '${label}'`)[0]!.id as string;

/** An older taproom: three scales, Brewfather, four destinations and queued events. */
function taproomAt(
  context: TestContext,
  version: number,
  extra: (database: DatabaseConnection) => void = () => {},
) {
  const root = mkdtempSync(join(tmpdir(), "tapboard-connections-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "tapboard.sqlite3");
  const database = openDatabase(path, { migrations: MIGRATIONS.slice(0, version) });
  database.withTransaction(() => {
    database.pragma("defer_foreign_keys = ON");
    database.execute(fixture(version));
  });
  extra(database);
  const before = snapshot(database);
  database.close();
  return { path, before };
}

/** `count` finished deliveries to one destination, a minute apart. */
function addDeliveries(database: DatabaseConnection, label: string, count: number): void {
  const destination = idOf(database, label);
  for (let index = 0; index < count; index += 1) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const at = new Date(Date.parse("2026-12-10T00:00:00.000Z") + index * 60_000).toISOString();
    database.execute(`
      INSERT INTO outbound_events
        SELECT '${id}', event_type, schema_version, occurred_at, envelope_json, envelope_bytes,
               coalescing_key, created_at
        FROM outbound_events LIMIT 1;
      INSERT INTO outbound_deliveries
        (id, event_id, destination_id, destination_version_id, state, attempt_count,
         cycle_attempt_count, next_attempt_at, revision, last_error_code, envelope_bytes,
         last_attempt_at, created_at, updated_at, terminal_at)
        SELECT '${id}', '${id}', destination_id, current_version_id, 'terminal', 1, 1, '${at}', 1,
               '${index === count - 1 ? "Bad code: https://secret.test" : "webhook_timeout"}', 10,
               '${at}', '${at}', '${at}', '${at}'
        FROM outbound_destination_profiles WHERE destination_id = '${destination}';
    `);
  }
}

void test("a version 34 database upgrades with every connection as it was", (context) => {
  const { path, before } = taproomAt(context, 34);
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(snapshot(database), before, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);

      // One row per source, account and destination, removed ones included, under its old ID.
      const expected = [
        ...before.telemetry_sources!.map((row) => [row.id, "tapboard-telemetry"]),
        ...before.brewfather_accounts!.map((row) => [row.id, "brewfather"]),
        ...before.outbound_destination_profiles!.map((row) => [
          row.destination_id,
          row.transport_kind === "ha" ? "home-assistant" : "webhook",
        ]),
      ].sort();
      assert.equal(expected.length, 8);
      assert.deepEqual(
        rows(database, "SELECT id, adapter_id FROM connections")
          .map((row) => [row.id, row.adapter_id])
          .sort(),
        expected,
      );
    } finally {
      database.close();
    }
  }
});

void test("history starts with the deliveries version 34 recorded, codes only", (context) => {
  const { path } = taproomAt(context, 34, (database) =>
    addDeliveries(database, "Fake webhook", 205),
  );
  const database = openDatabase(path);
  try {
    const history = (label: string) =>
      rows(
        database,
        `SELECT kind, outcome, code, event_type, last_at FROM connection_log
         WHERE connection_id = '${idOf(database, label)}' ORDER BY last_at DESC, id DESC`,
      );
    const webhook = history("Fake webhook");
    assert.equal(webhook.length, 200);
    assert.deepEqual(
      webhook
        .slice(0, 3)
        .map(({ kind, outcome, code, event_type }) => [kind, outcome, code, event_type]),
      [
        ["delivery", "problem", "webhook_timeout", "pour.completed"],
        ["delivery", "ok", "delivered", "pour.completed"],
        // A code that isn't a plain code could hold anything, so it is not copied.
        ["delivery", "problem", "delivery_failed", "pour.completed"],
      ],
    );
    assert.equal(history("Fake Home Assistant").length, 2);
    assert.deepEqual(history("Fake Discord"), []);
    assert.doesNotMatch(JSON.stringify(rows(database, "SELECT * FROM connection_log")), /secret/iu);
  } finally {
    database.close();
  }
});

void test("a version 35 database keeps its connections and history, and starts without mappings", (context) => {
  const logged = (database: DatabaseExecutor) => [
    rows(database, "SELECT * FROM connections ORDER BY id"),
    targetRows(database, "SELECT * FROM connection_log ORDER BY id"),
  ];
  let earlier: unknown;
  const { path, before } = taproomAt(context, 35, (database) => (earlier = logged(database)));
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.deepEqual(snapshot(database), before, start);
      assert.deepEqual(logged(database), earlier, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      assert.deepEqual(rows(database, "SELECT * FROM signal_inputs"), []);
      assert.deepEqual(rows(database, "SELECT * FROM signal_mappings"), []);
    } finally {
      database.close();
    }
  }
});

void test("a version 36 database keeps its mappings and an open flow pour, and gets the longer limit", (context) => {
  const kept = (database: DatabaseExecutor) => [
    rows(database, "SELECT * FROM connections ORDER BY id"),
    targetRows(database, "SELECT * FROM connection_log ORDER BY id"),
    rows(database, "SELECT * FROM signal_inputs"),
    targetRows(database, "SELECT * FROM signal_mappings ORDER BY position"),
  ];
  const flowState = (database: DatabaseExecutor) =>
    rows(database, "SELECT * FROM telemetry_epoch_flow_state")[0]!;
  let earlier: unknown;
  let flow: Record<string, unknown> = {};
  const { path, before } = taproomAt(context, 36, (database) => {
    earlier = kept(database);
    flow = flowState(database);
  });
  assert.equal(typeof flow.pour_session_id, "string");
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.deepEqual(snapshot(database), before, start);
      assert.deepEqual(kept(database), earlier, start);
      assert.deepEqual(flowState(database), { ...flow, reading_interval_ms: null }, start);
      assert.deepEqual(rows(database, "SELECT * FROM signal_polls"), []);
      assert.deepEqual(
        rows(database, "SELECT hard_timeout_ms, revision FROM detector_global_config"),
        [{ hard_timeout_ms: 600_000, revision: 2 }],
      );
      assert.deepEqual(database.pragma("foreign_key_check"), []);
    } finally {
      database.close();
    }
  }
  const token = /Fake webhook meter = (tbk_\S+)/u.exec(fixture(36))![1]!;
  const database = openDatabase(path);
  try {
    const telemetry = new TelemetryService({
      database,
      machineKeyService: createMachineKeyService(database),
    });
    assert.equal(
      telemetry.authenticateSourceToken(token, "json-webhook")?.name,
      "Fake webhook meter",
    );
    // Starting up gives the open epoch the new limit: the pour so far is recorded, once.
    const detector = new DetectorService(database);
    detector.reconcileActiveAssignments();
    detector.reconcileActiveAssignments();
    assert.deepEqual(rows(database, "SELECT canonical_volume_ml FROM pours"), [
      { canonical_volume_ml: 300 },
    ]);
  } finally {
    database.close();
  }
});

void test("a pour limit the operator chose survives the upgrade", (context) => {
  const { path } = taproomAt(context, 36, (database) =>
    database.execute(`
      UPDATE detector_global_config SET hard_timeout_ms = 45000;
      INSERT INTO detector_tap_overrides (tap_id, revision, hard_timeout_ms, updated_at)
        SELECT id, 1, 15000, updated_at FROM taps WHERE tap_number = 1;
    `),
  );
  const database = openDatabase(path);
  try {
    assert.deepEqual(
      rows(database, "SELECT hard_timeout_ms, revision FROM detector_global_config"),
      [{ hard_timeout_ms: 45_000, revision: 1 }],
    );
    assert.deepEqual(rows(database, "SELECT hard_timeout_ms FROM detector_tap_overrides"), [
      { hard_timeout_ms: 15_000 },
    ]);
  } finally {
    database.close();
  }
});

void test("a version 37 database keeps every sensor, incident and secret, and each sensor becomes a first choice", (context) => {
  const kept = (database: DatabaseExecutor) =>
    [
      "connections",
      "signal_inputs",
      "signal_polls",
      "signal_mappings",
      "health_incidents",
      "health_incident_transitions",
      "connection_log",
      "telemetry_measurements",
      "telemetry_ingest_receipts",
      "telemetry_rollups_hourly",
    ].map((table) => targetRows(database, `SELECT * FROM ${table} ORDER BY 1, 2, 3`));
  let earlier: unknown;
  const { path, before } = taproomAt(context, 37, (database) => (earlier = kept(database)));
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.deepEqual(snapshot(database), before, start);
      assert.deepEqual(kept(database), earlier, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      assert.deepEqual(
        rows(
          database,
          "SELECT tap_id, role, position, source_id, created_at FROM tap_telemetry_inputs ORDER BY 1, 2",
        ),
        before
          .tap_telemetry_authority!.map(({ changed_at: at, ...row }) => ({
            tap_id: row.tap_id,
            role: row.role,
            position: 1,
            source_id: row.source_id,
            created_at: at,
          }))
          .sort((left, right) =>
            `${left.tap_id as string} ${left.role as string}` <
            `${right.tap_id as string} ${right.role as string}`
              ? -1
              : 1,
          ),
        start,
      );
      for (const table of ["equipment", "equipment_alerts", "equipment_readings"])
        assert.deepEqual(rows(database, `SELECT * FROM ${table}`), []);
      const secrets = createSecretsService(database, { rootKey: ROOT_KEY });
      const polled = rows(database, "SELECT connection_id AS id FROM signal_polls")[0]!.id;
      assert.equal(
        secrets.revealPrivileged("signal", polled as string, "header"),
        "FAKE_POLL_HEADER",
      );
      // An incident still belongs to exactly one thing, and stays append-only.
      assert.throws(() =>
        database.execute("UPDATE health_incidents SET tap_id = NULL WHERE resolved_at IS NULL"),
      );
      assert.throws(() =>
        database.execute("UPDATE health_incident_transitions SET reason_code = 'x'"),
      );
    } finally {
      database.close();
    }
  }
});

for (const version of [34, 35, 36, 37])
  void test(`after upgrading version ${version} old keys work, secrets decrypt and queued events are delivered`, async (context) => {
    const { path } = taproomAt(context, version);
    const database = openDatabase(path);
    try {
      const telemetry = new TelemetryService({
        database,
        machineKeyService: createMachineKeyService(database),
      });
      assert.equal(
        telemetry.authenticateSourceToken(machineKey("Fake scale 1"))?.name,
        "Fake scale 1",
      );
      assert.equal(telemetry.authenticateSourceToken(machineKey("Fake removed scale")), undefined);
      const secrets = createSecretsService(database, { rootKey: ROOT_KEY });
      assert.equal(
        secrets.revealPrivileged("brewfather", "default", "api_key"),
        "FAKE_BREWFATHER_KEY",
      );

      const sent: OutboundTransportSendInput[] = [];
      const worker = new OutboundWorker({
        database,
        secrets,
        transports: {
          send: (input) => {
            sent.push(input);
            return { outcome: "success" };
          },
          ensureHealthy: () => ({ outcome: "success" }),
        },
      });
      worker.start();
      for (let poll = 0; poll < 5; poll += 1) await worker.pollOnce();
      worker.stop();

      const received = (label: string) =>
        sent
          .filter((input) => input.destination.label === label)
          .map((input) => input.envelope.data);
      const queued = [{ volume_ml: 300 }, { volume_ml: 400 }];
      assert.deepEqual(received("Fake Home Assistant"), queued);
      assert.deepEqual(received("Fake webhook"), queued);
      assert.equal(sent.length, 4);
      const home = sent.find((input) => input.destination.label === "Fake Home Assistant")!;
      assert.equal(home.token, "FAKE_HA_TOKEN");
      assert.deepEqual({ ...home.headers }, { "X-Plain": "plain", "X-Access": "FAKE_HA_HEADER" });
      const hook = sent.find((input) => input.destination.label === "Fake webhook")!;
      assert.equal(hook.endpoint, "https://hooks.example.test/FAKE_PATH");
      assert.deepEqual({ ...hook.headers }, { "X-Key": "FAKE_HOOK_HEADER" });
      assert.deepEqual(
        rows(database, "SELECT state, count(*) AS count FROM outbound_deliveries GROUP BY state"),
        [
          { state: "succeeded", count: 9 },
          { state: "terminal", count: 1 },
        ],
      );
    } finally {
      database.close();
    }
  });

/** What version 41 added. */
const SIGN_IN_TABLES = ["known_browsers", "sign_in_failures"];
/** What version 42 added. */
const RATINGS_TABLE = "fill_ratings";

/** Every table with rows of its own, except the migration ledger and tables made since version 39. */
const everything = (
  database: DatabaseExecutor,
  except: readonly string[] = [...SIGN_IN_TABLES, RATINGS_TABLE, "read_clients"],
): Record<string, unknown> =>
  Object.fromEntries(
    rows(
      database,
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations', 'fill_notices', 'beverage_brewing', 'bottom_line_settings') ORDER BY name",
    )
      .filter(({ name }) => !except.includes(name as string))
      .map(({ name }) => [
        name,
        except.includes("read_clients")
          ? tableRows(database, name as string)
          : name === "taps"
            ? tableRows(database, name)
            : withoutAlerts(database, name as string),
      ]),
  ) as Record<string, unknown>;

void test("a version 38 database keeps every row, and takes event types it doesn't know yet", (context) => {
  let earlier: unknown;
  let schema: unknown;
  const schemaOf = (database: DatabaseExecutor) =>
    rows(
      database,
      "SELECT type, name, sql FROM sqlite_schema WHERE name NOT IN ('outbound_destination_subscriptions', 'taps', 'machine_api_keys', 'fill_notices', 'beverage_brewing', 'bottom_line_settings', 'health_global_config', 'health_tap_overrides', 'read_clients', 'known_browsers', 'sign_in_failures', 'fill_ratings') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    );
  const { path } = taproomAt(context, 38, (database) => {
    earlier = everything(database);
    schema = schemaOf(database);
    assert.throws(
      () =>
        database.execute(
          "INSERT INTO outbound_destination_subscriptions SELECT version_id, destination_id, 'keg.cleaned', created_at FROM outbound_destination_subscriptions LIMIT 1",
        ),
      /CHECK/u,
    );
  });
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(everything(database), earlier, start);
      assert.deepEqual(schemaOf(database), schema, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      const subscribe = (type: string) =>
        database
          .prepare<[string]>(
            "INSERT INTO outbound_destination_subscriptions SELECT version_id, destination_id, ?, created_at FROM outbound_destination_subscriptions LIMIT 1",
          )
          .run(type);
      database.execute("BEGIN");
      subscribe("keg.cleaned");
      assert.throws(() => subscribe(""), /CHECK/u);
      assert.throws(() => subscribe("Keg cleaned"), /CHECK/u);
      assert.throws(
        () => database.execute("UPDATE outbound_destination_subscriptions SET created_at = 'x'"),
        /immutable/u,
      );
      database.execute("ROLLBACK");
    } finally {
      database.close();
    }
  }
});

/** Starts the current Tapboard on a database and lets it deliver everything that was queued. */
async function deliverQueued(path: string): Promise<readonly ReceivedMessage[]> {
  const receivers = fakeReceivers();
  const sent = receivers.received;
  let worker: OutboundWorker | undefined;
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath: path,
      shutdownGraceMs: 100,
      secretKey: ROOT_KEY,
    },
    logger: { ...console, error: () => undefined, info: () => undefined },
    fetchJson: () => Promise.resolve({ text: "{}" }),
    createOutboundRuntime: ({ database, secrets, timeZone, messageNamesResolver }) => {
      const webhook = new WebhookTransport(receivers.transport);
      worker = new OutboundWorker({
        database,
        secrets,
        clock: { now: () => new Date("2026-12-25T19:00:00.000Z") },
        transports: {
          send: (input) => {
            if (input.destination.transport !== "home_assistant")
              return webhook.sendEvent(
                {
                  ...input,
                  endpoint: input.endpoint!,
                  namesResolver: messageNamesResolver,
                  sentence: {
                    eventTypes: input.destination.subscriptions,
                    timeZone: timeZone(),
                    now: new Date("2026-12-25T19:00:00.000Z"),
                  },
                },
                input.envelope,
              );
            sent.push({
              to: "Home Assistant",
              headers: { ...input.headers, token: input.token },
              body: JSON.stringify(input.envelope),
            });
            return { outcome: "success" };
          },
          ensureHealthy: () => ({ outcome: "success" }),
        },
      });
      return { worker, start: () => undefined, stop: () => worker!.stop() };
    },
  });
  await application.start();
  for (let poll = 0; poll < 20; poll += 1) await worker!.pollOnce();
  await application.stop();
  return sent;
}

/** What Discord gets of the events that were queued long ago: each with its time. */
const CHAT = [
  "🍺 Tap 1: 10.5 fl oz (310 mL) of Fake beer poured. (Dec 24, 6:01 PM)",
  "🍺 Tap 1: 10.8 fl oz (320 mL) of Fake beer poured. (Dec 24, 6:02 PM)",
  "🟡 Fake tank: the weight is outside its limits. (Dec 24, 6:03 PM)",
  "🍺 Tap 1: 17.2 fl oz (510 mL) of Fake beer poured. (10:01 AM)",
  "🍺 Tap 1: 17.6 fl oz (520 mL) of Fake beer poured. (10:02 AM)",
];
const contentOf = (body: string): string => (JSON.parse(body) as { content: string }).content;

/** What the version 39 and 40 code sent, to the byte; Discord has had whole sentences since. */
function assertDelivered(sent: readonly ReceivedMessage[], version: string): void {
  const isChat = ({ to }: ReceivedMessage) => to.startsWith("chat.");
  assert.equal(
    createHash("sha256")
      .update(
        sent
          .filter((message) => !isChat(message))
          .map(({ to, body }) => `${to} ${body}`)
          .sort()
          .join("\n"),
      )
      .digest("hex"),
    "55f662d33b6fabe7e3191441ebcd13fbd2aceef80fe780a97fe9900b6b840c23",
    version,
  );
  assert.deepEqual(
    sent.filter(isChat).map(({ body }) => contentOf(body)),
    CHAT,
  );
}

void test("after upgrading version 38 keys and secrets work, and each queued event arrives once with the body it had", async (context) => {
  const queued = new Map<string, readonly string[]>();
  const { path } = taproomAt(context, 38, (database) => {
    for (const label of ["Fake Home Assistant", "Fake webhook", "Fake light"])
      queued.set(
        label,
        rows(
          database,
          `SELECT envelope_json AS body FROM outbound_events e
           JOIN outbound_deliveries d ON d.event_id = e.id
           WHERE d.state = 'pending' AND d.destination_id = '${idOf(database, label)}'
           ORDER BY e.occurred_at`,
        ).map(({ body }) => body as string),
      );
  });
  const sent = await deliverQueued(path);
  // Starting up also ends the flow pour that was open on Tap 2, which is an event of its own.
  const earlier = sent.filter(({ body }) => !/293ec117|Tap 2/u.test(body));
  const received = (to: string) => earlier.filter((message) => message.to === to);
  assert.deepEqual(
    received("Home Assistant").map(({ body }) => body),
    queued.get("Fake Home Assistant"),
  );
  assert.deepEqual(
    received("hooks.example.test/FAKE_PATH").map(({ body }) => body),
    queued.get("Fake webhook"),
  );
  assert.deepEqual(
    received("light.example.test/FAKE_LIGHT").map(({ body }) => body),
    queued.get("Fake light"),
  );
  assert.deepEqual(
    [...queued.values()].map(({ length }) => length),
    [4, 4, 3],
  );
  // The first was queued before the address changed.
  assert.deepEqual(
    earlier.filter(({ to }) => to.startsWith("chat")).map(({ to, body }) => [to, contentOf(body)]),
    [
      ["chat.example.test/FAKE_CHAT", CHAT[0]],
      ["chat.example.test/FAKE_CHAT_2", CHAT[1]],
      ["chat.example.test/FAKE_CHAT_2", CHAT[2]],
    ],
  );
  assert.equal(earlier.length, 14);
  for (const [to, name, value] of [
    ["Home", "token", "FAKE_HA_TOKEN"],
    ["Home", "X-Access", "FAKE_HA_HEADER"],
    ["hooks", "x-key", "FAKE_HOOK_HEADER"],
    ["light", "x-key", "FAKE_LIGHT_HEADER"],
    ["light", "x-plain", "plain"],
    ["chat", "x-key", "FAKE_CHAT_HEADER"],
  ] as const)
    for (const message of sent.filter((item) => item.to.startsWith(to)))
      assert.equal(message.headers[name], value, `${to} ${name}`);

  const database = openDatabase(path);
  try {
    const telemetry = new TelemetryService({
      database,
      machineKeyService: createMachineKeyService(database),
    });
    const key = (name: string) => new RegExp(`${name} = (tbk_\\S+)`, "u").exec(fixture(38))![1]!;
    assert.equal(telemetry.authenticateSourceToken(key("Fake scale 1"))?.name, "Fake scale 1");
    assert.equal(
      telemetry.authenticateSourceToken(key("Fake tank scale"), "json-webhook")?.name,
      "Fake tank scale",
    );
    const secrets = createSecretsService(database, { rootKey: ROOT_KEY });
    const polled = rows(database, "SELECT connection_id AS id FROM signal_polls")[0]!.id as string;
    assert.equal(secrets.revealPrivileged("signal", polled, "header"), "FAKE_POLL_HEADER");
    assert.equal(
      secrets.revealPrivileged("brewfather", "default", "api_key"),
      "FAKE_BREWFATHER_KEY",
    );
  } finally {
    database.close();
  }
});

void test("a version 39 database keeps every row, and every key it has can only write", (context) => {
  let earlier: unknown;
  let schema: unknown;
  const schemaOf = (database: DatabaseExecutor) =>
    rows(
      database,
      "SELECT type, name, sql FROM sqlite_schema WHERE name NOT IN ('taps', 'machine_api_keys', 'fill_notices', 'beverage_brewing', 'bottom_line_settings', 'health_global_config', 'health_tap_overrides', 'read_clients', 'known_browsers', 'sign_in_failures', 'fill_ratings') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    );
  const { path } = taproomAt(context, 39, (database) => {
    earlier = everything(database);
    schema = schemaOf(database);
  });
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(everything(database), earlier, start);
      assert.deepEqual(rows(database, "SELECT * FROM read_clients"), []);
      assert.deepEqual(
        rows(database, "SELECT permission, count(*) AS count FROM machine_api_keys GROUP BY 1"),
        [{ permission: "write", count: 7 }],
      );
      assert.deepEqual(schemaOf(database), schema, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      assert.throws(
        () => database.execute("UPDATE machine_api_keys SET permission = 'admin'"),
        /CHECK/u,
      );
    } finally {
      database.close();
    }
  }
});

void test("after upgrading version 39 keys, secrets and sensors work, and each queued event arrives once with the body it had", async (context) => {
  const { path } = taproomAt(context, 39);
  const sent = (await deliverQueued(path)).filter(({ body }) => !/293ec117|Tap 2/u.test(body));
  const received = (to: string) =>
    sent.filter((message) => message.to === to).map(({ body }) => body);
  // As version 39 wrote them. Each was queued under another template.
  assert.deepEqual(received("own.example.test/FAKE_OWN"), [
    '{"poured":510,"tap":1}',
    '{"ml":520,"tap":1}',
  ]);
  assert.deepEqual(
    received("names.example.test/FAKE_NAMES").map((body) => {
      const { data, names } = JSON.parse(body) as Record<string, unknown>;
      return { data, names };
    }),
    [510, 520].map((ml) => ({
      data: { volume_ml: ml },
      names: {
        beverage: { abv: null, mystery: false, name: "Fake beer", style: null },
        equipment: null,
        tap: { name: null, number: 1 },
      },
    })),
  );
  const counts = new Map<string, number>();
  for (const { to } of sent) counts.set(to, (counts.get(to) ?? 0) + 1);
  assert.deepEqual(Object.fromEntries(counts), {
    "Home Assistant": 6,
    "chat.example.test/FAKE_CHAT": 1,
    "chat.example.test/FAKE_CHAT_2": 4,
    "hooks.example.test/FAKE_PATH": 6,
    "light.example.test/FAKE_LIGHT": 5,
    "names.example.test/FAKE_NAMES": 2,
    "own.example.test/FAKE_OWN": 2,
  });
  assertDelivered(sent, "39");
  for (const [to, value] of [
    ["own", "FAKE_OWN_HEADER"],
    ["names", "FAKE_NAMES_HEADER"],
  ] as const)
    for (const message of sent.filter((item) => item.to.startsWith(to)))
      assert.equal(message.headers["x-key"], value);

  const database = openDatabase(path);
  try {
    const telemetry = new TelemetryService({
      database,
      machineKeyService: createMachineKeyService(database),
    });
    const key = (name: string) => new RegExp(`${name} = (tbk_\\S+)`, "u").exec(fixture(39))![1]!;
    assert.equal(telemetry.authenticateSourceToken(key("Fake scale 1"))?.name, "Fake scale 1");
    assert.equal(telemetry.authenticateSourceToken(key("Fake removed scale")), undefined);
    for (const name of ["Fake webhook meter", "Fake tank scale"])
      assert.equal(telemetry.authenticateSourceToken(key(name), "json-webhook")?.name, name);
    const secrets = createSecretsService(database, { rootKey: ROOT_KEY });
    const polled = rows(database, "SELECT connection_id AS id FROM signal_polls")[0]!.id as string;
    assert.equal(secrets.revealPrivileged("signal", polled, "header"), "FAKE_POLL_HEADER");
    assert.equal(
      secrets.revealPrivileged("brewfather", "default", "api_key"),
      "FAKE_BREWFATHER_KEY",
    );
  } finally {
    database.close();
  }
});

void test("a version 40 database keeps every row, and has no wrong PINs or known browsers yet", (context) => {
  let earlier: unknown;
  let schema: unknown;
  const schemaOf = (database: DatabaseExecutor) =>
    rows(
      database,
      "SELECT type, name, sql FROM sqlite_schema WHERE name NOT IN ('taps', 'machine_api_keys', 'fill_notices', 'beverage_brewing', 'bottom_line_settings', 'health_global_config', 'health_tap_overrides', 'known_browsers', 'sign_in_failures', 'fill_ratings') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    );
  const { path } = taproomAt(context, 40, (database) => {
    // Somebody typed five wrong PINs just before the upgrade.
    database.execute(
      "UPDATE login_throttle SET attempt_count = 5, attempt_sequence = 5, window_started_at = '2026-12-25T18:30:00.000Z', blocked_until = '2026-12-25T18:45:00.000Z'",
    );
    earlier = everything(database, [...SIGN_IN_TABLES, RATINGS_TABLE]);
    schema = schemaOf(database);
  });
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(everything(database, [...SIGN_IN_TABLES, RATINGS_TABLE]), earlier, start);
      assert.deepEqual(schemaOf(database), schema, start);
      for (const table of SIGN_IN_TABLES)
        assert.deepEqual(rows(database, `SELECT * FROM ${table}`), []);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      for (const [browser, address] of [
        ["NULL", "NULL"],
        ["zeroblob(32)", "'192.0.2.1'"],
        ["zeroblob(32)", "NULL"],
      ])
        assert.throws(
          () =>
            database.execute(
              `INSERT INTO sign_in_failures (browser_digest, address, failed_at) VALUES (${browser}, ${address}, '2026-12-25T18:30:00.000Z')`,
            ),
          /constraint/iu,
        );
    } finally {
      database.close();
    }
  }
});

void test("after upgrading version 40 the PIN, keys, secrets, broker and queued events all work as before", async (context) => {
  const { path } = taproomAt(context, 40);
  const sent = (await deliverQueued(path)).filter(({ body }) => !/293ec117|Tap 2/u.test(body));
  assertDelivered(sent, "40");

  const database = openDatabase(path);
  try {
    const now = () => new Date("2026-12-25T19:00:00.000Z");
    const auth = createAuthService(database, { now });
    assert.equal(auth.listActiveSessions().length, 1, "nobody is signed out");
    assert.equal((await auth.authenticate("1234")).authenticated, true);

    const key = (name: string) => new RegExp(`${name} = (tbk_\\S+)`, "u").exec(fixture(40))![1]!;
    const machineKeyService = createMachineKeyService(database);
    const readKeys = new ClientKeyService({ database, machineKeyService, kind: "read-key" });
    const [first, second] = rows(database, "SELECT id FROM taps ORDER BY tap_number");
    const [tank] = rows(database, "SELECT id FROM equipment");
    assert.ok(first && second);
    assert.deepEqual(readKeys.authenticate(key("Fake display"))?.scope, {
      tapIds: null,
      equipmentIds: [],
      showMysteryNames: false,
    });
    assert.deepEqual(readKeys.authenticate(key("Fake program"))?.scope, {
      tapIds: [second.id],
      equipmentIds: [tank!.id],
      showMysteryNames: true,
    });
    assert.equal(
      readKeys.authenticate(key("Fake replaced program, now"))?.name,
      "Fake replaced program",
    );
    for (const name of ["Fake removed program", "Fake replaced program, first", "Fake scale 1"])
      assert.equal(readKeys.authenticate(key(name)), undefined, name);

    const telemetry = new TelemetryService({ database, machineKeyService });
    assert.equal(telemetry.authenticateSourceToken(key("Fake scale 1"))?.name, "Fake scale 1");
    for (const name of ["Fake removed scale", "Fake display", "Fake program"])
      assert.equal(telemetry.authenticateSourceToken(key(name)), undefined, name);
    for (const name of ["Fake webhook meter", "Fake tank scale"])
      assert.equal(telemetry.authenticateSourceToken(key(name), "json-webhook")?.name, name);

    const secrets = createSecretsService(database, { rootKey: ROOT_KEY });
    const broker = createOutboundService(database, { secrets })
      .list()
      .find(({ label }) => label === "Fake broker")!;
    const { config } = broker.currentVersion!;
    assert.ok(config.transport === "mqtt");
    assert.equal(broker.enabled, true);
    assert.equal(config.passwordAvailable, true);
    assert.equal(config.username, "fake-user");
    assert.equal(config.topicWord, "fake-taproom");
    assert.equal(config.discovery, true);
    assert.deepEqual(config.liveState?.equipmentIds, [tank!.id]);
    assert.equal(
      rows(database, "SELECT field FROM signal_mappings ORDER BY connection_id, position").filter(
        ({ field }) => /^\["(?:scales|co2)\//u.test(field as string),
      ).length,
      2,
    );
    const revealed = database
      .prepare<[], { type: string; record: string; field: string }>(
        "SELECT integration_type AS type, record_id AS record, field_name AS field FROM encrypted_secrets",
      )
      .all()
      .map(({ type, record, field }) => secrets.revealPrivileged(type, record, field));
    assert.equal(revealed.length, 25);
    assert.ok(revealed.includes("FAKE_BROKER_PASSWORD"));
    assert.ok(revealed.includes("FAKE_BREWFATHER_KEY"));
  } finally {
    database.close();
  }
});

void test("a version 41 database keeps every row, and has no ratings yet", (context) => {
  let earlier: Record<string, unknown> = {};
  let schema: unknown;
  const schemaOf = (database: DatabaseExecutor) =>
    rows(
      database,
      `SELECT type, name, sql FROM sqlite_schema WHERE name NOT IN ('${RATINGS_TABLE}', 'taps', 'machine_api_keys', 'fill_notices', 'beverage_brewing', 'bottom_line_settings', 'health_global_config', 'health_tap_overrides') AND name NOT LIKE 'sqlite_%' ORDER BY type, name`,
    );
  const { path } = taproomAt(context, 41, (database) => {
    earlier = everything(database, [RATINGS_TABLE]);
    schema = schemaOf(database);
  });
  for (const table of ["fills", "pours", "known_browsers", "sign_in_failures", "admin_sessions"])
    assert.ok((earlier[table] as unknown[]).length > 0, table);
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(everything(database, [RATINGS_TABLE]), earlier, start);
      assert.deepEqual(schemaOf(database), schema, start);
      assert.deepEqual(rows(database, `SELECT * FROM ${RATINGS_TABLE}`), []);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      const [fill] = rows(database, "SELECT id FROM fills LIMIT 1");
      for (const values of [
        "'no-such-keg', 0, 'good', 1",
        `'${fill!.id as string}', 2, 'good', 1`,
        `'${fill!.id as string}', 0, 'awful', 1`,
        `'${fill!.id as string}', 0, 'good', 0`,
      ])
        assert.throws(
          () => database.execute(`INSERT INTO ${RATINGS_TABLE} VALUES (${values})`),
          /constraint/iu,
          values,
        );
    } finally {
      database.close();
    }
  }
});

for (const version of [34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44])
  void test(`a failed upgrade leaves the version ${version} database as it was`, (context) => {
    const migrations = MIGRATIONS.slice(0, version);
    const { path, before } = taproomAt(context, version);
    const migration = MIGRATIONS[version]!;
    assert.throws(
      () =>
        openDatabase(path, {
          migrations: [
            ...migrations,
            {
              ...migration,
              apply: (database) => {
                migration.apply(database);
                throw new Error("disk full");
              },
            },
          ],
        }),
      /disk full/u,
    );
    const reopened = openDatabase(path, { migrations });
    try {
      assert.deepEqual(snapshot(reopened), before);
    } finally {
      reopened.close();
    }
  });

void test("a version 42 database keeps every row, its keys keep their permission, and no scale is being checked", (context) => {
  let earlier: Record<string, unknown> = {};
  let schema: unknown;
  const schemaOf = (database: DatabaseExecutor) =>
    rows(
      database,
      "SELECT type, name, sql FROM sqlite_schema WHERE name NOT IN ('taps', 'machine_api_keys', 'fill_notices', 'beverage_brewing', 'bottom_line_settings', 'health_global_config', 'health_tap_overrides') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    );
  const permissions = (database: DatabaseExecutor) =>
    rows(database, "SELECT id, permission FROM machine_api_keys ORDER BY id");
  let keys: unknown[] = [];
  const { path } = taproomAt(context, 42, (database) => {
    earlier = everything(database, []);
    schema = schemaOf(database);
    keys = permissions(database);
    assert.throws(
      () => database.execute("UPDATE machine_api_keys SET permission = 'maintain'"),
      /CHECK/u,
    );
  });
  assert.equal((earlier.fill_ratings as unknown[]).length, 3);
  for (const permission of ["read", "write"])
    assert.ok((keys as { permission: string }[]).some((key) => key.permission === permission));
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(everything(database, []), earlier, start);
      assert.deepEqual(schemaOf(database), schema, start);
      assert.deepEqual(permissions(database), keys, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      database.execute("BEGIN");
      database.execute("UPDATE machine_api_keys SET permission = 'maintain'");
      assert.throws(
        () => database.execute("UPDATE machine_api_keys SET permission = 'admin'"),
        /CHECK/u,
      );
      database.execute("ROLLBACK");
    } finally {
      database.close();
    }
  }
});

void test("a version 43 database keeps every row, and nobody hears again about a keg that is already low", (context) => {
  let earlier: Record<string, unknown> = {};
  const { path } = taproomAt(context, 43, (database) => {
    earlier = everything(database, []);
  });
  // Tap 2's keg is almost empty, and Tap 3's scale is being checked.
  assert.ok(
    (earlier.health_check_state as { severity: string }[]).some(
      (row) => row.severity === "critical",
    ),
  );
  const subscribers = (database: DatabaseExecutor, eventType: string) =>
    rows(
      database,
      `SELECT s.destination_id FROM outbound_destination_subscriptions s
       JOIN outbound_destination_profiles p ON p.current_version_id = s.version_id
       WHERE s.event_type = '${eventType}' ORDER BY 1`,
    );
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.equal(
        database.pragma<number>("user_version", { simple: true }),
        CURRENT_SCHEMA_VERSION,
      );
      assert.deepEqual(everything(database, []), earlier, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      assert.deepEqual(rows(database, "SELECT fill_id, notice FROM fill_notices ORDER BY 2"), [
        { fill_id: "410af2d3-fb2e-4081-bdd5-5103e178ee7c", notice: "critical" },
        { fill_id: "410af2d3-fb2e-4081-bdd5-5103e178ee7c", notice: "low" },
      ]);
      const low = subscribers(database, "keg.low");
      assert.ok(low.length > 0 && low.length < subscribers(database, "pour.completed").length);
      assert.deepEqual(subscribers(database, "keg.empty_soon"), low);
      assert.deepEqual(
        rows(
          database,
          "SELECT low_keg_empty_soon_days AS days, slow_leak_enabled AS leaks FROM health_global_config",
        ),
        [{ days: 3, leaks: 1 }],
      );
      for (const days of [-1, 31, 2.5])
        assert.throws(
          () =>
            database.execute(`UPDATE health_global_config SET low_keg_empty_soon_days = ${days}`),
          /CHECK/u,
        );
    } finally {
      database.close();
    }
  }
});

for (const [what, raw, receipts, after] of [
  ["the old default", 21_600, 86_400, 21_600],
  ["another choice", 21_600, 172_800, 172_800],
  ["readings kept for longer", 43_200, 86_400, 86_400],
] as const)
  void test(`the upgrade to version 44 changes how long receipts are kept: ${what}`, (context) => {
    const { path } = taproomAt(context, 43, (database) =>
      database.execute(
        `UPDATE telemetry_settings SET raw_retention_seconds = ${raw}, receipt_retention_seconds = ${receipts}`,
      ),
    );
    const database = openDatabase(path);
    context.after(() => database.close());
    assert.deepEqual(
      rows(database, "SELECT receipt_retention_seconds AS s FROM telemetry_settings"),
      [{ s: after }],
    );
  });

/** The rows version 45 is about: batches, links and the statuses to import. */
const brewingOf = (database: DatabaseExecutor) =>
  rows(
    database,
    `SELECT link.source_batch_id AS batch, link.sync_state AS state, brewing.status, brewing.since,
            brewing.steps_json AS steps, brewing.hidden, brewing.mystery
     FROM brewfather_beverage_links link
     LEFT JOIN beverage_brewing brewing ON brewing.beverage_id = link.beverage_id ORDER BY 1`,
  );

void test("a version 44 database keeps every row, reveals nothing new, and knows where its batches are", (context) => {
  let earlier: Record<string, unknown> = {};
  const withoutLinks = (database: DatabaseExecutor) => {
    const { brewfather_beverage_links: links, ...others } = everything(database, []);
    assert.equal((links as unknown[]).length, 5);
    return others;
  };
  const { path } = taproomAt(context, 44, (database) => {
    earlier = withoutLinks(database);
  });
  const quiet = { since: null, steps: null, hidden: 0, mystery: 0 };
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path);
    try {
      assert.deepEqual(withoutLinks(database), earlier, start);
      assert.deepEqual(database.pragma("foreign_key_check"), []);
      assert.deepEqual(brewingOf(database), [
        { batch: "fake-completed", state: "synced", status: "Completed", ...quiet },
        { batch: "fake-conditioning", state: "pending", status: "Conditioning", ...quiet },
        { batch: "fake-failed", state: "error", status: "Conditioning", ...quiet },
        { batch: "fake-fermenting", state: "pending", status: "Fermenting", ...quiet },
        { batch: "fake-planning", state: "synced", status: "Planning", ...quiet },
      ]);
      const [settings] = rows(database, "SELECT * FROM bottom_line_settings");
      const { updated_at: _at, ...shown } = settings!;
      assert.deepEqual(shown, {
        id: 1,
        revision: 1,
        show_on_deck: 1,
        show_conditioning: 0,
        show_cold_crashing: 0,
        show_fermenting: 0,
      });
      for (const change of [
        "UPDATE beverage_brewing SET status = 'Bottled'",
        "UPDATE beverage_brewing SET status = NULL, since = '2026-12-01T12:00:00.000Z'",
        "UPDATE beverage_brewing SET hidden = 2",
      ])
        assert.throws(() => database.execute(change), /CHECK/u, change);
    } finally {
      database.close();
    }
  }
});

for (const [what, chosen, after] of [
  [
    "the old default",
    ["Planning", "Brewing", "Fermenting", "Conditioning", "Completed"],
    ["Fermenting", "Conditioning", "Completed"],
  ],
  ["another choice", ["Brewing", "Conditioning", "Archived"], ["Conditioning", "Archived"]],
  ["only what is dropped", ["Planning"], ["Fermenting", "Conditioning", "Completed"]],
] as const)
  void test(`the upgrade to version 45 stops offering Planning and Brewing: ${what}`, (context) => {
    const { path } = taproomAt(context, 44, (database) =>
      database.execute(
        `UPDATE brewfather_accounts SET discovery_statuses_json = '${JSON.stringify(chosen)}'`,
      ),
    );
    const database = openDatabase(path);
    context.after(() => database.close());
    const [account] = rows(
      database,
      "SELECT discovery_statuses_json AS s FROM brewfather_accounts",
    );
    assert.deepEqual(JSON.parse(account!.s as string), after);
  });
