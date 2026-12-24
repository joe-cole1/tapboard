import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import type { OutboundTransportSendInput } from "../src/features/outbound/types.ts";
import { OutboundWorker } from "../src/features/outbound/worker.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
  type DatabaseExecutor,
} from "../src/infrastructure/database/connection.ts";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from "../src/infrastructure/database/migrations.ts";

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
const snapshot = (database: DatabaseExecutor) =>
  Object.fromEntries(
    UNCHANGED.map((table) => [table, rows(database, `SELECT * FROM ${table} ORDER BY 1, 2, 3`)]),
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

for (const version of [34, 35, 36, 37])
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
