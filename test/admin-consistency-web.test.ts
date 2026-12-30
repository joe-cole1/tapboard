// Every Admin page names what it shows, in a brewer's words, with one main action.
import type { AdminTag } from "../src/shared/web/admin.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { flavorNotes } from "../src/features/web/admin/flavor-notes.ts";
import { publicBootstrap } from "./fixtures/public-bootstrap.ts";
import { adminApp } from "./fixtures/admin-app.ts";

/** The text a reader sees or hears: element text, labels, titles and placeholders. */
function visibleText(html: string): string {
  const attributes = [...html.matchAll(/(?:aria-label|placeholder|title)="([^"]*)"/gu)].map(
    (match) => match[1]!,
  );
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gu, " ")
    .replace(/<select name="timeZone"[\s\S]*?<\/select>/u, " ")
    .replace(/<(code|pre)[\s\S]*?<\/\1>/gu, " ")
    .replace(/<[^>]*>/gu, " ");
  return [text, ...attributes].join(" | ").replace(/\s+/gu, " ");
}

function titleOf(html: string): string {
  return /<title>([^<]*)<\/title>/u.exec(html)?.[1] ?? "";
}

function h1Of(html: string): string {
  return (/<h1[^>]*>([\s\S]*?)<\/h1>/u.exec(html)?.[1] ?? "").replace(/\s+/gu, " ").trim();
}

/** A taproom with one of everything: a poured Tap, an empty one, On Deck and available kegs. */
async function taproom(context: TestContext, database: DatabaseConnection) {
  const admin = await adminApp(context, database, {
    secretKey: Buffer.alloc(32, 7).toString("base64url"),
  });
  const taps = createTapService(database, { extensionPort: new DetectorService(database) });
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const fill = (name: string, kegNumber: number) => {
    const beverage = beverages.createCustomBeverage({
      name,
      beverageType: "beer",
      abv: 5,
      og: 1.05,
      fg: 1.01,
      recipe: { ingredients: [{ name: "Irish moss", amount: 1, unit: "items" }] },
    }).beverage;
    const keg = kegs.createKeg({ kegNumber, capacityMl: 18_927, currentTareG: 4_100 });
    return { beverage, keg, fill: fills.createFill({ beverageId: beverage.id, kegId: keg.id }) };
  };
  const porter = fill("Porter", 6);
  const lager = fill("Lager", 7);
  const bitter = fill("Bitter", 8);
  const tap = taps.createTap({ tapNumber: 1, name: "Left" });
  const spare = taps.createTap({ tapNumber: 2 });
  taps.assignFill(tap.id, { fillId: porter.fill.id });
  fills.markOnDeck(lager.fill.id);
  const source = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  }).createSource({ name: "Kegerator scale" }).source;
  await admin.post("/admin/connections/new/webhook", {
    label: "Kitchen light",
    webhookUrl: "https://example.invalid/events",
    subscription_keg_low: "on",
  });
  await admin.post("/admin/connections/brewfather/account", { userId: "brewer" });
  const added = await admin.submit("/admin/connections/new/json-webhook", {
    name: "Fridge",
    keyPlace: "address",
  });
  const [address, webhookId] = /\/api\/v1\/webhooks\/([0-9a-f-]{36})\/[\w.-]+/u.exec(added.body)!;
  await admin.request("POST", address, { body: '{"temp":4.1,"door":"closed"}' });
  const equipmentPage = await admin.post("/admin/equipment/create", {
    name: "Keezer",
    kind: "fridge",
  });
  const equipmentPath = equipmentPage.split("?")[0]!;
  await admin.post(`/admin/connections/${webhookId}/mapping`, {
    revision: /name="revision" value="([^"]+)"/u.exec(
      await admin.get(`/admin/connections/${webhookId}/mapping`),
    )![1]!,
    timeField: "",
    row_0_field: "temp",
    row_0_is: "temperature:c",
    row_0_belongs: "equipment:Keezer",
  });
  await admin.request("POST", address, { body: '{"temp":4.1,"door":"closed"}' });
  const pollingPage = await admin.post("/admin/connections/new/json-polling", {
    name: "Flow meter",
    url: "http://192.168.1.50/status",
    interval: "10",
    allowPrivateNetwork: "on",
  });
  const pollingId = /connections\/([0-9a-f-]{36})\/mapping/u.exec(pollingPage)![1]!;
  const destination = database
    .prepare<[], { id: string }>("SELECT id FROM outbound_destinations")
    .get()!;
  const homeAssistantPage = await admin.post("/admin/connections/new/home-assistant", {
    label: "Cellar",
    baseUrl: "http://homeassistant.lan:8123",
  });
  const homeAssistantId = /connections\/([0-9a-f-]{36})/u.exec(homeAssistantPage)![1]!;
  const brokerPage = await admin.post("/admin/connections/new/mqtt", {
    label: "Garage broker",
    url: "mqtt://broker.lan",
  });
  const brokerId = /connections\/([0-9a-f-]{36})/u.exec(brokerPage)![1]!;
  await admin.submit("/admin/connections/new/read-key", { name: "Hallway screen", taps: "all" });
  const readKeyId = database
    .prepare<[], { id: string }>("SELECT connection_id AS id FROM read_clients")
    .get()!.id;
  await admin.submit("/admin/connections/new/maintenance-key", { name: "Cleaning button" });
  const maintenanceKeyId = database
    .prepare<[], { id: string }>("SELECT id FROM connections WHERE adapter_id = 'maintenance-key'")
    .get()!.id;
  return {
    admin,
    taps,
    fills,
    tap,
    spare,
    porter,
    lager,
    bitter,
    source,
    destination,
    webhookId,
    pollingId,
    homeAssistantId,
    brokerId,
    readKeyId,
    maintenanceKeyId,
    equipmentPath,
  };
}

type Taproom = Awaited<ReturnType<typeof taproom>>;

/** Every Admin page, its title without the site name, and its H1. */
function pages(room: Taproom): readonly (readonly [string, string, string])[] {
  const tap = `/admin/taps/${room.tap.id}`;
  const porter = `/admin/beverages/${room.porter.beverage.id}`;
  return [
    ["/admin/overview", "Overview", "Overview"],
    ["/admin/keg-room", "Keg Room", "Keg Room"],
    ["/admin/keg-room?state=ended", "History · Keg Room", "Keg Room"],
    ["/admin/keg-room/kegs", "Kegs · Keg Room", "Kegs"],
    ["/admin/keg-room/kegs/new", "Add Keg · Keg Room", "Add Keg"],
    [`/admin/keg-room/kegs/${room.porter.keg.id}`, "Keg 6 · Keg Room", "Keg 6"],
    ["/admin/keg-room/fills/new", "Add Filled Keg · Keg Room", "Add Filled Keg"],
    [
      `/admin/keg-room/fills/${room.porter.fill.id}`,
      "Keg 6 · Porter · Filled Keg",
      "Porter — Keg 6",
    ],
    ["/admin/taps", "Taps", "Taps"],
    ["/admin/taps/new", "Add Tap · Taps", "Add Tap"],
    [tap, "Tap 1 · Public card", "Tap 1 — Left"],
    [`${tap}/identity`, "Tap 1 · Identity", "Tap 1 — Left"],
    [`${tap}/sensors`, "Tap 1 · Sensors", "Tap 1 — Left"],
    [`${tap}/maintenance`, "Tap 1 · Maintenance", "Tap 1 — Left"],
    [`${tap}/history`, "Tap 1 · History", "Tap 1 — Left"],
    [`/admin/taps/${room.spare.id}`, "Tap 2 · Public card", "Tap 2"],
    [`/admin/taps/${room.spare.id}/identity`, "Tap 2 · Identity", "Tap 2"],
    ["/admin/equipment", "Equipment", "Equipment"],
    ["/admin/equipment/new", "Add Equipment · Equipment", "Add Equipment"],
    [room.equipmentPath, "Keezer · Equipment", "Keezer"],
    ["/admin/beverages", "Beverages", "Beverages"],
    ["/admin/beverages/new", "Add beverage · Beverages", "Add beverage"],
    ["/admin/beverages/from-file", "Add from a file · Beverages", "Add from a file"],
    [porter, "Porter · Info", "Porter"],
    [`${porter}/presentation`, "Porter · Presentation", "Porter"],
    [`${porter}/usage`, "Porter · Current usage", "Porter"],
    [`${porter}/recipe`, "Porter · Recipe", "Porter"],
    [`${porter}/flavor`, "Porter · Flavor", "Porter"],
    ["/admin/tap-wars", "Tap Wars", "Tap Wars"],
    ["/admin/connections", "Connections", "Connections"],
    ["/admin/connections/default", "Brewfather · Connections", "Brewfather"],
    ["/admin/connections/new", "Add connection · Connections", "Add connection"],
    ["/admin/connections/new/discord", "Add Discord · Connections", "Add Discord"],
    ["/admin/connections/new/scale", "Add scale or sensor · Connections", "Add scale or sensor"],
    [`/admin/connections/${room.source.id}`, "Kegerator scale · Connections", "Kegerator scale"],
    ["/admin/connections/new/webhook", "Add Webhook · Connections", "Add Webhook"],
    ["/admin/connections/new/json-webhook", "Add JSON webhook · Connections", "Add JSON webhook"],
    [`/admin/connections/${room.webhookId}`, "Fridge · Connections", "Fridge"],
    [`/admin/connections/${room.webhookId}/mapping`, "Fridge · Edit mapping", "Edit mapping"],
    ["/admin/connections/new/json-polling", "Add JSON address · Connections", "Add JSON address"],
    [`/admin/connections/${room.pollingId}`, "Flow meter · Connections", "Flow meter"],
    [`/admin/connections/${room.pollingId}/mapping`, "Flow meter · Edit mapping", "Edit mapping"],
    [
      "/admin/connections/new/home-assistant",
      "Add Home Assistant · Connections",
      "Add Home Assistant",
    ],
    [`/admin/connections/${room.homeAssistantId}`, "Cellar · Connections", "Cellar"],
    [
      `/admin/connections/${room.homeAssistantId}/mapping`,
      "Cellar · Choose sensors",
      "Choose sensors",
    ],
    [`/admin/connections/${room.destination.id}`, "Kitchen light · Connections", "Kitchen light"],
    [`/admin/connections/${room.destination.id}/filter`, "Kitchen light · Filter", "Filter"],
    [
      `/admin/connections/${room.destination.id}/format`,
      "Kitchen light · Message format",
      "Message format",
    ],
    [
      `/admin/connections/${room.destination.id}/live-state`,
      "Kitchen light · Live state",
      "Live state",
    ],
    [`/admin/connections/${room.homeAssistantId}/live-state`, "Cellar · Live state", "Live state"],
    ["/admin/connections/new/mqtt", "Add MQTT broker · Connections", "Add MQTT broker"],
    [`/admin/connections/${room.brokerId}`, "Garage broker · Connections", "Garage broker"],
    [
      `/admin/connections/${room.brokerId}/mapping`,
      "Garage broker · Choose topics",
      "Choose topics",
    ],
    [`/admin/connections/${room.brokerId}/filter`, "Garage broker · Filter", "Filter"],
    [`/admin/connections/${room.brokerId}/live-state`, "Garage broker · Live state", "Live state"],
    ["/admin/connections/new/read-key", "Add Read key · Connections", "Add Read key"],
    [`/admin/connections/${room.readKeyId}`, "Hallway screen · Connections", "Hallway screen"],
    [
      "/admin/connections/new/maintenance-key",
      "Add Maintenance key · Connections",
      "Add Maintenance key",
    ],
    [
      `/admin/connections/${room.maintenanceKeyId}`,
      "Cleaning button · Connections",
      "Cleaning button",
    ],
    ["/t/1", "Tap 1 · Phone tag", "Tap 1 — Left"],
    ["/t/2", "Tap 2 · Phone tag", "Tap 2"],
    ["/t/99", "No such Tap · Taps", "No such Tap"],
    ["/k/7", "Keg 7 · Phone tag", "Keg 7"],
    ["/k/99", "Keg 99 · Keg Room", "Keg 99"],
    [`${tap}/swap`, "Swap the keg · Tap 1", "Swap the keg · Tap 1 — Left"],
    [`/admin/taps/${room.spare.id}/swap`, "Put a keg on · Tap 2", "Put a keg on · Tap 2"],
    [`${tap}/scale`, "Check the scale · Tap 1", "Check the scale"],
    [`/admin/keg-room/kegs/${room.lager.keg.id}/weigh`, "Weigh Keg 7 · Keg Room", "Weigh Keg 7"],
    ["/admin/display", "Display", "Display"],
    ["/admin/display/shared", "Default theme · Display", "Default theme"],
    ["/admin/display/this-display", "This display · Display", "This display"],
    ["/admin/system", "System", "System"],
    ["/admin/logs", "Logs", "Logs"],
    ["/admin/logs/sessions", "Admin sessions · Logs", "Admin sessions"],
    ["/admin/logs/retention", "Retention · Logs", "Retention"],
    ["/admin/simulator", "Simulation", "Simulation"],
  ];
}

/** British spelling, and words that only make sense inside the code. */
const NOT_ON_SCREEN: readonly RegExp[] = [
  /colour|flavour|litre|\bgrey\b|labelled|recognis|organis|customis/iu,
  /\b(?:new|create|created) (?:tap|keg|beverage|filled keg|fill|source|destination)\b/iu,
  /\bphysical\b|\btare\b|\bbaseline|\brebaselin|\bhysteresis\b/iu,
  /\bcandidate|\barbitrat|\bauthoritative\b|\bauthority\b|\bepoch\b|\bprojection\b/iu,
  /\bASCII\b|\bdigest|\bmetadata\b|\bpayloads?\b(?! format)|\blifecycle\b|\bservice\b/iu,
  /\boperator|\bbounded\b|\bheuristic|\bdeterministic\b|\benrichment\b|\bsafe (?:error|source|header)/iu,
  /\breceipts?\b|\breconnect horizon\b|\bleased\b|\bterminal\b|\bpruning\b/iu,
  /\bdegraded\b|not configured\b|not_configured|\baggregate\b|\binherit/iu,
  /\(m[lL]\)|\(g\)|\(mm\)|\(kPa\)|\(ms\)|\(seconds\) \d{3}/u,
];

void test("each page's title names the record, the section and the site", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const seen = new Set<string>();
  for (const [path, title, h1] of pages(room)) {
    const tagPath = /^\/(t|k)\/(\d+)$/u.exec(path);
    if (tagPath) {
      const kind = tagPath[1] === "t" ? "tap" : "keg";
      const tag = JSON.parse(
        await room.admin.get(`/api/admin/tags/${kind}/${tagPath[2]!}`),
      ) as AdminTag;
      assert.equal(tag.documentTitle, title, path);
      assert.equal(tag.header.title, h1, path);
    } else {
      const html = await room.admin.get(path);
      assert.equal(titleOf(html), `${title} · Tapboard`, path);
      assert.equal(h1Of(html), h1, path);
    }
    assert.ok(!seen.has(title), `${title} names one page`);
    seen.add(title);
  }
});

void test("no page shows internal words, British spelling or metric field labels", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const found: string[] = [];
  for (const [path] of pages(room)) {
    const text = visibleText(await room.admin.get(path));
    for (const pattern of NOT_ON_SCREEN) {
      const match = pattern.exec(text);
      if (match !== null)
        found.push(
          `${path}: "${match[0]}" in "${text.slice(Math.max(0, match.index - 40), match.index + 40)}"`,
        );
    }
  }
  assert.deepEqual(found, []);
});

void test("each page has at most one main button, and Log out is never it", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  for (const [path] of pages(room)) {
    // The Preact tag buttons are checked in admin-foundation.spec.ts.
    if (/^\/(t|k)\//u.test(path)) continue;
    const html = await room.admin.get(path);
    // The Tap Wars page previews the public banner, whose results dialog opens over the page.
    const page = html.replace(/<dialog[\s\S]*?<\/dialog>/gu, "");
    const primary = (page.match(/<(?:a|button)[^>]*button--primary[^>]*>[^<]*/gu) ?? []).filter(
      (button) => !/ hidden>/u.test(button),
    );
    assert.ok(primary.length <= 1, `${path}: ${primary.join(", ")}`);
    assert.match(html, /button--secondary[^>]*>Log out</u, path);
  }
});

void test("removing a key, token or session asks before it happens", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const source = await room.admin.get(`/admin/connections/${room.source.id}`);
  const destination = await room.admin.get(`/admin/connections/${room.destination.id}`);
  const sessions = await room.admin.get("/admin/logs/sessions");
  for (const [html, action] of [
    [source, "rotate"],
    [destination, "remove"],
    [sessions, "revoke"],
  ] as const) {
    const at = html.search(new RegExp(`<form[^>]*action="[^"]*/${action}"`, "u"));
    assert.ok(at > 0, action);
    const before = html.slice(0, at);
    assert.ok(
      before.lastIndexOf("<details") > before.lastIndexOf("</details>"),
      `${action} sits behind a disclosure`,
    );
  }
});

function setHealth(database: DatabaseConnection, tapId: string, state: string, severity: string) {
  database
    .prepare(
      `INSERT INTO health_check_state (tap_id, check_id, state, severity, reason_code, revision, evaluated_at, updated_at)
       VALUES (?, 'low_keg', ?, ?, NULL, 1, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')
       ON CONFLICT (tap_id, check_id) DO UPDATE SET state = excluded.state, severity = excluded.severity`,
    )
    .run(tapId, state, severity);
}

void test("Overview lists exactly the Taps that need attention, in the words of the Taps list", async (context) => {
  const database = openDatabase(":memory:");
  const room = await taproom(context, database);
  database.execute("DELETE FROM health_check_state");
  // The Connections part of the page always has a "Needs attention" count.
  const tapsPart = (html: string) => html.slice(0, html.indexOf(">Connections</h2>"));
  const none = tapsPart(await room.admin.get("/admin/overview"));
  assert.doesNotMatch(none, />Needs attention</u);
  assert.match(none, /No Tap reports its health yet\./u);

  const badge = (html: string, start: string, end: string) => {
    const from = html.indexOf(start);
    assert.ok(from > 0, start);
    return /class="badge[^"]*"[^>]*>([^<]+)</u
      .exec(html.slice(from, html.indexOf(end, from)))?.[1]
      ?.trim();
  };
  const tapsList = async () =>
    badge(await room.admin.get("/admin/taps"), 'data-label="Health"', "</td>");
  const tapPage = async () =>
    badge(await room.admin.get(`/admin/taps/${room.tap.id}/sensors`), "Health rules</h3>", "</p>");

  setHealth(database, room.tap.id, "healthy", "none");
  setHealth(database, room.spare.id, "healthy", "none");
  const healthy = tapsPart(await room.admin.get("/admin/overview"));
  assert.doesNotMatch(healthy, />Needs attention</u);
  assert.match(healthy, /All Taps are healthy\./u);
  assert.deepEqual([await tapsList(), await tapPage()], ["Healthy", "Healthy"]);

  // One healthy Tap says nothing about the others.
  database.prepare<[string]>("DELETE FROM health_check_state WHERE tap_id = ?").run(room.spare.id);
  const partly = await room.admin.get("/admin/overview");
  assert.match(partly, /No Tap needs attention\./u);
  assert.doesNotMatch(partly, /All Taps are healthy/u);

  for (const [state, severity, word] of [
    ["degraded", "info", "Needs attention"],
    ["active", "warning", "Warning"],
    ["active", "critical", "Critical"],
  ] as const) {
    setHealth(database, room.tap.id, state, severity);
    const html = await room.admin.get("/admin/overview");
    const heading = html.indexOf('id="attention-heading"');
    assert.ok(heading > 0 && heading < html.indexOf('id="tap-summary-heading"'), "listed first");
    const section = html.slice(heading, html.indexOf("</section>", heading));
    assert.match(section, /Tap 1/u);
    assert.doesNotMatch(section, /Tap 2/u);
    assert.match(section, /Low keg level/u);
    assert.doesNotMatch(html, /All Taps are healthy/u);
    assert.equal(badge(html, '<ul class="attention-list">', "</ul>"), word);
    assert.deepEqual([await tapsList(), await tapPage()], [word, word]);
  }
});

void test("a Keg Room filter shows only its own section", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const sections = async (query: string) =>
    [
      ...(await room.admin.get(`/admin/keg-room${query}`)).matchAll(
        /id="keg-room-section-([a-z-]+)"/gu,
      ),
    ].map((match) => match[1]);
  assert.deepEqual(await sections(""), ["available", "on-deck", "on-tap"]);
  assert.deepEqual(await sections("?state=available"), ["available"]);
  assert.deepEqual(await sections("?state=on_deck"), ["on-deck"]);
  assert.deepEqual(await sections("?state=on_tap"), ["on-tap"]);
  assert.deepEqual(await sections("?state=ended"), ["history"]);
  assert.deepEqual(await sections("?state=all"), ["available", "on-deck", "on-tap", "history"]);
});

void test("an empty list offers one way to add its first record", async (context) => {
  const admin = await adminApp(context, openDatabase(":memory:"));
  for (const [path, href] of [
    ["/admin/taps", "/admin/taps/new"],
    ["/admin/beverages", "/admin/beverages/new"],
    ["/admin/keg-room/kegs", "/admin/keg-room/kegs/new"],
  ] as const) {
    const main = (await admin.get(path)).split("<main")[1]!;
    assert.equal(main.split(`href="${href}"`).length - 1, 1, path);
  }
  const fill = await admin.get("/admin/keg-room/fills/new");
  assert.match(fill, /href="\/admin\/beverages\/new"[^>]*>Add beverage</u);
  assert.match(fill, /href="\/admin\/keg-room\/kegs\/new"[^>]*>Add Keg</u);
  const board = publicBootstrap(await admin.get("/")).data;
  assert.equal(board.page, "dashboard");
  if (board.page === "dashboard") assert.deepEqual(board.dashboard.taps, []);
});

void test("Story's title names the beer, and never a hidden one", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const story = `/taps/${room.tap.id}/story`;
  const open = await room.admin.get(story);
  assert.equal(titleOf(open), "Porter · Tapboard");
  const page = publicBootstrap(open).data;
  assert.equal(page.page, "story");
  if (page.page !== "story") assert.fail("Expected a Story bootstrap");
  assert.equal(page.story?.presentation.og, 1.05);
  assert.ok(
    page.story?.recipes?.custom?.ingredients.some(
      (row) => row.amount === 1 && row.unit === "items",
    ),
  );
  await room.admin.post(`/admin/fills/${room.porter.fill.id}/mystery`, { mystery: "true" });
  const hidden = await room.admin.get(story);
  assert.equal(titleOf(hidden), "Mystery Tap · Tapboard");
  assert.doesNotMatch(hidden.split("<main")[0]!, /Porter/u);
});

void test("Flavor explains its estimates without the flavor model's own names", async (context) => {
  const database = openDatabase(":memory:");
  const room = await taproom(context, database);
  const text = visibleText(
    await room.admin.get(`/admin/beverages/${room.porter.beverage.id}/flavor`),
  );
  for (const words of ["Original gravity", "1.050", "Malts and sugars", "Recipe target"])
    assert.match(text, new RegExp(words, "u"));
  assert.doesNotMatch(
    text,
    /[a-z]_[a-z]|[a-z]Attenuation|\brecipe\.[a-z]|\bog\b|fermentables|miscs|\bproxy\b|Manual override|outside the reviewed/u,
  );
});

void test("every code the flavor model explains itself with has words", () => {
  const sources = [
    "shared/story/flavor/engine.ts",
    "shared/story/flavor/recipe-flavor.ts",
    "shared/story/flavor/features.ts",
    "features/story/service.ts",
    "features/beverages/brewing-inputs.ts",
    "features/beverages/brewfather/brewing.ts",
  ].map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"));
  const codes = new Set(
    sources.flatMap((source) =>
      [...source.matchAll(/"([a-z]+(?:_[a-z]+){2,})"/gu)].map((match) => match[1]!),
    ),
  );
  for (const code of ["adjunct_dose_unknown", "unknown_hop_stage", "missing_normalized_inputs"])
    assert.ok(codes.has(code), code);
  assert.deepEqual(
    // "…_recorded" names a barrel, oak or spirit step, which Story words itself.
    [...codes].filter((code) => !code.endsWith("_recorded") && flavorNotes([code]).length === 0),
    [],
  );
});

void test("Overview says a reading is old instead of claiming the keg is low", async (context) => {
  const database = openDatabase(":memory:");
  const room = await taproom(context, database);
  setHealth(database, room.tap.id, "degraded", "info");
  database.execute("UPDATE health_check_state SET reason_code = 'stale_measurement'");
  const attention = /<section[^>]*attention-heading[\s\S]*?<\/section>/u.exec(
    await room.admin.get("/admin/overview"),
  )?.[0];
  assert.match(attention ?? "", /The last reading is old/u);
  assert.doesNotMatch(attention ?? "", /Low keg level/u);
});

void test("Flavor selects legacy values on the five-stop scale without changing storage", async (context) => {
  const database = openDatabase(":memory:");
  const room = await taproom(context, database);
  const beverages = createBeverageService(database);
  const id = room.porter.beverage.id;
  beverages.updateSensoryOverrides(id, { bitterness: 7.3 });
  const html = await room.admin.get(`/admin/beverages/${id}/taste?start=1&recipe=1`);
  assert.match(html, /name="bitterness" value="3" checked/u);
  assert.equal(beverages.getBeverage(id).sensoryOverrides?.bitterness, 7.3);
});

void test("the help beside a setting says what the setting really does", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const text = async (path: string) => visibleText(await room.admin.get(path));

  // A required destination counts toward Overview's connection status, not the Connections page.
  for (const path of [
    `/admin/connections/${room.destination.id}`,
    "/admin/connections/new/webhook",
  ]) {
    const page = await text(path);
    assert.match(page, /a connection problem on Overview/u, path);
    assert.doesNotMatch(page, /problem on the Connections page/u, path);
  }

  // Only the longer "in any case" time waits; a longer idle time reaches signed-in browsers.
  const system = await text("/admin/system");
  assert.match(system, /A longer idle time applies the next time a browser is used/u);
  assert.match(system, /a longer “in any case” time from the next sign-in/u);

  // Logs name the source, never the key's ID.
  const source = await text(`/admin/connections/${room.source.id}`);
  assert.match(source, /The key ID is not the key/u);
  assert.doesNotMatch(source, /in Logs/u);
});

void test("a custom recipe saves back from its editor unchanged", async (context) => {
  const room = await taproom(context, openDatabase(":memory:"));
  const path = `/admin/beverages/${room.porter.beverage.id}`;
  const editor = async () => {
    const page = await room.admin.get(`${path}/recipe`);
    const field = /<textarea name="recipeJson"[^>]*>([\s\S]*?)<\/textarea>/u.exec(page)![1]!;
    return field.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  };
  const before = await editor();
  assert.match(before, /Irish moss/u);
  const saved = await room.admin.autosave(`${path}/recipe`, {
    updatedAt: room.porter.beverage.updatedAt,
    recipeJson: before,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(await editor(), before);
});
