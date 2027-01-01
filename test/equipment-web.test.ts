import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import {
  formatEvent,
  formatStandardEvent,
} from "../src/features/outbound/transports/formatters.ts";
import { NO_NAMES } from "../src/features/outbound/messages.ts";
import { NO_TEMPLATES } from "../src/features/outbound/template.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { AdminOverview } from "../src/shared/web/admin.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  addConnection,
  addKey,
  connectionPage,
  saveConnection,
} from "./fixtures/connection-views.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
import { activityPage, equipmentList, equipmentPage } from "./fixtures/hardware-views.ts";

const NAME = "SECRET_CELLAR_TANK";

/** The whole way a person goes: add a tank, map its scale, set a limit. */
async function cellar(context: TestContext) {
  const database = openDatabase(":memory:");
  createTapService(database).createTap({ tapNumber: 1 });
  const admin = await adminApp(context, database, {
    secretKey: Buffer.alloc(32, 7).toString("base64url"),
  });
  await addConnection(admin, "webhook", {
    label: "Phone",
    webhookUrl: "https://example.invalid/events",
    subscription_health_transitioned: "true",
    enabled: "true",
  });
  const created = await admin.post("/admin/equipment/create", { name: NAME, kind: "co2_tank" });
  const tank = created.split("?")[0]!;
  const { endpointUrl, href: webhook } = await addKey(admin, "json-webhook", {
    name: "Tank scale",
    keyPlace: "address",
  });
  const address = new URL(endpointUrl).pathname;
  const mapping = `${webhook}/mapping`;
  const map = async (rows: Record<string, string>) => {
    const { status, said } = await saveConnection(admin, webhook, "mapping", {
      timeField: "",
      ...rows,
    });
    assert.equal(status, 200, said);
  };
  await map({
    row_0_field: "weight",
    row_0_is: "total_weight:kg",
    row_0_scale: "",
    row_0_offset: "-4.6",
    row_0_belongs: `equipment:${NAME}`,
  });
  const revision = async () => (await equipmentPage(admin, tank)).updatedAt;
  const limitsForm = async (values: Record<string, string>) => ({
    updatedAt: await revision(),
    units: "us",
    low: "",
    high: "",
    wait: "0",
    ...values,
  });
  return {
    database,
    admin,
    tank,
    mapping,
    map,
    revision,
    limits: async (values: Record<string, string>) =>
      admin.post(`${tank}/limits/total_weight`, await limitsForm(values)),
    limitsForm,
    send: (weight: number) => admin.request("POST", address, { body: JSON.stringify({ weight }) }),
    events: () =>
      database
        .prepare<[], { envelope_json: string }>(
          "SELECT envelope_json FROM outbound_events WHERE event_type = 'health.transitioned' ORDER BY rowid",
        )
        .all()
        .map(({ envelope_json }) => envelope_json),
  };
}

void test("a tank is added, mapped, limited and warned about", async (context) => {
  const room = await cellar(context);
  const { admin, tank } = room;
  const [unread] = (await equipmentPage(admin, tank)).readings;
  assert.deepEqual(
    [unread?.label, unread?.value, unread?.measured, unread?.connection.label],
    ["Weight", null, null, "Tank scale"],
  );
  await room.send(12.6);
  const [listed] = (await equipmentList(admin)).equipment;
  assert.deepEqual([listed?.values, listed?.badge.label], ["17.64 lb", "Healthy"]);
  assert.match(await room.limits({ low: "2" }), /\?notice=/u);
  assert.equal((await equipmentPage(admin, tank)).limits[0]?.low, "2");

  await room.send(5);
  const page = await equipmentPage(admin, tank);
  assert.equal(page.badge.label, "Needs attention");
  const [warning] = page.warnings;
  assert.deepEqual(
    [warning?.label, warning?.value, warning?.ended, warning?.isSeen],
    ["Weight outside its limits", "0.88 lb", null, false],
  );
  const attention = async () =>
    (JSON.parse(await admin.get("/api/admin/overview")) as AdminOverview).attention;
  assert.deepEqual(await attention(), [
    {
      title: NAME,
      href: tank,
      badge: { label: "Needs attention", tone: "degraded" },
      checksLabel: "Weight outside its limits",
    },
  ]);
  assert.ok(
    (await activityPage(admin)).items.some(({ sentence }) =>
      sentence.includes(`${NAME}: weight warning started`),
    ),
  );

  const seen = await admin.api(
    "POST",
    `/api${tank}/warnings/${warning!.id}/actions/acknowledge`,
    {},
  );
  assert.equal(seen.status, 200);
  const [acknowledged] = (await equipmentPage(admin, tank)).warnings;
  assert.deepEqual([acknowledged?.isSeen, acknowledged?.ended], [true, null]);

  await room.send(12.6);
  assert.equal((await equipmentPage(admin, tank)).readings[0]?.value, "17.64 lb");
  assert.deepEqual(await attention(), []);
});

void test("two pages can't overwrite each other's Equipment settings", async (context) => {
  const { admin, tank, limits } = await cellar(context);
  const { updatedAt } = await equipmentPage(admin, tank);
  await limits({ low: "2" });
  const { updatedAt: revision } = await equipmentPage(admin, tank);
  for (const [action, form] of [
    ["actions/update", { name: "Old page", kind: "other" }],
    ["limits/actions/total_weight", { units: "us", low: "1", high: "", wait: "0" }],
  ] as const) {
    const { status, body } = await admin.api("POST", `/api${tank}/${action}`, {
      updatedAt,
      ...form,
    });
    assert.equal(status, 409, action);
    assert.equal((JSON.parse(body) as { error: { revision: string } }).error.revision, revision);
  }
  const page = await equipmentPage(admin, tank);
  assert.deepEqual([page.name, page.limits[0]?.low], [NAME, "2"]);
});

void test("an Equipment event carries its ID and never its name, and Discord text names it", async (context) => {
  const room = await cellar(context);
  await room.limits({ low: "2" });
  await room.send(5);
  await room.send(12.6);
  const events = room.events();
  const equipmentId = room.tank.split("/").at(-1);
  assert.deepEqual(
    events.map((event) => {
      const { schema_version, event_type, identifiers, data } = JSON.parse(
        formatStandardEvent(event),
      ) as Record<string, unknown>;
      return { schema_version, event_type, identifiers, data };
    }),
    [
      { state: "active", severity: "warning", previous_state: "healthy" },
      { state: "healthy", severity: "none", previous_state: "active" },
    ].map((state) => ({
      schema_version: 1,
      event_type: "health.transitioned",
      identifiers: { equipment_id: equipmentId },
      data: { check_id: "equipment_weight", ...state },
    })),
  );
  assert.doesNotMatch(events.join(), new RegExp(NAME, "u"));
  const discord = events.map(
    (event) =>
      (
        JSON.parse(
          formatEvent(event, {
            payloadFormat: "discord",
            templates: NO_TEMPLATES,
            showMystery: false,
            namesResolver: () => ({
              ...NO_NAMES,
              equipment: { name: "CO₂ tank", kind: "co2_tank" },
            }),
            sentence: { eventTypes: [], timeZone: "UTC", now: new Date() },
          }),
        ) as { content: string }
      ).content,
  );
  assert.deepEqual(discord, [
    "🟡 CO₂ tank: the weight is outside its limits.",
    "✅ CO₂ tank: the weight is back within its limits.",
  ]);
});

void test("guests never see Equipment, on a page or in public JSON", async (context) => {
  const room = await cellar(context);
  await room.limits({ low: "2" });
  await room.send(5);
  for (const path of ["/", "/api/public/dashboard", "/api/public/dashboard/header"]) {
    const { status, body } = await room.admin.request("GET", path);
    assert.equal(status, 200, path);
    assert.doesNotMatch(body, /equipment|SECRET_CELLAR|Tank scale|co2_tank/iu, path);
  }
  for (const path of ["/admin/equipment", "/api/admin/equipment/views/list"]) {
    const { status, body } = await room.admin.request("GET", path);
    assert.notEqual(status, 200, path);
    assert.doesNotMatch(body, new RegExp(NAME, "u"));
  }
});

void test("removing Equipment waits for its mapping, and a removed one is gone", async (context) => {
  const room = await cellar(context);
  const { admin, tank } = room;
  await room.limits({ low: "2" });
  await room.send(5);
  const [blocker] = (await equipmentPage(admin, tank)).removeBlockers;
  assert.match(blocker!.text, /Tank scale gives SECRET_CELLAR_TANK readings/u);
  assert.equal(blocker!.href, room.mapping);
  assert.equal((await admin.refused(`${tank}/remove`, {})).status, 409);

  await room.map({});
  assert.match(await admin.post(`${tank}/remove`, {}), /^\/admin\/equipment\?notice=/u);
  assert.equal(room.events().length, 2);
  assert.deepEqual((await equipmentList(admin)).equipment, []);
  assert.ok(
    (await activityPage(admin)).items.some(({ sentence }) => sentence.includes(`${NAME} removed`)),
  );
  // Its connection's history no longer has a name for it.
  const { history } = await connectionPage(admin, room.mapping.replace("/mapping", ""));
  assert.ok(
    history.some(({ sentence }) => sentence.startsWith("First reading for removed Equipment")),
  );
});

void test("limits follow the Units setting, and a mistake is said in words", async (context) => {
  const room = await cellar(context);
  await room.limits({ low: "1", high: "9", units: "metric" });
  const stored = () =>
    room.database
      .prepare<[], object>("SELECT metric, low, high, duration_ms FROM equipment_alerts")
      .all();
  const saved = [{ metric: "total_weight", low: 1_000, high: 9_000, duration_ms: 0 }];
  assert.deepEqual(stored(), saved);
  for (const [values, message] of [
    [{ low: "9", high: "1" }, /low limit must be below/u],
    [{ low: "1", wait: "-1" }, /between 0 minutes and a day/u],
    [{ low: "-1" }, /never accepts/u],
    [{ low: "1", units: "stone" }, /Reload the page/u],
  ] as const)
    assert.match(
      (await room.admin.refused(`${room.tank}/limits/total_weight`, await room.limitsForm(values)))
        .message,
      message,
    );
  assert.deepEqual(stored(), saved);
  await room.limits({});
  assert.deepEqual(stored(), []);
});

void test("reading a Hardware & Settings page's data never extends the Admin session", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database, {
    secretKey: Buffer.alloc(32, 7).toString("base64url"),
  });
  const webhook = await addConnection(admin, "webhook", {
    label: "Phone",
    webhookUrl: "https://example.invalid/events",
  });
  const { href: scale } = await addKey(admin, "json-webhook", {
    name: "Scale",
    keyPlace: "header",
  });
  await admin.get("/admin/system");
  const sessions = () => database.prepare("SELECT * FROM admin_sessions").all();
  const before = sessions();
  assert.equal(before.length, 1);
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * 60_000 });
  for (const page of [
    "/admin/equipment",
    "/admin/equipment/new",
    "/admin/system",
    "/admin/logs",
    "/admin/logs/sessions",
    "/admin/logs/retention",
    "/admin/connections",
    "/admin/connections/new",
    "/admin/connections/new/webhook",
    webhook,
    ...["filter", "format", "live-state"].map((part) => `${webhook}/${part}`),
    `${scale}/mapping`,
  ])
    assert.equal((await admin.api("GET", adminViewPath(page)!)).status, 200, page);
  assert.deepEqual(sessions(), before);
  // The page itself does, so the check above can tell.
  await admin.get("/admin/system");
  assert.notDeepEqual(sessions(), before);
});
