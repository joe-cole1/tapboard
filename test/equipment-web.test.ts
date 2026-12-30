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

const text = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(/\s+/gu, " ");
const NAME = "SECRET_CELLAR_TANK";

/** The whole way a person goes, with plain forms: add a tank, map its scale, set a limit. */
async function cellar(context: TestContext) {
  const database = openDatabase(":memory:");
  createTapService(database).createTap({ tapNumber: 1 });
  const admin = await adminApp(context, database, {
    secretKey: Buffer.alloc(32, 7).toString("base64url"),
  });
  const phone = await admin.post("/admin/connections/new/webhook", {
    label: "Phone",
    webhookUrl: "https://example.invalid/events",
    subscription_health_transitioned: "on",
  });
  await admin.post(`${phone.split("?")[0]!}/enabled`, { enabled: "true" });
  const created = await admin.post("/admin/equipment/create", { name: NAME, kind: "co2_tank" });
  const tank = created.split("?")[0]!;
  const added = await admin.submit("/admin/connections/new/json-webhook", {
    name: "Tank scale",
    keyPlace: "address",
  });
  const [address, webhookId] = /\/api\/v1\/webhooks\/([0-9a-f-]{36})\/[\w.-]+/u.exec(added.body)!;
  const mapping = `/admin/connections/${webhookId}/mapping`;
  const map = async (rows: Record<string, string>) =>
    admin.post(mapping, {
      revision: /name="revision" value="([^"]+)"/u.exec(await admin.get(mapping))![1]!,
      timeField: "",
      ...rows,
    });
  await map({
    row_0_field: "weight",
    row_0_is: "total_weight:kg",
    row_0_scale: "",
    row_0_offset: "-4.6",
    row_0_belongs: `equipment:${NAME}`,
  });
  const revision = async () => /name="updatedAt" value="([^"]+)"/u.exec(await admin.get(tank))![1]!;
  return {
    database,
    admin,
    tank,
    mapping,
    map,
    revision,
    limits: async (values: Record<string, string>) =>
      admin.post(`${tank}/limits/total_weight`, {
        updatedAt: await revision(),
        units: "us",
        low: "",
        high: "",
        wait: "0",
        ...values,
      }),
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

void test("a tank is added, mapped, limited and warned about without JavaScript", async (context) => {
  const room = await cellar(context);
  const { admin, tank } = room;
  assert.match(text(await admin.get(tank)), /Weight Nothing yet Never Tank scale/u);
  await room.send(12.6);
  assert.match(text(await admin.get("/admin/equipment")), /17\.64 lb Healthy/u);
  assert.match(await room.limits({ low: "2" }), /\?notice=/u);
  assert.match(await admin.get(tank), /name="low" type="number" step="any" value="2"/u);

  await room.send(5);
  const page = text(await admin.get(tank));
  assert.match(page, /Needs attention/u);
  assert.match(page, /Weight outside its limits \(0\.88 lb\)/u);
  assert.match(page, /Mark as seen/u);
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
  assert.match(
    text(await admin.get("/admin/logs")),
    new RegExp(`${NAME}: weight warning started`, "u"),
  );

  const incident = /warnings\/([0-9a-f-]{36})\/acknowledge/u.exec(await admin.get(tank))![1]!;
  await admin.post(`${tank}/warnings/${incident}/acknowledge`, {});
  assert.match(text(await admin.get(tank)), /Not yet, marked as seen/u);

  await room.send(12.6);
  assert.match(text(await admin.get(tank)), /17\.64 lb/u);
  assert.deepEqual(await attention(), []);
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
  const { status } = await room.admin.request("GET", "/admin/equipment");
  assert.notEqual(status, 200);
});

void test("removing Equipment waits for its mapping, and a removed one is gone", async (context) => {
  const room = await cellar(context);
  const { admin, tank } = room;
  await room.limits({ low: "2" });
  await room.send(5);
  assert.match(text(await admin.get(tank)), /Tank scale gives SECRET_CELLAR_TANK readings/u);
  assert.match(await admin.get(tank), new RegExp(`href="${room.mapping}"`, "u"));
  assert.match(await admin.post(`${tank}/remove`, {}), /\?error=/u);

  await room.map({});
  assert.match(await admin.post(`${tank}/remove`, {}), /^\/admin\/equipment\?notice=/u);
  assert.equal(room.events().length, 2);
  assert.match(text(await admin.get("/admin/equipment")), /No Equipment yet/u);
  assert.match(text(await admin.get("/admin/logs")), new RegExp(`${NAME} removed`, "u"));
  // Its connection's history no longer has a name for it.
  assert.match(
    text(await admin.get(room.mapping.replace("/mapping", ""))),
    /First reading for removed Equipment/u,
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
    assert.match(decodeURIComponent((await room.limits(values)).replaceAll("+", " ")), message);
  assert.deepEqual(stored(), saved);
  await room.limits({});
  assert.deepEqual(stored(), []);
});
