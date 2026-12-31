// Logs and Tap History say what happened in one plain sentence that names the record.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { appendActivity } from "../src/features/activity/index.ts";
import { ACTIVITY_ACTIONS } from "../src/features/activity/types.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { readSystemActivityPageRows } from "../src/features/system/repository.ts";
import {
  SYSTEM_ACTIVITY_ENTITY_TYPES,
  type SystemActivityFacts,
  type SystemActivityItem,
} from "../src/features/system/types.ts";
import { createTapService } from "../src/features/taps/service.ts";
import {
  activitySentence,
  UNKNOWN_ACTIVITY,
} from "../src/features/web/admin/activity-sentences.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { tapTab } from "./fixtures/tap-views.ts";
import { withoutTags } from "./fixtures/without-tags.ts";

const NO_FACTS: SystemActivityFacts = {
  change: null,
  transition: null,
  role: null,
  checkId: null,
  severity: null,
  maintenanceType: null,
  enabled: null,
  featured: null,
  cleared: null,
  failed: null,
  active: null,
  count: null,
  synced: null,
  volumeMl: null,
  tapNumber: null,
  targetTapNumber: null,
  kegNumber: null,
  beverageName: null,
  name: null,
  previousName: null,
  exists: false,
};

function sentence(
  action: string,
  entityType: string | null,
  facts: Partial<SystemActivityFacts> = {},
  actorType: "admin" | "system" = "admin",
  unitSystem = "us",
): string {
  return activitySentence(
    {
      action: action as SystemActivityItem["action"],
      entityType: entityType as SystemActivityItem["entityType"],
      actorType,
      facts: { ...NO_FACTS, ...facts },
    },
    unitSystem,
  );
}

const FILL = { beverageName: "Porter", kegNumber: 6 };

const CASES: readonly (readonly [string, string, string | null, Partial<SystemActivityFacts>])[] = [
  ["Keg 6 added", "entity_changed", "keg", { change: "created", kegNumber: 6 }],
  ["Keg 6 details changed", "entity_changed", "keg", { change: "updated", kegNumber: 6 }],
  ["Keg 6 label changed", "entity_changed", "keg", { change: "label_autosaved", kegNumber: 6 }],
  [
    "Keg 6 maintenance recorded",
    "entity_changed",
    "keg",
    { change: "maintenance_recorded", kegNumber: 6 },
  ],
  ["Keg 6 taken out of use", "transition", "keg", { active: false, kegNumber: 6 }],
  ["Keg 6 back in use", "transition", "keg", { active: true, kegNumber: 6 }],
  ["Keg 6 deleted", "deletion", "keg", { kegNumber: 6 }],
  ["Tap 2 added", "entity_changed", "tap", { change: "created", tapNumber: 2 }],
  ["Tap 2 details changed", "entity_changed", "tap", { change: "updated", tapNumber: 2 }],
  ["Tap 2 name changed", "entity_changed", "tap", { change: "name_autosaved", tapNumber: 2 }],
  [
    "Tap 2 mystery turned on",
    "entity_changed",
    "tap",
    { change: "mystery_updated", tapNumber: 2, enabled: true },
  ],
  [
    "Tap 2 level source set to Kegerator scale",
    "entity_changed",
    "tap",
    { role: "level", active: true, tapNumber: 2, name: "Kegerator scale" },
  ],
  [
    "Tap 2 flow source removed",
    "entity_changed",
    "tap",
    { role: "flow", active: false, tapNumber: 2 },
  ],
  [
    "Tap 2 level switched to Backup scale, because Keg scale went quiet",
    "entity_changed",
    "tap",
    {
      role: "level",
      change: "went_silent",
      active: true,
      tapNumber: 2,
      name: "Backup scale",
      previousName: "Keg scale",
    },
  ],
  [
    "Tap 2 went back to Keg scale for its level",
    "entity_changed",
    "tap",
    { role: "level", change: "came_back", active: true, tapNumber: 2, name: "Keg scale" },
  ],
  [
    "Tap 2 flow choices changed",
    "entity_changed",
    "tap",
    { role: "flow", change: "choices_changed", tapNumber: 2 },
  ],
  [
    "Porter (Keg 6) put on Tap 2",
    "transition",
    "tap",
    { ...FILL, transition: "assigned", tapNumber: 2 },
  ],
  [
    "Porter (Keg 6) taken off Tap 2",
    "transition",
    "tap",
    { ...FILL, transition: "unassigned", tapNumber: 2 },
  ],
  [
    "Porter (Keg 6) moved from Tap 2 to Tap 4",
    "transition",
    "tap",
    { ...FILL, transition: "moved", tapNumber: 2, targetTapNumber: 4 },
  ],
  ["Tap 2 retired", "transition", "tap", { transition: "retired", tapNumber: 2 }],
  ["Tap 2 deleted", "deletion", "tap", { tapNumber: 2 }],
  ["Keg 6 filled with Porter", "entity_changed", "fill", { ...FILL, change: "created" }],
  ["Porter (Keg 6) put On Deck", "transition", "fill", { ...FILL, transition: "marked_on_deck" }],
  ["Porter (Keg 6) kicked", "transition", "fill", { ...FILL, transition: "kicked" }],
  ["Porter (Keg 6) deleted", "deletion", "fill", FILL],
  ["A deleted Filled Keg kicked", "transition", "fill", { transition: "kicked" }],
  ["On Deck order changed", "entity_changed", "fill", { change: "on_deck_reordered", count: 3 }],
  ["Tap order on displays changed", "entity_changed", "tap", { change: "display_order_changed" }],
  ["Porter (Keg 6) featured", "configuration_changed", "fill", { ...FILL, featured: true }],
  ["Porter added", "entity_changed", "beverage", { change: "created", beverageName: "Porter" }],
  [
    "Porter unlinked from Brewfather",
    "transition",
    "beverage",
    { transition: "unlinked", beverageName: "Porter" },
  ],
  ["Porter deleted", "deletion", "beverage", { beverageName: "Porter" }],
  [
    "Brewfather refreshed 1 beverage",
    "configuration_changed",
    "brewfather_account",
    { change: "synced", synced: 1, failed: false },
  ],
  [
    "Brewfather refresh had problems",
    "configuration_changed",
    "brewfather_account",
    { change: "synced", synced: 1, failed: true },
  ],
  [
    "Kegerator scale key replaced",
    "api_key_rotated",
    "telemetry_source",
    { name: "Kegerator scale" },
  ],
  [
    "Scale or sensor renamed to Bar scale",
    "entity_changed",
    "telemetry_source",
    { name: "Bar scale" },
  ],
  [
    "Kitchen scale mapping changed",
    "entity_changed",
    "telemetry_source",
    { change: "mapping_changed", name: "Kitchen scale" },
  ],
  [
    "Discord turned off",
    "configuration_changed",
    "outbound_destination",
    { change: "disabled", name: "Discord" },
  ],
  [
    "Deliveries to Discord are failing",
    "status_degraded",
    "outbound_destination",
    { name: "Discord" },
  ],
  [
    "Tap 2: low keg level warning started",
    "transition",
    "health_incident",
    { transition: "opened", checkId: "low_keg", severity: "warning", tapNumber: 2 },
  ],
  [
    "Tap 2: low keg level warning cleared",
    "transition",
    "health_incident",
    { transition: "resolved", checkId: "low_keg", tapNumber: 2 },
  ],
  [
    "12.0 fl oz of Porter poured from Tap 2",
    "transition",
    "pour",
    { ...FILL, transition: "completed", volumeMl: 354.88235475, tapNumber: 2 },
  ],
  [
    "Tap 2 keg level reset",
    "transition",
    "telemetry_epoch",
    { transition: "manual_rebaseline", tapNumber: 2 },
  ],
  [
    "Tap 2 line cleaned",
    "entity_changed",
    "tap_line_maintenance",
    { maintenanceType: "line_cleaned", tapNumber: 2 },
  ],
  [
    "Porter pour size set to 12.0 fl oz",
    "configuration_changed",
    "beverage_pour_settings",
    { beverageName: "Porter", volumeMl: 354.88235475 },
  ],
  [
    "Porter pour size set back to the default",
    "configuration_changed",
    "beverage_pour_settings",
    { beverageName: "Porter", cleared: true },
  ],
  ["Wrong Admin PIN entered", "auth_login_failed", null, {}],
  ["2 Admin sessions signed out", "sessions_revoked", null, { count: 2 }],
  ["Admin PIN reset from the command line", "operator_pin_reset", null, {}],
];

void test("each activity reads as a plain sentence that names the record", () => {
  for (const [expected, action, entityType, facts] of CASES)
    assert.equal(sentence(action, entityType, facts), expected);
  assert.equal(
    sentence(
      "transition",
      "pour",
      { ...FILL, volumeMl: 354.88235475, tapNumber: 2 },
      "system",
      "metric",
    ),
    "355 mL of Porter poured from Tap 2",
  );
});

void test("a code this version does not know never reaches the screen", () => {
  assert.equal(sentence("entity_changed", "keg", { change: "reticulated" }), UNKNOWN_ACTIVITY);
  assert.equal(sentence("some_new_action", null), UNKNOWN_ACTIVITY);
});

/** The activity entries a source file writes: the literals in each call. */
function writers(): { where: string; body: string }[] {
  const found: { where: string; body: string }[] = [];
  const root = new URL("../src/features/", import.meta.url);
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.startsWith("activity/")) continue;
    const source = readFileSync(new URL(file, root), "utf8");
    for (const match of source.matchAll(/(?:appendActivity|activityService\.append)\(/gu)) {
      let depth = 1;
      let end = match.index + match[0].length;
      while (depth > 0) {
        if (source[end] === "(") depth += 1;
        else if (source[end] === ")") depth -= 1;
        end += 1;
      }
      found.push({
        where: `${file}:${source.slice(0, match.index).split("\n").length}`,
        body: source.slice(match.index, end),
      });
    }
  }
  return found;
}

/** Writers that take their entity type, action or change from a caller, with every value used. */
const SHARED_WRITERS: Readonly<
  Record<
    string,
    readonly (readonly [
      string,
      string | null,
      (string | undefined)?,
      Partial<SystemActivityFacts>?,
    ])[]
  >
> = {
  "tasting/service.ts": [
    ["entity_changed", "tasting", "saved"],
    ["entity_changed", "tasting", "changed"],
    ["deletion", "tasting", "deleted"],
  ],
  "telemetry/service.ts": [
    ["entity_changed", "tap", undefined, { role: "level" }],
    ["entity_changed", "tap", "went_silent", { role: "level", previousName: "Keg scale" }],
    ["entity_changed", "tap", "came_back", { role: "level" }],
    ["entity_changed", "tap", "choices_changed", { role: "level" }],
  ],
  "equipment/service.ts": [
    ["entity_changed", "equipment", "created"],
    ["entity_changed", "equipment", "updated"],
    ["entity_changed", "equipment", "limits_changed"],
    ["deletion", "equipment", "deleted"],
  ],
  "auth/service.ts": [
    ["auth_login_succeeded", null],
    ["auth_login_failed", null],
    ["auth_throttled", null],
    ["credential_changed", null],
    ["operator_pin_reset", null],
  ],
  "display/service.ts": [
    ["configuration_changed", "tap_card_display_settings"],
    ["configuration_changed", "tap_card_display_override"],
  ],
  "outbound/service.ts": [
    ["status_degraded", "outbound_destination"],
    ["status_recovered", "outbound_destination"],
    ...[
      "created",
      "required",
      "retired",
      "token_configured",
      "token_removed",
      "header_secret_configured",
      "header_secret_removed",
      "metadata",
      "versioned",
      "enabled",
      "disabled",
    ].map((change) => ["configuration_changed", "outbound_destination", change] as const),
  ],
  "read-api/service.ts": [
    ["api_key_created", "read_client"],
    ["entity_changed", "read_client"],
    ["api_key_rotated", "read_client"],
    ["api_key_revoked", "read_client"],
  ],
  "tap-wars/service.ts": ["started", "paused", "resumed", "stopped", "dismissed"].map(
    (transition) => ["transition", "tap_war", transition] as const,
  ),
  "telemetry/detector-service.ts": [
    ["transition", "telemetry_epoch", "level_paused"],
    ["transition", "telemetry_epoch", "level_resumed"],
    ["configuration_changed", "detector_global_config"],
    ["configuration_changed", "tap_detector_override"],
    ["configuration_changed", "detector_arbitration_group"],
  ],
};

void test("every activity Tapboard writes has a sentence", () => {
  const facts = {
    ...FILL,
    tapNumber: 2,
    targetTapNumber: 4,
    name: "Bar",
    checkId: "low_keg",
    severity: "warning",
    active: true,
    volumeMl: 100,
    count: 1,
  };
  const literal = (body: string, key: string): string | undefined =>
    new RegExp(`\\b${key}: "([^"]+)"`, "u").exec(body)?.[1];
  const missing: string[] = [];
  const expectSentence = (
    where: string,
    action: string,
    entityType: string | null,
    code: string | undefined,
    extra: Partial<SystemActivityFacts> = {},
  ): void => {
    if (
      entityType !== null &&
      !(SYSTEM_ACTIVITY_ENTITY_TYPES as readonly string[]).includes(entityType)
    )
      missing.push(`${where}: unknown record type ${entityType}`);
    const key = action === "transition" ? "transition" : "change";
    const text = sentence(action, entityType, { ...facts, [key]: code ?? null, ...extra });
    if (text === UNKNOWN_ACTIVITY || /undefined|null|_/u.test(text))
      missing.push(`${where}: ${action} ${entityType} ${code} → ${text}`);
  };
  const found = writers();
  assert.ok(found.length > 60, "the scan reads the writers");
  for (const { where, body } of found) {
    const action = literal(body, "action");
    const entityType = literal(body, "entityType");
    const shared = SHARED_WRITERS[where.slice(0, where.lastIndexOf(":"))];
    const namesType = /\bentityType\b/u.test(body);
    if (
      action === undefined ||
      (namesType && entityType === undefined) ||
      /details: \{ transition(?: \}|,)|^\s+details,$/mu.test(body)
    ) {
      assert.ok(shared, `${where} takes its action or record from a caller; list the values here`);
      for (const [sharedAction, sharedType, code, extra] of shared)
        expectSentence(where, sharedAction, sharedType, code, extra);
      continue;
    }
    expectSentence(
      where,
      action,
      entityType ?? null,
      literal(body, "change") ?? literal(body, "transition"),
      {
        ...(/\bfeatured:/u.test(body) ? { featured: true } : {}),
        ...(/\brole:/u.test(body) ? { role: "level" } : {}),
      },
    );
  }
  assert.deepEqual(missing, []);
  // Every outbound change and Tap War step in the source is in the list above.
  const outbound = readFileSync("src/features/outbound/service.ts", "utf8");
  for (const [, change] of outbound.matchAll(/^\s+change: "([a-z_]+)"/gmu))
    assert.notEqual(
      sentence("configuration_changed", "outbound_destination", { change: change!, name: "Bar" }),
      UNKNOWN_ACTIVITY,
      change,
    );
});

void test("every allowed action without a record has a sentence", () => {
  for (const category of ["security", "integration", "outbox", "system"] as const)
    for (const action of ACTIVITY_ACTIONS[category])
      if (!action.startsWith("status_"))
        assert.notEqual(sentence(action, null), UNKNOWN_ACTIVITY, action);
});

void test("Logs and Tap History name the records, and links only lead to records that exist", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const keg = createKegService(database).createKeg({
    kegNumber: 6,
    capacityMl: 19_000,
    currentTareG: 4_000,
  });
  createKegService(database).autosaveLabel(keg.id, keg.updatedAt, { label: "Bar" });
  const spare = createKegService(database).createKeg({ kegNumber: 7, capacityMl: 19_000 });
  createKegService(database).deleteKeg(spare.id, { confirmation: "Keg 7" });
  const beverage = createBeverageService(database).createCustomBeverage({
    name: "Spare Porter",
    beverageType: "beer",
  });
  const fill = createFillService(database).createFill({
    beverageId: beverage.beverage.id,
    kegId: keg.id,
  });
  const taps = createTapService(database);
  const tap = taps.createTap({ tapNumber: 2 });
  taps.assignFill(tap.id, { fillId: fill.id });

  const rows = (html: string): string[] =>
    [...html.matchAll(/<td[^>]* data-label="What happened">([\s\S]*?)<\/td>/gu)].map(
      (match) => match[1]!,
    );
  const text = (row: string): string => withoutTags(row).trim();
  const logs = rows(await admin.get("/admin/logs"));
  for (const expected of [
    "Keg 6 label changed",
    "Keg 7 deleted",
    "Spare Porter added",
    "Keg 6 filled with Spare Porter",
    "Tap 2 added",
    "Spare Porter (Keg 6) put on Tap 2",
  ])
    assert.ok(logs.map(text).includes(expected), `${expected} in ${logs.map(text).join(" | ")}`);
  assert.match(
    logs.find((row) => row.includes("Keg 6 label"))!,
    /href="\/admin\/kegs\//u,
  );
  assert.doesNotMatch(
    logs.find((row) => row.includes("Keg 7 deleted"))!,
    /href=/u,
  );
  const { activity } = (await tapTab(admin, tap.id, "history")).tap.history;
  const history = activity!.items.map(({ sentence }) => sentence);
  assert.deepEqual(history.sort(), ["Spare Porter (Keg 6) put on Tap 2", "Tap 2 added"]);
});

void test("stored details outside the named ones never reach the activity projection", () => {
  const database = openDatabase(":memory:");
  const secret = "PRIVATE_SENTINEL";
  for (const [entityType, details] of [
    ["fill", { transition: "kicked", reason: secret }],
    ["brewfather_account", { change: "configured", user_id: secret, account_id: secret }],
    ["brewfather_account", { change: "synced", error: secret, linked_errors: 1 }],
    ["keg", { change: secret, maintenance_type: "private_sentinel", keg_number: secret }],
    [
      "tap",
      { transition: "retired", reason: secret, name: secret, role: secret, check_id: secret },
    ],
    ["machine_api_key", { machineKeyId: secret, name: secret }],
    ["health_incident", { transition: secret, reason: secret, severity: secret }],
  ] as const)
    appendActivity(database, {
      category: "domain",
      action: "transition",
      actorType: "admin",
      actorId: secret,
      sessionId: secret,
      entityType,
      entityId: secret,
      details,
    });
  const items = readSystemActivityPageRows(database, {});
  assert.equal(items.length, 7);
  assert.doesNotMatch(JSON.stringify(items), /private_sentinel/iu);
});
