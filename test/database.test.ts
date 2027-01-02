import { EquipmentService } from "../src/features/equipment/service.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { insertSignalInput, readSignalInput } from "../src/features/signals/repository.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";

import { validateUpdateBeverageSensoryOverridesInput } from "../src/features/beverages/beverage-validation.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { readDisplaySettings } from "../src/features/display/repository.ts";
import {
  openDatabase,
  type DatabaseConnection,
  type DatabaseExecutor,
} from "../src/infrastructure/database/connection.ts";
import {
  CURRENT_SCHEMA_VERSION,
  MIGRATIONS,
  type MigrationDefinition,
} from "../src/infrastructure/database/migrations.ts";

interface UserVersionRow {
  readonly user_version: number;
}

interface SchemaObjectRow {
  readonly type: string;
  readonly name: string;
}

interface LedgerRow {
  readonly version: number;
  readonly name: string;
  readonly applied_at: string;
}

type AsyncMigrationApplyIsAssignable = ((
  database: DatabaseExecutor,
) => Promise<undefined>) extends MigrationDefinition["apply"]
  ? true
  : false;

const asyncMigrationApplyIsAssignable: AsyncMigrationApplyIsAssignable = false;

const validLedgerSql = `
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY CHECK (version > 0),
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )
`;

function makeDatabasePath(context: TestContext): string {
  const root = mkdtempSync(
    join(process.platform === "win32" ? process.env.TEMP! : "/tmp", "tapboard-db-"),
  );
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "tapboard.sqlite");
}

function withFixture(path: string, work: (database: DatabaseSync) => void): void {
  const database = new DatabaseSync(path);
  try {
    work(database);
  } finally {
    database.close();
  }
}

function seedLedger(database: DatabaseSync, rows: readonly (readonly [number, string])[]): void {
  database.exec(validLedgerSql);
  const insert = database.prepare(
    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
  );
  for (const [version, name] of rows) {
    insert.run(version, name, "2026-08-13T00:00:00.000Z");
  }
}

function readUserVersion(database: DatabaseSync): number {
  const row = database.prepare("PRAGMA user_version").get() as unknown as UserVersionRow;
  return row.user_version;
}

function readSchemaObjects(database: DatabaseSync): SchemaObjectRow[] {
  const rows = database
    .prepare(
      `SELECT type, name
       FROM sqlite_schema
       WHERE name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all() as unknown as SchemaObjectRow[];
  return rows.map(({ type, name }) => ({ type, name }));
}

function readLedger(database: DatabaseSync): LedgerRow[] {
  const rows = database
    .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
    .all() as unknown as LedgerRow[];
  return rows.map(({ version, name, applied_at }) => ({ version, name, applied_at }));
}

function createTransactionTable(database: DatabaseConnection): void {
  database.execute("CREATE TABLE transaction_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
}

function readTransactionValues(database: DatabaseConnection): string[] {
  return database
    .prepare<[], { readonly value: string }>("SELECT value FROM transaction_probe ORDER BY id")
    .all()
    .map((row) => row.value);
}

/** An empty first migration, for the tests of the migration engine itself. */
const FOUNDATION: MigrationDefinition = {
  version: 1,
  name: "test-foundation",
  apply: () => undefined,
};

const timestamp = "2026-01-01T00:00:00.000Z";
const epochTimestamp = "1970-01-01T00:00:00.000Z";
const updatedTimestamp = "2026-09-30T00:00:00.000Z";
const ids = {
  tap: "00000000-0000-4000-8000-000000000001",
  source: "00000000-0000-4000-8000-000000000002",
  key: "00000000-0000-4000-8000-000000000003",
  keg: "00000000-0000-4000-8000-000000000004",
  beverage: "00000000-0000-4000-8000-000000000005",
  fill: "00000000-0000-4000-8000-000000000006",
};

function seedTap(database: DatabaseExecutor): void {
  database.execute(`
    INSERT INTO taps (id, tap_number, name, created_at, updated_at)
    VALUES ('${ids.tap}', 1, 'One', '${timestamp}', '${timestamp}');
  `);
}

function seedSource(database: DatabaseExecutor): void {
  database.execute(`
    INSERT INTO machine_api_keys (id, public_id, verification_digest, label, created_at)
    VALUES ('${ids.key}', 'pub_key_11111111', zeroblob(32), 'Scale', '${timestamp}');
    INSERT INTO telemetry_sources (id, name, current_machine_key_id, created_at, updated_at)
    VALUES ('${ids.source}', 'Scale', '${ids.key}', '${timestamp}', '${timestamp}');
  `);
}

function seedFill(database: DatabaseExecutor): void {
  database.execute(`
    INSERT INTO kegs (id, keg_number, capacity_ml, current_tare_g, created_at, updated_at)
    VALUES ('${ids.keg}', 1, 19000, 4000, '${timestamp}', '${timestamp}');
    INSERT INTO beverages (id, ownership_type, created_at, updated_at)
    VALUES ('${ids.beverage}', 'custom', '${timestamp}', '${timestamp}');
    INSERT INTO fills (id, beverage_id, keg_id, fill_date, created_at, updated_at)
    VALUES ('${ids.fill}', '${ids.beverage}', '${ids.keg}', '2026-01-01', '${timestamp}', '${timestamp}');
  `);
}

type SqlValue = number | string | null | Buffer;

const readSessionSettings = (database: DatabaseExecutor) =>
  database.prepare("SELECT * FROM auth_session_settings").all();
const readOutboxRetention = (database: DatabaseExecutor) =>
  database.prepare("SELECT * FROM outbox_retention").all();
const readSensors = (database: DatabaseExecutor) =>
  database.prepare("SELECT * FROM simulation_sensors ORDER BY tap_id").all();
const readFillVolumes = (database: DatabaseExecutor) =>
  database.prepare("SELECT * FROM simulation_fill_volumes ORDER BY fill_id").all();

function assertDefaultSettings(database: DatabaseExecutor): void {
  assert.deepEqual(readSessionSettings(database), [
    { id: 1, inactivity_ms: null, absolute_ms: null, revision: 0, updated_at: epochTimestamp },
  ]);
  assert.deepEqual(readOutboxRetention(database), [
    { id: 1, retention_days: 30, revision: 0, updated_at: epochTimestamp },
  ]);
}

void test("a new database holds the whole current schema", (context) => {
  const path = makeDatabasePath(context);
  const database = openDatabase(path);

  try {
    assert.equal(database.pragma<number>("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.deepEqual(
      database
        .prepare<[], SchemaObjectRow>(
          `SELECT type, name
           FROM sqlite_schema
           WHERE name NOT LIKE 'sqlite_%'
           ORDER BY type, name`,
        )
        .all(),
      [
        { type: "index", name: "idx_activity_log_occurred_at" },
        { type: "index", name: "idx_admin_idempotency_expiry" },
        { type: "index", name: "idx_beverage_source_recipe_snapshots_beverage" },
        { type: "index", name: "idx_beverage_source_recipe_snapshots_linked" },
        { type: "index", name: "idx_beverage_tastings_fill" },
        { type: "index", name: "idx_beverage_tastings_latest" },
        { type: "index", name: "idx_brewfather_candidate_cache_account_status" },
        { type: "index", name: "idx_connection_log_recent" },
        { type: "index", name: "idx_custom_recipe_ingredients_recipe" },
        { type: "index", name: "idx_custom_recipe_steps_recipe" },
        { type: "index", name: "idx_deletion_audit_deleted_at" },
        { type: "index", name: "idx_detector_arbitration_groups_name_ci" },
        { type: "index", name: "idx_detector_arbitration_members_group_id" },
        { type: "index", name: "idx_fills_active_keg" },
        { type: "index", name: "idx_fills_beverage_id" },
        { type: "index", name: "idx_fills_keg_id" },
        { type: "index", name: "idx_fills_on_deck_order" },
        { type: "index", name: "idx_health_incident_transitions_incident_occurred" },
        { type: "index", name: "idx_health_incidents_open_equipment_check" },
        { type: "index", name: "idx_health_incidents_open_tap_check" },
        { type: "index", name: "idx_health_incidents_resolved_at" },
        { type: "index", name: "idx_health_incidents_tap_opened" },
        { type: "index", name: "idx_health_leak_samples_tap_time" },
        { type: "index", name: "idx_judging_discussion_active" },
        { type: "index", name: "idx_judging_evaluations_history" },
        { type: "index", name: "idx_judging_evaluations_party" },
        { type: "index", name: "idx_judging_events_party" },
        { type: "index", name: "idx_keg_maintenance_keg_recorded" },
        { type: "index", name: "idx_keg_tare_history_keg_recorded" },
        { type: "index", name: "idx_outbound_deliveries_destination_state" },
        { type: "index", name: "idx_outbound_deliveries_due" },
        { type: "index", name: "idx_outbound_destination_configs_destination" },
        { type: "index", name: "idx_outbound_destination_profiles_connectivity" },
        { type: "index", name: "idx_outbound_destination_subscriptions_event" },
        { type: "index", name: "idx_outbound_events_created_at" },
        { type: "index", name: "idx_outbound_events_type_coalescing" },
        { type: "index", name: "idx_pours_epoch_completed" },
        { type: "index", name: "idx_pours_fill_completed_at" },
        { type: "index", name: "idx_pours_fill_id" },
        { type: "index", name: "idx_pours_tap_completed_at" },
        { type: "index", name: "idx_signal_mappings_equipment" },
        { type: "index", name: "idx_signal_mappings_tap" },
        { type: "index", name: "idx_tap_assignment_lifecycles_active_fill" },
        { type: "index", name: "idx_tap_assignment_lifecycles_active_tap" },
        { type: "index", name: "idx_tap_assignment_lifecycles_fill_id" },
        { type: "index", name: "idx_tap_assignment_lifecycles_tap_id" },
        { type: "index", name: "idx_tap_assignments_fill_assigned_at" },
        { type: "index", name: "idx_tap_line_maintenance_records_tap_performed_id" },
        { type: "index", name: "idx_tap_telemetry_authority_source" },
        { type: "index", name: "idx_tap_telemetry_inputs_source" },
        { type: "index", name: "idx_tap_wars_one_published_completed" },
        { type: "index", name: "idx_tap_wars_one_unfinished" },
        { type: "index", name: "idx_taps_tap_number" },
        { type: "index", name: "idx_tasting_answers_participant" },
        { type: "index", name: "idx_tasting_credentials_expiry" },
        { type: "index", name: "idx_tasting_participants_guest" },
        { type: "index", name: "idx_tasting_participants_host" },
        { type: "index", name: "idx_tasting_parties_beverage" },
        { type: "index", name: "idx_tasting_parties_fill" },
        { type: "index", name: "idx_tasting_parties_link" },
        { type: "index", name: "idx_tasting_parties_one_open" },
        { type: "index", name: "idx_tasting_parties_one_open_off_tap" },
        { type: "index", name: "idx_tasting_parties_pending_review" },
        { type: "index", name: "idx_telemetry_epoch_samples_epoch_time" },
        { type: "index", name: "idx_telemetry_epochs_assignment_id" },
        { type: "index", name: "idx_telemetry_epochs_fill_id" },
        { type: "index", name: "idx_telemetry_epochs_open_tap" },
        { type: "index", name: "idx_telemetry_epochs_started_at" },
        { type: "index", name: "idx_telemetry_measurements_created_at" },
        { type: "index", name: "idx_telemetry_measurements_tap_measured" },
        { type: "index", name: "idx_telemetry_receipts_client_identity" },
        { type: "index", name: "idx_telemetry_receipts_fallback_identity" },
        { type: "index", name: "idx_telemetry_receipts_processed_at" },
        { type: "index", name: "idx_telemetry_rollups_daily_bucket" },
        { type: "index", name: "idx_telemetry_rollups_hourly_bucket" },
        { type: "index", name: "idx_telemetry_source_tap_readings_tap" },
        { type: "index", name: "idx_telemetry_source_tap_status_tap" },
        { type: "index", name: "idx_telemetry_sources_current_machine_key" },
        { type: "table", name: "activity_log" },
        { type: "table", name: "activity_retention" },
        { type: "table", name: "admin_credentials" },
        { type: "table", name: "admin_idempotency" },
        { type: "table", name: "admin_sessions" },
        { type: "table", name: "auth_session_settings" },
        { type: "table", name: "beverage_brewing" },
        { type: "table", name: "beverage_pour_settings" },
        { type: "table", name: "beverage_sensory_overrides" },
        { type: "table", name: "beverage_settings" },
        { type: "table", name: "beverage_source_recipe_snapshots" },
        { type: "table", name: "beverage_tasting_axes" },
        { type: "table", name: "beverage_tasting_styles" },
        { type: "table", name: "beverage_tasting_words" },
        { type: "table", name: "beverage_tastings" },
        { type: "table", name: "beverages" },
        { type: "table", name: "bottom_line_settings" },
        { type: "table", name: "brewfather_accounts" },
        { type: "table", name: "brewfather_beverage_links" },
        { type: "table", name: "brewfather_candidate_cache" },
        { type: "table", name: "brewfather_presentation_overrides" },
        { type: "table", name: "brewfather_source_profiles" },
        { type: "table", name: "connection_log" },
        { type: "table", name: "connections" },
        { type: "table", name: "custom_beverage_profiles" },
        { type: "table", name: "custom_recipe_ingredients" },
        { type: "table", name: "custom_recipe_steps" },
        { type: "table", name: "custom_recipes" },
        { type: "table", name: "deletion_audit" },
        { type: "table", name: "detector_arbitration_groups" },
        { type: "table", name: "detector_arbitration_members" },
        { type: "table", name: "detector_global_config" },
        { type: "table", name: "detector_tap_overrides" },
        { type: "table", name: "display_settings" },
        { type: "table", name: "encrypted_secrets" },
        { type: "table", name: "equipment" },
        { type: "table", name: "equipment_alerts" },
        { type: "table", name: "equipment_readings" },
        { type: "table", name: "fill_display_preferences" },
        { type: "table", name: "fill_mystery" },
        { type: "table", name: "fill_notices" },
        { type: "table", name: "fill_ratings" },
        { type: "table", name: "fill_settings" },
        { type: "table", name: "fills" },
        { type: "table", name: "forecast_settings" },
        { type: "table", name: "health_check_state" },
        { type: "table", name: "health_global_config" },
        { type: "table", name: "health_incident_transitions" },
        { type: "table", name: "health_incidents" },
        { type: "table", name: "health_leak_samples" },
        { type: "table", name: "health_tap_overrides" },
        { type: "table", name: "health_threshold_global_config" },
        { type: "table", name: "health_threshold_tap_overrides" },
        { type: "table", name: "judging_discussion_responses" },
        { type: "table", name: "judging_discussion_rounds" },
        { type: "table", name: "judging_evaluation_revisions" },
        { type: "table", name: "judging_evaluations" },
        { type: "table", name: "judging_events" },
        { type: "table", name: "judging_party_publications" },
        { type: "table", name: "judging_story_publications" },
        { type: "table", name: "keg_maintenance_records" },
        { type: "table", name: "keg_tare_history" },
        { type: "table", name: "kegs" },
        { type: "table", name: "known_browsers" },
        { type: "table", name: "login_throttle" },
        { type: "table", name: "machine_api_keys" },
        { type: "table", name: "outbound_deliveries" },
        { type: "table", name: "outbound_destination_configs" },
        { type: "table", name: "outbound_destination_profiles" },
        { type: "table", name: "outbound_destination_subscriptions" },
        { type: "table", name: "outbound_destination_versions" },
        { type: "table", name: "outbound_destinations" },
        { type: "table", name: "outbound_events" },
        { type: "table", name: "outbox_degradation" },
        { type: "table", name: "outbox_overflow_incidents" },
        { type: "table", name: "outbox_retention" },
        { type: "table", name: "party_judging_sessions" },
        { type: "table", name: "pours" },
        { type: "table", name: "read_clients" },
        { type: "table", name: "schema_migrations" },
        { type: "table", name: "secret_rotation_state" },
        { type: "table", name: "sign_in_failures" },
        { type: "table", name: "signal_inputs" },
        { type: "table", name: "signal_mappings" },
        { type: "table", name: "signal_polls" },
        { type: "table", name: "simulation_fill_volumes" },
        { type: "table", name: "simulation_sensors" },
        { type: "table", name: "simulation_settings" },
        { type: "table", name: "tap_assignment_lifecycles" },
        { type: "table", name: "tap_card_display_overrides" },
        { type: "table", name: "tap_card_display_settings" },
        { type: "table", name: "tap_line_maintenance_records" },
        { type: "table", name: "tap_telemetry_authority" },
        { type: "table", name: "tap_telemetry_inputs" },
        { type: "table", name: "tap_war_competitors" },
        { type: "table", name: "tap_wars" },
        { type: "table", name: "taps" },
        { type: "table", name: "tasting_participant_credentials" },
        { type: "table", name: "tasting_parties" },
        { type: "table", name: "tasting_party_answers" },
        { type: "table", name: "tasting_party_participants" },
        { type: "table", name: "tasting_settings" },
        { type: "table", name: "telemetry_epoch_flow_state" },
        { type: "table", name: "telemetry_epoch_samples" },
        { type: "table", name: "telemetry_epoch_state" },
        { type: "table", name: "telemetry_epochs" },
        { type: "table", name: "telemetry_ingest_receipts" },
        { type: "table", name: "telemetry_measurements" },
        { type: "table", name: "telemetry_readings" },
        { type: "table", name: "telemetry_rollup_settings" },
        { type: "table", name: "telemetry_rollups_daily" },
        { type: "table", name: "telemetry_rollups_hourly" },
        { type: "table", name: "telemetry_settings" },
        { type: "table", name: "telemetry_source_tap_readings" },
        { type: "table", name: "telemetry_source_tap_status" },
        { type: "table", name: "telemetry_sources" },
        { type: "trigger", name: "judging_publications_immutable" },
        { type: "trigger", name: "judging_revisions_immutable" },
        { type: "trigger", name: "trg_activity_log_no_update" },
        { type: "trigger", name: "trg_deletion_audit_no_delete" },
        { type: "trigger", name: "trg_deletion_audit_no_update" },
        { type: "trigger", name: "trg_health_incident_transitions_no_update" },
        { type: "trigger", name: "trg_keg_maintenance_records_no_update" },
        { type: "trigger", name: "trg_keg_tare_history_no_update" },
        { type: "trigger", name: "trg_outbound_destination_configs_no_update" },
        { type: "trigger", name: "trg_outbound_destination_subscriptions_no_update" },
        { type: "trigger", name: "trg_outbound_destination_versions_no_update" },
        { type: "trigger", name: "trg_outbox_overflow_incidents_no_delete" },
        { type: "trigger", name: "trg_outbox_overflow_incidents_no_insert" },
        { type: "trigger", name: "trg_pours_no_update" },
        { type: "trigger", name: "trg_tap_assignment_lifecycles_immutable_fields" },
        { type: "trigger", name: "trg_tap_assignment_lifecycles_no_open_reason" },
        { type: "trigger", name: "trg_tap_assignment_lifecycles_no_update_closed" },
        { type: "trigger", name: "trg_tap_line_maintenance_records_no_update" },
        { type: "trigger", name: "trg_tap_telemetry_authority_no_disabled_insert" },
        { type: "trigger", name: "trg_tap_telemetry_authority_no_disabled_update" },
        { type: "trigger", name: "trg_tap_telemetry_inputs_no_disabled_insert" },
        { type: "trigger", name: "trg_tap_war_competitors_identity_immutable" },
        { type: "trigger", name: "trg_tap_war_competitors_no_delete" },
        { type: "trigger", name: "trg_tap_war_final_votes_guard" },
        { type: "trigger", name: "trg_tap_war_votes_guard" },
        { type: "trigger", name: "trg_tap_wars_completed_immutable" },
        { type: "trigger", name: "trg_tap_wars_completion_guard" },
        { type: "trigger", name: "trg_tap_wars_no_delete" },
        { type: "trigger", name: "trg_taps_first_used_at_monotonic" },
        { type: "trigger", name: "trg_taps_no_delete_if_used" },
        { type: "trigger", name: "trg_telemetry_assignment_delete_context" },
        { type: "trigger", name: "trg_telemetry_epochs_close_once" },
        { type: "trigger", name: "trg_telemetry_fill_delete_context" },
        { type: "trigger", name: "trg_telemetry_measurements_no_update" },
        { type: "trigger", name: "trg_telemetry_measurements_validate_attribution" },
        { type: "trigger", name: "trg_telemetry_readings_no_update" },
        { type: "trigger", name: "trg_telemetry_receipts_no_update" },
        { type: "trigger", name: "trg_telemetry_source_tap_status_validate_insert" },
        { type: "trigger", name: "trg_telemetry_source_tap_status_validate_update" },
        { type: "trigger", name: "trg_telemetry_sources_disabled_immutable" },
        { type: "trigger", name: "trg_telemetry_sources_disabled_no_delete" },
        { type: "trigger", name: "trg_telemetry_sources_no_disable_with_authority" },
        { type: "trigger", name: "trg_telemetry_sources_no_disable_with_input" },
      ],
    );
    const ledger = database
      .prepare<[], LedgerRow>(
        "SELECT version, name, applied_at FROM schema_migrations ORDER BY version",
      )
      .all();
    assert.deepEqual(
      ledger.map(({ version, name }) => ({ version, name })),
      [
        { version: 1, name: "starting-schema" },
        { version: 2, name: "beverage-tastings" },
        { version: 3, name: "tasting-guidance" },
        { version: 4, name: "tasting-parties" },
        { version: 5, name: "tasting-party-comparisons" },
        { version: 6, name: "tasting-visibility-and-off-tap-parties" },
        { version: 7, name: "activities-and-judging" },
        { version: 8, name: "independent-judging-publications" },
        { version: 9, name: "open-connector-signal-bindings" },
        { version: 10, name: "admin-idempotency" },
        { version: 11, name: "tap-display-order" },
        { version: 12, name: "tastings-with-several-beers" },
      ],
    );
    assert.match(ledger[0]!.applied_at, /^\d{4}-\d{2}-\d{2}T.*Z$/u);
  } finally {
    database.close();
  }

  // A second start changes nothing.
  const before = readFileSync(path);
  openDatabase(path).close();
  assert.deepEqual(readFileSync(path), before);
});

void test("an in-memory database bootstraps the same schema", () => {
  const database = openDatabase(":memory:");

  try {
    assert.equal(database.pragma<number>("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.equal(
      database
        .prepare<[], SchemaObjectRow>(
          "SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
        )
        .all().length,
      237,
    );
    assert.equal(
      database
        .prepare<[], { readonly count: number }>("SELECT count(*) AS count FROM schema_migrations")
        .get()?.count,
      CURRENT_SCHEMA_VERSION,
    );
  } finally {
    database.close();
  }
});

void test("outbound destination constraints preserve immutable configuration boundaries", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO outbound_destinations (id, label, enabled, created_at, updated_at)
      VALUES ('destination-1', 'Destination', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO outbound_destination_versions (id, destination_id, version_number, created_at)
      VALUES ('version-1', 'destination-1', 1, '2026-01-01T00:00:00.000Z');
      INSERT INTO outbound_destination_configs
        (version_id, destination_id, transport_kind, safe_summary, config_json, created_at)
      VALUES ('version-1', 'destination-1', 'webhook', 'safe', '{"endpoint":"https://example.test"}', '2026-01-01T00:00:00.000Z');
      INSERT INTO outbound_destination_profiles
        (destination_id, transport_kind, required, current_version_id, created_at, updated_at)
      VALUES ('destination-1', 'webhook', 1, 'version-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    assert.throws(
      () =>
        database
          .prepare<[string]>("UPDATE outbound_destination_configs SET safe_summary = ?")
          .run("changed"),
      /immutable/,
    );
    // An event type this build doesn't know is fine; the code decides, not the table.
    database.execute(`
      INSERT INTO outbound_destination_subscriptions (version_id, destination_id, event_type, created_at)
      VALUES ('version-1', 'destination-1', 'keg.cleaned', '2026-01-01T00:00:00.000Z')
    `);
    assert.throws(
      () => database.execute("UPDATE outbound_destination_subscriptions SET created_at = 'x'"),
      /immutable/,
    );
    assert.throws(
      () =>
        database
          .prepare<[string, string, string, string]>(
            "INSERT INTO outbound_destination_subscriptions (version_id, destination_id, event_type, created_at) VALUES (?, ?, ?, ?)",
          )
          .run("version-1", "destination-1", "Unknown event", "2026-01-01T00:00:00.000Z"),
      /CHECK constraint/,
    );
    assert.throws(
      () =>
        database
          .prepare<[string, string, string, string, string, string]>(
            "INSERT INTO outbound_destination_configs (version_id, destination_id, transport_kind, safe_summary, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(
            "version-2",
            "destination-1",
            "webhook",
            "safe",
            "not-json",
            "2026-01-01T00:00:00.000Z",
          ),
      /CHECK constraint/,
    );
  } finally {
    database.close();
  }
});

void test("a Filled Keg's display preferences are checked", () => {
  const database = openDatabase(":memory:");
  try {
    assert.deepEqual(
      database
        .prepare<[], { readonly name: string; readonly type: string }>(
          "SELECT name, type FROM sqlite_schema WHERE name IN ('outbound_deliveries', 'fill_display_preferences') ORDER BY name",
        )
        .all(),
      [
        { name: "fill_display_preferences", type: "table" },
        { name: "outbound_deliveries", type: "table" },
      ],
    );
    assert.deepEqual(
      database
        .prepare<[], { readonly name: string; readonly type: string; readonly notnull: number }>(
          'SELECT name, type, "notnull" AS "notnull" FROM pragma_table_info(\'fill_display_preferences\')',
        )
        .all(),
      [
        { name: "fill_id", type: "TEXT", notnull: 0 },
        { name: "featured", type: "INTEGER", notnull: 1 },
        { name: "updated_at", type: "TEXT", notnull: 1 },
      ],
    );
    assert.throws(
      () =>
        database
          .prepare<[string, number, string]>(
            "INSERT INTO fill_display_preferences (fill_id, featured, updated_at) VALUES (?, ?, ?)",
          )
          .run("missing-fill", 2, "2026-01-01T00:00:00.000Z"),
      /CHECK constraint|FOREIGN KEY constraint failed/,
    );
  } finally {
    database.close();
  }
});

void test("foreign-key enforcement is enabled and rejects an invalid reference", () => {
  const database = openDatabase(":memory:");

  try {
    assert.equal(database.pragma<number>("foreign_keys", { simple: true }), 1);
    database.withTransaction(() => {
      database.execute("CREATE TABLE fk_parent (id INTEGER PRIMARY KEY)");
      database.execute(
        "CREATE TABLE fk_child (parent_id INTEGER NOT NULL REFERENCES fk_parent(id))",
      );
      assert.throws(
        () => database.prepare<[number]>("INSERT INTO fk_child (parent_id) VALUES (?)").run(42),
        /FOREIGN KEY constraint failed/,
      );
      database.execute("DROP TABLE fk_child");
      database.execute("DROP TABLE fk_parent");
    });
  } finally {
    database.close();
  }
});

void test("sign-in and overflow rows are there from the start and immutable guards hold", () => {
  const database = openDatabase(":memory:");
  try {
    assert.deepEqual(
      database
        .prepare<
          [],
          { readonly id: number; readonly generation: number; readonly attempt_count: number }
        >("SELECT id, generation, attempt_count FROM login_throttle")
        .all(),
      [{ id: 1, generation: 0, attempt_count: 0 }],
    );
    assert.equal(
      database
        .prepare<[], { readonly count: number }>(
          "SELECT count(*) AS count FROM outbox_overflow_incidents",
        )
        .get()?.count,
      16,
    );
    assert.equal(
      database
        .prepare<[], { readonly is_catchall: number }>(
          "SELECT is_catchall FROM outbox_overflow_incidents WHERE slot = 15",
        )
        .get()?.is_catchall,
      1,
    );
    assert.throws(
      () =>
        database
          .prepare<[number, number]>(
            "INSERT INTO outbox_overflow_incidents (slot, is_catchall, state, omitted_count) VALUES (?, ?, 'empty', 0)",
          )
          .run(16, 0),
      /rows are fixed/,
    );
  } finally {
    database.close();
  }
});

void test("outbound delivery lease fields reject one-sided stale values", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO outbound_destinations (id, label, enabled, created_at, updated_at)
      VALUES ('dest-1', 'Destination', 1, '2026-08-13T00:00:00Z', '2026-08-13T00:00:00Z');
      INSERT INTO outbound_destination_versions (id, destination_id, version_number, created_at)
      VALUES ('version-1', 'dest-1', 1, '2026-08-13T00:00:00Z');
      INSERT INTO outbound_events
        (id, event_type, schema_version, occurred_at, envelope_json, envelope_bytes, created_at)
      VALUES ('event-1', 'test.event', 1, '2026-08-13T00:00:00Z', '{}', 2, '2026-08-13T00:00:00Z');
    `);
    const insert = database.prepare(
      `INSERT INTO outbound_deliveries
       (id, event_id, destination_id, destination_version_id, state, attempt_count,
        next_attempt_at, lease_owner, lease_expires_at, revision, envelope_bytes,
        created_at, updated_at)
       VALUES (?, 'event-1', 'dest-1', 'version-1', 'pending', 0,
        '2026-08-13T00:00:00Z', ?, ?, 0, 2,
        '2026-08-13T00:00:00Z', '2026-08-13T00:00:00Z')`,
    );
    assert.throws(() => insert.run("delivery-owner-only", "worker-1", null), /CHECK constraint/);
    assert.throws(
      () => insert.run("delivery-expiry-only", null, "2026-08-13T00:01:00Z"),
      /CHECK constraint/,
    );
  } finally {
    database.close();
  }
});

void test("health constraints protect overrides, incidents, samples, and maintenance history", (context) => {
  const path = makeDatabasePath(context);
  const tapId = "33333333-3333-4333-8333-333333333333";
  const incidentId = "44444444-4444-4444-8444-444444444444";
  const secondIncidentId = "55555555-5555-4555-8555-555555555555";
  const transitionId = "66666666-6666-4666-8666-666666666666";
  const maintenanceId = "77777777-7777-4777-8777-777777777777";
  const database = openDatabase(path);
  try {
    database.execute(`
      INSERT INTO taps (id, tap_number, created_at, updated_at)
      VALUES ('${tapId}', 1, '2026-08-15T00:00:00.000Z', '2026-08-15T00:00:00.000Z');
      INSERT INTO health_tap_overrides (tap_id, revision, updated_at)
      VALUES ('${tapId}', 1, '2026-08-15T00:00:00.000Z');
    `);
    assert.throws(
      () =>
        database.execute(
          "UPDATE health_global_config SET low_keg_critical_percent = 21 WHERE id = 1",
        ),
      /CHECK constraint/,
    );
    assert.throws(
      () =>
        database.execute(
          "UPDATE health_global_config SET scale_degraded_after_ms = 1800001 WHERE id = 1",
        ),
      /CHECK constraint/,
    );
    assert.throws(
      () =>
        database.execute(
          `UPDATE health_tap_overrides
           SET low_keg_threshold_percent = 10, low_keg_critical_percent = 11
           WHERE tap_id = '${tapId}'`,
        ),
      /CHECK constraint/,
    );
    assert.throws(
      () => database.execute("UPDATE health_global_config SET low_keg_enabled = 2 WHERE id = 1"),
      /CHECK constraint/,
    );

    database.execute(`
      INSERT INTO health_incidents (
        id, tap_id, check_id, opened_at, current_severity, max_severity,
        open_reason_code, open_evidence_json, revision, updated_at
      ) VALUES (
        '${incidentId}', '${tapId}', 'low_keg', '2026-08-15T00:00:00.000Z', 'warning', 'warning',
        'below_threshold', '{}', 1, '2026-08-15T00:00:00.000Z'
      );
    `);
    assert.throws(
      () =>
        database.execute(`
        INSERT INTO health_incidents (
          id, tap_id, check_id, opened_at, current_severity, max_severity,
          open_reason_code, open_evidence_json, revision, updated_at
        ) VALUES (
          '${secondIncidentId}', '${tapId}', 'low_keg', '2026-08-15T00:01:00.000Z', 'warning', 'warning',
          'below_threshold', '{}', 1, '2026-08-15T00:01:00.000Z'
        )
      `),
      /UNIQUE constraint/,
    );
    assert.throws(
      () =>
        database.execute(
          `UPDATE health_incidents SET acknowledged_at = '2026-08-15T00:02:00.000Z' WHERE id = '${incidentId}'`,
        ),
      /CHECK constraint/,
    );
    assert.throws(
      () =>
        database.execute(
          `UPDATE health_incidents SET by_session_id = 'session-only' WHERE id = '${incidentId}'`,
        ),
      /CHECK constraint/,
    );
    database.execute(`
      UPDATE health_incidents
      SET acknowledged_at = '2026-08-15T00:02:00.000Z', by_session_id = 'session-1', updated_at = '2026-08-15T00:02:00.000Z'
      WHERE id = '${incidentId}';
      INSERT INTO health_incident_transitions (id, incident_id, transition_kind, occurred_at, created_at)
      VALUES ('${transitionId}', '${incidentId}', 'acknowledged', '2026-08-15T00:02:00.000Z', '2026-08-15T00:02:00.000Z');
    `);
    assert.throws(
      () =>
        database.execute(
          `UPDATE health_incident_transitions SET reason_code = 'tampered' WHERE id = '${transitionId}'`,
        ),
      /append-only/,
    );
    database.execute(`
      UPDATE health_incidents SET resolved_at = '2026-08-15T00:03:00.000Z', updated_at = '2026-08-15T00:03:00.000Z' WHERE id = '${incidentId}';
      INSERT INTO health_incidents (
        id, tap_id, check_id, opened_at, current_severity, max_severity,
        open_reason_code, open_evidence_json, revision, updated_at
      ) VALUES (
        '${secondIncidentId}', '${tapId}', 'low_keg', '2026-08-15T00:04:00.000Z', 'critical', 'critical',
        'below_critical_threshold', '{}', 1, '2026-08-15T00:04:00.000Z'
      );
    `);
    assert.throws(
      () =>
        database.execute(`
        INSERT INTO health_leak_samples (tap_id, measurement_id, epoch_id, measured_at_epoch_ms, stabilized_volume_ml, created_at)
        VALUES ('${tapId}', 'bad-measurement-id', '88888888-8888-4888-8888-888888888888', 1, 1, '2026-08-15T00:05:00.000Z')
      `),
      /CHECK constraint/,
    );
    assert.throws(
      () =>
        database.execute(`
        INSERT INTO tap_line_maintenance_records (
          id, tap_id, maintenance_type, performed_at, notes, actor_type, recorded_at
        ) VALUES (
          '${maintenanceId}', '${tapId}', 'line_cleaned', '2026-08-15T00:06:00.000Z', replace(hex(zeroblob(2049)), '00', 'x'), 'operator', '2026-08-15T00:06:00.000Z'
        )
      `),
      /CHECK constraint/,
    );
    database.execute(`
      INSERT INTO tap_line_maintenance_records (
        id, tap_id, maintenance_type, performed_at, notes, actor_type, recorded_at
      ) VALUES (
        '${maintenanceId}', '${tapId}', 'line_cleaned', '2026-08-15T00:06:00.000Z', NULL, 'operator', '2026-08-15T00:06:00.000Z'
      );
    `);
    assert.throws(
      () =>
        database.execute(
          `UPDATE tap_line_maintenance_records SET notes = 'tampered' WHERE id = '${maintenanceId}'`,
        ),
      /append-only/,
    );
  } finally {
    database.close();
  }
});

void test("a new database starts with these settings", () => {
  const database = openDatabase(":memory:");
  const row = (table: string) => {
    const { updated_at: _at, ...values } = database
      .prepare<[], Record<string, unknown>>(`SELECT * FROM ${table}`)
      .get()!;
    return values;
  };
  try {
    assert.deepEqual(row("display_settings"), {
      id: 1,
      revision: 1,
      tapboard_name: "Tapboard",
      theme: "modern_dark",
      font: "system",
      accent: "theme",
      unit_system: "us",
      show_serving_temperature: 0,
      layout_mode: "scroll",
      time_zone: "UTC",
    });
    assert.deepEqual(row("tap_card_display_settings"), {
      id: 1,
      revision: 1,
      show_abv: 1,
      show_ibu: 1,
      show_og: 1,
      show_fg: 1,
      show_srm: 0,
      remaining_mode: "percent",
    });
    assert.deepEqual(row("bottom_line_settings"), {
      id: 1,
      revision: 1,
      show_on_deck: 1,
      show_conditioning: 0,
      show_cold_crashing: 0,
      show_fermenting: 0,
    });
    assert.deepEqual(row("health_global_config"), {
      id: 1,
      revision: 1,
      low_keg_enabled: 1,
      low_keg_threshold_percent: 20,
      low_keg_critical_percent: 5,
      low_keg_fixed_threshold_ml: 0,
      low_keg_settling_ms: 30000,
      low_keg_empty_soon_days: 3,
      scale_availability_enabled: 1,
      scale_degraded_after_ms: 300000,
      scale_active_after_ms: 1800000,
      suspected_leak_enabled: 0,
      suspected_leak_loss_threshold_ml: 236.5882365,
      suspected_leak_window_ms: 900000,
      suspected_leak_pour_grace_ms: 120000,
      suspected_leak_settling_ms: 600000,
      suspected_leak_reset_movement_ml: 946.352946,
      suspected_leak_max_samples: 64,
      slow_leak_enabled: 1,
      serving_temperature_enabled: 0,
      serving_temperature_normal_min_c: 1.1111111111111112,
      serving_temperature_normal_max_c: 5.555555555555555,
      serving_temperature_critical_min_c: -1.1111111111111112,
      serving_temperature_critical_max_c: 10,
      serving_temperature_duration_ms: 900000,
      line_cleaning_due_enabled: 0,
      line_cleaning_due_interval_days: 14,
      line_cleaning_due_critical_grace_days: 7,
    });
  } finally {
    database.close();
  }
});

void test("a database from before the starting schema is refused, and its file isn't touched", async (context) => {
  // Version 1 meant something else then; its name in the ledger tells them apart.
  for (const [version, reason] of [
    [1, /migration ledger is inconsistent/],
    [45, /schema version is not supported by this application/],
  ] as const) {
    await context.test(`version ${version}`, (subcontext) => {
      const path = makeDatabasePath(subcontext);
      withFixture(path, (database) => {
        database.exec("PRAGMA journal_mode = WAL");
        seedLedger(
          database,
          Array.from({ length: version }, (_, index) => [
            index + 1,
            index === 0 ? "foundation-schema" : `old-${index + 1}`,
          ]),
        );
        database.exec(`PRAGMA user_version = ${version}`);
      });
      const before = readFileSync(path);
      assert.throws(() => openDatabase(path), reason);
      assert.deepEqual(readFileSync(path), before);
      assert.deepEqual(readdirSync(dirname(path)), [basename(path)]);
    });
  }
});

void test("a database that isn't exactly the schema is refused, and its file isn't touched", async (context) => {
  for (const [name, sql, reason] of [
    [
      "missing trigger",
      "DROP TRIGGER trg_health_incident_transitions_no_update",
      /trigger trg_health_incident_transitions_no_update is missing or invalid/,
    ],
    [
      "missing index",
      "DROP INDEX idx_fills_active_keg",
      /index idx_fills_active_keg is missing or invalid/,
    ],
    [
      "missing table",
      "DROP TABLE simulation_fill_volumes",
      /table simulation_fill_volumes is missing or invalid/,
    ],
    [
      "same columns with a weaker check",
      `DROP TABLE outbox_retention;
       CREATE TABLE outbox_retention (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         retention_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 3650),
         revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
         updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'
       );
       INSERT INTO outbox_retention (id) VALUES (1)`,
      /table outbox_retention is missing or invalid/,
    ],
    ["extra column", "ALTER TABLE taps ADD COLUMN extra TEXT", /table taps is missing or invalid/],
    ["extra table", "CREATE TABLE aaa_unexpected (id INTEGER)", /unexpected schema objects/],
    [
      "missing settings row",
      "DELETE FROM telemetry_settings",
      /required telemetry_settings state is missing/,
    ],
    [
      "missing Simulation row",
      "DELETE FROM simulation_settings",
      /required simulation_settings state is missing/,
    ],
  ] as const) {
    await context.test(name, (subcontext) => {
      const path = makeDatabasePath(subcontext);
      openDatabase(path).close();
      withFixture(path, (database) => database.exec(sql));
      const before = readFileSync(path);
      assert.throws(() => openDatabase(path), reason);
      assert.deepEqual(readFileSync(path), before);
    });
  }
});

void test("the next migration upgrades the current database and keeps its rows, or changes nothing", (context) => {
  const path = makeDatabasePath(context);
  const original = openDatabase(path);
  seedFill(original);
  original.close();
  const next: MigrationDefinition = {
    version: CURRENT_SCHEMA_VERSION + 1,
    name: "cellar",
    apply(database) {
      database.execute(`
        ALTER TABLE kegs ADD COLUMN cellar TEXT;
        CREATE TABLE cellar_settings (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL);
        INSERT INTO cellar_settings VALUES (1, 'Basement');
      `);
      return undefined;
    },
  };
  const failing: MigrationDefinition = {
    ...next,
    apply(database) {
      next.apply(database);
      throw new Error("disk full");
    },
  };
  /** Fine on an empty database, but on one with kegs it loses a row that must be there. */
  const wrong: MigrationDefinition = {
    ...next,
    apply(database) {
      next.apply(database);
      database.execute("DELETE FROM telemetry_settings WHERE EXISTS (SELECT 1 FROM kegs)");
      return undefined;
    },
  };
  const before = readFileSync(path);
  assert.throws(() => openDatabase(path, { migrations: [...MIGRATIONS, failing] }), /disk full/);
  assert.throws(
    () => openDatabase(path, { migrations: [...MIGRATIONS, wrong] }),
    /required telemetry_settings state is missing/,
  );
  openDatabase(path).close();
  assert.deepEqual(readFileSync(path), before);

  const migrations = [...MIGRATIONS, next];
  for (const start of ["upgrade", "restart"]) {
    const database = openDatabase(path, { migrations });
    try {
      assert.equal(database.pragma<number>("user_version", { simple: true }), next.version, start);
      assert.deepEqual(database.prepare("SELECT id, keg_number, cellar FROM kegs").all(), [
        { id: ids.keg, keg_number: 1, cellar: null },
      ]);
      assert.deepEqual(database.prepare("SELECT id FROM fills").all(), [{ id: ids.fill }]);
      assert.deepEqual(database.prepare("SELECT * FROM cellar_settings").all(), [
        { id: 1, name: "Basement" },
      ]);
    } finally {
      database.close();
    }
  }
  // An application that only knows the shipped migrations refuses it.
  assert.throws(() => openDatabase(path), /schema version is not supported by this application/);
});

void test("migration definitions must be contiguous with nonempty unique names", async (context) => {
  const invalidSets: readonly (readonly MigrationDefinition[])[] = [
    [{ version: 2, name: "starts-late", apply: () => undefined }],
    [{ version: 1, name: "   ", apply: () => undefined }],
    [
      { version: 1, name: "ok-1", apply: () => undefined },
      { version: 3, name: "gap", apply: () => undefined },
    ],
    [
      { version: 1, name: "duplicate-version", apply: () => undefined },
      { version: 1, name: "duplicate-version-2", apply: () => undefined },
    ],
    [
      { version: 1, name: "duplicate-name", apply: () => undefined },
      { version: 2, name: "duplicate-name", apply: () => undefined },
    ],
  ];

  for (const [index, migrations] of invalidSets.entries()) {
    await context.test(`invalid definition set ${index + 1}`, (subcontext) => {
      const path = makeDatabasePath(subcontext);
      assert.throws(() => openDatabase(path, { migrations }), /Database migration/);
      withFixture(path, (database) => {
        assert.equal(readUserVersion(database), 0);
        assert.deepEqual(readSchemaObjects(database), []);
      });
    });
  }
});

void test("a nonempty version 0 database is rejected without adoption or mutation", (context) => {
  const path = makeDatabasePath(context);
  withFixture(path, (database) => database.exec("CREATE TABLE unknown_table (id INTEGER)"));

  assert.throws(() => openDatabase(path), /version 0 database is not empty/);

  withFixture(path, (database) => {
    assert.equal(readUserVersion(database), 0);
    assert.deepEqual(readSchemaObjects(database), [{ type: "table", name: "unknown_table" }]);
  });
});

void test("migration ledger inconsistencies fail closed", async (context) => {
  const cases = [
    {
      name: "missing ledger",
      userVersion: 1,
      rows: undefined,
      migrations: [FOUNDATION],
    },
    {
      name: "mismatched name",
      userVersion: 1,
      rows: [[1, "not-the-foundation-migration"]] as const,
      migrations: [FOUNDATION],
    },
    {
      name: "gapped ledger",
      userVersion: 3,
      rows: [
        [1, FOUNDATION.name],
        [3, "third"],
      ] as const,
      migrations: [
        FOUNDATION,
        { version: 2, name: "second", apply: () => undefined },
        { version: 3, name: "third", apply: () => undefined },
      ],
    },
    {
      name: "extra ledger row",
      userVersion: 1,
      rows: [
        [1, FOUNDATION.name],
        [2, "extra"],
      ] as const,
      migrations: [FOUNDATION],
    },
  ] as const;

  for (const fixture of cases) {
    await context.test(fixture.name, (subcontext) => {
      const path = makeDatabasePath(subcontext);
      withFixture(path, (database) => {
        if (fixture.rows !== undefined) {
          seedLedger(database, fixture.rows);
        }
        database.exec(`PRAGMA user_version = ${fixture.userVersion}`);
      });

      assert.throws(
        () => openDatabase(path, { migrations: fixture.migrations }),
        /migration ledger/,
      );

      withFixture(path, (database) => {
        assert.equal(readUserVersion(database), fixture.userVersion);
        if (fixture.rows === undefined) {
          assert.deepEqual(readSchemaObjects(database), []);
        } else {
          assert.deepEqual(
            readLedger(database).map(({ version, name }) => ({ version, name })),
            fixture.rows.map(([version, name]) => ({ version, name })),
          );
        }
      });
    });
  }
});

void test("unexpected objects in a current schema are rejected without repair", (context) => {
  const path = makeDatabasePath(context);
  withFixture(path, (database) => {
    seedLedger(database, [[1, FOUNDATION.name]]);
    database.exec("CREATE TABLE unexpected_table (id INTEGER); PRAGMA user_version = 1");
  });

  assert.throws(
    () => openDatabase(path, { migrations: [FOUNDATION] }),
    /unexpected schema objects/,
  );

  withFixture(path, (database) => {
    assert.equal(readUserVersion(database), 1);
    assert.deepEqual(readSchemaObjects(database), [
      { type: "table", name: "schema_migrations" },
      { type: "table", name: "unexpected_table" },
    ]);
  });
});

void test("an invalid v1 schema is rejected before a pending migration can mutate it", (context) => {
  const path = makeDatabasePath(context);
  withFixture(path, (database) => {
    seedLedger(database, [[1, FOUNDATION.name]]);
    database.exec("CREATE TABLE unexpected_table (id INTEGER); PRAGMA user_version = 1");
  });

  let pendingMigrationCalled = false;
  const migrations: readonly MigrationDefinition[] = [
    FOUNDATION,
    {
      version: 2,
      name: "must-not-run",
      apply(database) {
        pendingMigrationCalled = true;
        database.execute("CREATE TABLE pending_migration_table (id INTEGER)");
        return undefined;
      },
    },
  ];

  assert.throws(() => openDatabase(path, { migrations }), /unexpected schema objects/);
  assert.equal(pendingMigrationCalled, false);

  withFixture(path, (database) => {
    database.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    try {
      assert.equal(readUserVersion(database), 1);
      assert.deepEqual(readSchemaObjects(database), [
        { type: "table", name: "schema_migrations" },
        { type: "table", name: "unexpected_table" },
      ]);
      assert.deepEqual(
        readLedger(database).map(({ version, name }) => ({ version, name })),
        [{ version: 1, name: FOUNDATION.name }],
      );
    } finally {
      database.exec("ROLLBACK");
    }
  });
});

void test("an invalid current ledger structure is rejected", (context) => {
  const path = makeDatabasePath(context);
  withFixture(path, (database) => {
    database.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations VALUES (1, '${FOUNDATION.name}', 'now');
      PRAGMA user_version = 1;
    `);
  });

  assert.throws(
    () => openDatabase(path, { migrations: [FOUNDATION] }),
    /schema_migrations is missing or invalid/,
  );
});

void test("text resembling the canonical CHECK constraint does not validate fake DDL", (context) => {
  const path = makeDatabasePath(context);
  withFixture(path, (database) => {
    database.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL CHECK ('check(version>0)' <> '')
      );
      INSERT INTO schema_migrations VALUES (1, '${FOUNDATION.name}', 'now');
      PRAGMA user_version = 1;
    `);
  });

  assert.throws(
    () => openDatabase(path, { migrations: [FOUNDATION] }),
    /schema_migrations is missing or invalid/,
  );

  withFixture(path, (database) => {
    assert.equal(readUserVersion(database), 1);
    assert.equal(readLedger(database).length, 1);
  });
});

void test("a failed migration rolls back its DDL, ledger row, and version", (context) => {
  const path = makeDatabasePath(context);
  openDatabase(path, { migrations: [FOUNDATION] }).close();

  const failingMigrations: readonly MigrationDefinition[] = [
    FOUNDATION,
    {
      version: 2,
      name: "injected-failure",
      apply(database) {
        database.execute("CREATE TABLE migration_should_rollback (id INTEGER)");
        throw new Error("injected migration failure");
      },
    },
  ];

  assert.throws(
    () => openDatabase(path, { migrations: failingMigrations }),
    /injected migration failure/,
  );

  withFixture(path, (database) => {
    assert.equal(readUserVersion(database), 1);
    assert.deepEqual(readSchemaObjects(database), [{ type: "table", name: "schema_migrations" }]);
    assert.equal(readLedger(database).length, 1);
  });
});

void test("Promise-like migration results roll back without advancing schema state", async (context) => {
  assert.equal(asyncMigrationApplyIsAssignable, false);

  const cases = [
    {
      name: "Promise",
      makeResult: () => Promise.resolve(undefined),
    },
    {
      name: "custom thenable",
      makeResult: () => ({ then() {} }),
    },
  ] as const;

  for (const fixture of cases) {
    await context.test(fixture.name, (subcontext) => {
      const path = makeDatabasePath(subcontext);
      openDatabase(path, { migrations: [FOUNDATION] }).close();

      const unsafeApply = ((database: DatabaseExecutor): unknown => {
        database.execute("CREATE TABLE asynchronous_migration_table (id INTEGER)");
        return fixture.makeResult();
      }) as MigrationDefinition["apply"];
      const migrations: readonly MigrationDefinition[] = [
        FOUNDATION,
        { version: 2, name: `unsafe-${fixture.name}`, apply: unsafeApply },
      ];

      assert.throws(
        () => openDatabase(path, { migrations }),
        /migrations must complete synchronously/,
      );

      withFixture(path, (database) => {
        database.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
        try {
          assert.equal(readUserVersion(database), 1);
          assert.deepEqual(readSchemaObjects(database), [
            { type: "table", name: "schema_migrations" },
          ]);
          assert.deepEqual(
            readLedger(database).map(({ version, name }) => ({ version, name })),
            [{ version: 1, name: FOUNDATION.name }],
          );
        } finally {
          database.exec("ROLLBACK");
        }
      });
    });
  }
});

void test("transactions commit their synchronous work", () => {
  const database = openDatabase(":memory:");
  try {
    createTransactionTable(database);
    const result = database.withTransaction(() => {
      database.prepare<[string]>("INSERT INTO transaction_probe (value) VALUES (?)").run("kept");
      return 42;
    });

    assert.equal(result, 42);
    assert.deepEqual(readTransactionValues(database), ["kept"]);
  } finally {
    database.close();
  }
});

void test("a synchronous transaction failure rolls back", () => {
  const database = openDatabase(":memory:");
  try {
    createTransactionTable(database);
    assert.throws(
      () =>
        database.withTransaction(() => {
          database
            .prepare<[string]>("INSERT INTO transaction_probe (value) VALUES (?)")
            .run("rolled back");
          throw new Error("stop transaction");
        }),
      /stop transaction/,
    );
    assert.deepEqual(readTransactionValues(database), []);
  } finally {
    database.close();
  }
});

void test("Promise-like transaction results are rejected before commit and rolled back", () => {
  const database = openDatabase(":memory:");
  try {
    createTransactionTable(database);
    const maliciousCallback = (() => {
      database
        .prepare<[string]>("INSERT INTO transaction_probe (value) VALUES (?)")
        .run("rolled back");
      return Promise.resolve(1);
    }) as unknown as () => number;

    assert.throws(
      () => database.withTransaction(maliciousCallback),
      /transactions must complete synchronously/,
    );
    assert.deepEqual(readTransactionValues(database), []);
  } finally {
    database.close();
  }
});

void test("thenable transaction results are rejected before commit and rolled back", () => {
  const database = openDatabase(":memory:");
  try {
    createTransactionTable(database);
    const maliciousCallback = (() => {
      database
        .prepare<[string]>("INSERT INTO transaction_probe (value) VALUES (?)")
        .run("rolled back");
      return { then() {} };
    }) as unknown as () => number;

    assert.throws(
      () => database.withTransaction(maliciousCallback),
      /transactions must complete synchronously/,
    );
    assert.deepEqual(readTransactionValues(database), []);
  } finally {
    database.close();
  }
});

void test("nested transactions use savepoints so an inner rollback can be isolated", () => {
  const database = openDatabase(":memory:");
  try {
    createTransactionTable(database);
    const insert = database.prepare<[string]>("INSERT INTO transaction_probe (value) VALUES (?)");

    database.withTransaction(() => {
      insert.run("outer-before");
      assert.throws(
        () =>
          database.withTransaction(() => {
            insert.run("inner-rolled-back");
            throw new Error("inner failure");
          }),
        /inner failure/,
      );
      insert.run("outer-after");
    });

    assert.deepEqual(readTransactionValues(database), ["outer-before", "outer-after"]);
  } finally {
    database.close();
  }
});

void test("close is idempotent and later database use is rejected", () => {
  const database = openDatabase(":memory:");
  assert.equal(database.isOpen, true);

  database.close();
  database.close();

  assert.equal(database.isOpen, false);
  assert.throws(() => database.pragma("user_version"), /connection is closed/);
  assert.throws(() => database.execute("SELECT 1"), /connection is closed/);
});

void test("kegs schema enforces uniqueness, capacity, tare, and lifecycle constraints", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 1, 'Keg 1', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Duplicate keg_number rejected
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
          VALUES ('22222222-2222-4222-8222-222222222222', 1, 'Duplicate Keg', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /UNIQUE constraint failed: kegs\.keg_number/,
    );

    // Negative capacity rejected
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
          VALUES ('33333333-3333-4333-8333-333333333333', 2, 'Keg 2', 0, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /CHECK constraint failed/,
    );

    // Negative tare rejected
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
          VALUES ('44444444-4444-4444-8444-444444444444', 3, 'Keg 3', 19000, -1, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /CHECK constraint failed/,
    );

    // Invalid is_active rejected
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
          VALUES ('55555555-5555-4555-8555-555555555555', 4, 'Keg 4', 19000, 4200, 2, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /CHECK constraint failed/,
    );
  } finally {
    database.close();
  }
});

void test("keg tare history and maintenance records are append-only and cascade on keg deletion", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 1, 'Keg 1', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO keg_tare_history (id, keg_id, previous_tare_g, new_tare_g, recorded_at, reason, actor_type, actor_id)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', NULL, 4200, '2026-08-14T00:00:00.000Z', 'initial', 'admin', 'admin-1');
      INSERT INTO keg_maintenance_records (id, keg_id, maintenance_type, notes, recorded_at, actor_type, actor_id)
      VALUES ('bbbbbbbb-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'deep_clean', 'clean notes', '2026-08-14T00:00:00.000Z', 'admin', 'admin-1');
    `);

    // Updates to tare history are blocked by trigger
    assert.throws(
      () =>
        database.execute(
          "UPDATE keg_tare_history SET new_tare_g = 5000 WHERE id = 'aaaaaaaa-1111-4111-8111-111111111111'",
        ),
      /keg_tare_history is append-only/,
    );

    // Updates to maintenance records are blocked by trigger
    assert.throws(
      () =>
        database.execute(
          "UPDATE keg_maintenance_records SET notes = 'tampered' WHERE id = 'bbbbbbbb-1111-4111-8111-111111111111'",
        ),
      /keg_maintenance_records is append-only/,
    );

    // Deleting keg cascades to tare history and maintenance records
    database.execute("DELETE FROM kegs WHERE id = '11111111-1111-4111-8111-111111111111'");
    assert.equal(
      database
        .prepare<[], { readonly count: number }>("SELECT count(*) AS count FROM keg_tare_history")
        .get()?.count,
      0,
    );
    assert.equal(
      database
        .prepare<[], { readonly count: number }>(
          "SELECT count(*) AS count FROM keg_maintenance_records",
        )
        .get()?.count,
      0,
    );
  } finally {
    database.close();
  }
});

void test("fills schema enforces active keg uniqueness partial index and check constraints", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 1, 'Keg 1', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO beverages (id, ownership_type, created_at, updated_at)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', 'custom', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO custom_beverage_profiles (beverage_id, name, beverage_type, created_at, updated_at)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', 'IPA', 'beer', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO fills (id, beverage_id, keg_id, fill_date, on_deck_order, ended_at, end_reason, created_at, updated_at)
      VALUES ('f1111111-1111-4111-8111-111111111111', 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '2026-08-14', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Duplicate active fill on the same keg is blocked by unique index idx_fills_active_keg
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO fills (id, beverage_id, keg_id, fill_date, on_deck_order, ended_at, end_reason, created_at, updated_at)
          VALUES ('f2222222-2222-4222-8222-222222222222', 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '2026-08-14', NULL, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /UNIQUE constraint failed: fills\.keg_id/,
    );

    // After ending fill 1, a new active fill on the same keg succeeds
    database.execute(`
      UPDATE fills SET ended_at = '2026-08-14T12:00:00.000Z', on_deck_order = NULL WHERE id = 'f1111111-1111-4111-8111-111111111111';
    `);

    database.execute(`
      INSERT INTO fills (id, beverage_id, keg_id, fill_date, on_deck_order, ended_at, end_reason, created_at, updated_at)
      VALUES ('f2222222-2222-4222-8222-222222222222', 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '2026-08-14', NULL, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Multiple ended fills on the same keg are allowed
    database.execute(`
      UPDATE fills SET ended_at = '2026-08-14T18:00:00.000Z' WHERE id = 'f2222222-2222-4222-8222-222222222222';
    `);

    const count = database
      .prepare<[], { readonly count: number }>("SELECT count(*) AS count FROM fills")
      .get()?.count;
    assert.equal(count, 2);
  } finally {
    database.close();
  }
});

void test("fills cascade on physical keg or beverage deletion", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 1, 'Keg 1', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO beverages (id, ownership_type, created_at, updated_at)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', 'custom', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO custom_beverage_profiles (beverage_id, name, beverage_type, created_at, updated_at)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', 'IPA', 'beer', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO fills (id, beverage_id, keg_id, fill_date, on_deck_order, ended_at, end_reason, created_at, updated_at)
      VALUES ('f1111111-1111-4111-8111-111111111111', 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '2026-08-14', NULL, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Deleting keg cascades and deletes fill, but leaves beverage intact
    database.execute("DELETE FROM kegs WHERE id = '11111111-1111-4111-8111-111111111111'");
    assert.equal(
      database.prepare<[], { readonly count: number }>("SELECT count(*) AS count FROM fills").get()
        ?.count,
      0,
    );
    assert.equal(
      database
        .prepare<[], { readonly count: number }>("SELECT count(*) AS count FROM beverages")
        .get()?.count,
      1,
    );
  } finally {
    database.close();
  }
});

void test("taps schema enforces unique tap numbers, monotonicity trigger, and delete triggers", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, gas_type, serving_pressure_kpa, line_length_mm, line_diameter_mm, notes, created_at, updated_at)
      VALUES ('t1111111-1111-4111-8111-111111111111', 1, 'Nitro Stout', 1, NULL, NULL, 'Nitro', 240.5, 1800, 4.76, 'Standard nitro tap', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Duplicate tap_number is blocked
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
          VALUES ('t2222222-2222-4222-8222-222222222222', 1, 'Tap 1 Duplicate', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /UNIQUE constraint failed: taps\.tap_number/,
    );

    // Negative tap_number is blocked
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
          VALUES ('t2222222-2222-4222-8222-222222222222', 0, 'Tap 0', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /CHECK constraint failed/,
    );

    // Setting first_used_at from NULL -> T1 succeeds
    database.execute(`
      UPDATE taps SET first_used_at = '2026-08-14T10:00:00.000Z' WHERE id = 't1111111-1111-4111-8111-111111111111';
    `);

    // Updating first_used_at to a different value T2 is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          UPDATE taps SET first_used_at = '2026-08-14T11:00:00.000Z' WHERE id = 't1111111-1111-4111-8111-111111111111';
        `),
      /first_used_at is monotonic and cannot be cleared or changed/,
    );

    // Clearing first_used_at to NULL is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          UPDATE taps SET first_used_at = NULL WHERE id = 't1111111-1111-4111-8111-111111111111';
        `),
      /first_used_at is monotonic and cannot be cleared or changed/,
    );

    // Deleting used tap is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          DELETE FROM taps WHERE id = 't1111111-1111-4111-8111-111111111111';
        `),
      /used or retired taps cannot be deleted/,
    );

    // Never-used tap can be inserted and deleted
    database.execute(`
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t3333333-3333-4333-8333-333333333333', 99, 'Disposable', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);
    database.execute("DELETE FROM taps WHERE id = 't3333333-3333-4333-8333-333333333333'");
    assert.equal(
      database
        .prepare<[string], { readonly count: number }>(
          "SELECT count(*) AS count FROM taps WHERE id = ?",
        )
        .get("t3333333-3333-4333-8333-333333333333")?.count,
      0,
    );

    // Retired tap (even if first_used_at was null) cannot be deleted
    database.execute(`
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t4444444-4444-4444-8444-444444444444', 100, 'Retired Tap', 1, NULL, '2026-08-14T12:00:00.000Z', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);
    assert.throws(
      () =>
        database.execute(`
          DELETE FROM taps WHERE id = 't4444444-4444-4444-8444-444444444444';
        `),
      /used or retired taps cannot be deleted/,
    );
  } finally {
    database.close();
  }
});

void test("tap assignment lifecycles enforce partial unique indexes and immutability triggers", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
      VALUES
        ('11111111-1111-4111-8111-111111111111', 1, 'Keg 1', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('22222222-2222-4222-8222-222222222222', 2, 'Keg 2', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO beverages (id, ownership_type, created_at, updated_at)
      VALUES
        ('aaaaaaaa-1111-4111-8111-111111111111', 'custom', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('bbbbbbbb-2222-4222-8222-222222222222', 'custom', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO custom_beverage_profiles (beverage_id, name, beverage_type, created_at, updated_at)
      VALUES
        ('aaaaaaaa-1111-4111-8111-111111111111', 'IPA', 'beer', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('bbbbbbbb-2222-4222-8222-222222222222', 'Stout', 'beer', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO fills (id, beverage_id, keg_id, fill_date, on_deck_order, ended_at, end_reason, created_at, updated_at)
      VALUES
        ('f1111111-1111-4111-8111-111111111111', 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '2026-08-14', NULL, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('f2222222-2222-4222-8222-222222222222', 'bbbbbbbb-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', '2026-08-14', NULL, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES
        ('t1111111-1111-4111-8111-111111111111', 1, 'Tap 1', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z'),
        ('t2222222-2222-4222-8222-222222222222', 2, 'Tap 2', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO tap_assignment_lifecycles (id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at)
      VALUES ('a1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', 'f1111111-1111-4111-8111-111111111111', '2026-08-14T10:00:00.000Z', NULL, NULL, '2026-08-14T10:00:00.000Z');

    `);

    // Second open assignment on same Tap is blocked by partial unique index
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO tap_assignment_lifecycles (id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at)
          VALUES ('a2222222-2222-4222-8222-222222222222', 't1111111-1111-4111-8111-111111111111', 'f2222222-2222-4222-8222-222222222222', '2026-08-14T10:00:00.000Z', NULL, NULL, '2026-08-14T10:00:00.000Z');
        `),
      /UNIQUE constraint failed: tap_assignment_lifecycles\.tap_id/,
    );

    // Second open assignment for same Fill on different Tap is blocked by partial unique index
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO tap_assignment_lifecycles (id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at)
          VALUES ('a2222222-2222-4222-8222-222222222222', 't2222222-2222-4222-8222-222222222222', 'f1111111-1111-4111-8111-111111111111', '2026-08-14T10:00:00.000Z', NULL, NULL, '2026-08-14T10:00:00.000Z');
        `),
      /UNIQUE constraint failed: tap_assignment_lifecycles\.fill_id/,
    );

    // Mutating tap_id of open lifecycle is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          UPDATE tap_assignment_lifecycles SET tap_id = 't2222222-2222-4222-8222-222222222222' WHERE id = 'a1111111-1111-4111-8111-111111111111';
        `),
      /assignment lifecycle identities and open timestamps are immutable/,
    );

    // Attempting to set end_reason on an open lifecycle without ended_at is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          UPDATE tap_assignment_lifecycles SET end_reason = 'unassigned' WHERE id = 'a1111111-1111-4111-8111-111111111111';
        `),
      /open assignment lifecycles cannot have an end reason/,
    );

    // Closing lifecycle with ended_at and end_reason succeeds
    database.execute(`
      UPDATE tap_assignment_lifecycles SET ended_at = '2026-08-14T12:00:00.000Z', end_reason = 'unassigned' WHERE id = 'a1111111-1111-4111-8111-111111111111';
    `);

    // Modifying closed lifecycle is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          UPDATE tap_assignment_lifecycles SET end_reason = 'tampered' WHERE id = 'a1111111-1111-4111-8111-111111111111';
        `),
      /closed assignment lifecycles are immutable/,
    );

    // Reopening closed lifecycle is blocked by trigger
    assert.throws(
      () =>
        database.execute(`
          UPDATE tap_assignment_lifecycles SET ended_at = NULL, end_reason = NULL WHERE id = 'a1111111-1111-4111-8111-111111111111';
        `),
      /closed assignment lifecycles are immutable/,
    );
  } finally {
    database.close();
  }
});

void test("tap assignment lifecycles cascade on fill deletion, but tap remains with first_used_at", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO kegs (id, keg_number, label, capacity_ml, current_tare_g, is_active, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 1, 'Keg 1', 19000, 4200, 1, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO beverages (id, ownership_type, created_at, updated_at)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', 'custom', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO custom_beverage_profiles (beverage_id, name, beverage_type, created_at, updated_at)
      VALUES ('aaaaaaaa-1111-4111-8111-111111111111', 'IPA', 'beer', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO fills (id, beverage_id, keg_id, fill_date, on_deck_order, ended_at, end_reason, created_at, updated_at)
      VALUES ('f1111111-1111-4111-8111-111111111111', 'aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '2026-08-14', NULL, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t1111111-1111-4111-8111-111111111111', 1, 'Tap 1', 1, '2026-08-14T10:00:00.000Z', NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO tap_assignment_lifecycles (id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at)
      VALUES ('a1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', 'f1111111-1111-4111-8111-111111111111', '2026-08-14T10:00:00.000Z', NULL, NULL, '2026-08-14T10:00:00.000Z');
    `);

    // Deleting fill cascades and removes tap_assignment_lifecycles
    database.execute("DELETE FROM fills WHERE id = 'f1111111-1111-4111-8111-111111111111'");
    assert.equal(
      database
        .prepare<[], { readonly count: number }>(
          "SELECT count(*) AS count FROM tap_assignment_lifecycles",
        )
        .get()?.count,
      0,
    );

    // Tap remains with first_used_at intact
    const tap = database
      .prepare<[string], { readonly id: string; readonly first_used_at: string | null }>(
        "SELECT id, first_used_at FROM taps WHERE id = ?",
      )
      .get("t1111111-1111-4111-8111-111111111111");
    assert.equal(tap?.first_used_at, "2026-08-14T10:00:00.000Z");

    // Tap still cannot be deleted because it is historically used
    assert.throws(
      () => database.execute("DELETE FROM taps WHERE id = 't1111111-1111-4111-8111-111111111111'"),
      /used or retired taps cannot be deleted/,
    );
  } finally {
    database.close();
  }
});

void test("telemetry schema enforces source uniqueness, authority foreign keys, and settings bounds", () => {
  const database = openDatabase(":memory:");
  try {
    // 1. Machine key prerequisite
    database.execute(`
      INSERT INTO machine_api_keys (id, public_id, verification_digest, label, created_at)
      VALUES ('k1111111-1111-4111-8111-111111111111', 'pub_key_11111111', zeroblob(32), 'Key 1', '2026-08-14T00:00:00.000Z');
      INSERT INTO machine_api_keys (id, public_id, verification_digest, label, created_at)
      VALUES ('k2222222-2222-4222-8222-222222222222', 'pub_key_22222222', zeroblob(32), 'Key 2', '2026-08-14T00:00:00.000Z');
    `);

    // 2. Insert telemetry source
    database.execute(`
      INSERT INTO telemetry_sources (id, name, current_machine_key_id, created_at, updated_at)
      VALUES ('s1111111-1111-4111-8111-111111111111', 'Brewery ESP32', 'k1111111-1111-4111-8111-111111111111', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Duplicate source name is rejected
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO telemetry_sources (id, name, current_machine_key_id, created_at, updated_at)
          VALUES ('s2222222-2222-4222-8222-222222222222', 'Brewery ESP32', 'k2222222-2222-4222-8222-222222222222', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
        `),
      /UNIQUE constraint failed/,
    );

    // 3. Tap authority
    database.execute(`
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t1111111-1111-4111-8111-111111111111', 1, 'Tap 1', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO tap_telemetry_authority (tap_id, role, source_id, changed_at)
      VALUES ('t1111111-1111-4111-8111-111111111111', 'level', 's1111111-1111-4111-8111-111111111111', '2026-08-14T00:00:00.000Z');
    `);

    // Duplicate authority for the same Tap and role is rejected ((tap_id, role) is the PK)
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO tap_telemetry_authority (tap_id, role, source_id, changed_at)
          VALUES ('t1111111-1111-4111-8111-111111111111', 'level', 's1111111-1111-4111-8111-111111111111', '2026-08-14T00:00:00.000Z');
        `),
      /UNIQUE constraint failed/,
    );

    // 4. Telemetry settings cross-field constraint
    assert.throws(
      () =>
        database.execute(`
          UPDATE telemetry_settings SET receipt_retention_seconds = 1000, reconnect_horizon_seconds = 5000;
        `),
      /CHECK constraint failed/,
    );
  } finally {
    database.close();
  }
});

void test("telemetry ingest receipts enforce identity uniqueness partial indexes and outcome check constraints", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO machine_api_keys (id, public_id, verification_digest, label, created_at)
      VALUES ('k1111111-1111-4111-8111-111111111111', 'pub_key_11111111', x'0000000000000000000000000000000000000000000000000000000000000000', 'Key 1', '2026-08-14T00:00:00.000Z');
      INSERT INTO telemetry_sources (id, name, current_machine_key_id, created_at, updated_at)
      VALUES ('s1111111-1111-4111-8111-111111111111', 'Source 1', 'k1111111-1111-4111-8111-111111111111', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t1111111-1111-4111-8111-111111111111', 1, 'Tap 1', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t2222222-2222-4222-8222-222222222222', 2, 'Tap 2', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');

      INSERT INTO telemetry_measurements (id, source_id, tap_id, measured_at, measured_at_epoch_ms, received_at, normalization_version, primary_kind, total_mass_g, remaining_volume_ml, fill_percentage, temperature_c, captured_assignment_id, captured_fill_id, created_at)
      VALUES ('m1111111-1111-4111-8111-111111111111', 's1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', '2026-08-14T12:00:00.000Z', 1786708800000, '2026-08-14T12:00:01.000Z', 1, 'total_weight', 15000, NULL, NULL, NULL, NULL, NULL, '2026-08-14T12:00:01.000Z');

      INSERT INTO telemetry_ingest_receipts (id, source_id, tap_id, identity_kind, client_sample_id, measured_at_epoch_ms, payload_digest, normalization_version, outcome, outcome_code, accepted_measurement_id, measured_at, received_at, processed_at)
      VALUES ('r1111111-1111-4111-8111-111111111111', 's1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', 'client_sample_id', 'sample-1', 1786708800000, '${"a".repeat(64)}', 1, 'accepted', 'telemetry.accepted', 'm1111111-1111-4111-8111-111111111111', '2026-08-14T12:00:00.000Z', '2026-08-14T12:00:01.000Z', '2026-08-14T12:00:01.000Z');
    `);

    assert.throws(
      () => database.execute("UPDATE telemetry_measurements SET total_mass_g = 1"),
      /telemetry measurements are immutable/,
    );
    assert.throws(
      () => database.execute("UPDATE telemetry_ingest_receipts SET outcome_code = 'tampered'"),
      /telemetry receipts are immutable/,
    );
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO telemetry_source_tap_status (source_id, tap_id, latest_measurement_id, latest_measured_at, latest_measured_at_epoch_ms, latest_received_at, normalization_version, primary_kind, total_mass_g, remaining_volume_ml, fill_percentage, temperature_c, captured_assignment_id, captured_fill_id, updated_at)
          VALUES ('s1111111-1111-4111-8111-111111111111', 't2222222-2222-4222-8222-222222222222', 'm1111111-1111-4111-8111-111111111111', '2026-08-14T12:00:00.000Z', 1786708800000, '2026-08-14T12:00:01.000Z', 1, 'total_weight', 15000, NULL, NULL, NULL, NULL, NULL, '2026-08-14T12:00:01.000Z');
        `),
      /telemetry status references inconsistent context/,
    );

    // Duplicate client_sample_id from same source fails partial unique index
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO telemetry_ingest_receipts (id, source_id, tap_id, identity_kind, client_sample_id, measured_at_epoch_ms, payload_digest, normalization_version, outcome, outcome_code, accepted_measurement_id, measured_at, received_at, processed_at)
          VALUES ('r2222222-2222-4222-8222-222222222222', 's1111111-1111-4111-8111-111111111111', 't2222222-2222-4222-8222-222222222222', 'client_sample_id', 'sample-1', 1786708800000, '${"a".repeat(64)}', 1, 'accepted', 'telemetry.accepted', 'm1111111-1111-4111-8111-111111111111', '2026-08-14T12:00:00.000Z', '2026-08-14T12:00:01.000Z', '2026-08-14T12:00:01.000Z');
        `),
      /UNIQUE constraint failed/,
    );

    // Fallback identity without client_sample_id
    database.execute(`
      INSERT INTO telemetry_ingest_receipts (id, source_id, tap_id, identity_kind, client_sample_id, measured_at_epoch_ms, payload_digest, normalization_version, outcome, outcome_code, accepted_measurement_id, measured_at, received_at, processed_at)
      VALUES ('r3333333-3333-4333-8333-333333333333', 's1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', 'fallback', NULL, 1786708900000, '${"b".repeat(64)}', 1, 'rejected', 'telemetry.out_of_order', NULL, '2026-08-14T12:01:40.000Z', '2026-08-14T12:01:41.000Z', '2026-08-14T12:01:41.000Z');
    `);

    // Duplicate fallback identity (same source_id, tap_id, measured_at_epoch_ms) fails partial unique index
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO telemetry_ingest_receipts (id, source_id, tap_id, identity_kind, client_sample_id, measured_at_epoch_ms, payload_digest, normalization_version, outcome, outcome_code, accepted_measurement_id, measured_at, received_at, processed_at)
          VALUES ('r4444444-4444-4444-8444-444444444444', 's1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', 'fallback', NULL, 1786708900000, '${"c".repeat(64)}', 1, 'rejected', 'telemetry.out_of_order', NULL, '2026-08-14T12:01:40.000Z', '2026-08-14T12:01:41.000Z', '2026-08-14T12:01:41.000Z');
        `),
      /UNIQUE constraint failed/,
    );
  } finally {
    database.close();
  }
});

void test("telemetry measurements enforce primary kind exclusivity and cascade safely on tap deletion", () => {
  const database = openDatabase(":memory:");
  try {
    database.execute(`
      INSERT INTO machine_api_keys (id, public_id, verification_digest, label, created_at)
      VALUES ('k1111111-1111-4111-8111-111111111111', 'pub_key_11111111', x'0000000000000000000000000000000000000000000000000000000000000000', 'Key 1', '2026-08-14T00:00:00.000Z');
      INSERT INTO telemetry_sources (id, name, current_machine_key_id, created_at, updated_at)
      VALUES ('s1111111-1111-4111-8111-111111111111', 'Source 1', 'k1111111-1111-4111-8111-111111111111', '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
      INSERT INTO taps (id, tap_number, name, enabled, first_used_at, retired_at, created_at, updated_at)
      VALUES ('t1111111-1111-4111-8111-111111111111', 1, 'Tap 1', 1, NULL, NULL, '2026-08-14T00:00:00.000Z', '2026-08-14T00:00:00.000Z');
    `);

    // Multiple primary measurements fails CHECK constraint
    assert.throws(
      () =>
        database.execute(`
          INSERT INTO telemetry_measurements (id, source_id, tap_id, measured_at, measured_at_epoch_ms, received_at, normalization_version, primary_kind, total_mass_g, remaining_volume_ml, fill_percentage, temperature_c, captured_assignment_id, captured_fill_id, created_at)
          VALUES ('m1111111-1111-4111-8111-111111111111', 's1111111-1111-4111-8111-111111111111', 't1111111-1111-4111-8111-111111111111', '2026-08-14T12:00:00.000Z', 1786708800000, '2026-08-14T12:00:01.000Z', 1, 'total_weight', 15000, 15000, NULL, NULL, NULL, NULL, '2026-08-14T12:00:01.000Z');
        `),
      /CHECK constraint failed/,
    );
  } finally {
    database.close();
  }
});

void test("display settings accept known fonts, accents, and well-formed names only", () => {
  const database = openDatabase(":memory:");
  try {
    const set = (column: string, value: string) =>
      database
        .prepare<[string]>(`UPDATE display_settings SET ${column} = ? WHERE id = 1`)
        .run(value);
    for (const [column, valid, invalid] of [
      [
        "font",
        ["barlow_condensed", "bree_serif", "bungee", "rye", "special_elite"],
        ["not-a-font"],
      ],
      [
        "accent",
        ["theme", "sky", "#abcdef"],
        [
          "themes",
          "#ABCDEF",
          "#abcde",
          "#abcdef0",
          " rgb(1,2,3)",
          "#abcde\n",
          "#abcdef\u0000",
          "#abcdef\u0000suffix",
        ],
      ],
      ["theme", ["auto", "chalkboard"], ["", "Chalkboard", "hop garden", "x;drop", "a".repeat(41)]],
      ["time_zone", ["America/New_York"], ["", "New York", "America/New_York;", "x".repeat(65)]],
    ] as const) {
      for (const value of valid) set(column, value);
      for (const value of invalid)
        assert.throws(() => set(column, value), /CHECK constraint/, `${column} ${value}`);
    }
    const stored = readDisplaySettings(database);
    assert.equal(stored.theme, "chalkboard");
    assert.equal(stored.accent, "#abcdef");
    assert.equal(stored.timeZone, "America/New_York");
    // A well-formed name this build doesn't know is stored, but read as the default.
    set("theme", "theme_from_a_newer_build");
    set("time_zone", "Mars/Base");
    assert.equal(readDisplaySettings(database).theme, "modern_dark");
    assert.equal(readDisplaySettings(database).timeZone, "UTC");
  } finally {
    database.close();
  }
});

void test("a Tap has one source per role, and a source in use can't be disabled", () => {
  const database = openDatabase(":memory:");
  const [spareSource, spareKey, otherTap] = [
    "00000000-0000-4000-8000-0000000000a1",
    "00000000-0000-4000-8000-0000000000a2",
    "00000000-0000-4000-8000-0000000000a3",
  ];
  const assign = (tapId: string, role: string, sourceId: string) =>
    database
      .prepare<[string, string, string, string]>(
        "INSERT INTO tap_telemetry_authority (tap_id, role, source_id, changed_at) VALUES (?, ?, ?, ?)",
      )
      .run(tapId, role, sourceId, timestamp);
  const disable = (sourceId: string) =>
    database
      .prepare<[string, string]>("UPDATE telemetry_sources SET disabled_at = ? WHERE id = ?")
      .run(timestamp, sourceId);
  try {
    seedTap(database);
    seedSource(database);
    database.execute(`
      INSERT INTO taps (id, tap_number, created_at, updated_at)
      VALUES ('${otherTap}', 2, '${timestamp}', '${timestamp}');
      INSERT INTO machine_api_keys (id, public_id, verification_digest, label, created_at)
      VALUES ('${spareKey}', 'spare-source-key', zeroblob(32), 'Spare', '${timestamp}');
      INSERT INTO telemetry_sources (id, name, current_machine_key_id, created_at, updated_at)
      VALUES ('${spareSource}', 'Spare', '${spareKey}', '${timestamp}', '${timestamp}');
    `);
    for (const role of ["level", "condition", "flow"]) assign(ids.tap, role, ids.source);
    assert.throws(() => assign(ids.tap, "level", spareSource), /UNIQUE constraint/);
    assert.throws(() => assign(otherTap, "colour", spareSource), /CHECK constraint/);
    assert.throws(() => disable(ids.source), /with Tap authority cannot be disabled/);

    disable(spareSource);
    assert.throws(() => assign(otherTap, "level", spareSource), /cannot be Tap authority/);
    assert.throws(
      () => database.execute(`UPDATE tap_telemetry_authority SET source_id = '${spareSource}'`),
      /cannot be Tap authority/,
    );
    // A disabled source never changes again.
    for (const column of ["id", "name", "current_machine_key_id", "created_at", "updated_at"])
      assert.throws(
        () =>
          database.execute(
            `UPDATE telemetry_sources SET ${column} = ${column} WHERE id = '${spareSource}'`,
          ),
        /immutable/,
      );
    assert.throws(
      () => database.execute(`UPDATE telemetry_sources SET disabled_at = NULL`),
      /immutable/,
    );
    assert.throws(
      () => database.execute(`DELETE FROM telemetry_sources WHERE id = '${spareSource}'`),
      /cannot be deleted/,
    );
    database.execute(`DELETE FROM taps WHERE id = '${ids.tap}'`);
    assert.deepEqual(database.prepare("SELECT * FROM tap_telemetry_authority").all(), []);
  } finally {
    database.close();
  }
});

void test("keys, wrong PINs, ratings, brewing stages, and incidents accept only valid rows", () => {
  const database = openDatabase(":memory:");
  try {
    seedSource(database);
    seedTap(database);
    seedFill(database);
    database.execute(`
      INSERT INTO known_browsers VALUES (zeroblob(32), '${timestamp}', '${timestamp}');
      INSERT INTO fill_ratings VALUES ('${ids.fill}', 0, 'good', 1);
      INSERT INTO beverage_brewing (beverage_id, status, since, updated_at)
      VALUES ('${ids.beverage}', 'Cold crashing', '${timestamp}', '${timestamp}');
      INSERT INTO health_incidents (id, tap_id, check_id, opened_at, current_severity, max_severity,
        open_reason_code, open_evidence_json, revision, updated_at)
      VALUES ('00000000-0000-4000-8000-0000000000b1', '${ids.tap}', 'low_keg', '${timestamp}',
        'warning', 'warning', 'below_threshold', '{}', 1, '${timestamp}');
    `);
    for (const permission of ["read", "maintain", "write"])
      database.execute(`UPDATE machine_api_keys SET permission = '${permission}'`);
    const failure = (browser: string, address: string) =>
      `INSERT INTO sign_in_failures (browser_digest, address, failed_at) VALUES (${browser}, ${address}, '${timestamp}')`;
    database.execute(failure("zeroblob(32)", "NULL"));
    database.execute(failure("NULL", "'192.0.2.1'"));
    for (const change of [
      "UPDATE machine_api_keys SET permission = 'admin'",
      failure("NULL", "NULL"),
      failure("zeroblob(32)", "'192.0.2.1'"),
      failure("x'" + "11".repeat(32) + "'", "NULL"),
      "INSERT INTO fill_ratings VALUES ('no-such-keg', 0, 'good', 1)",
      `INSERT INTO fill_ratings VALUES ('${ids.fill}', 2, 'good', 1)`,
      `INSERT INTO fill_ratings VALUES ('${ids.fill}', 0, 'awful', 1)`,
      "UPDATE fill_ratings SET count = 0",
      "UPDATE health_global_config SET low_keg_empty_soon_days = -1",
      "UPDATE health_global_config SET low_keg_empty_soon_days = 31",
      "UPDATE health_global_config SET low_keg_empty_soon_days = 2.5",
      "UPDATE beverage_brewing SET status = 'Bottled'",
      "UPDATE beverage_brewing SET status = NULL",
      "UPDATE beverage_brewing SET hidden = 2",
      // An incident belongs to exactly one thing.
      "UPDATE health_incidents SET tap_id = NULL",
    ])
      assert.throws(() => database.execute(change), /constraint/iu, change);
  } finally {
    database.close();
  }
});

void test("simulation sensor defaults, references, and state constraints are enforced", () => {
  const database = openDatabase(":memory:");
  try {
    seedTap(database);
    seedSource(database);
    const insert = database.prepare<[string, string, number]>(
      "INSERT INTO simulation_sensors (tap_id, source_id, remaining_ml) VALUES (?, ?, ?)",
    );
    assert.throws(() => insert.run("missing-tap", ids.source, 100), /FOREIGN KEY constraint/);
    assert.throws(() => insert.run(ids.tap, "missing-source", 100), /FOREIGN KEY constraint/);
    insert.run(ids.tap, ids.source, 100);
    assert.deepEqual(readSensors(database), [
      {
        tap_id: ids.tap,
        source_id: ids.source,
        remaining_ml: 100,
        temperature_c: 4,
        online: 1,
        noise_enabled: 0,
        sequence: 0,
      },
    ]);
    assert.throws(() => insert.run(ids.tap, ids.source, 100), /UNIQUE constraint/);
    for (const assignment of [
      "singleton = 2",
      "enabled = 2",
      "enabled = NULL",
      "seeded = -1",
      "seeded = NULL",
      "revision = -1",
      "revision = 0.5",
      "revision = 'invalid'",
      "revision = NULL",
    ]) {
      assert.throws(
        () => database.execute(`UPDATE simulation_settings SET ${assignment} WHERE singleton = 1`),
        /CHECK constraint|NOT NULL constraint/,
        assignment,
      );
    }
    for (const assignment of [
      "remaining_ml = -1",
      "remaining_ml = 'invalid'",
      "remaining_ml = NULL",
      "temperature_c = -20.01",
      "temperature_c = 80.01",
      "temperature_c = 'invalid'",
      "online = 2",
      "noise_enabled = -1",
      "sequence = -1",
      "sequence = 0.5",
      "sequence = 'invalid'",
    ]) {
      assert.throws(
        () => database.execute(`UPDATE simulation_sensors SET ${assignment}`),
        /CHECK constraint|NOT NULL constraint/,
        assignment,
      );
    }
    database.execute("UPDATE simulation_sensors SET remaining_ml = 0, temperature_c = -20");
    database.execute("UPDATE simulation_sensors SET temperature_c = 80");
    assert.throws(
      () =>
        database.prepare<[string]>("DELETE FROM telemetry_sources WHERE id = ?").run(ids.source),
      /FOREIGN KEY constraint/,
    );
    database.prepare<[string]>("DELETE FROM taps WHERE id = ?").run(ids.tap);
    assert.deepEqual(readSensors(database), []);
  } finally {
    database.close();
  }
});

void test("simulation Fill volumes enforce ownership, finite nonnegative values, and deletion cascades", () => {
  const database = openDatabase(":memory:");
  try {
    seedFill(database);
    const insert = database.prepare<[string, number]>(
      "INSERT INTO simulation_fill_volumes (fill_id, remaining_ml) VALUES (?, ?)",
    );
    assert.throws(() => insert.run("missing-fill", 100), /FOREIGN KEY constraint/);
    insert.run(ids.fill, 100);
    assert.throws(() => insert.run(ids.fill, 200), /UNIQUE constraint/);
    const update = database.prepare<[number | string | null]>(
      "UPDATE simulation_fill_volumes SET remaining_ml = ?",
    );
    for (const remainingMl of [-1, Infinity, -Infinity, NaN, "invalid", null]) {
      assert.throws(
        () => update.run(remainingMl),
        /CHECK constraint|NOT NULL constraint/,
        String(remainingMl),
      );
    }
    for (const remainingMl of [0, 123.45, Number.MAX_VALUE]) {
      update.run(remainingMl);
      assert.deepEqual(readFillVolumes(database), [
        { fill_id: ids.fill, remaining_ml: remainingMl },
      ]);
    }
    database.prepare<[string]>("DELETE FROM fills WHERE id = ?").run(ids.fill);
    assert.deepEqual(readFillVolumes(database), []);
  } finally {
    database.close();
  }
});

void test("session settings require paired integer durations within one year and ordered limits", () => {
  const database = openDatabase(":memory:");
  try {
    assertDefaultSettings(database);
    const update = database.prepare<[SqlValue, SqlValue]>(
      "UPDATE auth_session_settings SET inactivity_ms = ?, absolute_ms = ? WHERE id = 1",
    );
    const invalidPairs: readonly (readonly [SqlValue, SqlValue])[] = [
      [null, 60000],
      [60000, null],
      [59999, 60000],
      [60000, 59999],
      [60000, 31536000001],
      [31536000001, 31536000001],
      [120000, 60000],
      [60000.5, 120000],
      [60000, 120000.5],
      ["invalid", 60000],
      [60000, "invalid"],
      [Buffer.from("60000"), 60000],
      [60000, Buffer.from("60000")],
      [Infinity, Infinity],
      [-Infinity, 60000],
      [NaN, 60000],
    ];
    for (const [inactivity, absolute] of invalidPairs) {
      assert.throws(
        () => update.run(inactivity, absolute),
        /CHECK constraint/,
        `${String(inactivity)}, ${String(absolute)}`,
      );
      assertDefaultSettings(database);
    }
    for (const [inactivity, absolute] of [
      [60000, 60000],
      [60000, 31536000000],
      [31536000000, 31536000000],
      [null, null],
    ] as const) {
      update.run(inactivity, absolute);
      assert.deepEqual(readSessionSettings(database), [
        {
          id: 1,
          inactivity_ms: inactivity,
          absolute_ms: absolute,
          revision: 0,
          updated_at: epochTimestamp,
        },
      ]);
    }
  } finally {
    database.close();
  }
});

void test("outbox retention enforces integer days from 1 to 3650", () => {
  const database = openDatabase(":memory:");
  try {
    const update = database.prepare<[SqlValue]>(
      "UPDATE outbox_retention SET retention_days = ? WHERE id = 1",
    );
    for (const days of [
      0,
      -1,
      3651,
      1.5,
      "invalid",
      Buffer.from("30"),
      Infinity,
      -Infinity,
      NaN,
      null,
    ]) {
      assert.throws(() => update.run(days), /CHECK constraint|NOT NULL constraint/, String(days));
      assertDefaultSettings(database);
    }
    for (const days of [1, 3650]) {
      update.run(days);
      assert.deepEqual(readOutboxRetention(database), [
        { id: 1, retention_days: days, revision: 0, updated_at: epochTimestamp },
      ]);
    }
  } finally {
    database.close();
  }
});

void test("session and retention settings retain singleton identities, integer revisions, and required timestamps", () => {
  const database = openDatabase(":memory:");
  try {
    for (const table of ["auth_session_settings", "outbox_retention"]) {
      assert.throws(
        () => database.execute(`INSERT INTO ${table} (id) VALUES (1)`),
        /UNIQUE constraint/,
      );
      assert.throws(
        () => database.execute(`INSERT INTO ${table} (id) VALUES (2)`),
        /CHECK constraint/,
      );
      for (const assignment of [
        "id = 0",
        "id = 2",
        "revision = -1",
        "revision = 0.5",
        "revision = 'invalid'",
        "revision = NULL",
        "updated_at = NULL",
      ]) {
        assert.throws(
          () => database.execute(`UPDATE ${table} SET ${assignment} WHERE id = 1`),
          /CHECK constraint|NOT NULL constraint/,
          `${table}: ${assignment}`,
        );
        assertDefaultSettings(database);
      }
      database.execute(
        `UPDATE ${table} SET revision = 7, updated_at = '${updatedTimestamp}' WHERE id = 1`,
      );
      assert.deepEqual(
        database.prepare(`SELECT revision, updated_at FROM ${table} WHERE id = 1`).get(),
        { revision: 7, updated_at: updatedTimestamp },
      );
      database.execute(
        `UPDATE ${table} SET revision = 0, updated_at = '${epochTimestamp}' WHERE id = 1`,
      );
    }
  } finally {
    database.close();
  }
});

void test("flow state rows keep a pour's columns together", () => {
  const database = openDatabase(":memory:");
  try {
    seedSource(database);
    const insert = (values: string) =>
      database.execute(
        `INSERT INTO telemetry_epoch_flow_state (epoch_id, source_id, counter_ml, counter_at_epoch_ms, pour_session_id, pour_start_counter_ml, pour_started_at_epoch_ms, pour_last_flow_at_epoch_ms, updated_at) VALUES ('missing-epoch', '${ids.source}', ${values}, '${timestamp}')`,
      );
    // A pour without its start counter, a counter below its pour's start, or a counter without
    // its time is invalid.
    assert.throws(() => insert("10, 1, 'pour', NULL, 1, 1"), /CHECK constraint failed/);
    assert.throws(() => insert("10, 1, 'pour', 20, 1, 1"), /CHECK constraint failed/);
    assert.throws(() => insert("10, NULL, NULL, NULL, NULL, NULL"), /CHECK constraint failed/);
    assert.throws(() => insert("-1, 1, NULL, NULL, NULL, NULL"), /CHECK constraint failed/);
  } finally {
    database.close();
  }
});

void test("rollup rows reject buckets that are unaligned or inconsistent", () => {
  const hour = 3_600_000;
  const database = openDatabase(":memory:");
  try {
    seedTap(database);
    const insert = (table: string, values: string) =>
      database.execute(
        `INSERT INTO ${table} (tap_id, metric, bucket_start_epoch_ms, min_value, max_value, sum_value, sample_count, last_value, last_measured_at_epoch_ms) VALUES ('${ids.tap}', ${values})`,
      );
    insert("telemetry_rollups_hourly", `'temperature', ${hour}, 1, 3, 4, 2, 3, ${hour + 5}`);
    // Unaligned bucket, last outside min/max, last measured outside its bucket, empty bucket,
    // unregistered-looking metric name.
    for (const values of [
      `'temperature', ${hour + 1}, 1, 3, 4, 2, 3, ${hour + 5}`,
      `'temperature', ${2 * hour}, 1, 3, 4, 2, 9, ${2 * hour + 5}`,
      `'temperature', ${2 * hour}, 1, 3, 4, 2, 3, ${3 * hour}`,
      `'temperature', ${2 * hour}, 1, 3, 4, 0, 3, ${2 * hour}`,
      `'Temp-C', ${2 * hour}, 1, 3, 4, 2, 3, ${2 * hour}`,
    ]) {
      assert.throws(() => insert("telemetry_rollups_hourly", values), /CHECK constraint failed/);
    }
    assert.throws(
      () => insert("telemetry_rollups_daily", `'temperature', ${hour}, 1, 3, 4, 2, 3, ${hour}`),
      /CHECK constraint failed/,
    );
    // Rollups go with their Tap.
    database.execute(`DELETE FROM taps WHERE id = '${ids.tap}'`);
    assert.deepEqual(database.prepare("SELECT * FROM telemetry_rollups_hourly").all(), []);
  } finally {
    database.close();
  }
});

void test("threshold config rows enforce range order and go with their Tap override", () => {
  const database = openDatabase(":memory:");
  try {
    seedTap(database);
    database.execute(
      `INSERT INTO health_tap_overrides (tap_id, revision, updated_at) VALUES ('${ids.tap}', 1, '${timestamp}')`,
    );
    const global = (values: string) =>
      database.execute(
        `INSERT INTO health_threshold_global_config (check_id, enabled, normal_min, normal_max, critical_min, critical_max, duration_ms) VALUES ${values}`,
      );
    global("('serving_pressure', 1, 70, 120, 35, 200, 900000)");
    for (const values of [
      "('a_check', 1, 70, 120, 80, 200, 900000)",
      "('b_check', 1, 120, 70, 35, 200, 900000)",
      "('c_check', 2, 70, 120, 35, 200, 900000)",
      "('d_check', 1, 70, 120, 35, 200, 0)",
      "('Bad-ID', 1, 70, 120, 35, 200, 900000)",
    ]) {
      assert.throws(() => global(values), /CHECK constraint failed/);
    }
    const override = (values: string) =>
      database.execute(
        `INSERT INTO health_threshold_tap_overrides (tap_id, check_id, enabled, normal_min, normal_max, critical_min, critical_max, duration_ms) VALUES ${values}`,
      );
    override(`('${ids.tap}', 'serving_pressure', NULL, NULL, 110, NULL, NULL, NULL)`);
    assert.throws(
      () => override(`('${ids.tap}', 'other_check', NULL, NULL, NULL, NULL, NULL, NULL)`),
      /CHECK constraint failed/,
    );
    assert.throws(
      () => override(`('${ids.tap}', 'other_check', NULL, 120, 110, NULL, NULL, NULL)`),
      /CHECK constraint failed/,
    );
    database.execute(`DELETE FROM health_tap_overrides WHERE tap_id = '${ids.tap}'`);
    assert.deepEqual(database.prepare("SELECT * FROM health_threshold_tap_overrides").all(), []);
  } finally {
    database.close();
  }
});

void test("new manual axes reject malformed values, preserve zero and clear one axis only", () => {
  const db = openDatabase(":memory:");
  try {
    const service = createBeverageService(db);
    const result = service.createCustomBeverage({
      name: "Beer",
      sensoryOverrides: { malt: 0, hops: 10, bitterness: 5 },
    });
    const id = result.beverage.id;
    assert.equal(result.sensoryOverrides?.malt, 0);
    assert.throws(() => validateUpdateBeverageSensoryOverridesInput({ hops: true }));
    assert.throws(() => validateUpdateBeverageSensoryOverridesInput({ hops: "5" }));
    assert.throws(() =>
      service.updateSensoryOverrides(
        id,
        validateUpdateBeverageSensoryOverridesInput({ hops: 10.1 }),
      ),
    );
    const changed = service.updateSensoryOverrides(id, { hops: null });
    assert.equal(changed.sensoryOverrides.hops, null);
    assert.equal(changed.sensoryOverrides.malt, 0);
    assert.equal(changed.sensoryOverrides.bitterness, 5);
  } finally {
    db.close();
  }
});

void test("migration 2 preserves version 1 fills and typed zero, without backfill", (context) => {
  const path = makeDatabasePath(context);
  const migrations = MIGRATIONS.slice(0, 1);
  const original = openDatabase(path, { migrations });
  seedFill(original);
  original
    .prepare(
      "INSERT INTO beverage_sensory_overrides(beverage_id, bitterness,updated_at) VALUES (?,0,?)",
    )
    .run(ids.beverage, timestamp);
  original.close();
  const db = openDatabase(path);
  try {
    assert.deepEqual(db.prepare("SELECT bitterness FROM beverage_sensory_overrides").all(), [
      { bitterness: 0 },
    ]);
    assert.deepEqual(db.prepare("SELECT id FROM beverage_tastings").all(), []);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  } finally {
    db.close();
  }
  assert.throws(() => openDatabase(path, { migrations }), /schema version is not supported/);
});

void test("migration 3 preserves prior tasting evidence and initializes the guidance defaults", (context) => {
  const path = makeDatabasePath(context);
  const original = openDatabase(path, { migrations: MIGRATIONS.slice(0, 2) });
  seedFill(original);
  const id = "e0000000-0000-4000-8000-000000000000";
  original
    .prepare(
      `INSERT INTO beverage_tastings(id, beverage_id, tasted_at, still_green, updated_at)
    VALUES (?, ?, ?, 0, ?)`,
    )
    .run(id, ids.beverage, timestamp, timestamp);
  original
    .prepare(
      `INSERT INTO beverage_tasting_axes(tasting_id,axis,stop,answer,recipe_stop)
    VALUES (?, 'body', 2, 'blind', 1)`,
    )
    .run(id);
  original.close();
  const upgraded = openDatabase(path);
  try {
    assert.deepEqual(
      upgraded.prepare("SELECT show_recipe, show_style FROM tasting_settings").all(),
      [{ show_recipe: 1, show_style: 0 }],
    );
    assert.deepEqual(
      upgraded
        .prepare("SELECT stop, answer, recipe_stop, style_guided FROM beverage_tasting_axes")
        .all(),
      [{ stop: 2, answer: "blind", recipe_stop: 1, style_guided: 0 }],
    );
    assert.deepEqual(upgraded.pragma("foreign_key_check"), []);
  } finally {
    upgraded.close();
  }
});

void test("migration 4 opens a version 3 database without changing existing tastings", (context) => {
  const path = makeDatabasePath(context);
  const previous = openDatabase(path, { migrations: MIGRATIONS.slice(0, 3) });
  seedFill(previous);
  const id = "e0000000-0000-4000-8000-000000000000";
  previous
    .prepare(
      "INSERT INTO beverage_tastings(id, beverage_id, fill_id, tasted_at, still_green, note, updated_at) VALUES (?, ?, ?, ?, 0, 'private', ?)",
    )
    .run(id, ids.beverage, ids.fill, timestamp, timestamp);
  const before = previous.prepare("SELECT * FROM beverage_tastings").all();
  previous.close();
  const upgraded = openDatabase(path);
  try {
    assert.equal(upgraded.pragma("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.deepEqual(
      upgraded.prepare("SELECT * FROM beverage_tastings").all(),
      before.map((row) => ({ ...(row as object), is_public: 1 })),
    );
    assert.deepEqual(upgraded.prepare("SELECT * FROM tasting_parties").all(), []);
    assert.deepEqual(upgraded.prepare("SELECT * FROM tasting_party_answers").all(), []);
    assert.deepEqual(upgraded.pragma("foreign_key_check"), []);
  } finally {
    upgraded.close();
  }
});

void test("migration 5 preserves schema 4 parties and answers with the new options off", (context) => {
  const path = makeDatabasePath(context);
  const old = openDatabase(path, { migrations: MIGRATIONS.slice(0, 4) });
  seedFill(old);
  const party = "e0000000-0000-4000-8000-000000000000";
  const answer = "e0000000-0000-4000-8000-000000000001";
  old
    .prepare(
      `INSERT INTO tasting_parties (id, code, fill_id, beverage_id, beer, show_predictions,
      show_beer, predictions, started_at) VALUES (?, ?, ?, ?, 1, 1, 1, '{}', ?)`,
    )
    .run(party, "A".repeat(43), ids.fill, ids.beverage, timestamp);
  old
    .prepare("INSERT INTO tasting_party_answers VALUES (?, ?, ?, ?)")
    .run(party, answer, "a".repeat(64), '{"stops":{"body":2},"words":null}');
  const answers = old.prepare("SELECT * FROM tasting_party_answers").all();
  old.close();

  const upgraded = openDatabase(path);
  try {
    assert.equal(upgraded.pragma("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.deepEqual(
      upgraded
        .prepare(
          `SELECT id, show_group_immediately, bjcp_style_code, receipt_signing_key,
           hide_group_after_fill_deletion, started_off_tap FROM tasting_parties`,
        )
        .all(),
      [
        {
          id: party,
          show_group_immediately: 0,
          bjcp_style_code: null,
          receipt_signing_key: null,
          hide_group_after_fill_deletion: 0,
          started_off_tap: 0,
        },
      ],
    );
    assert.deepEqual(
      upgraded
        .prepare("SELECT party_id,answer_id,browser_digest,choices FROM tasting_party_answers")
        .all(),
      answers,
    );
    assert.deepEqual(upgraded.prepare("SELECT participant_id FROM tasting_party_answers").all(), [
      { participant_id: null },
    ]);
    assert.deepEqual(upgraded.pragma("foreign_key_check"), []);
  } finally {
    upgraded.close();
  }
});

void test("migration 12 keeps each party's link, guests and settings, and adds room for more beers", (context) => {
  const path = makeDatabasePath(context);
  const old = openDatabase(path, { migrations: MIGRATIONS.slice(0, 11) });
  seedFill(old);
  const id = (last: number) => `e0000000-0000-4000-8000-00000000000${last}`;
  const insertParty = old.prepare(
    `INSERT INTO tasting_parties (id, code, fill_id, beverage_id, beer, show_predictions, show_beer,
     bjcp_style_code, predictions, started_at, ended_at, end_reason, participant_version)
     VALUES (?, ?, ?, ?, 1, ?, 1, ?, '{}', ?, ?, ?, ?)`,
  );
  insertParty.run(id(1), "A".repeat(43), ids.fill, ids.beverage, 1, "6A", timestamp, null, null, 2);
  insertParty.run(
    ...[id(2), "B".repeat(43), ids.fill, ids.beverage, 0, null, timestamp, timestamp, "host", 1],
  );
  old
    .prepare(
      `INSERT INTO tasting_party_participants (id, party_id, receipt, is_host, first_submission_id,
       first_submission_digest, created_at) VALUES (?, ?, 1, 0, ?, ?, ?)`,
    )
    .run(id(3), id(1), id(4), "0".repeat(64), timestamp);
  old
    .prepare(
      `INSERT INTO tasting_participant_credentials (participant_id, session_digest, recovery_digest)
       VALUES (?, ?, ?)`,
    )
    .run(id(3), "1".repeat(64), "2".repeat(64));
  old.prepare("UPDATE tasting_settings SET show_recipe = 0, show_style = 1").run();
  const rows = (database: DatabaseConnection, table: string) =>
    database.prepare<[], Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1`).all();
  const tables = [
    "tasting_parties",
    "tasting_party_participants",
    "tasting_settings",
    "tasting_participant_credentials",
  ];
  const before = tables.map((table) => rows(old, table));
  old.close();

  const upgraded = openDatabase(path);
  try {
    assert.equal(upgraded.pragma("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    const added = [
      [
        { link_code: "A".repeat(43), position: 1, show_style: 1, hints_shown: 1, is_public: 1 },
        { link_code: "B".repeat(43), position: 1, show_style: 0, hints_shown: 0, is_public: 1 },
      ],
      [{ guest_id: id(3) }],
      [{ is_public: 1 }],
      [{}],
    ];
    assert.deepEqual(
      tables.map((table) => rows(upgraded, table)),
      before.map((found, table) =>
        found.map((row, index) => ({ ...row, ...added[table]![index] })),
      ),
    );
    // The digests are all there, so a guest's session and recovery link open what they did.
    const second = upgraded.prepare(
      "UPDATE tasting_parties SET link_code = ?, position = ? WHERE id = ?",
    );
    assert.throws(() => second.run("A".repeat(43), 1, id(2)), /UNIQUE/u);
    second.run("A".repeat(43), 2, id(2));
    assert.throws(() => second.run("A".repeat(43), 13, id(2)), /CHECK/u);
    assert.deepEqual(upgraded.pragma("foreign_key_check"), []);
    assert.equal(upgraded.pragma("integrity_check", { simple: true }), "ok");
  } finally {
    upgraded.close();
  }
});

void test("ADR-0010 upgrades schema 8 bindings, authorities, and credentials in place", (context) => {
  const path = makeDatabasePath(context);
  const key = Buffer.alloc(32, 30).toString("base64url");
  const old = openDatabase(path, { migrations: MIGRATIONS.slice(0, 8) });
  seedTap(old);
  const telemetry = (database: DatabaseConnection) =>
    new TelemetryService({
      database,
      machineKeyService: createMachineKeyService(database),
    });
  const outbound = (database: DatabaseConnection) => {
    const secrets = createSecretsService(database, { rootKey: key });
    return { service: createOutboundService(database, { secrets }), secrets };
  };
  const { source, initialToken } = telemetry(old).createSource(
    { name: "Legacy webhook" },
    {},
    "json-webhook",
  );
  insertSignalInput(old, source.id, false, timestamp);
  old
    .prepare(
      `INSERT INTO signal_mappings
      (connection_id, position, field, metric, unit, scale, value_offset, tap_id)
     VALUES (?, 0, 'weight', 'total_weight', 'kg', 2, 1, ?)`,
    )
    .run(source.id, ids.tap);
  telemetry(old).setTapInputs(ids.tap, { level: [source.id], flow: [], condition: [] });
  const tank = new EquipmentService({
    database: old,
    healthService: createHealthService(old),
    telemetryService: telemetry(old),
  }).create({ name: "Legacy tank", kind: "co2_tank" });
  old
    .prepare(
      `INSERT INTO signal_mappings
      (connection_id, position, field, metric, unit, scale, value_offset, equipment_id)
     VALUES (?, 1, 'tank', 'pressure', 'psi', 1, 0, ?)`,
    )
    .run(source.id, tank.id);
  const endpoint = "https://hooks.example.test/legacy-private-path?key={{literal}}";
  const oldOutbound = outbound(old);
  const hook = oldOutbound.service.create({
    label: "Legacy hook",
    transport: "webhook",
    webhookUrl: "https://hooks.example.test/legacy-private-path",
    secretHeaders: [{ name: "X-Receiver-Key", slot: "legacy_key", value: "fixture-key" }],
  });
  const oldVersion = hook.currentVersion!.id;
  oldOutbound.secrets.upsert("outbound", oldVersion, "endpoint", endpoint);
  const matches = telemetry(old).getTapInputs(ids.tap);
  old.close();

  const upgraded = openDatabase(path);
  try {
    assert.equal(upgraded.pragma("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.deepEqual(upgraded.pragma("foreign_key_check"), []);
    assert.equal(
      telemetry(upgraded).authenticateSourceToken(initialToken, "json-webhook")?.id,
      source.id,
    );
    assert.deepEqual(readSignalInput(upgraded, source.id)?.rows, [
      {
        field: "weight",
        metric: "total_weight",
        unit: "kg",
        scale: 2,
        offset: 1,
        tapId: ids.tap,
        tapNumber: 1,
      },
      {
        field: "tank",
        metric: "pressure",
        unit: "psi",
        scale: 1,
        offset: 0,
        equipmentId: tank.id,
        equipment: tank.name,
      },
    ]);
    assert.deepEqual(telemetry(upgraded).getTapInputs(ids.tap), matches);
    const { service, secrets } = outbound(upgraded);
    const config = service.get(hook.id)?.currentVersion?.config;
    assert.ok(config?.transport === "webhook");
    assert.equal(config.webhookMethod, "POST");
    assert.equal(secrets.revealPrivileged("outbound", oldVersion, "endpoint"), endpoint);
    assert.equal(secrets.revealPrivileged("outbound", hook.id, "legacy_key"), "fixture-key");
    const edited = service.updateSettings(hook.id, { webhookMethod: "PUT" }).currentVersion!;
    assert.ok(edited.config.transport === "webhook");
    assert.equal(edited.config.pathTemplate, false);
    assert.equal(secrets.revealPrivileged("outbound", edited.id, "endpoint"), endpoint);
  } finally {
    upgraded.close();
  }
  openDatabase(path).close();
});
