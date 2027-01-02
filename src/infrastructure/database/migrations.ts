import type { DatabaseExecutor } from "./connection.ts";

/** The number of migrations. Raise it with each one that is appended. */
export const CURRENT_SCHEMA_VERSION = 12;

export interface MigrationDefinition {
  readonly version: number;
  readonly name: string;
  apply(database: DatabaseExecutor): undefined;
}

const SIGN_IN_SQL = `
CREATE TABLE admin_credentials (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  verifier_version INTEGER NOT NULL CHECK (verifier_version = 1),
  scrypt_n INTEGER NOT NULL CHECK (scrypt_n = 16384),
  scrypt_r INTEGER NOT NULL CHECK (scrypt_r = 8),
  scrypt_p INTEGER NOT NULL CHECK (scrypt_p = 1),
  scrypt_key_length INTEGER NOT NULL CHECK (scrypt_key_length = 32),
  salt BLOB NOT NULL CHECK (length(salt) = 16),
  verifier BLOB NOT NULL CHECK (length(verifier) = scrypt_key_length),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE admin_sessions (
  id TEXT PRIMARY KEY,
  session_digest BLOB NOT NULL UNIQUE CHECK (length(session_digest) = 32),
  csrf_digest BLOB NOT NULL CHECK (length(csrf_digest) = 32),
  credential_revision INTEGER NOT NULL CHECK (credential_revision > 0),
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK (expires_at >= created_at),
  CHECK (absolute_expires_at >= created_at)
);

CREATE TABLE auth_session_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  inactivity_ms INTEGER,
  absolute_ms INTEGER,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
  updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z',
  CHECK ((inactivity_ms IS NULL AND absolute_ms IS NULL) OR (typeof(inactivity_ms) = 'integer'
    AND typeof(absolute_ms) = 'integer' AND inactivity_ms BETWEEN 60000 AND 31536000000
    AND absolute_ms BETWEEN 60000 AND 31536000000 AND inactivity_ms <= absolute_ms))
);

-- No longer used: wrong PINs are counted in sign_in_failures.
CREATE TABLE login_throttle (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL CHECK (generation >= 0),
  attempt_sequence INTEGER NOT NULL CHECK (attempt_sequence >= 0),
  window_started_at TEXT,
  attempt_count INTEGER NOT NULL CHECK (attempt_count BETWEEN 0 AND 5),
  blocked_until TEXT,
  CHECK ((window_started_at IS NULL) = (attempt_count = 0)),
  CHECK (blocked_until IS NULL OR (window_started_at IS NOT NULL AND attempt_count = 5))
);

CREATE TABLE known_browsers (
  token_digest BLOB PRIMARY KEY NOT NULL CHECK (length(token_digest) = 32),
  created_at TEXT NOT NULL,
  last_signed_in_at TEXT NOT NULL
);

-- A failure belongs to a browser that has signed in before, or else to an address.
CREATE TABLE sign_in_failures (
  id INTEGER PRIMARY KEY,
  browser_digest BLOB REFERENCES known_browsers(token_digest) ON DELETE CASCADE,
  address TEXT CHECK (length(address) BETWEEN 1 AND 64),
  failed_at TEXT NOT NULL,
  CHECK ((browser_digest IS NULL) <> (address IS NULL))
);
`;

const SECRETS_AND_KEYS_SQL = `
CREATE TABLE encrypted_secrets (
  id TEXT PRIMARY KEY,
  integration_type TEXT NOT NULL CHECK (length(CAST(integration_type AS BLOB)) BETWEEN 1 AND 255),
  record_id TEXT NOT NULL CHECK (length(CAST(record_id AS BLOB)) BETWEEN 1 AND 255),
  field_name TEXT NOT NULL CHECK (length(CAST(field_name AS BLOB)) BETWEEN 1 AND 255),
  envelope_version INTEGER NOT NULL CHECK (envelope_version = 1),
  nonce BLOB NOT NULL CHECK (length(nonce) = 12),
  ciphertext BLOB NOT NULL CHECK (length(ciphertext) BETWEEN 1 AND 16384),
  auth_tag BLOB NOT NULL CHECK (length(auth_tag) = 16),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (integration_type, record_id, field_name)
);

CREATE TABLE secret_rotation_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL CHECK (generation >= 0),
  updated_at TEXT NOT NULL
);

-- Each key has one permission: write readings, read the state, or log maintenance.
CREATE TABLE machine_api_keys (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE CHECK (length(CAST(public_id AS BLOB)) = 16),
  verification_digest BLOB NOT NULL CHECK (length(verification_digest) = 32),
  label TEXT NOT NULL CHECK (length(CAST(label AS BLOB)) BETWEEN 1 AND 120),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  replacement_for_id TEXT,
  permission TEXT NOT NULL DEFAULT 'write' CHECK (permission IN ('write', 'read', 'maintain'))
);

CREATE TABLE read_clients (
  connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE RESTRICT,
  name TEXT NOT NULL UNIQUE CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 120),
  current_machine_key_id TEXT NOT NULL UNIQUE REFERENCES machine_api_keys(id) ON DELETE RESTRICT,
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT
);
`;

const ACTIVITY_SQL = `
CREATE TABLE activity_retention (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  retention_days INTEGER NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 1 AND 3650),
  updated_at TEXT NOT NULL
);

CREATE TABLE activity_log (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL
    CHECK (category IN ('security', 'admin', 'domain', 'integration', 'outbox', 'system')),
  action TEXT NOT NULL CHECK (length(CAST(action AS BLOB)) BETWEEN 1 AND 80),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'operator', 'system', 'machine')),
  actor_id TEXT CHECK (actor_id IS NULL OR length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 255),
  session_id TEXT CHECK (session_id IS NULL OR length(CAST(session_id AS BLOB)) BETWEEN 1 AND 255),
  entity_type TEXT CHECK (entity_type IS NULL
    OR length(CAST(entity_type AS BLOB)) BETWEEN 1 AND 255),
  entity_id TEXT CHECK (entity_id IS NULL OR length(CAST(entity_id AS BLOB)) BETWEEN 1 AND 255),
  details_json TEXT CHECK (details_json IS NULL OR length(CAST(details_json AS BLOB)) <= 2048),
  occurred_at TEXT NOT NULL
);
CREATE INDEX idx_activity_log_occurred_at ON activity_log (occurred_at);
CREATE TRIGGER trg_activity_log_no_update BEFORE UPDATE ON activity_log
BEGIN
  SELECT RAISE(ABORT, 'activity_log is append-only');
END;

CREATE TABLE deletion_audit (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  entity_type TEXT NOT NULL CHECK (length(CAST(entity_type AS BLOB)) BETWEEN 1 AND 255),
  entity_id TEXT NOT NULL CHECK (length(CAST(entity_id AS BLOB)) BETWEEN 1 AND 255),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'operator', 'system', 'machine')),
  actor_id TEXT CHECK (actor_id IS NULL OR length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 255),
  reason TEXT CHECK (reason IS NULL OR length(CAST(reason AS BLOB)) BETWEEN 1 AND 255),
  impacts_json TEXT NOT NULL CHECK (length(CAST(impacts_json AS BLOB)) BETWEEN 1 AND 2048),
  deleted_at TEXT NOT NULL
);
CREATE INDEX idx_deletion_audit_deleted_at ON deletion_audit (deleted_at);
CREATE TRIGGER trg_deletion_audit_no_update BEFORE UPDATE ON deletion_audit
BEGIN
  SELECT RAISE(ABORT, 'deletion_audit is immutable');
END;
CREATE TRIGGER trg_deletion_audit_no_delete BEFORE DELETE ON deletion_audit
BEGIN
  SELECT RAISE(ABORT, 'deletion_audit is immutable');
END;
`;

const KEGS_SQL = `
CREATE TABLE kegs (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  keg_number INTEGER NOT NULL UNIQUE CHECK (keg_number >= 1),
  label TEXT CHECK (label IS NULL OR length(CAST(label AS BLOB)) BETWEEN 1 AND 120),
  capacity_ml INTEGER NOT NULL CHECK (capacity_ml > 0),
  current_tare_g INTEGER NOT NULL CHECK (current_tare_g >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE keg_tare_history (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  keg_id TEXT NOT NULL REFERENCES kegs(id) ON DELETE CASCADE,
  previous_tare_g INTEGER CHECK (previous_tare_g IS NULL OR previous_tare_g >= 0),
  new_tare_g INTEGER NOT NULL CHECK (new_tare_g >= 0),
  recorded_at TEXT NOT NULL,
  reason TEXT CHECK (reason IS NULL OR length(CAST(reason AS BLOB)) BETWEEN 1 AND 255),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'operator', 'system', 'machine')),
  actor_id TEXT CHECK (actor_id IS NULL OR length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 255)
);
CREATE INDEX idx_keg_tare_history_keg_recorded ON keg_tare_history (keg_id, recorded_at);
CREATE TRIGGER trg_keg_tare_history_no_update BEFORE UPDATE ON keg_tare_history
BEGIN
  SELECT RAISE(ABORT, 'keg_tare_history is append-only');
END;

CREATE TABLE keg_maintenance_records (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  keg_id TEXT NOT NULL REFERENCES kegs(id) ON DELETE CASCADE,
  maintenance_type TEXT NOT NULL CHECK (length(CAST(maintenance_type AS BLOB)) BETWEEN 1 AND 80),
  notes TEXT CHECK (notes IS NULL OR length(CAST(notes AS BLOB)) BETWEEN 1 AND 2048),
  recorded_at TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'operator', 'system', 'machine')),
  actor_id TEXT CHECK (actor_id IS NULL OR length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 255)
);
CREATE INDEX idx_keg_maintenance_keg_recorded ON keg_maintenance_records (keg_id, recorded_at);
CREATE TRIGGER trg_keg_maintenance_records_no_update BEFORE UPDATE ON keg_maintenance_records
BEGIN
  SELECT RAISE(ABORT, 'keg_maintenance_records is append-only');
END;
`;

const BEVERAGES_AND_RECIPES_SQL = `
CREATE TABLE beverage_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fallback_fg REAL NOT NULL DEFAULT 1.008 CHECK (fallback_fg BETWEEN 0.5 AND 2.0),
  brewfather_completion_policy TEXT NOT NULL DEFAULT 'never'
    CHECK (brewfather_completion_policy IN ('never', 'ask', 'completed')),
  updated_at TEXT NOT NULL
);

CREATE TABLE beverages (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  ownership_type TEXT NOT NULL CHECK (ownership_type IN ('custom', 'brewfather')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE custom_beverage_profiles (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 160),
  beverage_type TEXT NOT NULL
    CHECK (beverage_type IN ('beer', 'cider', 'mead', 'seltzer', 'soda', 'water', 'cocktail', 'kombucha', 'coffee', 'other')),
  style TEXT CHECK (style IS NULL OR length(CAST(style AS BLOB)) BETWEEN 1 AND 120),
  abv REAL CHECK (abv IS NULL OR (abv >= 0 AND abv <= 100)),
  ibu REAL CHECK (ibu IS NULL OR (ibu >= 0 AND ibu <= 2000)),
  og REAL CHECK (og IS NULL OR (og >= 0.5 AND og <= 2.0)),
  fg REAL CHECK (fg IS NULL OR (fg >= 0.5 AND fg <= 2.0)),
  srm REAL CHECK (srm IS NULL OR (srm >= 0 AND srm <= 100)),
  display_color TEXT CHECK (display_color IS NULL
    OR length(CAST(display_color AS BLOB)) BETWEEN 1 AND 32),
  description TEXT CHECK (description IS NULL OR length(CAST(description AS BLOB)) <= 4000),
  fill_glass TEXT CHECK (fill_glass IS NULL OR length(CAST(fill_glass AS BLOB)) BETWEEN 1 AND 64),
  manual_density_override REAL CHECK (manual_density_override IS NULL
    OR (manual_density_override >= 0.5 AND manual_density_override <= 2.0)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE custom_recipes (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL UNIQUE REFERENCES beverages(id) ON DELETE CASCADE,
  notes TEXT CHECK (notes IS NULL OR length(CAST(notes AS BLOB)) <= 4000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE custom_recipe_ingredients (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  recipe_id TEXT NOT NULL REFERENCES custom_recipes(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  name TEXT NOT NULL CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 160),
  amount REAL CHECK (amount IS NULL OR amount >= 0),
  unit TEXT CHECK (unit IS NULL OR length(CAST(unit AS BLOB)) BETWEEN 1 AND 32),
  note TEXT CHECK (note IS NULL OR length(CAST(note AS BLOB)) <= 255)
);
CREATE INDEX idx_custom_recipe_ingredients_recipe ON custom_recipe_ingredients (recipe_id, sort_order);

CREATE TABLE custom_recipe_steps (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  recipe_id TEXT NOT NULL REFERENCES custom_recipes(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  name TEXT NOT NULL CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 160),
  temperature_c REAL CHECK (temperature_c IS NULL OR (temperature_c >= -50
    AND temperature_c <= 150)),
  time_minutes REAL CHECK (time_minutes IS NULL OR time_minutes >= 0),
  note TEXT CHECK (note IS NULL OR length(CAST(note AS BLOB)) <= 1000)
);
CREATE INDEX idx_custom_recipe_steps_recipe ON custom_recipe_steps (recipe_id, sort_order);

CREATE TABLE brewfather_accounts (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) BETWEEN 1 AND 64),
  user_id TEXT NOT NULL CHECK (length(CAST(user_id AS BLOB)) BETWEEN 1 AND 120),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  discovery_statuses_json TEXT NOT NULL DEFAULT '["Planning","Brewing","Fermenting","Conditioning","Completed"]'
    CHECK (length(CAST(discovery_statuses_json AS BLOB)) <= 512),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE brewfather_candidate_cache (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  account_id TEXT NOT NULL REFERENCES brewfather_accounts(id) ON DELETE CASCADE,
  source_batch_id TEXT NOT NULL CHECK (length(CAST(source_batch_id AS BLOB)) BETWEEN 1 AND 256),
  batch_name TEXT CHECK (batch_name IS NULL OR length(CAST(batch_name AS BLOB)) <= 160),
  batch_number TEXT CHECK (batch_number IS NULL OR length(CAST(batch_number AS BLOB)) <= 64),
  status TEXT NOT NULL CHECK (length(CAST(status AS BLOB)) <= 32),
  brewer TEXT CHECK (brewer IS NULL OR length(CAST(brewer AS BLOB)) <= 120),
  recipe_name TEXT CHECK (recipe_name IS NULL OR length(CAST(recipe_name AS BLOB)) <= 160),
  style TEXT CHECK (style IS NULL OR length(CAST(style AS BLOB)) <= 120),
  brew_date TEXT,
  estimated_og REAL,
  estimated_fg REAL,
  estimated_abv REAL,
  estimated_ibu REAL,
  estimated_srm REAL,
  raw_summary_json TEXT CHECK (raw_summary_json IS NULL
    OR length(CAST(raw_summary_json AS BLOB)) <= 32768),
  summary_fingerprint TEXT NOT NULL CHECK (length(CAST(summary_fingerprint AS BLOB)) = 64),
  synced_at TEXT NOT NULL,
  UNIQUE (account_id, source_batch_id)
);
CREATE INDEX idx_brewfather_candidate_cache_account_status ON brewfather_candidate_cache (account_id, status);

CREATE TABLE brewfather_beverage_links (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES brewfather_accounts(id) ON DELETE RESTRICT,
  source_batch_id TEXT NOT NULL CHECK (length(CAST(source_batch_id AS BLOB)) BETWEEN 1 AND 256),
  sync_state TEXT NOT NULL CHECK (sync_state IN ('synced', 'stale', 'error', 'pending')),
  last_synced_at TEXT,
  last_error_message TEXT CHECK (last_error_message IS NULL
    OR length(CAST(last_error_message AS BLOB)) <= 255),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, source_batch_id)
);

CREATE TABLE brewfather_source_profiles (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 160),
  beverage_type TEXT NOT NULL
    CHECK (beverage_type IN ('beer', 'cider', 'mead', 'seltzer', 'soda', 'water', 'cocktail', 'kombucha', 'coffee', 'other')),
  style TEXT CHECK (style IS NULL OR length(CAST(style AS BLOB)) BETWEEN 1 AND 120),
  abv REAL CHECK (abv IS NULL OR (abv >= 0 AND abv <= 100)),
  ibu REAL CHECK (ibu IS NULL OR (ibu >= 0 AND ibu <= 2000)),
  og REAL CHECK (og IS NULL OR (og >= 0.5 AND og <= 2.0)),
  fg REAL CHECK (fg IS NULL OR (fg >= 0.5 AND fg <= 2.0)),
  srm REAL CHECK (srm IS NULL OR (srm >= 0 AND srm <= 100)),
  display_color TEXT CHECK (display_color IS NULL
    OR length(CAST(display_color AS BLOB)) BETWEEN 1 AND 32),
  description TEXT CHECK (description IS NULL OR length(CAST(description AS BLOB)) <= 4000),
  raw_source_json TEXT CHECK (raw_source_json IS NULL
    OR length(CAST(raw_source_json AS BLOB)) <= 65536),
  source_fingerprint TEXT NOT NULL CHECK (length(CAST(source_fingerprint AS BLOB)) = 64),
  updated_at TEXT NOT NULL
);

CREATE TABLE brewfather_presentation_overrides (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  override_name_present INTEGER NOT NULL DEFAULT 0 CHECK (override_name_present IN (0, 1)),
  name TEXT CHECK (override_name_present = 0 OR (name IS NOT NULL
    AND length(CAST(name AS BLOB)) BETWEEN 1 AND 160)),
  override_beverage_type_present INTEGER NOT NULL DEFAULT 0
    CHECK (override_beverage_type_present IN (0, 1)),
  beverage_type TEXT CHECK (beverage_type IS NULL
    OR beverage_type IN ('beer', 'cider', 'mead', 'seltzer', 'soda', 'water', 'cocktail', 'kombucha', 'coffee', 'other')),
  override_style_present INTEGER NOT NULL DEFAULT 0 CHECK (override_style_present IN (0, 1)),
  style TEXT CHECK (style IS NULL OR length(CAST(style AS BLOB)) BETWEEN 1 AND 120),
  override_abv_present INTEGER NOT NULL DEFAULT 0 CHECK (override_abv_present IN (0, 1)),
  abv REAL CHECK (abv IS NULL OR (abv >= 0 AND abv <= 100)),
  override_ibu_present INTEGER NOT NULL DEFAULT 0 CHECK (override_ibu_present IN (0, 1)),
  ibu REAL CHECK (ibu IS NULL OR (ibu >= 0 AND ibu <= 2000)),
  override_og_present INTEGER NOT NULL DEFAULT 0 CHECK (override_og_present IN (0, 1)),
  og REAL CHECK (og IS NULL OR (og >= 0.5 AND og <= 2.0)),
  override_fg_present INTEGER NOT NULL DEFAULT 0 CHECK (override_fg_present IN (0, 1)),
  fg REAL CHECK (fg IS NULL OR (fg >= 0.5 AND fg <= 2.0)),
  override_srm_present INTEGER NOT NULL DEFAULT 0 CHECK (override_srm_present IN (0, 1)),
  srm REAL CHECK (srm IS NULL OR (srm >= 0 AND srm <= 100)),
  override_display_color_present INTEGER NOT NULL DEFAULT 0
    CHECK (override_display_color_present IN (0, 1)),
  display_color TEXT CHECK (display_color IS NULL
    OR length(CAST(display_color AS BLOB)) BETWEEN 1 AND 32),
  override_description_present INTEGER NOT NULL DEFAULT 0
    CHECK (override_description_present IN (0, 1)),
  description TEXT CHECK (description IS NULL OR length(CAST(description AS BLOB)) <= 4000),
  override_fill_glass_present INTEGER NOT NULL DEFAULT 0
    CHECK (override_fill_glass_present IN (0, 1)),
  fill_glass TEXT CHECK (fill_glass IS NULL OR length(CAST(fill_glass AS BLOB)) BETWEEN 1 AND 64),
  override_manual_density_override_present INTEGER NOT NULL DEFAULT 0
    CHECK (override_manual_density_override_present IN (0, 1)),
  manual_density_override REAL CHECK (manual_density_override IS NULL
    OR (manual_density_override >= 0.5 AND manual_density_override <= 2.0)),
  updated_at TEXT NOT NULL
);

CREATE TABLE beverage_source_recipe_snapshots (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL CHECK (length(CAST(account_id AS BLOB)) BETWEEN 1 AND 64),
  source_batch_id TEXT NOT NULL CHECK (length(CAST(source_batch_id AS BLOB)) BETWEEN 1 AND 256),
  source_recipe_id TEXT CHECK (source_recipe_id IS NULL
    OR length(CAST(source_recipe_id AS BLOB)) <= 256),
  state TEXT NOT NULL CHECK (state IN ('linked_current', 'detached', 'superseded')),
  version INTEGER NOT NULL CHECK (version >= 1),
  recipe_json TEXT NOT NULL CHECK (length(CAST(recipe_json AS BLOB)) BETWEEN 1 AND 262144),
  recipe_fingerprint TEXT NOT NULL CHECK (length(CAST(recipe_fingerprint AS BLOB)) = 64),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_beverage_source_recipe_snapshots_linked ON beverage_source_recipe_snapshots (beverage_id)
  WHERE state = 'linked_current';
CREATE INDEX idx_beverage_source_recipe_snapshots_beverage ON beverage_source_recipe_snapshots (beverage_id, version DESC);

CREATE TABLE beverage_sensory_overrides (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  malt REAL CHECK (malt IS NULL OR (malt >= 0 AND malt <= 10)),
  hops REAL CHECK (hops IS NULL OR (hops >= 0 AND hops <= 10)),
  bitterness REAL CHECK (bitterness IS NULL OR (bitterness >= 0 AND bitterness <= 10)),
  sweetness REAL CHECK (sweetness IS NULL OR (sweetness >= 0 AND sweetness <= 10)),
  body REAL CHECK (body IS NULL OR (body >= 0 AND body <= 10)),
  roast REAL CHECK (roast IS NULL OR (roast >= 0 AND roast <= 10)),
  tartness REAL CHECK (tartness IS NULL OR (tartness >= 0 AND tartness <= 10)),
  alcohol REAL CHECK (alcohol IS NULL OR (alcohol >= 0 AND alcohol <= 10)),
  updated_at TEXT NOT NULL
);

CREATE TABLE beverage_pour_settings (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  pour_size_ml REAL NOT NULL CHECK (typeof(pour_size_ml) IN ('integer', 'real') AND pour_size_ml > 0
    AND pour_size_ml < 1.7976931348623157e308),
  updated_at TEXT NOT NULL
);

-- Where a beverage is before it is in a keg, and what guests may see of it. The status is
-- Brewfather's own, or one chosen by hand, which is the only way to get 'Cold crashing'.
CREATE TABLE beverage_brewing (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  status TEXT CHECK (status IS NULL
    OR status IN ('Planning', 'Brewing', 'Fermenting', 'Cold crashing', 'Conditioning', 'Completed', 'Archived')),
  since TEXT CHECK (since IS NULL OR status IS NOT NULL),
  steps_json TEXT CHECK (steps_json IS NULL OR (status IS NOT NULL
    AND length(CAST(steps_json AS BLOB)) <= 16384)),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  mystery INTEGER NOT NULL DEFAULT 0 CHECK (mystery IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE bottom_line_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  show_on_deck INTEGER NOT NULL CHECK (show_on_deck IN (0, 1)),
  show_conditioning INTEGER NOT NULL CHECK (show_conditioning IN (0, 1)),
  show_cold_crashing INTEGER NOT NULL CHECK (show_cold_crashing IN (0, 1)),
  show_fermenting INTEGER NOT NULL CHECK (show_fermenting IN (0, 1)),
  updated_at TEXT NOT NULL
);
`;

const FILLED_KEGS_SQL = `
CREATE TABLE fill_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  auto_delete_beverage_on_last_fill INTEGER NOT NULL DEFAULT 0
    CHECK (auto_delete_beverage_on_last_fill IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE fills (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  keg_id TEXT NOT NULL REFERENCES kegs(id) ON DELETE CASCADE,
  fill_date TEXT NOT NULL CHECK (length(CAST(fill_date AS BLOB)) = 10),
  on_deck_order INTEGER CHECK (on_deck_order IS NULL OR on_deck_order >= 1),
  ended_at TEXT,
  end_reason TEXT CHECK (end_reason IS NULL OR length(CAST(end_reason AS BLOB)) <= 255),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_fills_beverage_id ON fills (beverage_id);
CREATE INDEX idx_fills_keg_id ON fills (keg_id);
CREATE UNIQUE INDEX idx_fills_active_keg ON fills (keg_id) WHERE ended_at IS NULL;
CREATE INDEX idx_fills_on_deck_order ON fills (on_deck_order) WHERE on_deck_order IS NOT NULL;
CREATE TRIGGER trg_telemetry_fill_delete_context BEFORE DELETE ON fills FOR EACH ROW
BEGIN
  UPDATE telemetry_source_tap_status SET captured_assignment_id = NULL, captured_fill_id = NULL
    WHERE captured_fill_id = OLD.id;
  DELETE FROM telemetry_measurements WHERE captured_fill_id = OLD.id;
END;

CREATE TABLE fill_display_preferences (
  fill_id TEXT PRIMARY KEY REFERENCES fills(id) ON DELETE CASCADE,
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  updated_at TEXT NOT NULL
);

-- Mystery belongs to the Filled Keg, so it can be a mystery before it has a Tap.
CREATE TABLE fill_mystery (
  fill_id TEXT PRIMARY KEY REFERENCES fills(id) ON DELETE CASCADE,
  reveal_beverage_type INTEGER NOT NULL DEFAULT 0 CHECK (reveal_beverage_type IN (0,1)),
  reveal_style INTEGER NOT NULL DEFAULT 0 CHECK (reveal_style IN (0,1)),
  reveal_abv INTEGER NOT NULL DEFAULT 0 CHECK (reveal_abv IN (0,1)),
  reveal_ibu INTEGER NOT NULL DEFAULT 0 CHECK (reveal_ibu IN (0,1)),
  reveal_og INTEGER NOT NULL DEFAULT 0 CHECK (reveal_og IN (0,1)),
  reveal_fg INTEGER NOT NULL DEFAULT 0 CHECK (reveal_fg IN (0,1)),
  reveal_srm INTEGER NOT NULL DEFAULT 0 CHECK (reveal_srm IN (0,1)),
  reveal_description INTEGER NOT NULL DEFAULT 0 CHECK (reveal_description IN (0,1)),
  reveal_recipe INTEGER NOT NULL DEFAULT 0 CHECK (reveal_recipe IN (0,1)),
  reveal_sensory INTEGER NOT NULL DEFAULT 0 CHECK (reveal_sensory IN (0,1)),
  reveal_history INTEGER NOT NULL DEFAULT 0 CHECK (reveal_history IN (0,1)),
  updated_at TEXT NOT NULL
);

-- Counts only: nothing says who gave a rating, or when.
CREATE TABLE fill_ratings (
  fill_id TEXT NOT NULL REFERENCES fills(id) ON DELETE CASCADE,
  blind INTEGER NOT NULL CHECK (blind IN (0, 1)),
  rating TEXT NOT NULL CHECK (rating IN ('not_for_me', 'good', 'love_it')),
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (fill_id, blind, rating)
);

-- What was already said about a Filled Keg, so that nothing says it a second time.
CREATE TABLE fill_notices (
  fill_id TEXT NOT NULL REFERENCES fills(id) ON DELETE CASCADE,
  notice TEXT NOT NULL CHECK (notice IN ('low', 'critical', 'empty_soon')),
  sent_at TEXT NOT NULL,
  PRIMARY KEY (fill_id, notice)
);
`;

const TAPS_SQL = `
-- level_paused_at: since when the Tap's scale is being checked, so its weight says nothing about
-- the keg.
CREATE TABLE taps (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  tap_number INTEGER NOT NULL UNIQUE CHECK (tap_number >= 1),
  name TEXT CHECK (name IS NULL OR length(CAST(name AS BLOB)) BETWEEN 1 AND 120),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  first_used_at TEXT,
  retired_at TEXT,
  gas_type TEXT CHECK (gas_type IS NULL OR length(CAST(gas_type AS BLOB)) BETWEEN 1 AND 64),
  serving_pressure_kpa REAL CHECK (serving_pressure_kpa IS NULL OR serving_pressure_kpa >= 0),
  line_length_mm INTEGER CHECK (line_length_mm IS NULL OR line_length_mm >= 0),
  line_diameter_mm REAL CHECK (line_diameter_mm IS NULL OR line_diameter_mm > 0),
  notes TEXT CHECK (notes IS NULL OR length(CAST(notes AS BLOB)) <= 2048),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  level_paused_at TEXT
);
CREATE INDEX idx_taps_tap_number ON taps (tap_number);
CREATE TRIGGER trg_taps_first_used_at_monotonic BEFORE UPDATE OF first_used_at ON taps FOR EACH ROW
  WHEN OLD.first_used_at IS NOT NULL AND (NEW.first_used_at IS NULL
  OR NEW.first_used_at <> OLD.first_used_at)
BEGIN
  SELECT RAISE(ABORT, 'first_used_at is monotonic and cannot be cleared or changed');
END;
CREATE TRIGGER trg_taps_no_delete_if_used BEFORE DELETE ON taps FOR EACH ROW
  WHEN OLD.first_used_at IS NOT NULL OR OLD.retired_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'used or retired taps cannot be deleted');
END;

CREATE TABLE tap_assignment_lifecycles (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE RESTRICT,
  fill_id TEXT NOT NULL REFERENCES fills(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT CHECK (end_reason IS NULL OR length(CAST(end_reason AS BLOB)) <= 255),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_tap_assignment_lifecycles_tap_id ON tap_assignment_lifecycles (tap_id);
CREATE INDEX idx_tap_assignment_lifecycles_fill_id ON tap_assignment_lifecycles (fill_id);
CREATE UNIQUE INDEX idx_tap_assignment_lifecycles_active_tap ON tap_assignment_lifecycles (tap_id)
  WHERE ended_at IS NULL;
CREATE UNIQUE INDEX idx_tap_assignment_lifecycles_active_fill ON tap_assignment_lifecycles (fill_id)
  WHERE ended_at IS NULL;
CREATE INDEX idx_tap_assignments_fill_assigned_at ON tap_assignment_lifecycles (fill_id, assigned_at, id);
CREATE TRIGGER trg_tap_assignment_lifecycles_no_update_closed BEFORE UPDATE ON tap_assignment_lifecycles FOR EACH ROW
  WHEN OLD.ended_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'closed assignment lifecycles are immutable');
END;
CREATE TRIGGER trg_tap_assignment_lifecycles_immutable_fields BEFORE UPDATE ON tap_assignment_lifecycles FOR EACH ROW
  WHEN NEW.id <> OLD.id OR NEW.tap_id <> OLD.tap_id OR NEW.fill_id <> OLD.fill_id
  OR NEW.assigned_at <> OLD.assigned_at OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'assignment lifecycle identities and open timestamps are immutable');
END;
CREATE TRIGGER trg_tap_assignment_lifecycles_no_open_reason BEFORE UPDATE ON tap_assignment_lifecycles FOR EACH ROW
  WHEN NEW.ended_at IS NULL AND NEW.end_reason IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'open assignment lifecycles cannot have an end reason');
END;
CREATE TRIGGER trg_telemetry_assignment_delete_context BEFORE DELETE ON tap_assignment_lifecycles FOR EACH ROW
BEGIN
  UPDATE telemetry_source_tap_status SET captured_assignment_id = NULL, captured_fill_id = NULL
    WHERE captured_assignment_id = OLD.id;
  DELETE FROM telemetry_measurements WHERE captured_assignment_id = OLD.id;
END;

CREATE TABLE tap_line_maintenance_records (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE RESTRICT,
  maintenance_type TEXT NOT NULL
    CHECK (maintenance_type IN ('line_cleaned', 'sanitized', 'inspection', 'repair', 'other')),
  performed_at TEXT NOT NULL,
  notes TEXT CHECK (notes IS NULL OR length(CAST(notes AS BLOB)) BETWEEN 1 AND 2048),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('operator', 'admin', 'system')),
  actor_id TEXT CHECK (actor_id IS NULL OR length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 255),
  session_id TEXT CHECK (session_id IS NULL OR length(CAST(session_id AS BLOB)) BETWEEN 1 AND 255),
  recorded_at TEXT NOT NULL,
  resulting_due_at TEXT
);
CREATE INDEX idx_tap_line_maintenance_records_tap_performed_id ON tap_line_maintenance_records (tap_id, performed_at, id);
CREATE TRIGGER trg_tap_line_maintenance_records_no_update BEFORE UPDATE ON tap_line_maintenance_records
BEGIN
  SELECT RAISE(ABORT, 'tap_line_maintenance_records is append-only');
END;

-- The ordered choices of input per Tap and role.
CREATE TABLE tap_telemetry_inputs (
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('level', 'condition', 'flow')),
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 3),
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tap_id, role, position),
  UNIQUE (tap_id, role, source_id)
);
CREATE INDEX idx_tap_telemetry_inputs_source ON tap_telemetry_inputs (source_id);
CREATE TRIGGER trg_tap_telemetry_inputs_no_disabled_insert BEFORE INSERT ON tap_telemetry_inputs FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM telemetry_sources WHERE id = NEW.source_id AND disabled_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'disabled telemetry sources cannot be Tap inputs');
END;

-- Which of the choices is in use. A source that has a role can't be disabled.
CREATE TABLE tap_telemetry_authority (
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('level', 'condition', 'flow')),
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  changed_at TEXT NOT NULL,
  PRIMARY KEY (tap_id, role)
);
CREATE INDEX idx_tap_telemetry_authority_source ON tap_telemetry_authority (source_id);
CREATE TRIGGER trg_tap_telemetry_authority_no_disabled_insert BEFORE INSERT ON tap_telemetry_authority FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM telemetry_sources WHERE id = NEW.source_id AND disabled_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'disabled telemetry sources cannot be Tap authority');
END;
CREATE TRIGGER trg_tap_telemetry_authority_no_disabled_update BEFORE UPDATE ON tap_telemetry_authority FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM telemetry_sources WHERE id = NEW.source_id AND disabled_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'disabled telemetry sources cannot be Tap authority');
END;
`;

const TELEMETRY_SQL = `
CREATE TABLE telemetry_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  max_batch_size INTEGER NOT NULL DEFAULT 100 CHECK (max_batch_size BETWEEN 1 AND 100),
  max_future_skew_seconds INTEGER NOT NULL DEFAULT 300
    CHECK (max_future_skew_seconds BETWEEN 0 AND 3600),
  reconnect_horizon_seconds INTEGER NOT NULL DEFAULT 21600
    CHECK (reconnect_horizon_seconds BETWEEN 60 AND 86400),
  raw_retention_seconds INTEGER NOT NULL DEFAULT 21600
    CHECK (raw_retention_seconds BETWEEN 300 AND 86400),
  receipt_retention_seconds INTEGER NOT NULL DEFAULT 86400
    CHECK (receipt_retention_seconds BETWEEN 3600 AND 604800),
  rate_limit_samples_per_minute INTEGER NOT NULL DEFAULT 600
    CHECK (rate_limit_samples_per_minute BETWEEN 1 AND 6000),
  rate_limit_burst_samples INTEGER NOT NULL DEFAULT 100
    CHECK (rate_limit_burst_samples BETWEEN 1 AND 1000),
  updated_at TEXT NOT NULL,
  CHECK (receipt_retention_seconds >= reconnect_horizon_seconds
    AND receipt_retention_seconds >= raw_retention_seconds
    AND max_batch_size <= rate_limit_burst_samples)
);

CREATE TABLE telemetry_sources (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  name TEXT NOT NULL UNIQUE CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 120),
  current_machine_key_id TEXT NOT NULL UNIQUE REFERENCES machine_api_keys(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  disabled_at TEXT NULL
);
CREATE INDEX idx_telemetry_sources_current_machine_key ON telemetry_sources (current_machine_key_id);
CREATE TRIGGER trg_telemetry_sources_disabled_immutable BEFORE UPDATE ON telemetry_sources FOR EACH ROW
  WHEN OLD.disabled_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'disabled telemetry sources are immutable');
END;
CREATE TRIGGER trg_telemetry_sources_disabled_no_delete BEFORE DELETE ON telemetry_sources FOR EACH ROW
  WHEN OLD.disabled_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'disabled telemetry sources cannot be deleted');
END;
CREATE TRIGGER trg_telemetry_sources_no_disable_with_authority BEFORE UPDATE OF disabled_at ON telemetry_sources FOR EACH ROW
  WHEN OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL AND EXISTS (SELECT 1
  FROM tap_telemetry_authority WHERE source_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'telemetry sources with Tap authority cannot be disabled');
END;
CREATE TRIGGER trg_telemetry_sources_no_disable_with_input BEFORE UPDATE OF disabled_at ON telemetry_sources FOR EACH ROW
  WHEN OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL AND EXISTS (SELECT 1
  FROM tap_telemetry_inputs WHERE source_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'telemetry sources that are a Tap input cannot be disabled');
END;

CREATE TABLE telemetry_ingest_receipts (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  identity_kind TEXT NOT NULL CHECK (identity_kind IN ('client_sample_id', 'fallback')),
  client_sample_id TEXT CHECK (client_sample_id IS NULL
    OR length(CAST(client_sample_id AS BLOB)) BETWEEN 1 AND 128),
  measured_at_epoch_ms INTEGER NOT NULL,
  payload_digest TEXT NOT NULL CHECK (length(CAST(payload_digest AS BLOB)) = 64
    AND payload_digest NOT GLOB '*[^0-9a-f]*'),
  normalization_version INTEGER NOT NULL CHECK (normalization_version = 1),
  outcome TEXT NOT NULL CHECK (outcome IN ('accepted', 'rejected')),
  outcome_code TEXT NOT NULL CHECK (length(CAST(outcome_code AS BLOB)) BETWEEN 1 AND 64),
  accepted_measurement_id TEXT CHECK (accepted_measurement_id IS NULL
    OR length(CAST(accepted_measurement_id AS BLOB)) = 36),
  measured_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  CHECK ((outcome = 'accepted' AND accepted_measurement_id IS NOT NULL) OR (outcome = 'rejected'
    AND accepted_measurement_id IS NULL)),
  CHECK ((identity_kind = 'client_sample_id' AND client_sample_id IS NOT NULL)
    OR (identity_kind = 'fallback' AND client_sample_id IS NULL))
);
CREATE UNIQUE INDEX idx_telemetry_receipts_client_identity ON telemetry_ingest_receipts (source_id, client_sample_id)
  WHERE client_sample_id IS NOT NULL;
CREATE UNIQUE INDEX idx_telemetry_receipts_fallback_identity ON telemetry_ingest_receipts (source_id, tap_id, measured_at_epoch_ms)
  WHERE client_sample_id IS NULL;
CREATE INDEX idx_telemetry_receipts_processed_at ON telemetry_ingest_receipts (processed_at);
CREATE TRIGGER trg_telemetry_receipts_no_update BEFORE UPDATE ON telemetry_ingest_receipts
BEGIN
  SELECT RAISE(ABORT, 'telemetry receipts are immutable');
END;

CREATE TABLE telemetry_source_tap_status (
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  latest_measurement_id TEXT REFERENCES telemetry_measurements(id) ON DELETE SET NULL,
  latest_measured_at TEXT NOT NULL,
  latest_measured_at_epoch_ms INTEGER NOT NULL,
  latest_received_at TEXT NOT NULL,
  normalization_version INTEGER NOT NULL CHECK (normalization_version = 1),
  primary_kind TEXT NOT NULL
    CHECK (primary_kind IN ('total_weight', 'remaining_volume', 'fill_percentage')),
  total_mass_g REAL CHECK (total_mass_g IS NULL OR total_mass_g >= 0),
  remaining_volume_ml REAL CHECK (remaining_volume_ml IS NULL OR remaining_volume_ml >= 0),
  fill_percentage REAL CHECK (fill_percentage IS NULL OR (fill_percentage >= 0
    AND fill_percentage <= 100)),
  temperature_c REAL CHECK (temperature_c IS NULL OR (temperature_c >= -273.15
    AND temperature_c <= 1000)),
  captured_assignment_id TEXT REFERENCES tap_assignment_lifecycles(id) ON DELETE SET NULL,
  captured_fill_id TEXT REFERENCES fills(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  CHECK ((primary_kind = 'total_weight' AND total_mass_g IS NOT NULL AND remaining_volume_ml IS NULL
    AND fill_percentage IS NULL) OR (primary_kind = 'remaining_volume'
    AND remaining_volume_ml IS NOT NULL AND total_mass_g IS NULL AND fill_percentage IS NULL)
    OR (primary_kind = 'fill_percentage' AND fill_percentage IS NOT NULL AND total_mass_g IS NULL
    AND remaining_volume_ml IS NULL)),
  CHECK ((captured_assignment_id IS NULL AND captured_fill_id IS NULL)
    OR (captured_assignment_id IS NOT NULL AND captured_fill_id IS NOT NULL)),
  PRIMARY KEY (source_id, tap_id)
);
CREATE INDEX idx_telemetry_source_tap_status_tap ON telemetry_source_tap_status (tap_id);
CREATE TRIGGER trg_telemetry_source_tap_status_validate_insert BEFORE INSERT ON telemetry_source_tap_status FOR EACH ROW
  WHEN (NEW.captured_assignment_id IS NOT NULL AND NOT EXISTS (SELECT 1
  FROM tap_assignment_lifecycles WHERE id = NEW.captured_assignment_id
  AND fill_id = NEW.captured_fill_id AND tap_id = NEW.tap_id))
  OR (NEW.latest_measurement_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM telemetry_measurements
  WHERE id = NEW.latest_measurement_id AND source_id = NEW.source_id AND tap_id = NEW.tap_id))
BEGIN
  SELECT RAISE(ABORT, 'telemetry status references inconsistent context');
END;
CREATE TRIGGER trg_telemetry_source_tap_status_validate_update BEFORE UPDATE ON telemetry_source_tap_status FOR EACH ROW
  WHEN (NEW.captured_assignment_id IS NOT NULL AND NOT EXISTS (SELECT 1
  FROM tap_assignment_lifecycles WHERE id = NEW.captured_assignment_id
  AND fill_id = NEW.captured_fill_id AND tap_id = NEW.tap_id))
  OR (NEW.latest_measurement_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM telemetry_measurements
  WHERE id = NEW.latest_measurement_id AND source_id = NEW.source_id AND tap_id = NEW.tap_id))
BEGIN
  SELECT RAISE(ABORT, 'telemetry status references inconsistent context');
END;

-- One row per accepted sample. It may have no keg-level reading (temperature alone).
CREATE TABLE telemetry_measurements (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  measured_at TEXT NOT NULL,
  measured_at_epoch_ms INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  normalization_version INTEGER NOT NULL CHECK (normalization_version = 1),
  primary_kind TEXT CHECK (primary_kind IS NULL
    OR primary_kind IN ('total_weight', 'remaining_volume', 'fill_percentage')),
  total_mass_g REAL CHECK (total_mass_g IS NULL OR total_mass_g >= 0),
  remaining_volume_ml REAL CHECK (remaining_volume_ml IS NULL OR remaining_volume_ml >= 0),
  fill_percentage REAL CHECK (fill_percentage IS NULL OR (fill_percentage >= 0
    AND fill_percentage <= 100)),
  temperature_c REAL CHECK (temperature_c IS NULL OR (temperature_c >= -273.15
    AND temperature_c <= 1000)),
  captured_assignment_id TEXT REFERENCES tap_assignment_lifecycles(id) ON DELETE SET NULL,
  captured_fill_id TEXT REFERENCES fills(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  CHECK ((primary_kind IS NULL AND total_mass_g IS NULL AND remaining_volume_ml IS NULL
    AND fill_percentage IS NULL) OR (primary_kind IS 'total_weight' AND total_mass_g IS NOT NULL
    AND remaining_volume_ml IS NULL AND fill_percentage IS NULL)
    OR (primary_kind IS 'remaining_volume' AND remaining_volume_ml IS NOT NULL
    AND total_mass_g IS NULL AND fill_percentage IS NULL) OR (primary_kind IS 'fill_percentage'
    AND fill_percentage IS NOT NULL AND total_mass_g IS NULL AND remaining_volume_ml IS NULL)),
  CHECK ((captured_assignment_id IS NULL AND captured_fill_id IS NULL)
    OR (captured_assignment_id IS NOT NULL AND captured_fill_id IS NOT NULL))
);
CREATE INDEX idx_telemetry_measurements_tap_measured ON telemetry_measurements (tap_id, measured_at_epoch_ms);
CREATE INDEX idx_telemetry_measurements_created_at ON telemetry_measurements (created_at);
CREATE TRIGGER trg_telemetry_measurements_no_update BEFORE UPDATE ON telemetry_measurements
BEGIN
  SELECT RAISE(ABORT, 'telemetry measurements are immutable');
END;
CREATE TRIGGER trg_telemetry_measurements_validate_attribution BEFORE INSERT ON telemetry_measurements FOR EACH ROW
  WHEN NEW.captured_assignment_id IS NOT NULL AND NOT EXISTS (SELECT 1
  FROM tap_assignment_lifecycles WHERE id = NEW.captured_assignment_id
  AND fill_id = NEW.captured_fill_id AND tap_id = NEW.tap_id)
BEGIN
  SELECT RAISE(ABORT, 'telemetry measurement attribution is inconsistent');
END;

-- The code's metric registry decides which metrics exist, so a new one needs no migration.
CREATE TABLE telemetry_readings (
  measurement_id TEXT NOT NULL REFERENCES telemetry_measurements(id) ON DELETE CASCADE,
  metric TEXT NOT NULL CHECK (length(CAST(metric AS BLOB)) BETWEEN 1 AND 64
    AND metric NOT GLOB '*[^a-z0-9_]*'),
  value REAL NOT NULL CHECK (typeof(value) IN ('integer', 'real')),
  PRIMARY KEY (measurement_id, metric)
) WITHOUT ROWID;
CREATE TRIGGER trg_telemetry_readings_no_update BEFORE UPDATE ON telemetry_readings
BEGIN
  SELECT RAISE(ABORT, 'telemetry readings are immutable');
END;

-- The latest value of each metric per source and Tap. It outlives raw pruning.
CREATE TABLE telemetry_source_tap_readings (
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  metric TEXT NOT NULL CHECK (length(CAST(metric AS BLOB)) BETWEEN 1 AND 64
    AND metric NOT GLOB '*[^a-z0-9_]*'),
  value REAL NOT NULL CHECK (typeof(value) IN ('integer', 'real')),
  measurement_id TEXT,
  captured_assignment_id TEXT REFERENCES tap_assignment_lifecycles(id) ON DELETE SET NULL,
  measured_at TEXT NOT NULL,
  measured_at_epoch_ms INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (source_id, tap_id, metric)
);
CREATE INDEX idx_telemetry_source_tap_readings_tap ON telemetry_source_tap_readings (tap_id);

CREATE TABLE telemetry_rollup_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hourly_retention_days INTEGER NOT NULL DEFAULT 30 CHECK (typeof(hourly_retention_days) = 'integer'
    AND hourly_retention_days BETWEEN 1 AND 365),
  daily_retention_days INTEGER NOT NULL DEFAULT 730 CHECK (typeof(daily_retention_days) = 'integer'
    AND daily_retention_days BETWEEN 1 AND 3650),
  updated_at TEXT NOT NULL
);

-- Bounded history: min, max, sum and count (mean = sum / count) and the reading measured last.
CREATE TABLE telemetry_rollups_hourly (
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  metric TEXT NOT NULL CHECK (length(CAST(metric AS BLOB)) BETWEEN 1 AND 64
    AND metric NOT GLOB '*[^a-z0-9_]*'),
  bucket_start_epoch_ms INTEGER NOT NULL CHECK (typeof(bucket_start_epoch_ms) = 'integer'
    AND bucket_start_epoch_ms % 3600000 = 0),
  min_value REAL NOT NULL CHECK (typeof(min_value) IN ('integer', 'real')),
  max_value REAL NOT NULL CHECK (typeof(max_value) IN ('integer', 'real')),
  sum_value REAL NOT NULL CHECK (typeof(sum_value) IN ('integer', 'real')),
  sample_count INTEGER NOT NULL CHECK (typeof(sample_count) = 'integer' AND sample_count >= 1),
  last_value REAL NOT NULL CHECK (typeof(last_value) IN ('integer', 'real')),
  last_measured_at_epoch_ms INTEGER NOT NULL CHECK (typeof(last_measured_at_epoch_ms) = 'integer'
    AND last_measured_at_epoch_ms >= bucket_start_epoch_ms
    AND last_measured_at_epoch_ms < bucket_start_epoch_ms + 3600000),
  PRIMARY KEY (tap_id, metric, bucket_start_epoch_ms),
  CHECK (min_value <= last_value AND last_value <= max_value)
) WITHOUT ROWID;
CREATE INDEX idx_telemetry_rollups_hourly_bucket ON telemetry_rollups_hourly (bucket_start_epoch_ms);

CREATE TABLE telemetry_rollups_daily (
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  metric TEXT NOT NULL CHECK (length(CAST(metric AS BLOB)) BETWEEN 1 AND 64
    AND metric NOT GLOB '*[^a-z0-9_]*'),
  bucket_start_epoch_ms INTEGER NOT NULL CHECK (typeof(bucket_start_epoch_ms) = 'integer'
    AND bucket_start_epoch_ms % 86400000 = 0),
  min_value REAL NOT NULL CHECK (typeof(min_value) IN ('integer', 'real')),
  max_value REAL NOT NULL CHECK (typeof(max_value) IN ('integer', 'real')),
  sum_value REAL NOT NULL CHECK (typeof(sum_value) IN ('integer', 'real')),
  sample_count INTEGER NOT NULL CHECK (typeof(sample_count) = 'integer' AND sample_count >= 1),
  last_value REAL NOT NULL CHECK (typeof(last_value) IN ('integer', 'real')),
  last_measured_at_epoch_ms INTEGER NOT NULL CHECK (typeof(last_measured_at_epoch_ms) = 'integer'
    AND last_measured_at_epoch_ms >= bucket_start_epoch_ms
    AND last_measured_at_epoch_ms < bucket_start_epoch_ms + 86400000),
  PRIMARY KEY (tap_id, metric, bucket_start_epoch_ms),
  CHECK (min_value <= last_value AND last_value <= max_value)
) WITHOUT ROWID;
CREATE INDEX idx_telemetry_rollups_daily_bucket ON telemetry_rollups_daily (bucket_start_epoch_ms);
`;

const POURS_AND_FORECASTS_SQL = `
CREATE TABLE detector_global_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  candidate_loss_ml REAL NOT NULL CHECK (typeof(candidate_loss_ml) IN ('integer', 'real')
    AND candidate_loss_ml > 0),
  candidate_samples INTEGER NOT NULL CHECK (typeof(candidate_samples) = 'integer'
    AND candidate_samples >= 1),
  candidate_sample_window_ms INTEGER NOT NULL CHECK (typeof(candidate_sample_window_ms) = 'integer'
    AND candidate_sample_window_ms >= 0),
  candidate_lookback_ms INTEGER NOT NULL CHECK (typeof(candidate_lookback_ms) = 'integer'
    AND candidate_lookback_ms >= 0),
  arbitration_ms INTEGER NOT NULL CHECK (typeof(arbitration_ms) = 'integer' AND arbitration_ms >= 0),
  arbitration_minimum_ml REAL NOT NULL CHECK (typeof(arbitration_minimum_ml) IN ('integer', 'real')
    AND arbitration_minimum_ml > 0),
  arbitration_dominance_ratio REAL NOT NULL
    CHECK (typeof(arbitration_dominance_ratio) IN ('integer', 'real')
    AND arbitration_dominance_ratio >= 1),
  meaningful_flow_ml REAL NOT NULL CHECK (typeof(meaningful_flow_ml) IN ('integer', 'real')
    AND meaningful_flow_ml > 0),
  quiet_period_ms INTEGER NOT NULL CHECK (typeof(quiet_period_ms) = 'integer'
    AND quiet_period_ms >= 0),
  hard_timeout_ms INTEGER NOT NULL CHECK (typeof(hard_timeout_ms) = 'integer'
    AND hard_timeout_ms > 0),
  minimum_pour_ml REAL NOT NULL CHECK (typeof(minimum_pour_ml) IN ('integer', 'real')
    AND minimum_pour_ml > 0),
  implausible_jump_ml REAL NOT NULL CHECK (typeof(implausible_jump_ml) IN ('integer', 'real')
    AND implausible_jump_ml > 0),
  jump_stable_samples INTEGER NOT NULL CHECK (typeof(jump_stable_samples) = 'integer'
    AND jump_stable_samples >= 1),
  jump_stable_span_ms INTEGER NOT NULL CHECK (typeof(jump_stable_span_ms) = 'integer'
    AND jump_stable_span_ms >= 0),
  jump_band_ml REAL NOT NULL CHECK (typeof(jump_band_ml) IN ('integer', 'real')
    AND jump_band_ml >= 0),
  baseline_samples INTEGER NOT NULL CHECK (typeof(baseline_samples) = 'integer'
    AND baseline_samples >= 1),
  baseline_span_ms INTEGER NOT NULL CHECK (typeof(baseline_span_ms) = 'integer'
    AND baseline_span_ms >= 0),
  baseline_band_ml REAL NOT NULL CHECK (typeof(baseline_band_ml) IN ('integer', 'real')
    AND baseline_band_ml >= 0),
  settled_samples INTEGER NOT NULL CHECK (typeof(settled_samples) = 'integer'
    AND settled_samples >= 1),
  settled_span_ms INTEGER NOT NULL CHECK (typeof(settled_span_ms) = 'integer'
    AND settled_span_ms >= 0),
  settled_band_ml REAL NOT NULL CHECK (typeof(settled_band_ml) IN ('integer', 'real')
    AND settled_band_ml >= 0),
  cooldown_ms INTEGER NOT NULL CHECK (typeof(cooldown_ms) = 'integer' AND cooldown_ms >= 0),
  history_ms INTEGER NOT NULL CHECK (typeof(history_ms) = 'integer' AND history_ms > 0),
  updated_at TEXT NOT NULL,
  CHECK (candidate_sample_window_ms <= candidate_lookback_ms),
  CHECK (hard_timeout_ms >= quiet_period_ms),
  CHECK (history_ms >= candidate_lookback_ms)
);

CREATE TABLE detector_tap_overrides (
  tap_id TEXT PRIMARY KEY REFERENCES taps(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  candidate_loss_ml REAL CHECK (candidate_loss_ml IS NULL
    OR (typeof(candidate_loss_ml) IN ('integer', 'real') AND candidate_loss_ml > 0)),
  candidate_samples INTEGER CHECK (candidate_samples IS NULL
    OR (typeof(candidate_samples) = 'integer' AND candidate_samples >= 1)),
  candidate_sample_window_ms INTEGER CHECK (candidate_sample_window_ms IS NULL
    OR (typeof(candidate_sample_window_ms) = 'integer' AND candidate_sample_window_ms >= 0)),
  candidate_lookback_ms INTEGER CHECK (candidate_lookback_ms IS NULL
    OR (typeof(candidate_lookback_ms) = 'integer' AND candidate_lookback_ms >= 0)),
  arbitration_ms INTEGER CHECK (arbitration_ms IS NULL OR (typeof(arbitration_ms) = 'integer'
    AND arbitration_ms >= 0)),
  arbitration_minimum_ml REAL CHECK (arbitration_minimum_ml IS NULL
    OR (typeof(arbitration_minimum_ml) IN ('integer', 'real') AND arbitration_minimum_ml > 0)),
  arbitration_dominance_ratio REAL CHECK (arbitration_dominance_ratio IS NULL
    OR (typeof(arbitration_dominance_ratio) IN ('integer', 'real')
    AND arbitration_dominance_ratio >= 1)),
  meaningful_flow_ml REAL CHECK (meaningful_flow_ml IS NULL
    OR (typeof(meaningful_flow_ml) IN ('integer', 'real') AND meaningful_flow_ml > 0)),
  quiet_period_ms INTEGER CHECK (quiet_period_ms IS NULL OR (typeof(quiet_period_ms) = 'integer'
    AND quiet_period_ms >= 0)),
  hard_timeout_ms INTEGER CHECK (hard_timeout_ms IS NULL OR (typeof(hard_timeout_ms) = 'integer'
    AND hard_timeout_ms > 0)),
  minimum_pour_ml REAL CHECK (minimum_pour_ml IS NULL
    OR (typeof(minimum_pour_ml) IN ('integer', 'real') AND minimum_pour_ml > 0)),
  implausible_jump_ml REAL CHECK (implausible_jump_ml IS NULL
    OR (typeof(implausible_jump_ml) IN ('integer', 'real') AND implausible_jump_ml > 0)),
  jump_stable_samples INTEGER CHECK (jump_stable_samples IS NULL
    OR (typeof(jump_stable_samples) = 'integer' AND jump_stable_samples >= 1)),
  jump_stable_span_ms INTEGER CHECK (jump_stable_span_ms IS NULL
    OR (typeof(jump_stable_span_ms) = 'integer' AND jump_stable_span_ms >= 0)),
  jump_band_ml REAL CHECK (jump_band_ml IS NULL OR (typeof(jump_band_ml) IN ('integer', 'real')
    AND jump_band_ml >= 0)),
  baseline_samples INTEGER CHECK (baseline_samples IS NULL OR (typeof(baseline_samples) = 'integer'
    AND baseline_samples >= 1)),
  baseline_span_ms INTEGER CHECK (baseline_span_ms IS NULL OR (typeof(baseline_span_ms) = 'integer'
    AND baseline_span_ms >= 0)),
  baseline_band_ml REAL CHECK (baseline_band_ml IS NULL
    OR (typeof(baseline_band_ml) IN ('integer', 'real') AND baseline_band_ml >= 0)),
  settled_samples INTEGER CHECK (settled_samples IS NULL OR (typeof(settled_samples) = 'integer'
    AND settled_samples >= 1)),
  settled_span_ms INTEGER CHECK (settled_span_ms IS NULL OR (typeof(settled_span_ms) = 'integer'
    AND settled_span_ms >= 0)),
  settled_band_ml REAL CHECK (settled_band_ml IS NULL
    OR (typeof(settled_band_ml) IN ('integer', 'real') AND settled_band_ml >= 0)),
  cooldown_ms INTEGER CHECK (cooldown_ms IS NULL OR (typeof(cooldown_ms) = 'integer'
    AND cooldown_ms >= 0)),
  history_ms INTEGER CHECK (history_ms IS NULL OR (typeof(history_ms) = 'integer'
    AND history_ms > 0)),
  updated_at TEXT NOT NULL
);

CREATE TABLE telemetry_epochs (
  id TEXT PRIMARY KEY,
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  source_id TEXT REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  fill_id TEXT NOT NULL REFERENCES fills(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES tap_assignment_lifecycles(id) ON DELETE CASCADE,
  keg_id TEXT NOT NULL REFERENCES kegs(id) ON DELETE CASCADE,
  capacity_ml REAL NOT NULL CHECK (typeof(capacity_ml) IN ('integer','real') AND capacity_ml > 0),
  tare_g REAL NOT NULL CHECK (typeof(tare_g) IN ('integer','real') AND tare_g >= 0),
  density_g_per_ml REAL NOT NULL CHECK (typeof(density_g_per_ml) IN ('integer','real')
    AND density_g_per_ml > 0),
  density_source TEXT NOT NULL
    CHECK (density_source IN ('manual_override','fg_derived','fallback_fg')),
  normalization_version INTEGER NOT NULL CHECK (normalization_version = 1),
  detector_config_version TEXT NOT NULL CHECK (length(CAST(detector_config_version AS BLOB)) > 0),
  global_config_revision INTEGER NOT NULL CHECK (global_config_revision >= 1),
  tap_override_revision INTEGER CHECK (tap_override_revision >= 1),
  candidate_loss_ml REAL NOT NULL CHECK (typeof(candidate_loss_ml) IN ('integer', 'real')
    AND candidate_loss_ml > 0),
  candidate_samples INTEGER NOT NULL CHECK (typeof(candidate_samples) = 'integer'
    AND candidate_samples >= 1),
  candidate_sample_window_ms INTEGER NOT NULL CHECK (typeof(candidate_sample_window_ms) = 'integer'
    AND candidate_sample_window_ms >= 0),
  candidate_lookback_ms INTEGER NOT NULL CHECK (typeof(candidate_lookback_ms) = 'integer'
    AND candidate_lookback_ms >= 0),
  arbitration_ms INTEGER NOT NULL CHECK (typeof(arbitration_ms) = 'integer' AND arbitration_ms >= 0),
  arbitration_minimum_ml REAL NOT NULL CHECK (typeof(arbitration_minimum_ml) IN ('integer', 'real')
    AND arbitration_minimum_ml > 0),
  arbitration_dominance_ratio REAL NOT NULL
    CHECK (typeof(arbitration_dominance_ratio) IN ('integer', 'real')
    AND arbitration_dominance_ratio >= 1),
  meaningful_flow_ml REAL NOT NULL CHECK (typeof(meaningful_flow_ml) IN ('integer', 'real')
    AND meaningful_flow_ml > 0),
  quiet_period_ms INTEGER NOT NULL CHECK (typeof(quiet_period_ms) = 'integer'
    AND quiet_period_ms >= 0),
  hard_timeout_ms INTEGER NOT NULL CHECK (typeof(hard_timeout_ms) = 'integer'
    AND hard_timeout_ms > 0),
  minimum_pour_ml REAL NOT NULL CHECK (typeof(minimum_pour_ml) IN ('integer', 'real')
    AND minimum_pour_ml > 0),
  implausible_jump_ml REAL NOT NULL CHECK (typeof(implausible_jump_ml) IN ('integer', 'real')
    AND implausible_jump_ml > 0),
  jump_stable_samples INTEGER NOT NULL CHECK (typeof(jump_stable_samples) = 'integer'
    AND jump_stable_samples >= 1),
  jump_stable_span_ms INTEGER NOT NULL CHECK (typeof(jump_stable_span_ms) = 'integer'
    AND jump_stable_span_ms >= 0),
  jump_band_ml REAL NOT NULL CHECK (typeof(jump_band_ml) IN ('integer', 'real')
    AND jump_band_ml >= 0),
  baseline_samples INTEGER NOT NULL CHECK (typeof(baseline_samples) = 'integer'
    AND baseline_samples >= 1),
  baseline_span_ms INTEGER NOT NULL CHECK (typeof(baseline_span_ms) = 'integer'
    AND baseline_span_ms >= 0),
  baseline_band_ml REAL NOT NULL CHECK (typeof(baseline_band_ml) IN ('integer', 'real')
    AND baseline_band_ml >= 0),
  settled_samples INTEGER NOT NULL CHECK (typeof(settled_samples) = 'integer'
    AND settled_samples >= 1),
  settled_span_ms INTEGER NOT NULL CHECK (typeof(settled_span_ms) = 'integer'
    AND settled_span_ms >= 0),
  settled_band_ml REAL NOT NULL CHECK (typeof(settled_band_ml) IN ('integer', 'real')
    AND settled_band_ml >= 0),
  cooldown_ms INTEGER NOT NULL CHECK (typeof(cooldown_ms) = 'integer' AND cooldown_ms >= 0),
  history_ms INTEGER NOT NULL CHECK (typeof(history_ms) = 'integer' AND history_ms > 0),
  arbitration_group_id TEXT REFERENCES detector_arbitration_groups(id) ON DELETE RESTRICT,
  started_at TEXT NOT NULL,
  started_at_epoch_ms INTEGER NOT NULL,
  ended_at TEXT,
  ended_at_epoch_ms INTEGER,
  close_reason TEXT CHECK (close_reason IS NULL
    OR close_reason IN ('assignment_unassigned','assignment_moved','fill_ended','source_changed','capacity_changed','tare_changed','density_changed','detector_config_changed','manual_rebaseline','arbitration_changed')),
  CHECK (candidate_sample_window_ms <= candidate_lookback_ms),
  CHECK (hard_timeout_ms >= quiet_period_ms),
  CHECK (history_ms >= candidate_lookback_ms),
  CHECK ((ended_at IS NULL AND ended_at_epoch_ms IS NULL AND close_reason IS NULL)
    OR (ended_at IS NOT NULL AND ended_at_epoch_ms IS NOT NULL AND close_reason IS NOT NULL
    AND ended_at_epoch_ms >= started_at_epoch_ms))
);
CREATE UNIQUE INDEX idx_telemetry_epochs_open_tap ON telemetry_epochs (tap_id)
  WHERE ended_at IS NULL;
CREATE INDEX idx_telemetry_epochs_fill_id ON telemetry_epochs (fill_id);
CREATE INDEX idx_telemetry_epochs_assignment_id ON telemetry_epochs (assignment_id);
CREATE INDEX idx_telemetry_epochs_started_at ON telemetry_epochs (started_at_epoch_ms);
CREATE TRIGGER trg_telemetry_epochs_close_once BEFORE UPDATE ON telemetry_epochs FOR EACH ROW
  WHEN NOT (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL AND NEW.id = OLD.id
  AND NEW.tap_id = OLD.tap_id AND NEW.source_id IS OLD.source_id AND NEW.fill_id = OLD.fill_id
  AND NEW.assignment_id = OLD.assignment_id AND NEW.keg_id = OLD.keg_id
  AND NEW.capacity_ml = OLD.capacity_ml AND NEW.tare_g = OLD.tare_g
  AND NEW.density_g_per_ml = OLD.density_g_per_ml AND NEW.density_source = OLD.density_source
  AND NEW.normalization_version = OLD.normalization_version
  AND NEW.detector_config_version = OLD.detector_config_version
  AND NEW.global_config_revision = OLD.global_config_revision
  AND NEW.tap_override_revision IS OLD.tap_override_revision
  AND NEW.arbitration_group_id IS OLD.arbitration_group_id AND NEW.started_at = OLD.started_at
  AND NEW.started_at_epoch_ms = OLD.started_at_epoch_ms
  AND NEW.candidate_loss_ml = OLD.candidate_loss_ml
  AND NEW.candidate_samples = OLD.candidate_samples
  AND NEW.candidate_sample_window_ms = OLD.candidate_sample_window_ms
  AND NEW.candidate_lookback_ms = OLD.candidate_lookback_ms
  AND NEW.arbitration_ms = OLD.arbitration_ms
  AND NEW.arbitration_minimum_ml = OLD.arbitration_minimum_ml
  AND NEW.arbitration_dominance_ratio = OLD.arbitration_dominance_ratio
  AND NEW.meaningful_flow_ml = OLD.meaningful_flow_ml AND NEW.quiet_period_ms = OLD.quiet_period_ms
  AND NEW.hard_timeout_ms = OLD.hard_timeout_ms AND NEW.minimum_pour_ml = OLD.minimum_pour_ml
  AND NEW.implausible_jump_ml = OLD.implausible_jump_ml
  AND NEW.jump_stable_samples = OLD.jump_stable_samples
  AND NEW.jump_stable_span_ms = OLD.jump_stable_span_ms AND NEW.jump_band_ml = OLD.jump_band_ml
  AND NEW.baseline_samples = OLD.baseline_samples AND NEW.baseline_span_ms = OLD.baseline_span_ms
  AND NEW.baseline_band_ml = OLD.baseline_band_ml AND NEW.settled_samples = OLD.settled_samples
  AND NEW.settled_span_ms = OLD.settled_span_ms AND NEW.settled_band_ml = OLD.settled_band_ml
  AND NEW.cooldown_ms = OLD.cooldown_ms AND NEW.history_ms = OLD.history_ms)
BEGIN
  SELECT RAISE(ABORT, 'telemetry epochs are immutable after close');
END;

CREATE TABLE telemetry_epoch_state (
  epoch_id TEXT PRIMARY KEY REFERENCES telemetry_epochs(id) ON DELETE CASCADE,
  phase TEXT NOT NULL
    CHECK (phase IN ('waiting_for_measurement','ready','candidate','pouring','cooldown','warning','closed')),
  baseline_volume_ml REAL,
  baseline_at_epoch_ms INTEGER,
  last_measurement_id TEXT,
  last_measured_at_epoch_ms INTEGER,
  last_primary_kind TEXT CHECK (last_primary_kind IS NULL
    OR last_primary_kind IN ('total_weight','remaining_volume','fill_percentage')),
  last_primary_value REAL,
  last_temperature_c REAL,
  last_interpreted_volume_ml REAL,
  last_stabilized_volume_ml REAL,
  last_public_volume_ml REAL,
  last_diagnostic_code TEXT CHECK (last_diagnostic_code IS NULL
    OR last_diagnostic_code IN ('ok','below_tare','negative_volume','above_capacity','implausible_jump')),
  candidate_session_id TEXT,
  candidate_started_at_epoch_ms INTEGER,
  candidate_baseline_volume_ml REAL,
  candidate_loss_ml REAL,
  arbitration_deadline_epoch_ms INTEGER,
  lowest_flow_volume_ml REAL,
  last_meaningful_flow_at_epoch_ms INTEGER,
  quiet_since_epoch_ms INTEGER,
  timeout_at_epoch_ms INTEGER,
  cooldown_until_epoch_ms INTEGER,
  warning_code TEXT CHECK (warning_code IS NULL OR warning_code = 'implausible_jump'),
  warning_activity_flag INTEGER NOT NULL DEFAULT 0 CHECK (warning_activity_flag IN (0,1)),
  warning_started_at_epoch_ms INTEGER,
  warning_reference_volume_ml REAL,
  last_cancellation_reason TEXT CHECK (last_cancellation_reason IS NULL
    OR last_cancellation_reason IN ('rebound','timeout','jump','arbitration')),
  updated_at TEXT NOT NULL,
  CHECK ((baseline_volume_ml IS NULL) = (baseline_at_epoch_ms IS NULL)),
  CHECK ((phase IN ('candidate','pouring') AND candidate_session_id IS NOT NULL
    AND candidate_started_at_epoch_ms IS NOT NULL AND candidate_baseline_volume_ml IS NOT NULL
    AND candidate_loss_ml IS NOT NULL) OR (phase NOT IN ('candidate','pouring')
    AND candidate_session_id IS NULL AND candidate_started_at_epoch_ms IS NULL
    AND candidate_baseline_volume_ml IS NULL AND candidate_loss_ml IS NULL)),
  CHECK ((phase = 'warning' AND warning_code = 'implausible_jump' AND warning_activity_flag = 1
    AND warning_started_at_epoch_ms IS NOT NULL AND warning_reference_volume_ml IS NOT NULL)
    OR (phase <> 'warning' AND warning_code IS NULL AND warning_activity_flag = 0
    AND warning_started_at_epoch_ms IS NULL AND warning_reference_volume_ml IS NULL)),
  CHECK ((phase = 'cooldown') = (cooldown_until_epoch_ms IS NOT NULL)),
  CHECK ((phase = 'pouring') = (timeout_at_epoch_ms IS NOT NULL))
);

CREATE TABLE telemetry_epoch_samples (
  epoch_id TEXT NOT NULL REFERENCES telemetry_epochs(id) ON DELETE CASCADE,
  measurement_id TEXT NOT NULL,
  measured_at_epoch_ms INTEGER NOT NULL,
  interpreted_volume_ml REAL NOT NULL CHECK (typeof(interpreted_volume_ml) IN ('integer','real')
    AND interpreted_volume_ml = interpreted_volume_ml),
  PRIMARY KEY (epoch_id, measurement_id),
  UNIQUE (epoch_id, measured_at_epoch_ms)
);
CREATE INDEX idx_telemetry_epoch_samples_epoch_time ON telemetry_epoch_samples (epoch_id, measured_at_epoch_ms);

-- A row exists only for an epoch opened while its Tap had a flow source. counter_ml is the last
-- counter value, null until the first reading sets the baseline; pour_* describe the open pour.
CREATE TABLE telemetry_epoch_flow_state (
  epoch_id TEXT PRIMARY KEY REFERENCES telemetry_epochs(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE RESTRICT,
  counter_ml REAL CHECK (counter_ml IS NULL OR (typeof(counter_ml) IN ('integer','real')
    AND counter_ml >= 0)),
  counter_at_epoch_ms INTEGER,
  pour_session_id TEXT,
  pour_start_counter_ml REAL CHECK (pour_start_counter_ml IS NULL
    OR (typeof(pour_start_counter_ml) IN ('integer','real') AND pour_start_counter_ml >= 0)),
  pour_started_at_epoch_ms INTEGER,
  pour_last_flow_at_epoch_ms INTEGER,
  updated_at TEXT NOT NULL,
  reading_interval_ms INTEGER CHECK (reading_interval_ms IS NULL OR reading_interval_ms > 0),
  CHECK ((counter_ml IS NULL) = (counter_at_epoch_ms IS NULL)),
  CHECK ((pour_session_id IS NULL AND pour_start_counter_ml IS NULL
    AND pour_started_at_epoch_ms IS NULL AND pour_last_flow_at_epoch_ms IS NULL)
    OR (pour_session_id IS NOT NULL AND pour_start_counter_ml IS NOT NULL
    AND pour_started_at_epoch_ms IS NOT NULL AND pour_last_flow_at_epoch_ms IS NOT NULL
    AND counter_ml >= pour_start_counter_ml
    AND pour_last_flow_at_epoch_ms >= pour_started_at_epoch_ms))
);

CREATE TABLE detector_arbitration_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_detector_arbitration_groups_name_ci ON detector_arbitration_groups (lower(name));

CREATE TABLE detector_arbitration_members (
  tap_id TEXT PRIMARY KEY REFERENCES taps(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES detector_arbitration_groups(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL
);
CREATE INDEX idx_detector_arbitration_members_group_id ON detector_arbitration_members (group_id);

CREATE TABLE pours (
  id TEXT PRIMARY KEY,
  effect_key TEXT NOT NULL UNIQUE,
  fill_id TEXT NOT NULL REFERENCES fills(id) ON DELETE CASCADE,
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES tap_assignment_lifecycles(id) ON DELETE CASCADE,
  epoch_id TEXT NOT NULL REFERENCES telemetry_epochs(id) ON DELETE CASCADE,
  detector_session_id TEXT NOT NULL,
  canonical_volume_ml REAL NOT NULL CHECK (typeof(canonical_volume_ml) IN ('integer','real')
    AND canonical_volume_ml > 0),
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (epoch_id, detector_session_id)
);
CREATE INDEX idx_pours_fill_id ON pours (fill_id);
CREATE INDEX idx_pours_tap_completed_at ON pours (tap_id, completed_at);
CREATE INDEX idx_pours_fill_completed_at ON pours (fill_id, completed_at DESC, id DESC);
CREATE INDEX idx_pours_epoch_completed ON pours (epoch_id, completed_at DESC, id DESC);
CREATE TRIGGER trg_pours_no_update BEFORE UPDATE ON pours
BEGIN
  SELECT RAISE(ABORT, 'pours are immutable');
END;

CREATE TABLE forecast_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  serving_size_ml REAL NOT NULL CHECK (typeof(serving_size_ml) IN ('integer', 'real')
    AND serving_size_ml > 0 AND serving_size_ml < 1.7976931348623157e308),
  updated_at TEXT NOT NULL
);
`;

const EQUIPMENT_SQL = `
-- Things that belong to no Tap but can be mapped, checked and alerted on.
CREATE TABLE equipment (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND 240),
  kind TEXT NOT NULL CHECK (kind IN ('co2_tank', 'fridge', 'other')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE equipment_alerts (
  equipment_id TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  metric TEXT NOT NULL
    CHECK (metric IN ('total_weight', 'fill_percentage', 'temperature', 'pressure')),
  low REAL CHECK (low IS NULL OR (typeof(low) IN ('integer', 'real') AND low = low
    AND low > -1.7976931348623157e308 AND low < 1.7976931348623157e308)),
  high REAL CHECK (high IS NULL OR (typeof(high) IN ('integer', 'real') AND high = high
    AND high > -1.7976931348623157e308 AND high < 1.7976931348623157e308)),
  duration_ms INTEGER NOT NULL CHECK (typeof(duration_ms) = 'integer'
    AND duration_ms BETWEEN 0 AND 86400000),
  PRIMARY KEY (equipment_id, metric),
  CHECK (low IS NOT NULL OR high IS NOT NULL),
  CHECK (low IS NULL OR high IS NULL OR low < high)
);

CREATE TABLE equipment_readings (
  equipment_id TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  metric TEXT NOT NULL
    CHECK (metric IN ('total_weight', 'fill_percentage', 'temperature', 'pressure')),
  value REAL NOT NULL CHECK (typeof(value) IN ('integer', 'real') AND value = value
    AND value > -1.7976931348623157e308 AND value < 1.7976931348623157e308),
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id) ON DELETE CASCADE,
  measured_at_epoch_ms INTEGER NOT NULL CHECK (typeof(measured_at_epoch_ms) = 'integer'),
  received_at TEXT NOT NULL,
  outside_since_epoch_ms INTEGER CHECK (outside_since_epoch_ms IS NULL
    OR typeof(outside_since_epoch_ms) = 'integer'),
  PRIMARY KEY (equipment_id, metric)
);
`;

const HEALTH_SQL = `
CREATE TABLE health_global_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  low_keg_enabled INTEGER NOT NULL CHECK (typeof(low_keg_enabled) = 'integer'
    AND low_keg_enabled IN (0, 1)),
  low_keg_threshold_percent REAL NOT NULL
    CHECK (typeof(low_keg_threshold_percent) IN ('integer', 'real')
    AND low_keg_threshold_percent = low_keg_threshold_percent
    AND low_keg_threshold_percent > -1.7976931348623157e308
    AND low_keg_threshold_percent < 1.7976931348623157e308
    AND low_keg_threshold_percent BETWEEN 0 AND 100),
  low_keg_critical_percent REAL NOT NULL
    CHECK (typeof(low_keg_critical_percent) IN ('integer', 'real')
    AND low_keg_critical_percent = low_keg_critical_percent
    AND low_keg_critical_percent > -1.7976931348623157e308
    AND low_keg_critical_percent < 1.7976931348623157e308
    AND low_keg_critical_percent BETWEEN 0 AND 100),
  low_keg_fixed_threshold_ml REAL NOT NULL
    CHECK (typeof(low_keg_fixed_threshold_ml) IN ('integer', 'real')
    AND low_keg_fixed_threshold_ml = low_keg_fixed_threshold_ml
    AND low_keg_fixed_threshold_ml > -1.7976931348623157e308
    AND low_keg_fixed_threshold_ml < 1.7976931348623157e308 AND low_keg_fixed_threshold_ml >= 0
    AND low_keg_fixed_threshold_ml <= 1000000000),
  low_keg_settling_ms INTEGER NOT NULL CHECK (typeof(low_keg_settling_ms) = 'integer'
    AND low_keg_settling_ms >= 1 AND low_keg_settling_ms <= 31536000000),
  scale_availability_enabled INTEGER NOT NULL CHECK (typeof(scale_availability_enabled) = 'integer'
    AND scale_availability_enabled IN (0, 1)),
  scale_degraded_after_ms INTEGER NOT NULL CHECK (typeof(scale_degraded_after_ms) = 'integer'
    AND scale_degraded_after_ms >= 1 AND scale_degraded_after_ms <= 31536000000),
  scale_active_after_ms INTEGER NOT NULL CHECK (typeof(scale_active_after_ms) = 'integer'
    AND scale_active_after_ms >= 1 AND scale_active_after_ms <= 31536000000),
  suspected_leak_enabled INTEGER NOT NULL CHECK (typeof(suspected_leak_enabled) = 'integer'
    AND suspected_leak_enabled IN (0, 1)),
  suspected_leak_loss_threshold_ml REAL NOT NULL
    CHECK (typeof(suspected_leak_loss_threshold_ml) IN ('integer', 'real')
    AND suspected_leak_loss_threshold_ml = suspected_leak_loss_threshold_ml
    AND suspected_leak_loss_threshold_ml > -1.7976931348623157e308
    AND suspected_leak_loss_threshold_ml < 1.7976931348623157e308
    AND suspected_leak_loss_threshold_ml > 0 AND suspected_leak_loss_threshold_ml <= 1000000000),
  suspected_leak_window_ms INTEGER NOT NULL CHECK (typeof(suspected_leak_window_ms) = 'integer'
    AND suspected_leak_window_ms >= 1 AND suspected_leak_window_ms <= 31536000000),
  suspected_leak_pour_grace_ms INTEGER NOT NULL
    CHECK (typeof(suspected_leak_pour_grace_ms) = 'integer' AND suspected_leak_pour_grace_ms >= 1
    AND suspected_leak_pour_grace_ms <= 31536000000),
  suspected_leak_settling_ms INTEGER NOT NULL CHECK (typeof(suspected_leak_settling_ms) = 'integer'
    AND suspected_leak_settling_ms >= 1 AND suspected_leak_settling_ms <= 31536000000),
  suspected_leak_reset_movement_ml REAL NOT NULL
    CHECK (typeof(suspected_leak_reset_movement_ml) IN ('integer', 'real')
    AND suspected_leak_reset_movement_ml = suspected_leak_reset_movement_ml
    AND suspected_leak_reset_movement_ml > -1.7976931348623157e308
    AND suspected_leak_reset_movement_ml < 1.7976931348623157e308
    AND suspected_leak_reset_movement_ml >= 0 AND suspected_leak_reset_movement_ml > 0
    AND suspected_leak_reset_movement_ml <= 1000000000),
  suspected_leak_max_samples INTEGER NOT NULL CHECK (typeof(suspected_leak_max_samples) = 'integer'
    AND suspected_leak_max_samples >= 1 AND suspected_leak_max_samples <= 64),
  serving_temperature_enabled INTEGER NOT NULL
    CHECK (typeof(serving_temperature_enabled) = 'integer'
    AND serving_temperature_enabled IN (0, 1)),
  serving_temperature_normal_min_c REAL NOT NULL
    CHECK (typeof(serving_temperature_normal_min_c) IN ('integer', 'real')
    AND serving_temperature_normal_min_c = serving_temperature_normal_min_c
    AND serving_temperature_normal_min_c > -1.7976931348623157e308
    AND serving_temperature_normal_min_c < 1.7976931348623157e308
    AND serving_temperature_normal_min_c BETWEEN -100 AND 100),
  serving_temperature_normal_max_c REAL NOT NULL
    CHECK (typeof(serving_temperature_normal_max_c) IN ('integer', 'real')
    AND serving_temperature_normal_max_c = serving_temperature_normal_max_c
    AND serving_temperature_normal_max_c > -1.7976931348623157e308
    AND serving_temperature_normal_max_c < 1.7976931348623157e308
    AND serving_temperature_normal_max_c BETWEEN -100 AND 100),
  serving_temperature_critical_min_c REAL NOT NULL
    CHECK (typeof(serving_temperature_critical_min_c) IN ('integer', 'real')
    AND serving_temperature_critical_min_c = serving_temperature_critical_min_c
    AND serving_temperature_critical_min_c > -1.7976931348623157e308
    AND serving_temperature_critical_min_c < 1.7976931348623157e308
    AND serving_temperature_critical_min_c BETWEEN -100 AND 100),
  serving_temperature_critical_max_c REAL NOT NULL
    CHECK (typeof(serving_temperature_critical_max_c) IN ('integer', 'real')
    AND serving_temperature_critical_max_c = serving_temperature_critical_max_c
    AND serving_temperature_critical_max_c > -1.7976931348623157e308
    AND serving_temperature_critical_max_c < 1.7976931348623157e308
    AND serving_temperature_critical_max_c BETWEEN -100 AND 100),
  serving_temperature_duration_ms INTEGER NOT NULL
    CHECK (typeof(serving_temperature_duration_ms) = 'integer'
    AND serving_temperature_duration_ms >= 1 AND serving_temperature_duration_ms <= 31536000000),
  line_cleaning_due_enabled INTEGER NOT NULL CHECK (typeof(line_cleaning_due_enabled) = 'integer'
    AND line_cleaning_due_enabled IN (0, 1)),
  line_cleaning_due_interval_days INTEGER NOT NULL
    CHECK (typeof(line_cleaning_due_interval_days) = 'integer'
    AND line_cleaning_due_interval_days >= 1 AND line_cleaning_due_interval_days <= 3650),
  line_cleaning_due_critical_grace_days INTEGER NOT NULL
    CHECK (typeof(line_cleaning_due_critical_grace_days) = 'integer'
    AND line_cleaning_due_critical_grace_days >= 1
    AND line_cleaning_due_critical_grace_days <= 3650),
  updated_at TEXT NOT NULL,
  low_keg_empty_soon_days INTEGER NOT NULL DEFAULT 3
    CHECK (typeof(low_keg_empty_soon_days) = 'integer' AND low_keg_empty_soon_days BETWEEN 0 AND 30),
  slow_leak_enabled INTEGER NOT NULL DEFAULT 1 CHECK (typeof(slow_leak_enabled) = 'integer'
    AND slow_leak_enabled IN (0, 1)),
  CHECK (low_keg_critical_percent <= low_keg_threshold_percent),
  CHECK (scale_degraded_after_ms < scale_active_after_ms),
  CHECK (serving_temperature_critical_min_c < serving_temperature_normal_min_c),
  CHECK (serving_temperature_normal_min_c < serving_temperature_normal_max_c),
  CHECK (serving_temperature_normal_max_c < serving_temperature_critical_max_c)
);

CREATE TABLE health_tap_overrides (
  tap_id TEXT PRIMARY KEY REFERENCES taps(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  low_keg_enabled INTEGER CHECK (low_keg_enabled IS NULL OR typeof(low_keg_enabled) = 'integer'
    AND low_keg_enabled IN (0, 1)),
  low_keg_threshold_percent REAL CHECK (low_keg_threshold_percent IS NULL
    OR (typeof(low_keg_threshold_percent) IN ('integer', 'real')
    AND low_keg_threshold_percent = low_keg_threshold_percent
    AND low_keg_threshold_percent > -1.7976931348623157e308
    AND low_keg_threshold_percent < 1.7976931348623157e308
    AND low_keg_threshold_percent BETWEEN 0 AND 100)),
  low_keg_critical_percent REAL CHECK (low_keg_critical_percent IS NULL
    OR (typeof(low_keg_critical_percent) IN ('integer', 'real')
    AND low_keg_critical_percent = low_keg_critical_percent
    AND low_keg_critical_percent > -1.7976931348623157e308
    AND low_keg_critical_percent < 1.7976931348623157e308
    AND low_keg_critical_percent BETWEEN 0 AND 100)),
  low_keg_fixed_threshold_ml REAL CHECK (low_keg_fixed_threshold_ml IS NULL
    OR (typeof(low_keg_fixed_threshold_ml) IN ('integer', 'real')
    AND low_keg_fixed_threshold_ml = low_keg_fixed_threshold_ml
    AND low_keg_fixed_threshold_ml > -1.7976931348623157e308
    AND low_keg_fixed_threshold_ml < 1.7976931348623157e308 AND low_keg_fixed_threshold_ml >= 0
    AND low_keg_fixed_threshold_ml <= 1000000000)),
  low_keg_settling_ms INTEGER CHECK (low_keg_settling_ms IS NULL
    OR (typeof(low_keg_settling_ms) = 'integer' AND low_keg_settling_ms >= 1
    AND low_keg_settling_ms <= 31536000000)),
  scale_availability_enabled INTEGER CHECK (scale_availability_enabled IS NULL
    OR typeof(scale_availability_enabled) = 'integer' AND scale_availability_enabled IN (0, 1)),
  scale_degraded_after_ms INTEGER CHECK (scale_degraded_after_ms IS NULL
    OR (typeof(scale_degraded_after_ms) = 'integer' AND scale_degraded_after_ms >= 1
    AND scale_degraded_after_ms <= 31536000000)),
  scale_active_after_ms INTEGER CHECK (scale_active_after_ms IS NULL
    OR (typeof(scale_active_after_ms) = 'integer' AND scale_active_after_ms >= 1
    AND scale_active_after_ms <= 31536000000)),
  suspected_leak_enabled INTEGER CHECK (suspected_leak_enabled IS NULL
    OR typeof(suspected_leak_enabled) = 'integer' AND suspected_leak_enabled IN (0, 1)),
  suspected_leak_loss_threshold_ml REAL CHECK (suspected_leak_loss_threshold_ml IS NULL
    OR (typeof(suspected_leak_loss_threshold_ml) IN ('integer', 'real')
    AND suspected_leak_loss_threshold_ml = suspected_leak_loss_threshold_ml
    AND suspected_leak_loss_threshold_ml > -1.7976931348623157e308
    AND suspected_leak_loss_threshold_ml < 1.7976931348623157e308
    AND suspected_leak_loss_threshold_ml > 0 AND suspected_leak_loss_threshold_ml <= 1000000000)),
  suspected_leak_window_ms INTEGER CHECK (suspected_leak_window_ms IS NULL
    OR (typeof(suspected_leak_window_ms) = 'integer' AND suspected_leak_window_ms >= 1
    AND suspected_leak_window_ms <= 31536000000)),
  suspected_leak_pour_grace_ms INTEGER CHECK (suspected_leak_pour_grace_ms IS NULL
    OR (typeof(suspected_leak_pour_grace_ms) = 'integer' AND suspected_leak_pour_grace_ms >= 1
    AND suspected_leak_pour_grace_ms <= 31536000000)),
  suspected_leak_settling_ms INTEGER CHECK (suspected_leak_settling_ms IS NULL
    OR (typeof(suspected_leak_settling_ms) = 'integer' AND suspected_leak_settling_ms >= 1
    AND suspected_leak_settling_ms <= 31536000000)),
  suspected_leak_reset_movement_ml REAL CHECK (suspected_leak_reset_movement_ml IS NULL
    OR (typeof(suspected_leak_reset_movement_ml) IN ('integer', 'real')
    AND suspected_leak_reset_movement_ml = suspected_leak_reset_movement_ml
    AND suspected_leak_reset_movement_ml > -1.7976931348623157e308
    AND suspected_leak_reset_movement_ml < 1.7976931348623157e308
    AND suspected_leak_reset_movement_ml >= 0 AND suspected_leak_reset_movement_ml > 0
    AND suspected_leak_reset_movement_ml <= 1000000000)),
  suspected_leak_max_samples INTEGER CHECK (suspected_leak_max_samples IS NULL
    OR (typeof(suspected_leak_max_samples) = 'integer' AND suspected_leak_max_samples >= 1
    AND suspected_leak_max_samples <= 64)),
  serving_temperature_enabled INTEGER CHECK (serving_temperature_enabled IS NULL
    OR typeof(serving_temperature_enabled) = 'integer' AND serving_temperature_enabled IN (0, 1)),
  serving_temperature_normal_min_c REAL CHECK (serving_temperature_normal_min_c IS NULL
    OR (typeof(serving_temperature_normal_min_c) IN ('integer', 'real')
    AND serving_temperature_normal_min_c = serving_temperature_normal_min_c
    AND serving_temperature_normal_min_c > -1.7976931348623157e308
    AND serving_temperature_normal_min_c < 1.7976931348623157e308
    AND serving_temperature_normal_min_c BETWEEN -100 AND 100)),
  serving_temperature_normal_max_c REAL CHECK (serving_temperature_normal_max_c IS NULL
    OR (typeof(serving_temperature_normal_max_c) IN ('integer', 'real')
    AND serving_temperature_normal_max_c = serving_temperature_normal_max_c
    AND serving_temperature_normal_max_c > -1.7976931348623157e308
    AND serving_temperature_normal_max_c < 1.7976931348623157e308
    AND serving_temperature_normal_max_c BETWEEN -100 AND 100)),
  serving_temperature_critical_min_c REAL CHECK (serving_temperature_critical_min_c IS NULL
    OR (typeof(serving_temperature_critical_min_c) IN ('integer', 'real')
    AND serving_temperature_critical_min_c = serving_temperature_critical_min_c
    AND serving_temperature_critical_min_c > -1.7976931348623157e308
    AND serving_temperature_critical_min_c < 1.7976931348623157e308
    AND serving_temperature_critical_min_c BETWEEN -100 AND 100)),
  serving_temperature_critical_max_c REAL CHECK (serving_temperature_critical_max_c IS NULL
    OR (typeof(serving_temperature_critical_max_c) IN ('integer', 'real')
    AND serving_temperature_critical_max_c = serving_temperature_critical_max_c
    AND serving_temperature_critical_max_c > -1.7976931348623157e308
    AND serving_temperature_critical_max_c < 1.7976931348623157e308
    AND serving_temperature_critical_max_c BETWEEN -100 AND 100)),
  serving_temperature_duration_ms INTEGER CHECK (serving_temperature_duration_ms IS NULL
    OR (typeof(serving_temperature_duration_ms) = 'integer' AND serving_temperature_duration_ms >= 1
    AND serving_temperature_duration_ms <= 31536000000)),
  line_cleaning_due_enabled INTEGER CHECK (line_cleaning_due_enabled IS NULL
    OR typeof(line_cleaning_due_enabled) = 'integer' AND line_cleaning_due_enabled IN (0, 1)),
  line_cleaning_due_interval_days INTEGER CHECK (line_cleaning_due_interval_days IS NULL
    OR (typeof(line_cleaning_due_interval_days) = 'integer' AND line_cleaning_due_interval_days >= 1
    AND line_cleaning_due_interval_days <= 3650)),
  line_cleaning_due_critical_grace_days INTEGER CHECK (line_cleaning_due_critical_grace_days IS NULL
    OR (typeof(line_cleaning_due_critical_grace_days) = 'integer'
    AND line_cleaning_due_critical_grace_days >= 1
    AND line_cleaning_due_critical_grace_days <= 3650)),
  updated_at TEXT NOT NULL,
  low_keg_empty_soon_days INTEGER CHECK (low_keg_empty_soon_days IS NULL
    OR (typeof(low_keg_empty_soon_days) = 'integer' AND low_keg_empty_soon_days BETWEEN 0 AND 30)),
  slow_leak_enabled INTEGER CHECK (slow_leak_enabled IS NULL
    OR typeof(slow_leak_enabled) = 'integer' AND slow_leak_enabled IN (0, 1)),
  CHECK (low_keg_critical_percent IS NULL OR low_keg_threshold_percent IS NULL
    OR low_keg_critical_percent <= low_keg_threshold_percent),
  CHECK (scale_degraded_after_ms IS NULL OR scale_active_after_ms IS NULL
    OR scale_degraded_after_ms < scale_active_after_ms),
  CHECK (serving_temperature_critical_min_c IS NULL OR serving_temperature_normal_min_c IS NULL
    OR serving_temperature_critical_min_c < serving_temperature_normal_min_c),
  CHECK (serving_temperature_normal_min_c IS NULL OR serving_temperature_normal_max_c IS NULL
    OR serving_temperature_normal_min_c < serving_temperature_normal_max_c),
  CHECK (serving_temperature_normal_max_c IS NULL OR serving_temperature_critical_max_c IS NULL
    OR serving_temperature_normal_max_c < serving_temperature_critical_max_c)
);

-- One row per check; a check without a row uses its code defaults.
CREATE TABLE health_threshold_global_config (
  check_id TEXT NOT NULL PRIMARY KEY CHECK (length(CAST(check_id AS BLOB)) BETWEEN 1 AND 64
    AND check_id NOT GLOB '*[^a-z0-9_]*'),
  enabled INTEGER NOT NULL CHECK (typeof(enabled) = 'integer' AND enabled IN (0, 1)),
  normal_min REAL NOT NULL CHECK (typeof(normal_min) IN ('integer', 'real')
    AND normal_min = normal_min AND normal_min > -1.7976931348623157e308
    AND normal_min < 1.7976931348623157e308),
  normal_max REAL NOT NULL CHECK (typeof(normal_max) IN ('integer', 'real')
    AND normal_max = normal_max AND normal_max > -1.7976931348623157e308
    AND normal_max < 1.7976931348623157e308),
  critical_min REAL NOT NULL CHECK (typeof(critical_min) IN ('integer', 'real')
    AND critical_min = critical_min AND critical_min > -1.7976931348623157e308
    AND critical_min < 1.7976931348623157e308),
  critical_max REAL NOT NULL CHECK (typeof(critical_max) IN ('integer', 'real')
    AND critical_max = critical_max AND critical_max > -1.7976931348623157e308
    AND critical_max < 1.7976931348623157e308),
  duration_ms INTEGER NOT NULL CHECK (typeof(duration_ms) = 'integer' AND duration_ms >= 1
    AND duration_ms <= 31536000000),
  CHECK (critical_min < normal_min AND normal_min < normal_max AND normal_max < critical_max)
);

CREATE TABLE health_threshold_tap_overrides (
  tap_id TEXT NOT NULL REFERENCES health_tap_overrides(tap_id) ON DELETE CASCADE,
  check_id TEXT NOT NULL CHECK (length(CAST(check_id AS BLOB)) BETWEEN 1 AND 64
    AND check_id NOT GLOB '*[^a-z0-9_]*'),
  enabled INTEGER CHECK (enabled IS NULL OR (typeof(enabled) = 'integer' AND enabled IN (0, 1))),
  normal_min REAL CHECK (normal_min IS NULL OR (typeof(normal_min) IN ('integer', 'real')
    AND normal_min = normal_min AND normal_min > -1.7976931348623157e308
    AND normal_min < 1.7976931348623157e308)),
  normal_max REAL CHECK (normal_max IS NULL OR (typeof(normal_max) IN ('integer', 'real')
    AND normal_max = normal_max AND normal_max > -1.7976931348623157e308
    AND normal_max < 1.7976931348623157e308)),
  critical_min REAL CHECK (critical_min IS NULL OR (typeof(critical_min) IN ('integer', 'real')
    AND critical_min = critical_min AND critical_min > -1.7976931348623157e308
    AND critical_min < 1.7976931348623157e308)),
  critical_max REAL CHECK (critical_max IS NULL OR (typeof(critical_max) IN ('integer', 'real')
    AND critical_max = critical_max AND critical_max > -1.7976931348623157e308
    AND critical_max < 1.7976931348623157e308)),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR (typeof(duration_ms) = 'integer'
    AND duration_ms >= 1 AND duration_ms <= 31536000000)),
  PRIMARY KEY (tap_id, check_id),
  CHECK (enabled IS NOT NULL OR normal_min IS NOT NULL OR normal_max IS NOT NULL
    OR critical_min IS NOT NULL OR critical_max IS NOT NULL OR duration_ms IS NOT NULL),
  CHECK (critical_min IS NULL OR normal_min IS NULL OR critical_min < normal_min),
  CHECK (normal_min IS NULL OR normal_max IS NULL OR normal_min < normal_max),
  CHECK (normal_max IS NULL OR critical_max IS NULL OR normal_max < critical_max)
);

-- check_id has a format check, not a list, so a new check needs no migration.
CREATE TABLE health_check_state (
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL CHECK (length(CAST(check_id AS BLOB)) BETWEEN 1 AND 64
    AND check_id NOT GLOB '*[^a-z0-9_]*'),
  state TEXT NOT NULL CHECK (state IN ('not_configured', 'healthy', 'degraded', 'active')),
  severity TEXT NOT NULL CHECK (severity IN ('none', 'info', 'warning', 'critical')),
  reason_code TEXT CHECK (reason_code IS NULL OR length(CAST(reason_code AS BLOB)) BETWEEN 1 AND 80),
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK (length(CAST(evidence_json AS BLOB)) <= 2048),
  condition_started_at TEXT,
  last_observation_at TEXT,
  suppression_until TEXT,
  cooldown_until TEXT,
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  evaluated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tap_id, check_id)
);

CREATE TABLE health_leak_samples (
  tap_id TEXT NOT NULL REFERENCES taps(id) ON DELETE CASCADE,
  measurement_id TEXT NOT NULL CHECK (length(CAST(measurement_id AS BLOB)) = 36),
  epoch_id TEXT NOT NULL CHECK (length(CAST(epoch_id AS BLOB)) = 36),
  measured_at_epoch_ms INTEGER NOT NULL CHECK (typeof(measured_at_epoch_ms) = 'integer'),
  stabilized_volume_ml REAL NOT NULL CHECK (typeof(stabilized_volume_ml) IN ('integer', 'real')
    AND stabilized_volume_ml = stabilized_volume_ml
    AND stabilized_volume_ml > -1.7976931348623157e308
    AND stabilized_volume_ml < 1.7976931348623157e308 AND stabilized_volume_ml >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tap_id, measurement_id)
);
CREATE INDEX idx_health_leak_samples_tap_time ON health_leak_samples (tap_id, measured_at_epoch_ms);

CREATE TABLE health_incidents (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  tap_id TEXT REFERENCES taps(id) ON DELETE RESTRICT,
  equipment_id TEXT REFERENCES equipment(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL CHECK (length(CAST(check_id AS BLOB)) BETWEEN 1 AND 64
    AND check_id NOT GLOB '*[^a-z0-9_]*'),
  opened_at TEXT NOT NULL,
  current_severity TEXT NOT NULL CHECK (current_severity IN ('warning', 'critical')),
  max_severity TEXT NOT NULL CHECK (max_severity IN ('warning', 'critical')),
  resolved_at TEXT,
  acknowledged_at TEXT,
  by_actor_id TEXT CHECK (by_actor_id IS NULL
    OR length(CAST(by_actor_id AS BLOB)) BETWEEN 1 AND 255),
  by_session_id TEXT CHECK (by_session_id IS NULL
    OR length(CAST(by_session_id AS BLOB)) BETWEEN 1 AND 255),
  open_reason_code TEXT NOT NULL CHECK (length(CAST(open_reason_code AS BLOB)) BETWEEN 1 AND 80),
  open_evidence_json TEXT NOT NULL
    CHECK (length(CAST(open_evidence_json AS BLOB)) BETWEEN 1 AND 2048),
  resolution_reason_code TEXT CHECK (resolution_reason_code IS NULL
    OR length(CAST(resolution_reason_code AS BLOB)) BETWEEN 1 AND 80),
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  updated_at TEXT NOT NULL,
  CHECK ((tap_id IS NULL) <> (equipment_id IS NULL)),
  CHECK (current_severity = 'warning' OR max_severity = 'critical'),
  CHECK ((acknowledged_at IS NULL AND by_actor_id IS NULL AND by_session_id IS NULL)
    OR (acknowledged_at IS NOT NULL AND by_session_id IS NOT NULL))
);
CREATE UNIQUE INDEX idx_health_incidents_open_tap_check ON health_incidents (tap_id, check_id)
  WHERE resolved_at IS NULL;
CREATE INDEX idx_health_incidents_tap_opened ON health_incidents (tap_id, opened_at);
CREATE INDEX idx_health_incidents_resolved_at ON health_incidents (resolved_at);
CREATE UNIQUE INDEX idx_health_incidents_open_equipment_check ON health_incidents (equipment_id, check_id)
  WHERE resolved_at IS NULL;

CREATE TABLE health_incident_transitions (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  incident_id TEXT NOT NULL REFERENCES health_incidents(id) ON DELETE CASCADE,
  transition_kind TEXT NOT NULL
    CHECK (transition_kind IN ('opened', 'severity_changed', 'resolved', 'acknowledged', 'cooldown_changed')),
  state TEXT CHECK (state IS NULL OR state IN ('not_configured', 'healthy', 'degraded', 'active')),
  severity TEXT CHECK (severity IS NULL OR severity IN ('none', 'info', 'warning', 'critical')),
  reason_code TEXT CHECK (reason_code IS NULL OR length(CAST(reason_code AS BLOB)) BETWEEN 1 AND 80),
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK (length(CAST(evidence_json AS BLOB)) <= 2048),
  actor_id TEXT CHECK (actor_id IS NULL OR length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 255),
  session_id TEXT CHECK (session_id IS NULL OR length(CAST(session_id AS BLOB)) BETWEEN 1 AND 255),
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_health_incident_transitions_incident_occurred ON health_incident_transitions (incident_id, occurred_at, id);
CREATE TRIGGER trg_health_incident_transitions_no_update BEFORE UPDATE ON health_incident_transitions
BEGIN
  SELECT RAISE(ABORT, 'health_incident_transitions is append-only');
END;
`;

const CONNECTIONS_AND_THEIR_INPUTS_SQL = `
-- Every source, account and destination, under its own ID.
CREATE TABLE connections (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) BETWEEN 1 AND 64),
  adapter_id TEXT NOT NULL CHECK (length(CAST(adapter_id AS BLOB)) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL
);

CREATE TABLE connection_log (
  id INTEGER PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'problem')),
  code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 120 AND code NOT GLOB '*[^a-z0-9_.:-]*'),
  event_type TEXT CHECK (event_type IS NULL OR length(event_type) BETWEEN 1 AND 64),
  tap_number INTEGER CHECK (tap_number IS NULL OR tap_number >= 1),
  equipment_id TEXT REFERENCES equipment(id) ON DELETE SET NULL,
  repeat_count INTEGER NOT NULL DEFAULT 1 CHECK (repeat_count >= 1),
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL
);
CREATE INDEX idx_connection_log_recent ON connection_log(connection_id, last_at DESC, id DESC);

-- Where a JSON webhook's key goes, or where its messages come from, and its time field.
CREATE TABLE signal_inputs (
  connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
  key_in_address INTEGER NOT NULL CHECK (key_in_address IN (0, 1)),
  time_field TEXT CHECK (time_field IS NULL OR length(CAST(time_field AS BLOB)) BETWEEN 1 AND 256),
  updated_at TEXT NOT NULL
);

CREATE TABLE signal_polls (
  connection_id TEXT PRIMARY KEY REFERENCES signal_inputs(connection_id) ON DELETE CASCADE,
  url TEXT NOT NULL CHECK (length(CAST(url AS BLOB)) BETWEEN 1 AND 2048),
  interval_seconds INTEGER NOT NULL CHECK (interval_seconds BETWEEN 5 AND 300),
  allow_private_network INTEGER NOT NULL CHECK (allow_private_network IN (0, 1)),
  header_name TEXT CHECK (header_name IS NULL
    OR length(CAST(header_name AS BLOB)) BETWEEN 1 AND 128),
  updated_at TEXT NOT NULL
);

-- What each field of a message means.
CREATE TABLE signal_mappings (
  connection_id TEXT NOT NULL REFERENCES signal_inputs(connection_id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 31),
  field TEXT NOT NULL CHECK (length(CAST(field AS BLOB)) BETWEEN 1 AND 256),
  metric TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 64),
  unit TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 32),
  scale REAL NOT NULL CHECK (scale <> 0),
  value_offset REAL NOT NULL,
  tap_id TEXT REFERENCES taps(id) ON DELETE CASCADE,
  equipment_id TEXT REFERENCES equipment(id) ON DELETE RESTRICT,
  PRIMARY KEY (connection_id, position),
  CHECK ((tap_id IS NULL) <> (equipment_id IS NULL))
);
CREATE INDEX idx_signal_mappings_tap ON signal_mappings(tap_id);
CREATE INDEX idx_signal_mappings_equipment ON signal_mappings(equipment_id);
`;

const EVENTS_OUT_SQL = `
CREATE TABLE outbound_destinations (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL CHECK (length(CAST(label AS BLOB)) BETWEEN 1 AND 120),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE outbound_destination_versions (
  id TEXT PRIMARY KEY,
  destination_id TEXT NOT NULL REFERENCES outbound_destinations(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  created_at TEXT NOT NULL,
  UNIQUE (destination_id, version_number),
  UNIQUE (id, destination_id)
);
CREATE TRIGGER trg_outbound_destination_versions_no_update BEFORE UPDATE ON outbound_destination_versions
BEGIN
  SELECT RAISE(ABORT, 'outbound_destination_versions is immutable');
END;

-- The code checks a destination's kind, so a new kind needs no migration.
CREATE TABLE outbound_destination_configs (
  version_id TEXT NOT NULL,
  destination_id TEXT NOT NULL,
  transport_kind TEXT NOT NULL,
  safe_summary TEXT NOT NULL CHECK (length(CAST(safe_summary AS BLOB)) BETWEEN 1 AND 1024),
  config_json TEXT NOT NULL CHECK (length(CAST(config_json AS BLOB)) BETWEEN 1 AND 16384
    AND json_valid(config_json) = 1),
  created_at TEXT NOT NULL,
  PRIMARY KEY (version_id, destination_id),
  FOREIGN KEY (version_id, destination_id)
    REFERENCES outbound_destination_versions(id, destination_id) ON DELETE CASCADE
);
CREATE INDEX idx_outbound_destination_configs_destination ON outbound_destination_configs(destination_id, version_id);
CREATE TRIGGER trg_outbound_destination_configs_no_update BEFORE UPDATE ON outbound_destination_configs
BEGIN
  SELECT RAISE(ABORT, 'outbound destination configs are immutable');
END;

CREATE TABLE outbound_destination_profiles (
  destination_id TEXT PRIMARY KEY REFERENCES outbound_destinations(id) ON DELETE CASCADE,
  transport_kind TEXT NOT NULL,
  required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
  current_version_id TEXT NOT NULL,
  retired_at TEXT,
  disabled_at TEXT,
  disabled_reason TEXT CHECK (disabled_reason IS NULL OR length(disabled_reason) BETWEEN 1 AND 120),
  connectivity_state TEXT NOT NULL DEFAULT 'unknown'
    CHECK (connectivity_state IN ('unknown', 'healthy', 'failing', 'degraded', 'needs_attention', 'token_missing')),
  failure_started_at TEXT,
  last_failure_at TEXT,
  last_failure_code TEXT CHECK (last_failure_code IS NULL
    OR length(last_failure_code) BETWEEN 1 AND 120),
  last_success_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  FOREIGN KEY (current_version_id, destination_id)
    REFERENCES outbound_destination_configs(version_id, destination_id) ON DELETE RESTRICT
);
CREATE INDEX idx_outbound_destination_profiles_connectivity ON outbound_destination_profiles(connectivity_state, required, disabled_at, retired_at);

-- The code checks the event types, so a new one needs no migration.
CREATE TABLE outbound_destination_subscriptions (
  version_id TEXT NOT NULL,
  destination_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64
    AND event_type NOT GLOB '*[^a-z0-9_.]*'),
  created_at TEXT NOT NULL,
  PRIMARY KEY (version_id, destination_id, event_type),
  FOREIGN KEY (version_id, destination_id)
    REFERENCES outbound_destination_configs(version_id, destination_id) ON DELETE CASCADE
);
CREATE INDEX idx_outbound_destination_subscriptions_event ON outbound_destination_subscriptions(event_type, destination_id, version_id);
CREATE TRIGGER trg_outbound_destination_subscriptions_no_update BEFORE UPDATE ON outbound_destination_subscriptions
BEGIN
  SELECT RAISE(ABORT, 'outbound destination subscriptions are immutable');
END;

CREATE TABLE outbound_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (length(CAST(event_type AS BLOB)) BETWEEN 1 AND 255),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  occurred_at TEXT NOT NULL,
  envelope_json TEXT NOT NULL CHECK (length(CAST(envelope_json AS BLOB)) BETWEEN 1 AND 16384),
  envelope_bytes INTEGER NOT NULL CHECK (envelope_bytes = length(CAST(envelope_json AS BLOB))
    AND envelope_bytes BETWEEN 1 AND 16384),
  coalescing_key TEXT CHECK (coalescing_key IS NULL
    OR length(CAST(coalescing_key AS BLOB)) BETWEEN 1 AND 255),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_outbound_events_created_at ON outbound_events (created_at);
CREATE INDEX idx_outbound_events_type_coalescing ON outbound_events (event_type, coalescing_key);

CREATE TABLE outbound_deliveries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES outbound_events(id) ON DELETE CASCADE,
  destination_id TEXT NOT NULL REFERENCES outbound_destinations(id) ON DELETE RESTRICT,
  destination_version_id TEXT NOT NULL
    REFERENCES outbound_destination_versions(id) ON DELETE RESTRICT,
  state TEXT NOT NULL
    CHECK (state IN ('pending', 'leased', 'retry', 'terminal', 'succeeded', 'dismissed')),
  attempt_count INTEGER NOT NULL CHECK (attempt_count >= 0),
  cycle_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (cycle_attempt_count BETWEEN 0 AND 1000),
  next_attempt_at TEXT NOT NULL,
  lease_owner TEXT CHECK (lease_owner IS NULL
    OR length(CAST(lease_owner AS BLOB)) BETWEEN 1 AND 255),
  lease_expires_at TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 120),
  envelope_bytes INTEGER NOT NULL CHECK (envelope_bytes BETWEEN 1 AND 16384),
  active_failure_started_at TEXT,
  last_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  terminal_at TEXT,
  UNIQUE (event_id, destination_id),
  FOREIGN KEY (destination_version_id, destination_id)
    REFERENCES outbound_destination_versions(id, destination_id) ON DELETE RESTRICT,
  CHECK ((state IN ('terminal', 'succeeded', 'dismissed')) = (terminal_at IS NOT NULL)),
  CHECK (state <> 'pending' OR (cycle_attempt_count = 0 AND active_failure_started_at IS NULL
    AND last_attempt_at IS NULL)),
  CHECK ((state = 'leased') = (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((state <> 'leased') = (lease_owner IS NULL AND lease_expires_at IS NULL))
);
CREATE INDEX idx_outbound_deliveries_due ON outbound_deliveries(state, next_attempt_at);
CREATE INDEX idx_outbound_deliveries_destination_state ON outbound_deliveries(destination_id, state);

CREATE TABLE outbox_retention (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  retention_days INTEGER NOT NULL DEFAULT 30 CHECK (typeof(retention_days) = 'integer'
    AND retention_days BETWEEN 1 AND 3650),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
  updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'
);

CREATE TABLE outbox_degradation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL CHECK (state IN ('healthy', 'degraded')),
  opened_at TEXT,
  recovered_at TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  CHECK (state = 'healthy' OR (opened_at IS NOT NULL AND recovered_at IS NULL))
);

-- Sixteen fixed slots; the last one catches everything the others can't hold.
CREATE TABLE outbox_overflow_incidents (
  slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 0 AND 15),
  is_catchall INTEGER NOT NULL CHECK (is_catchall IN (0, 1) AND ((slot = 15 AND is_catchall = 1)
    OR (slot < 15 AND is_catchall = 0))),
  incident_key TEXT UNIQUE CHECK (incident_key IS NULL
    OR length(CAST(incident_key AS BLOB)) BETWEEN 1 AND 255),
  destination_id TEXT CHECK (destination_id IS NULL
    OR length(CAST(destination_id AS BLOB)) BETWEEN 1 AND 255),
  event_type TEXT CHECK (event_type IS NULL OR length(CAST(event_type AS BLOB)) BETWEEN 1 AND 255),
  state TEXT NOT NULL CHECK (state IN ('empty', 'open', 'recovered')),
  first_at TEXT,
  last_at TEXT,
  omitted_count INTEGER NOT NULL CHECK (omitted_count >= 0),
  representative_json TEXT CHECK (representative_json IS NULL
    OR length(CAST(representative_json AS BLOB)) BETWEEN 1 AND 1024),
  CHECK ((state = 'empty' AND incident_key IS NULL AND destination_id IS NULL AND event_type IS NULL
    AND first_at IS NULL AND last_at IS NULL AND omitted_count = 0 AND representative_json IS NULL)
    OR (state IN ('open', 'recovered') AND incident_key IS NOT NULL AND first_at IS NOT NULL
    AND last_at IS NOT NULL AND omitted_count > 0 AND representative_json IS NOT NULL))
);
-- Filled here, because the triggers below fix the number of rows.
INSERT INTO outbox_overflow_incidents (slot, is_catchall, state, omitted_count)
  SELECT value, value = 15, 'empty', 0
  FROM json_each('[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]');
CREATE TRIGGER trg_outbox_overflow_incidents_no_insert BEFORE INSERT ON outbox_overflow_incidents
BEGIN
  SELECT RAISE(ABORT, 'outbox_overflow_incidents rows are fixed');
END;
CREATE TRIGGER trg_outbox_overflow_incidents_no_delete BEFORE DELETE ON outbox_overflow_incidents
BEGIN
  SELECT RAISE(ABORT, 'outbox_overflow_incidents rows are fixed');
END;
`;

const DISPLAY_SQL = `
-- theme and time_zone have a format check only; the application validates the names and reads an
-- unknown theme as the default.
CREATE TABLE display_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  tapboard_name TEXT NOT NULL CHECK (length(trim(tapboard_name)) BETWEEN 1 AND 80),
  theme TEXT NOT NULL CHECK (length(CAST(theme AS BLOB)) BETWEEN 1 AND 40
    AND theme NOT GLOB '*[^a-z0-9_]*'),
  font TEXT NOT NULL
    CHECK (font IN ('system', 'outfit', 'inter', 'roboto', 'fredoka', 'montserrat', 'barlow_condensed', 'bree_serif', 'bungee', 'rye', 'special_elite')),
  accent TEXT NOT NULL
    CHECK (accent IN ('theme', 'amber', 'sky', 'rose', 'cyan', 'tan', 'orange', 'blue')
    OR (length(CAST(accent AS BLOB)) = 7
    AND accent GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')),
  unit_system TEXT NOT NULL CHECK (unit_system IN ('us', 'metric')),
  show_serving_temperature INTEGER NOT NULL CHECK (show_serving_temperature IN (0, 1)),
  layout_mode TEXT NOT NULL CHECK (layout_mode IN ('scroll', 'rotation')),
  time_zone TEXT NOT NULL CHECK (length(CAST(time_zone AS BLOB)) BETWEEN 1 AND 64
    AND time_zone NOT GLOB '*[^A-Za-z0-9_/+-]*'),
  updated_at TEXT NOT NULL
);

CREATE TABLE tap_card_display_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  show_abv INTEGER NOT NULL DEFAULT 1 CHECK (show_abv IN (0, 1)),
  show_ibu INTEGER NOT NULL DEFAULT 1 CHECK (show_ibu IN (0, 1)),
  show_og INTEGER NOT NULL DEFAULT 1 CHECK (show_og IN (0, 1)),
  show_fg INTEGER NOT NULL DEFAULT 1 CHECK (show_fg IN (0, 1)),
  show_srm INTEGER NOT NULL DEFAULT 0 CHECK (show_srm IN (0, 1)),
  remaining_mode TEXT NOT NULL DEFAULT 'percent'
    CHECK (remaining_mode IN ('percent', 'pints', 'pours', 'volume')),
  updated_at TEXT NOT NULL
);

CREATE TABLE tap_card_display_overrides (
  tap_id TEXT PRIMARY KEY REFERENCES taps(id) ON DELETE CASCADE,
  show_abv INTEGER CHECK (show_abv IS NULL OR show_abv IN (0, 1)),
  show_ibu INTEGER CHECK (show_ibu IS NULL OR show_ibu IN (0, 1)),
  show_og INTEGER CHECK (show_og IS NULL OR show_og IN (0, 1)),
  show_fg INTEGER CHECK (show_fg IS NULL OR show_fg IN (0, 1)),
  show_srm INTEGER CHECK (show_srm IS NULL OR show_srm IN (0, 1)),
  updated_at TEXT NOT NULL
);
`;

const TAP_WARS_SQL = `
CREATE TABLE tap_wars (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed')),
  result TEXT CHECK (result IS NULL OR result IN ('side1', 'side2', 'tie')),
  started_at TEXT NOT NULL,
  paused_at TEXT,
  paused_reason TEXT CHECK (paused_reason IS NULL
    OR paused_reason IN ('disabled', 'retired', 'original_assignment_ended_or_replaced', 'fill_ended_or_missing')),
  completed_at TEXT,
  published_at TEXT,
  dismissed_at TEXT,
  completion_public_title_side1 TEXT,
  completion_public_title_side2 TEXT,
  completion_admin_title_side1 TEXT,
  completion_admin_title_side2 TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK ((status = 'paused') = (paused_at IS NOT NULL)),
  CHECK ((status = 'paused') = (paused_reason IS NOT NULL)),
  CHECK ((status = 'completed') = (result IS NOT NULL)),
  CHECK (status <> 'completed' OR (completion_public_title_side1 IS NOT NULL
    AND completion_public_title_side2 IS NOT NULL AND completion_admin_title_side1 IS NOT NULL
    AND completion_admin_title_side2 IS NOT NULL)),
  CHECK (published_at IS NULL OR status = 'completed'),
  CHECK (dismissed_at IS NULL OR status = 'completed')
);
CREATE UNIQUE INDEX idx_tap_wars_one_unfinished ON tap_wars ((1))
  WHERE status IN ('active', 'paused');
CREATE UNIQUE INDEX idx_tap_wars_one_published_completed ON tap_wars ((1))
  WHERE status = 'completed' AND published_at IS NOT NULL AND dismissed_at IS NULL;
CREATE TRIGGER trg_tap_wars_no_delete BEFORE DELETE ON tap_wars
BEGIN
  SELECT RAISE(ABORT, 'tap war history cannot be deleted');
END;
CREATE TRIGGER trg_tap_wars_completion_guard BEFORE UPDATE OF status ON tap_wars
  WHEN OLD.status IN ('active', 'paused') AND NEW.status = 'completed' AND ((SELECT count(*)
  FROM tap_war_competitors WHERE war_id = OLD.id) <> 2 OR (SELECT count(*) FROM tap_war_competitors
  WHERE war_id = OLD.id AND final_vote_count = vote_count) <> 2 OR NEW.result <> CASE
  WHEN (SELECT vote_count FROM tap_war_competitors WHERE war_id = OLD.id
  AND side = 1) = (SELECT vote_count FROM tap_war_competitors WHERE war_id = OLD.id
  AND side = 2) THEN 'tie' WHEN (SELECT vote_count FROM tap_war_competitors WHERE war_id = OLD.id
  AND side = 1) > (SELECT vote_count FROM tap_war_competitors WHERE war_id = OLD.id
  AND side = 2) THEN 'side1' ELSE 'side2' END)
BEGIN
  SELECT RAISE(ABORT, 'tap war completion is inconsistent');
END;
CREATE TRIGGER trg_tap_wars_completed_immutable BEFORE UPDATE ON tap_wars
  WHEN OLD.status = 'completed' AND (NEW.status <> OLD.status OR NEW.result <> OLD.result
  OR NEW.started_at <> OLD.started_at OR NEW.completed_at <> OLD.completed_at
  OR NEW.published_at <> OLD.published_at OR NEW.paused_at IS NOT OLD.paused_at
  OR NEW.paused_reason IS NOT OLD.paused_reason
  OR NEW.completion_public_title_side1 <> OLD.completion_public_title_side1
  OR NEW.completion_public_title_side2 <> OLD.completion_public_title_side2
  OR NEW.completion_admin_title_side1 <> OLD.completion_admin_title_side1
  OR NEW.completion_admin_title_side2 <> OLD.completion_admin_title_side2
  OR NEW.created_at <> OLD.created_at OR (OLD.dismissed_at IS NOT NULL
  AND NEW.dismissed_at IS NOT OLD.dismissed_at))
BEGIN
  SELECT RAISE(ABORT, 'completed tap war data is immutable');
END;

CREATE TABLE tap_war_competitors (
  war_id TEXT NOT NULL REFERENCES tap_wars(id) ON DELETE RESTRICT,
  side INTEGER NOT NULL CHECK (side IN (1, 2)),
  assignment_id TEXT NOT NULL,
  tap_id TEXT NOT NULL,
  fill_id TEXT NOT NULL,
  beverage_id TEXT NOT NULL,
  tap_number INTEGER NOT NULL CHECK (tap_number >= 1),
  admin_beverage_title TEXT NOT NULL,
  public_title_fallback TEXT NOT NULL CHECK (length(trim(public_title_fallback)) > 0),
  vote_count INTEGER NOT NULL DEFAULT 0 CHECK (vote_count >= 0),
  final_vote_count INTEGER,
  PRIMARY KEY (war_id, side),
  CHECK (final_vote_count IS NULL OR final_vote_count >= 0)
);
CREATE TRIGGER trg_tap_war_competitors_no_delete BEFORE DELETE ON tap_war_competitors
BEGIN
  SELECT RAISE(ABORT, 'tap war history cannot be deleted');
END;
CREATE TRIGGER trg_tap_war_competitors_identity_immutable BEFORE UPDATE ON tap_war_competitors
  WHEN NEW.war_id <> OLD.war_id OR NEW.side <> OLD.side OR NEW.assignment_id <> OLD.assignment_id
  OR NEW.tap_id <> OLD.tap_id OR NEW.fill_id <> OLD.fill_id OR NEW.beverage_id <> OLD.beverage_id
  OR NEW.tap_number <> OLD.tap_number OR NEW.admin_beverage_title <> OLD.admin_beverage_title
BEGIN
  SELECT RAISE(ABORT, 'tap war competitor identity is immutable');
END;
CREATE TRIGGER trg_tap_war_votes_guard BEFORE UPDATE OF vote_count ON tap_war_competitors
  WHEN NEW.vote_count <> OLD.vote_count + 1 OR (SELECT status FROM tap_wars
  WHERE id = OLD.war_id) <> 'active' OR OLD.final_vote_count IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'tap war votes may only increment while active');
END;
CREATE TRIGGER trg_tap_war_final_votes_guard BEFORE UPDATE OF final_vote_count ON tap_war_competitors
  WHEN OLD.final_vote_count IS NOT NULL OR NEW.final_vote_count IS NULL
  OR NEW.vote_count <> OLD.vote_count OR NEW.final_vote_count <> OLD.vote_count OR (SELECT status
  FROM tap_wars WHERE id = OLD.war_id) NOT IN ('active', 'paused')
BEGIN
  SELECT RAISE(ABORT, 'tap war final votes may only be frozen once');
END;
`;

const SIMULATION_SQL = `
CREATE TABLE simulation_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0),
  seeded INTEGER NOT NULL DEFAULT 0 CHECK (seeded IN (0, 1))
);

CREATE TABLE simulation_sensors (
  tap_id TEXT PRIMARY KEY REFERENCES taps(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES telemetry_sources(id),
  remaining_ml REAL NOT NULL CHECK (typeof(remaining_ml) IN ('integer', 'real')
    AND remaining_ml >= 0),
  temperature_c REAL NOT NULL DEFAULT 4 CHECK (temperature_c BETWEEN -20 AND 80),
  online INTEGER NOT NULL DEFAULT 1 CHECK (online IN (0, 1)),
  noise_enabled INTEGER NOT NULL DEFAULT 0 CHECK (noise_enabled IN (0, 1)),
  sequence INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sequence) = 'integer' AND sequence >= 0)
);

CREATE TABLE simulation_fill_volumes (
  fill_id TEXT PRIMARY KEY REFERENCES fills(id) ON DELETE CASCADE,
  remaining_ml REAL NOT NULL CHECK (typeof(remaining_ml) IN ('integer', 'real')
    AND remaining_ml >= 0 AND remaining_ml <= 1.7976931348623157e308)
);
`;

/** The settings a new database starts with. */
const STARTING_ROWS_SQL = `
INSERT INTO auth_session_settings (id, revision, updated_at)
  VALUES (1, 0, '1970-01-01T00:00:00.000Z');

INSERT INTO login_throttle (id, generation, attempt_sequence, attempt_count)
  VALUES (1, 0, 0, 0);

INSERT INTO secret_rotation_state (id, generation, updated_at)
  VALUES (1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO activity_retention (id, retention_days, updated_at)
  VALUES (1, 90, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO beverage_settings (id, fallback_fg, brewfather_completion_policy, updated_at)
  VALUES (1, 1.008, 'never', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO bottom_line_settings (
  id, revision, show_on_deck, show_conditioning, show_cold_crashing, show_fermenting,
  updated_at
) VALUES (
  1, 1, 1, 0, 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

INSERT INTO fill_settings (id, auto_delete_beverage_on_last_fill, updated_at)
  VALUES (1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO telemetry_settings (
  id, max_batch_size, max_future_skew_seconds, reconnect_horizon_seconds,
  raw_retention_seconds, receipt_retention_seconds, rate_limit_samples_per_minute,
  rate_limit_burst_samples, updated_at
) VALUES (
  1, 100, 300, 21600, 21600, 21600, 1200, 600, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

INSERT INTO telemetry_rollup_settings (id, hourly_retention_days, daily_retention_days, updated_at)
  VALUES (1, 30, 730, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO detector_global_config (
  id, revision, candidate_loss_ml, candidate_samples, candidate_sample_window_ms,
  candidate_lookback_ms, arbitration_ms, arbitration_minimum_ml, arbitration_dominance_ratio,
  meaningful_flow_ml, quiet_period_ms, hard_timeout_ms, minimum_pour_ml, implausible_jump_ml,
  jump_stable_samples, jump_stable_span_ms, jump_band_ml, baseline_samples, baseline_span_ms,
  baseline_band_ml, settled_samples, settled_span_ms, settled_band_ml, cooldown_ms,
  history_ms, updated_at
) VALUES (
  1, 2, 23.65882365, 3, 400, 3000, 400, 14.78676478125, 1.5, 5.9147059125, 5000, 600000,
  29.5735295625, 887.205886875, 5, 3000, 14.78676478125, 5, 800, 8.87205886875, 5, 800,
  8.87205886875, 5000, 6000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

INSERT INTO forecast_settings (id, serving_size_ml, updated_at)
  VALUES (1, 354.88235475, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO health_global_config (
  id, revision, low_keg_enabled, low_keg_threshold_percent, low_keg_critical_percent,
  low_keg_fixed_threshold_ml, low_keg_settling_ms, scale_availability_enabled,
  scale_degraded_after_ms, scale_active_after_ms, suspected_leak_enabled,
  suspected_leak_loss_threshold_ml, suspected_leak_window_ms, suspected_leak_pour_grace_ms,
  suspected_leak_settling_ms, suspected_leak_reset_movement_ml, suspected_leak_max_samples,
  serving_temperature_enabled, serving_temperature_normal_min_c,
  serving_temperature_normal_max_c, serving_temperature_critical_min_c,
  serving_temperature_critical_max_c, serving_temperature_duration_ms,
  line_cleaning_due_enabled, line_cleaning_due_interval_days,
  line_cleaning_due_critical_grace_days, updated_at, low_keg_empty_soon_days,
  slow_leak_enabled
) VALUES (
  1, 1, 1, 20, 5, 0, 30000, 1, 300000, 1800000, 0, 236.5882365, 900000, 120000, 600000,
  946.352946, 64, 0, 1.1111111111111112, 5.555555555555555, -1.1111111111111112, 10, 900000,
  0, 14, 7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 3, 1
);

INSERT INTO outbox_retention (id, retention_days, revision, updated_at)
  VALUES (1, 30, 0, '1970-01-01T00:00:00.000Z');

INSERT INTO outbox_degradation (id, state, revision)
  VALUES (1, 'healthy', 0);

INSERT INTO display_settings (
  id, revision, tapboard_name, theme, font, accent, unit_system, show_serving_temperature,
  layout_mode, time_zone, updated_at
) VALUES (
  1, 1, 'Tapboard', 'modern_dark', 'system', 'theme', 'us', 0, 'scroll', 'UTC',
  '1970-01-01T00:00:00.000Z'
);

INSERT INTO tap_card_display_settings (
  id, revision, show_abv, show_ibu, show_og, show_fg, show_srm, remaining_mode, updated_at
) VALUES (
  1, 1, 1, 1, 1, 1, 0, 'percent', '1970-01-01T00:00:00.000Z'
);

INSERT INTO simulation_settings (singleton, enabled, revision, seeded)
  VALUES (1, 0, 0, 0);
`;

/** Version 1: everything a new database holds, grouped by feature. */
const STARTING_SCHEMA_SQL = [
  SIGN_IN_SQL,
  SECRETS_AND_KEYS_SQL,
  ACTIVITY_SQL,
  KEGS_SQL,
  BEVERAGES_AND_RECIPES_SQL,
  FILLED_KEGS_SQL,
  TAPS_SQL,
  TELEMETRY_SQL,
  POURS_AND_FORECASTS_SQL,
  EQUIPMENT_SQL,
  HEALTH_SQL,
  CONNECTIONS_AND_THEIR_INPUTS_SQL,
  EVENTS_OUT_SQL,
  DISPLAY_SQL,
  TAP_WARS_SQL,
  SIMULATION_SQL,
  STARTING_ROWS_SQL,
].join("\n");

/** Append only: a shipped migration is never edited, reordered or squashed. */
export const MIGRATIONS: readonly MigrationDefinition[] = [
  {
    version: 1,
    name: "starting-schema",
    apply(database): undefined {
      database.execute(STARTING_SCHEMA_SQL);
      return undefined;
    },
  },
  {
    version: 2,
    name: "beverage-tastings",
    apply(database): undefined {
      database.execute(`
CREATE TABLE beverage_tastings (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  fill_id TEXT REFERENCES fills(id) ON DELETE SET NULL,
  tasted_at TEXT NOT NULL,
  still_green INTEGER NOT NULL CHECK (still_green IN (0, 1)),
  note TEXT CHECK (note IS NULL OR length(CAST(note AS BLOB)) BETWEEN 1 AND 2000),
  words_answer TEXT CHECK (words_answer IN ('blind', 'tapped', 'left', 'kept')),
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_beverage_tastings_latest ON beverage_tastings (beverage_id, tasted_at);
CREATE INDEX idx_beverage_tastings_fill ON beverage_tastings (fill_id);

CREATE TABLE beverage_tasting_axes (
  tasting_id TEXT NOT NULL REFERENCES beverage_tastings(id) ON DELETE CASCADE,
  axis TEXT NOT NULL
    CHECK (axis IN ('bitterness', 'body', 'finish', 'hopAroma', 'roast', 'tartness')),
  stop INTEGER NOT NULL CHECK (stop BETWEEN 0 AND 4),
  answer TEXT NOT NULL CHECK (answer IN ('blind', 'tapped', 'left', 'kept')),
  recipe_stop INTEGER CHECK (recipe_stop IS NULL OR recipe_stop BETWEEN 0 AND 4),
  PRIMARY KEY (tasting_id, axis),
  CHECK (answer <> 'left' OR (recipe_stop IS NOT NULL AND stop = recipe_stop))
);

CREATE TABLE beverage_tasting_words (
  tasting_id TEXT NOT NULL REFERENCES beverage_tastings(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 3),
  word TEXT NOT NULL CHECK (length(CAST(word AS BLOB)) BETWEEN 1 AND 64),
  PRIMARY KEY (tasting_id, position),
  UNIQUE (tasting_id, word)
);
`);
      return undefined;
    },
  },
  {
    version: 3,
    name: "tasting-guidance",
    apply(database): undefined {
      database.execute(`
CREATE TABLE tasting_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  show_recipe INTEGER NOT NULL CHECK (show_recipe IN (0, 1)),
  show_style INTEGER NOT NULL CHECK (show_style IN (0, 1))
);
INSERT INTO tasting_settings VALUES (1, 1, 0);

CREATE TABLE beverage_tasting_styles (
  beverage_id TEXT PRIMARY KEY REFERENCES beverages(id) ON DELETE CASCADE,
  style_code TEXT NOT NULL CHECK (style_code GLOB '[1-9][A-Z]' OR style_code GLOB '[1-9][0-9][A-Z]')
);

ALTER TABLE beverage_tasting_axes ADD COLUMN style_guided INTEGER NOT NULL DEFAULT 0
  CHECK (style_guided IN (0, 1) AND (style_guided = 0 OR answer = 'tapped'));
`);
      return undefined;
    },
  },
  {
    version: 4,
    name: "tasting-parties",
    apply(database): undefined {
      database.execute(`
CREATE TABLE tasting_parties (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
  code TEXT NOT NULL UNIQUE CHECK (length(code) = 43 AND code NOT GLOB '*[^A-Za-z0-9_-]*'),
  fill_id TEXT REFERENCES fills(id) ON DELETE SET NULL,
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  beer INTEGER NOT NULL CHECK (beer IN (0, 1)),
  show_predictions INTEGER NOT NULL CHECK (show_predictions IN (0, 1) AND (beer = 1 OR show_predictions = 0)),
  show_beer INTEGER NOT NULL CHECK (show_beer IN (0, 1)),
  predictions TEXT NOT NULL CHECK (json_valid(predictions) AND json_type(predictions) = 'object'),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT CHECK (end_reason IN ('host', 'unavailable', 'mystery', 'timeout')),
  decided_at TEXT,
  decision TEXT CHECK (decision IN ('approved', 'rejected', 'expired')),
  totals TEXT CHECK (json_valid(totals) AND json_type(totals) = 'object'),
  tasting_id TEXT UNIQUE REFERENCES beverage_tastings(id) ON DELETE SET NULL,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK ((decided_at IS NULL) = (decision IS NULL) AND (decision IS NULL) = (totals IS NULL)),
  CHECK (decision IS NULL OR ended_at IS NOT NULL),
  CHECK (tasting_id IS NULL OR (decision IS NOT NULL AND decision = 'approved'))
);
CREATE INDEX idx_tasting_parties_beverage ON tasting_parties (beverage_id, started_at);
CREATE INDEX idx_tasting_parties_fill ON tasting_parties (fill_id);
CREATE UNIQUE INDEX idx_tasting_parties_one_open ON tasting_parties (fill_id) WHERE ended_at IS NULL;
CREATE INDEX idx_tasting_parties_pending_review ON tasting_parties (ended_at) WHERE decision IS NULL AND ended_at IS NOT NULL;

CREATE TABLE tasting_party_answers (
  party_id TEXT NOT NULL REFERENCES tasting_parties(id) ON DELETE CASCADE,
  answer_id TEXT NOT NULL CHECK (length(answer_id) = 36),
  browser_digest TEXT NOT NULL CHECK (length(browser_digest) = 64 AND browser_digest NOT GLOB '*[^0-9a-f]*'),
  choices TEXT NOT NULL CHECK (json_valid(choices) AND json_type(choices) = 'object'),
  PRIMARY KEY (party_id, browser_digest),
  UNIQUE (party_id, answer_id)
) WITHOUT ROWID;
`);
      return undefined;
    },
  },
  {
    version: 5,
    name: "tasting-party-comparisons",
    apply(database): undefined {
      database.execute(`
ALTER TABLE tasting_parties ADD COLUMN show_group_immediately INTEGER NOT NULL DEFAULT 0
  CHECK (show_group_immediately IN (0, 1));
ALTER TABLE tasting_parties ADD COLUMN bjcp_style_code TEXT
  CHECK (bjcp_style_code IS NULL OR (
    beer = 1 AND show_beer = 1 AND show_predictions = 1
    AND (bjcp_style_code GLOB '[1-9][A-Z]' OR bjcp_style_code GLOB '[1-9][0-9][A-Z]')
  ));
ALTER TABLE tasting_parties ADD COLUMN receipt_signing_key TEXT
  CHECK (receipt_signing_key IS NULL OR (
    length(receipt_signing_key) = 43 AND receipt_signing_key NOT GLOB '*[^A-Za-z0-9_-]*'
  ));
ALTER TABLE tasting_parties ADD COLUMN hide_group_after_fill_deletion INTEGER NOT NULL DEFAULT 0
  CHECK (hide_group_after_fill_deletion IN (0, 1));
`);
      return undefined;
    },
  },
  {
    version: 6,
    name: "tasting-visibility-and-off-tap-parties",
    apply(database): undefined {
      database.execute(`
ALTER TABLE beverage_tastings ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1
  CHECK (is_public IN (0, 1));
ALTER TABLE tasting_parties ADD COLUMN started_off_tap INTEGER NOT NULL DEFAULT 0
  CHECK (started_off_tap IN (0, 1) AND (started_off_tap = 0 OR fill_id IS NULL));
CREATE UNIQUE INDEX idx_tasting_parties_one_open_off_tap ON tasting_parties (beverage_id)
  WHERE started_off_tap = 1 AND ended_at IS NULL;
`);
      return undefined;
    },
  },
  {
    version: 7,
    name: "activities-and-judging",
    apply(database): undefined {
      database.execute(`
ALTER TABLE tasting_settings ADD COLUMN guest_retention_days INTEGER CHECK (guest_retention_days > 0);

ALTER TABLE tasting_parties ADD COLUMN participant_version INTEGER NOT NULL DEFAULT 1
  CHECK (participant_version IN (1, 2));

ALTER TABLE tasting_parties ADD COLUMN casual_frozen_totals TEXT
  CHECK (casual_frozen_totals IS NULL OR (json_valid(casual_frozen_totals)
    AND json_type(casual_frozen_totals) = 'object' AND ended_at IS NOT NULL AND participant_version = 2));

CREATE TABLE party_judging_sessions (
  party_id TEXT PRIMARY KEY NOT NULL REFERENCES tasting_parties(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot) AND json_type(snapshot) = 'object'),
  blind INTEGER NOT NULL CHECK (blind IN (0, 1)),
  host_judging INTEGER NOT NULL CHECK (host_judging IN (0, 1)),
  host_override_at TEXT,
  scoring TEXT NOT NULL CHECK (scoring IN ('disabled', 'open', 'closed')),
  decision TEXT NOT NULL DEFAULT 'pending'
    CHECK (decision IN ('pending', 'approved', 'rejected', 'not_applicable')),
  retention_days INTEGER CHECK (retention_days > 0),
  revoked_at TEXT,
  consensus INTEGER CHECK (consensus BETWEEN 0 AND 50),
  result TEXT CHECK (result IS NULL OR (json_valid(result) AND json_type(result) = 'object')),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0)
);

CREATE TABLE tasting_party_participants (
  id TEXT PRIMARY KEY NOT NULL,
  party_id TEXT NOT NULL REFERENCES tasting_parties(id) ON DELETE CASCADE,
  receipt INTEGER NOT NULL CHECK (receipt BETWEEN 1 AND 100),
  is_host INTEGER NOT NULL CHECK (is_host IN (0, 1)),
  first_submission_id TEXT NOT NULL CHECK (length(first_submission_id) = 36),
  first_submission_digest TEXT NOT NULL CHECK (length(first_submission_digest) = 64),
  created_at TEXT NOT NULL,
  UNIQUE (party_id, id),
  UNIQUE (party_id, receipt),
  UNIQUE (party_id, first_submission_id)
);
CREATE UNIQUE INDEX idx_tasting_participants_host ON tasting_party_participants(party_id)
  WHERE is_host = 1;

CREATE TABLE tasting_participant_credentials (
  participant_id TEXT PRIMARY KEY NOT NULL REFERENCES tasting_party_participants(id) ON DELETE CASCADE,
  session_digest TEXT UNIQUE CHECK (session_digest IS NULL OR length(session_digest) = 64),
  recovery_digest TEXT UNIQUE CHECK (recovery_digest IS NULL OR length(recovery_digest) = 64),
  initial_browser_digest TEXT CHECK (initial_browser_digest IS NULL OR length(initial_browser_digest) = 64),
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX idx_tasting_credentials_expiry ON tasting_participant_credentials(expires_at)
  WHERE expires_at IS NOT NULL;

ALTER TABLE tasting_party_answers ADD COLUMN participant_id TEXT
  REFERENCES tasting_party_participants(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX idx_tasting_answers_participant ON tasting_party_answers(participant_id)
  WHERE participant_id IS NOT NULL;

CREATE TABLE judging_evaluations (
  id TEXT PRIMARY KEY NOT NULL,
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  party_id TEXT REFERENCES party_judging_sessions(party_id) ON DELETE CASCADE,
  participant_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  snapshot TEXT CHECK (snapshot IS NULL OR (json_valid(snapshot) AND json_type(snapshot) = 'object')),
  judge TEXT NOT NULL CHECK (json_valid(judge) AND json_type(judge) = 'object'),
  provenance TEXT NOT NULL CHECK (provenance IN ('solo', 'blind', 'non_blind', 'host', 'host_override')),
  excluded_at TEXT,
  correction_open INTEGER NOT NULL DEFAULT 0 CHECK (correction_open IN (0, 1)),
  UNIQUE (party_id, id),
  FOREIGN KEY (party_id, participant_id) REFERENCES tasting_party_participants(party_id, id) ON DELETE CASCADE,
  CHECK ((party_id IS NULL AND participant_id IS NULL AND snapshot IS NOT NULL)
      OR (party_id IS NOT NULL AND participant_id IS NOT NULL AND snapshot IS NULL))
);
CREATE INDEX idx_judging_evaluations_history ON judging_evaluations(beverage_id, created_at DESC);
CREATE INDEX idx_judging_evaluations_party ON judging_evaluations(party_id, excluded_at);

CREATE TABLE judging_evaluation_revisions (
  evaluation_id TEXT NOT NULL REFERENCES judging_evaluations(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  submission_id TEXT NOT NULL CHECK (length(submission_id) = 36),
  submission_digest TEXT NOT NULL CHECK (length(submission_digest) = 64),
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('initial', 'edit', 'correction', 'discussion', 'confirmed')),
  total INTEGER NOT NULL CHECK (total BETWEEN 0 AND 50),
  sheet TEXT NOT NULL CHECK (json_valid(sheet) AND json_type(sheet) = 'object'),
  PRIMARY KEY (evaluation_id, revision),
  UNIQUE (evaluation_id, submission_id)
) WITHOUT ROWID;
CREATE TRIGGER judging_revisions_immutable BEFORE UPDATE ON judging_evaluation_revisions
  BEGIN SELECT RAISE(ABORT, 'Judging revisions are immutable'); END;

CREATE TABLE judging_discussion_rounds (
  id TEXT PRIMARY KEY NOT NULL,
  party_id TEXT NOT NULL REFERENCES party_judging_sessions(party_id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT CHECK (end_reason IN ('host', 'panel')),
  UNIQUE (party_id, number),
  UNIQUE (party_id, id)
);
CREATE UNIQUE INDEX idx_judging_discussion_active ON judging_discussion_rounds(party_id)
  WHERE ended_at IS NULL;

CREATE TABLE judging_discussion_responses (
  party_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  evaluation_id TEXT NOT NULL,
  label INTEGER NOT NULL CHECK (label BETWEEN 1 AND 100),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'revised', 'ineligible')),
  consent INTEGER CHECK (consent IN (0, 1)),
  revision INTEGER,
  responded_at TEXT,
  PRIMARY KEY (round_id, evaluation_id),
  UNIQUE (round_id, label),
  FOREIGN KEY (party_id, round_id) REFERENCES judging_discussion_rounds(party_id, id) ON DELETE CASCADE,
  FOREIGN KEY (party_id, evaluation_id) REFERENCES judging_evaluations(party_id, id) ON DELETE CASCADE,
  FOREIGN KEY (evaluation_id, revision) REFERENCES judging_evaluation_revisions(evaluation_id, revision) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE judging_events (
  id INTEGER PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES party_judging_sessions(party_id) ON DELETE CASCADE,
  evaluation_id TEXT REFERENCES judging_evaluations(id) ON DELETE CASCADE,
  occurred_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT CHECK (detail IS NULL OR (json_valid(detail) AND json_type(detail) = 'object'))
);
CREATE INDEX idx_judging_events_party ON judging_events(party_id, id);

CREATE TABLE judging_story_publications (
  beverage_id TEXT PRIMARY KEY NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL UNIQUE REFERENCES party_judging_sessions(party_id) ON DELETE CASCADE,
  published_at TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 50),
  judge_count INTEGER NOT NULL CHECK (judge_count BETWEEN 3 AND 100)
);
`);
      return undefined;
    },
  },
  {
    version: 8,
    name: "independent-judging-publications",
    apply(database): undefined {
      database.execute(`
ALTER TABLE party_judging_sessions ADD COLUMN scoring_closed_at TEXT;
UPDATE party_judging_sessions SET scoring_closed_at = coalesce(
  (SELECT max(occurred_at) FROM judging_events
    WHERE party_id = party_judging_sessions.party_id AND kind = 'scoring_closed'),
  (SELECT coalesce(ended_at, started_at) FROM tasting_parties WHERE id = party_id))
  WHERE scoring = 'closed';

ALTER TABLE judging_evaluations ADD COLUMN approved INTEGER NOT NULL DEFAULT 0
  CHECK (approved IN (0, 1));
UPDATE judging_evaluations SET approved = 1
  WHERE excluded_at IS NULL AND party_id IN (
    SELECT party_id FROM party_judging_sessions WHERE decision = 'approved'
  );

CREATE TABLE judging_party_publications (
  party_id TEXT NOT NULL REFERENCES party_judging_sessions(party_id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  published_at TEXT NOT NULL,
  members TEXT NOT NULL CHECK (json_valid(members) AND json_type(members) = 'array'),
  result TEXT CHECK (result IS NULL OR (json_valid(result) AND json_type(result) = 'object')),
  PRIMARY KEY (party_id, version)
) WITHOUT ROWID;

CREATE TRIGGER judging_publications_immutable BEFORE UPDATE ON judging_party_publications
  BEGIN SELECT RAISE(ABORT, 'Judging publications are immutable'); END;

ALTER TABLE judging_story_publications ADD COLUMN snapshot_version INTEGER CHECK (snapshot_version > 0);
ALTER TABLE judging_story_publications ADD COLUMN moderation_hidden INTEGER NOT NULL DEFAULT 0
  CHECK (moderation_hidden IN (0, 1));

INSERT INTO judging_party_publications(party_id,version,published_at,members,result)
SELECT p.party_id,1,p.published_at,(
  SELECT json_group_array(json_object('id',e.id,'revision',r.revision))
  FROM judging_evaluations e JOIN judging_evaluation_revisions r ON r.evaluation_id = e.id
  WHERE e.party_id = p.party_id AND e.approved = 1 AND r.revision = (
    SELECT max(revision) FROM judging_evaluation_revisions WHERE evaluation_id = e.id
  )
), s.result
FROM judging_story_publications p JOIN party_judging_sessions s ON s.party_id = p.party_id;
UPDATE judging_story_publications SET snapshot_version = 1;

UPDATE judging_discussion_rounds SET
  ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), end_reason = 'host'
  WHERE ended_at IS NULL;
`);
      return undefined;
    },
  },
  {
    version: 9,
    name: "open-connector-signal-bindings",
    apply(database): undefined {
      database.execute(`
CREATE TABLE signal_mappings_next (
  connection_id TEXT NOT NULL REFERENCES signal_inputs(connection_id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 31),
  field TEXT NOT NULL CHECK (length(CAST(field AS BLOB)) BETWEEN 1 AND 256),
  metric TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 64),
  unit TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 32),
  scale REAL NOT NULL CHECK (scale <> 0),
  value_offset REAL NOT NULL,
  tap_id TEXT REFERENCES taps(id) ON DELETE CASCADE,
  equipment_id TEXT REFERENCES equipment(id) ON DELETE RESTRICT,
  line INTEGER NOT NULL DEFAULT 0 CHECK (line IN (0, 1)),
  PRIMARY KEY (connection_id, position),
  CHECK (tap_id IS NULL OR equipment_id IS NULL),
  CHECK (line = 0 OR (tap_id IS NOT NULL AND metric IN ('temperature', 'pressure')))
);

INSERT INTO signal_mappings_next
  (connection_id, position, field, metric, unit, scale, value_offset, tap_id, equipment_id)
SELECT connection_id, position, field, metric, unit, scale, value_offset, tap_id, equipment_id
FROM signal_mappings;

DROP TABLE signal_mappings;
ALTER TABLE signal_mappings_next RENAME TO signal_mappings;
CREATE INDEX idx_signal_mappings_tap ON signal_mappings(tap_id);
CREATE INDEX idx_signal_mappings_equipment ON signal_mappings(equipment_id);
`);
      return undefined;
    },
  },
  {
    version: 10,
    name: "admin-idempotency",
    apply(database): undefined {
      database.execute(`
CREATE TABLE admin_idempotency (
  workspace TEXT NOT NULL CHECK (workspace IN ('live', 'simulation')),
  key TEXT NOT NULL CHECK (length(key) = 36),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  status INTEGER NOT NULL CHECK (status BETWEEN 200 AND 299),
  response_json TEXT NOT NULL CHECK (length(CAST(response_json AS BLOB)) <= 262144),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (workspace, key)
);
CREATE INDEX idx_admin_idempotency_expiry ON admin_idempotency(expires_at);
`);
      return undefined;
    },
  },
  {
    version: 11,
    name: "tap-display-order",
    apply(database): undefined {
      // Without a place of its own, a Tap follows those that have one, by number.
      database.execute(`
ALTER TABLE taps ADD COLUMN display_order INTEGER CHECK (display_order IS NULL OR display_order >= 1);
`);
      return undefined;
    },
  },
  {
    version: 12,
    name: "tastings-with-several-beers",
    apply(database): undefined {
      // The beers of one tasting share a link. A guest has a row for each beer they answered.
      // bjcp_style_code stays for old rows: its check needs recipe hints and a visible name.
      database.execute(`
ALTER TABLE tasting_parties ADD COLUMN link_code TEXT
  CHECK (link_code IS NULL OR (length(link_code) = 43 AND link_code NOT GLOB '*[^A-Za-z0-9_-]*'));
ALTER TABLE tasting_parties ADD COLUMN position INTEGER NOT NULL DEFAULT 1
  CHECK (position BETWEEN 1 AND 12);
ALTER TABLE tasting_parties ADD COLUMN show_style INTEGER NOT NULL DEFAULT 0
  CHECK (show_style IN (0, 1) AND (beer = 1 OR show_style = 0));
ALTER TABLE tasting_parties ADD COLUMN hints_shown INTEGER NOT NULL DEFAULT 0
  CHECK (hints_shown IN (0, 1));
ALTER TABLE tasting_parties ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1
  CHECK (is_public IN (0, 1));
UPDATE tasting_parties SET link_code = code, hints_shown = show_predictions,
  show_style = (bjcp_style_code IS NOT NULL);
CREATE UNIQUE INDEX idx_tasting_parties_link ON tasting_parties (link_code, position);

ALTER TABLE tasting_party_participants ADD COLUMN guest_id TEXT;
UPDATE tasting_party_participants SET guest_id = id;
CREATE INDEX idx_tasting_participants_guest ON tasting_party_participants (guest_id);

ALTER TABLE tasting_settings ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1
  CHECK (is_public IN (0, 1));
`);
      return undefined;
    },
  },
];

const CREATE_SCHEMA_MIGRATIONS_SQL = `
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY CHECK (version > 0),
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )
`;

interface SchemaObjectRow {
  readonly name: string;
  readonly type: string;
  readonly sql: string;
}

interface MigrationRow {
  readonly version: number;
  readonly name: string;
}

/** An empty in-memory database, to build the schema that a file is compared with. */
export interface ReferenceDatabase extends DatabaseExecutor {
  close(): void;
}

function incompatibleSchema(reason: string): Error {
  return new Error(`Incompatible SQLite schema: ${reason}`);
}

/** SQLite versions differ in how they store quotes and spaces of a renamed or altered object. */
function normalizeSql(sql: string): string {
  return sql
    .replaceAll(/[`[\]"]/g, "")
    .replaceAll(/\s+/g, "")
    .toLowerCase();
}

function readUserVersion(database: DatabaseExecutor): number {
  const version = database.pragma<number>("user_version", { simple: true });
  if (!Number.isSafeInteger(version) || version < 0) {
    throw incompatibleSchema("invalid schema version");
  }
  return version;
}

function readSchemaObjects(database: DatabaseExecutor): SchemaObjectRow[] {
  return database
    .prepare<[], SchemaObjectRow>(
      `SELECT name, type, sql
       FROM sqlite_schema
       WHERE name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all();
}

function countRows(database: DatabaseExecutor, table: string): number {
  return database
    .prepare<[], { readonly count: number }>(`SELECT COUNT(*) AS count FROM "${table}"`)
    .get()!.count;
}

function validateMigrationDefinitions(migrations: readonly MigrationDefinition[]): void {
  if (migrations.length === 0) {
    throw new Error("At least one database migration is required");
  }

  const names = new Set<string>();
  for (const [index, migration] of migrations.entries()) {
    if (migration.version !== index + 1) {
      throw new Error("Database migrations must be ordered contiguously from version 1");
    }
    if (migration.name.trim().length === 0 || names.has(migration.name)) {
      throw new Error("Database migration names must be non-empty and unique");
    }
    names.add(migration.name);
  }
}

function validateMigrationLedger(
  database: DatabaseExecutor,
  migrations: readonly MigrationDefinition[],
): void {
  let rows: MigrationRow[];
  try {
    rows = database
      .prepare<[], MigrationRow>("SELECT version, name FROM schema_migrations ORDER BY version")
      .all();
  } catch {
    throw incompatibleSchema("migration ledger is missing or unreadable");
  }

  if (
    rows.length !== migrations.length ||
    rows.some(
      ({ version, name }, index) =>
        version !== migrations[index]!.version || name !== migrations[index]!.name,
    )
  ) {
    throw incompatibleSchema("migration ledger is inconsistent");
  }
}

/**
 * A database must be what its own migrations make: the same objects, down to every
 * constraint, and the rows a new database starts with. So a migration may only add starting
 * rows that nothing deletes.
 */
function validateSchema(
  database: DatabaseExecutor,
  migrations: readonly MigrationDefinition[],
  openReference: () => ReferenceDatabase,
): void {
  validateMigrationLedger(database, migrations);
  const reference = openReference();
  try {
    applyMigrations(reference, migrations);
    const expected = readSchemaObjects(reference);
    const actual = new Map(readSchemaObjects(database).map((object) => [object.name, object]));
    for (const { type, name, sql } of expected) {
      const found = actual.get(name);
      if (found?.type !== type || normalizeSql(found.sql) !== normalizeSql(sql)) {
        throw incompatibleSchema(`${type} ${name} is missing or invalid`);
      }
    }
    if (actual.size !== expected.length) {
      throw incompatibleSchema("unexpected schema objects");
    }
    for (const { type, name } of expected) {
      if (type === "table" && countRows(database, name) < countRows(reference, name)) {
        throw incompatibleSchema(`required ${name} state is missing`);
      }
    }
  } finally {
    reference.close();
  }
}

function applyMigration(database: DatabaseExecutor, migration: MigrationDefinition): void {
  database.withTransaction(() => {
    if (migration.version === 1) database.execute(CREATE_SCHEMA_MIGRATIONS_SQL);
    const result: unknown = migration.apply(database);
    if (
      ((typeof result === "object" && result !== null) || typeof result === "function") &&
      "then" in result &&
      typeof result.then === "function"
    ) {
      throw new TypeError("Database migrations must complete synchronously");
    }
    database
      .prepare<[number, string]>(
        `INSERT INTO schema_migrations (version, name, applied_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      )
      .run(migration.version, migration.name);
    database.pragma(`user_version = ${migration.version}`);
  });
}

function applyMigrations(
  database: DatabaseExecutor,
  migrations: readonly MigrationDefinition[],
): void {
  for (const migration of migrations) applyMigration(database, migration);
}

/** Bring a database to the newest version, or refuse one that isn't exactly a known version. */
export function initializeSchema(
  database: DatabaseExecutor,
  migrations: readonly MigrationDefinition[],
  openReference: () => ReferenceDatabase,
): void {
  validateMigrationDefinitions(migrations);
  const version = readUserVersion(database);
  if (version > migrations.length) {
    throw incompatibleSchema("schema version is not supported by this application");
  }
  if (version === 0) {
    if (readSchemaObjects(database).length !== 0) {
      throw incompatibleSchema("version 0 database is not empty");
    }
  } else {
    validateSchema(database, migrations.slice(0, version), openReference);
  }

  if (version < migrations.length) {
    // Together, so an upgrade with a wrong result leaves the database as it was.
    database.withTransaction(() => {
      applyMigrations(database, migrations.slice(version));
      validateSchema(database, migrations, openReference);
    });
  }
}
