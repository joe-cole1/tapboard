import assert from "node:assert/strict";
import test from "node:test";

import { createEventEnvelope } from "../src/features/events/envelope.ts";
import { EVENT_TYPES } from "../src/features/events/types.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { isApplicationError } from "../src/shared/errors.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";

const NOW = "2026-12-25T12:00:00.000Z";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [TAP_1, TAP_2, TANK, FRIDGE] = [uuid(901), uuid(902), uuid(911), uuid(912)];

function harness(context: { after(callback: () => void): void }) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  let next = 1;
  const idFactory = () => uuid(next++);
  const secrets = createSecretsService(database, {
    rootKey: Buffer.alloc(32, 7).toString("base64url"),
    idFactory,
  });
  const outbound = createOutboundService(database, {
    secrets,
    now: () => new Date(NOW),
    idFactory,
  });
  const hook = outbound.create({
    label: "Hook",
    transport: "webhook",
    webhookUrl: "https://example.test/events",
  });
  const versions = () =>
    database
      .prepare<[], { readonly n: number }>("SELECT count(*) AS n FROM outbound_destination_configs")
      .get()!.n;
  const configJson = () =>
    database
      .prepare<[], { readonly json: string }>(
        `SELECT config_json AS json FROM outbound_destination_configs c
         JOIN outbound_destination_profiles p ON p.current_version_id = c.version_id`,
      )
      .get()!.json;
  const queued = () =>
    database
      .prepare<[], { readonly type: string; readonly version: string }>(
        `SELECT e.event_type AS type, d.destination_version_id AS version
         FROM outbound_deliveries d JOIN outbound_events e ON e.id = d.event_id
         ORDER BY d.rowid`,
      )
      .all();
  const health = (
    target: { readonly tapId: string } | { readonly equipmentId: string },
    from: string | null,
    to: string,
    checkId: "low_keg" | "scale_availability" | "equipment_weight" = "scale_availability",
  ) =>
    outbound.healthTransitioned(database, {
      ...target,
      checkId,
      previousState: from === null ? null : from === "none" ? "healthy" : "active",
      previousSeverity: from,
      current: {
        state: to === "none" ? "healthy" : "active",
        severity: to,
        evidence: { currentPercent: 9, thresholdPercent: 10 },
      },
      occurredAt: NOW,
    }).status === "queued";
  /** Every kind of event, about one Tap where it can be. */
  const about = (tapId: string) => {
    const context = { assignmentId: uuid(921), tapId, fillId: uuid(931), occurredAt: NOW };
    return {
      "fill.assigned": () =>
        outbound.assignmentOpened(database, { ...context, reason: "assigned" }),
      "fill.ended": () =>
        outbound.assignmentClosed(database, { ...context, reason: "fill_ended" }, "kicked"),
      "pour.completed": () =>
        outbound.pourCompleted(database, { ...context, canonicalVolumeMl: 300, completedAt: NOW }),
      "keg.low": () =>
        outbound.admit(
          database,
          createEventEnvelope({
            event_type: "keg.low",
            identifiers: { tap_id: tapId },
            data: { remaining_percent: 9, threshold_percent: 10 },
          }),
          ["warning"],
        ),
      "keg.empty_soon": () =>
        outbound.admit(
          database,
          createEventEnvelope({
            event_type: "keg.empty_soon",
            identifiers: { tap_id: tapId },
            data: { days_remaining: 2.5, threshold_days: 3 },
          }),
          ["warning"],
        ),
      "health.transitioned": () =>
        outbound.admit(
          database,
          createEventEnvelope({
            event_type: "health.transitioned",
            identifiers: { tap_id: tapId },
            data: { check_id: "low_keg", state: "active", severity: "warning" },
          }),
          ["warning"],
        ),
    };
  };
  const status = () =>
    outbound.integrationStatusChanged(database, {
      integrationType: "webhook",
      previousState: "healthy",
      state: "degraded",
      occurredAt: NOW,
    }).status === "queued";
  /** A keg that ended while it wasn't on a Tap. */
  const endedElsewhere = () =>
    outbound.admit(
      database,
      createEventEnvelope({
        event_type: "fill.ended",
        identifiers: { fill_id: uuid(931) },
        data: { reason: "manual" },
      }),
    ).status === "queued";
  return {
    database,
    outbound,
    hook,
    versions,
    configJson,
    queued,
    health,
    about,
    status,
    endedElsewhere,
  };
}

void test("without a filter a destination gets every event, and its configuration stays as it was", (context) => {
  const h = harness(context);
  const before = h.configJson();
  assert.doesNotMatch(before, /filter|templates|Mystery|liveState/u);
  for (const tap of [TAP_1, TAP_2])
    for (const [type, send] of Object.entries(h.about(tap)))
      assert.equal(send().status, "queued", type);
  assert.equal(h.status(), true);
  assert.equal(h.endedElsewhere(), true);
  assert.equal(h.health({ equipmentId: TANK }, null, "warning", "equipment_weight"), true);
  // Saving "everything" is no filter at all.
  h.outbound.updateSettings(h.hook.id, {
    filter: { tapIds: null, equipmentIds: null, minSeverity: null },
  });
  assert.equal(h.configJson(), before);
  assert.equal(h.versions(), 1);
});

void test("a filter on Taps counts for every kind of event about a Tap, and for nothing else", (context) => {
  const h = harness(context);
  h.outbound.updateSettings(h.hook.id, {
    filter: { tapIds: [TAP_1], equipmentIds: null, minSeverity: null },
  });
  const seen = new Set<string>();
  for (const [type, send] of Object.entries(h.about(TAP_1))) {
    assert.equal(send().status, "queued", type);
    seen.add(type);
  }
  for (const [type, send] of Object.entries(h.about(TAP_2)))
    assert.equal(send().status, "no_targets", type);
  assert.equal(h.health({ tapId: TAP_2 }, null, "critical"), false);
  assert.equal(h.health({ equipmentId: TANK }, null, "warning", "equipment_weight"), true);
  assert.equal(h.endedElsewhere(), true, "a keg that wasn't on a Tap");
  assert.equal(h.status(), true, "a connection's status");
  seen.add("integration.status_changed");
  assert.deepEqual([...seen].sort(), [...EVENT_TYPES].sort(), "every event type is covered");
});

void test("a filter on Equipment leaves Taps alone", (context) => {
  const h = harness(context);
  h.outbound.updateSettings(h.hook.id, {
    filter: { tapIds: null, equipmentIds: [TANK], minSeverity: null },
  });
  assert.equal(h.health({ equipmentId: TANK }, null, "warning", "equipment_weight"), true);
  assert.equal(h.health({ equipmentId: FRIDGE }, null, "critical", "equipment_weight"), false);
  assert.equal(h.health({ tapId: TAP_1 }, null, "warning"), true);
  assert.equal(h.status(), true);
});

void test("the lowest severity also lets the end of a warning it let through pass", (context) => {
  const h = harness(context);
  const severity = (minSeverity: "warning" | "critical") =>
    h.outbound.updateSettings(h.hook.id, {
      filter: { tapIds: null, equipmentIds: null, minSeverity },
    });
  const tap = { tapId: TAP_1 };
  severity("critical");
  assert.equal(h.health(tap, "none", "warning"), false);
  assert.equal(h.health(tap, "warning", "critical"), true);
  assert.equal(h.health(tap, "critical", "warning"), true);
  assert.equal(h.health(tap, "warning", "none"), false);
  assert.equal(h.health(tap, "critical", "none"), true);
  severity("warning");
  assert.equal(h.health(tap, "none", "info"), false);
  assert.equal(h.health(tap, "info", "warning"), true);
  assert.equal(h.health(tap, "warning", "none"), true);
  assert.equal(h.about(TAP_1)["pour.completed"]().status, "queued", "a pour has no severity");
  assert.equal(h.status(), true);
});

void test("a low keg follows the severity of its warning", (context) => {
  const h = harness(context);
  h.outbound.updateSettings(h.hook.id, {
    filter: { tapIds: null, equipmentIds: null, minSeverity: "critical" },
  });
  // Only a Tap with a keg on it can have a low one.
  const taps = createTapService(h.database);
  const { id: tapId } = taps.createTap({ tapNumber: 1 });
  const beverageService = createBeverageService(h.database);
  const { beverage } = beverageService.createCustomBeverage({ name: "Pale", beverageType: "beer" });
  const keg = createKegService(h.database).createKeg({ kegNumber: 1, capacityMl: 19_000 });
  const fills = createFillService(h.database, {
    beverageService,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  taps.assignFill(tapId, {
    fillId: fills.createFill({ beverageId: beverage.id, kegId: keg.id }).id,
  });
  h.health({ tapId }, "none", "warning", "low_keg");
  assert.deepEqual(h.queued(), []);
  h.health({ tapId }, "warning", "critical", "low_keg");
  assert.deepEqual(
    h.queued().map(({ type }) => type),
    ["health.transitioned", "keg.low"],
  );
});

void test("a chosen list that is empty sends nothing about a Tap, not everything", (context) => {
  const h = harness(context);
  h.outbound.updateSettings(h.hook.id, {
    filter: { tapIds: [], equipmentIds: [], minSeverity: null },
  });
  for (const [type, send] of Object.entries(h.about(TAP_1)))
    assert.equal(send().status, "no_targets", type);
  assert.equal(h.health({ equipmentId: TANK }, null, "warning", "equipment_weight"), false);
  assert.equal(h.status(), true);
});

void test("a filter that can't be read lets nothing about a Tap through", (context) => {
  const h = harness(context);
  // Only a broken database could hold this; versions can't be changed, so one is added.
  h.database.execute(`
    INSERT INTO outbound_destination_versions (id, destination_id, version_number, created_at)
      VALUES ('${uuid(990)}', '${h.hook.id}', 2, '${NOW}');
    INSERT INTO outbound_destination_configs
      SELECT '${uuid(990)}', destination_id, transport_kind, safe_summary,
             json_set(config_json, '$.filter', 'broken'), created_at
      FROM outbound_destination_configs WHERE destination_id = '${h.hook.id}';
    INSERT INTO outbound_destination_subscriptions
      SELECT '${uuid(990)}', destination_id, event_type, created_at
      FROM outbound_destination_subscriptions WHERE destination_id = '${h.hook.id}';
    UPDATE outbound_destination_profiles SET current_version_id = '${uuid(990)}'
      WHERE destination_id = '${h.hook.id}';
  `);
  assert.equal(h.about(TAP_1)["pour.completed"]().status, "no_targets");
  assert.equal(h.status(), true);
});

void test("events queued before a filter change still go out, under the settings they had", (context) => {
  const h = harness(context);
  h.about(TAP_2)["pour.completed"]();
  const first = h.outbound.get(h.hook.id)!.currentVersion!.id;
  h.outbound.updateSettings(h.hook.id, {
    filter: { tapIds: [TAP_1], equipmentIds: null, minSeverity: null },
  });
  h.about(TAP_2)["pour.completed"]();
  h.about(TAP_1)["pour.completed"]();
  const second = h.outbound.get(h.hook.id)!.currentVersion!.id;
  assert.deepEqual(h.queued(), [
    { type: "pour.completed", version: first },
    { type: "pour.completed", version: second },
  ]);
});

void test("other changes keep the filter, the same filter changes nothing, and none of it says the connection stopped working", (context) => {
  const h = harness(context);
  h.database.execute(
    `UPDATE outbound_destination_profiles SET connectivity_state = 'healthy', last_success_at = '${NOW}'`,
  );
  const filter = {
    tapIds: [TAP_2, TAP_1, TAP_1],
    equipmentIds: [TANK],
    minSeverity: "warning",
  } as const;
  h.outbound.updateSettings(h.hook.id, { filter });
  const saved = { tapIds: [TAP_1, TAP_2], equipmentIds: [TANK], minSeverity: "warning" };
  const current = () => h.outbound.get(h.hook.id)!;
  assert.deepEqual(current().currentVersion!.config.filter, saved);
  assert.equal(current().state, "healthy");
  assert.equal(current().lastSuccessAt, NOW);
  const versions = h.versions();
  h.outbound.updateSettings(h.hook.id, { filter: { ...filter, tapIds: [TAP_1, TAP_2] } });
  assert.equal(h.versions(), versions);

  h.outbound.updateSettings(h.hook.id, { subscriptions: ["keg.low"] });
  h.outbound.changeEndpoint(h.hook.id, { url: "https://elsewhere.test/events" });
  h.outbound.replaceHeaders(h.hook.id, {
    staticHeaders: [{ name: "X-Plain", value: "plain" }],
    secretHeaders: [],
  });
  h.outbound.updateSettings(h.hook.id, { payloadFormat: "discord" });
  assert.deepEqual(current().currentVersion!.config.filter, saved);
});

void test("a filter that makes no sense is refused", (context) => {
  const h = harness(context);
  for (const filter of [
    { tapIds: ["1"], equipmentIds: null, minSeverity: null },
    { tapIds: "all", equipmentIds: null, minSeverity: null },
    { tapIds: null, equipmentIds: [1], minSeverity: null },
    { tapIds: null, equipmentIds: null, minSeverity: "none" },
    null,
  ])
    assert.throws(
      () => h.outbound.updateSettings(h.hook.id, { filter: filter as never }),
      (error) => isApplicationError(error) && error.category === "validation",
      JSON.stringify(filter),
    );
  assert.throws(
    () =>
      h.outbound.updateSettings(h.hook.id, {
        filter: {
          tapIds: Array.from({ length: 450 }, (_, index) => uuid(index)),
          equipmentIds: null,
          minSeverity: null,
        },
      }),
    (error) => isApplicationError(error) && error.category === "validation",
    "more than a version can hold",
  );
  assert.equal(h.versions(), 1);
});
