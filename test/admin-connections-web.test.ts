import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { MAPPED_METRICS } from "../src/features/signals/mapping.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import {
  historySentence,
  problemSentence,
  UNKNOWN_PROBLEM,
} from "../src/features/web/admin/connection-sentences.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  addConnection,
  connectionList,
  connectionPage,
  connectionRevision,
} from "./fixtures/connection-views.ts";

const SECRET_KEY = Buffer.alloc(32, 9).toString("base64url");
const ENDPOINT = "https://receiver.invalid/hooks/PRIVATE-PATH";

const addScale = (database: DatabaseConnection, name: string) =>
  new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
    readingFreshnessMs: (tapId) => createHealthService(database).readingFreshnessMs(tapId),
  }).createSource({ name }).source;

async function pages(context: TestContext) {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database, { secretKey: SECRET_KEY });
  return { database, admin };
}

const names = async (admin: Awaited<ReturnType<typeof adminApp>>, query = "") =>
  (await connectionList(admin, query)).connections.map(({ name }) => name);

void test("one list holds every kind of connection, sorted naturally, searched and filtered", async (context) => {
  const { database, admin } = await pages(context);
  const empty = await connectionList(admin);
  assert.deepEqual([empty.hasAny, empty.connections], [false, []]);
  for (const name of ["Scale 10", "Scale 2"]) addScale(database, name);
  await act(admin, "/admin/connections/brewfather/account", {
    userId: "brewer",
    apiKey: "k",
    updatedAt: "",
  });
  await addConnection(admin, "webhook", { label: "Phone", webhookUrl: ENDPOINT });
  await addConnection(admin, "discord", { label: "Chat", webhookUrl: ENDPOINT });
  await addConnection(admin, "home-assistant", {
    label: "House",
    baseUrl: "http://house.invalid",
    token: "PRIVATE-TOKEN",
  });
  assert.deepEqual(await names(admin), [
    "Brewfather",
    "Chat",
    "House",
    "Phone",
    "Scale 2",
    "Scale 10",
  ]);
  assert.deepEqual(await names(admin, "?q=scale"), ["Scale 2", "Scale 10"]);
  assert.deepEqual(await names(admin, "?status=off"), ["Chat", "House", "Phone"]);
  const spare = addScale(database, "Old scale");
  const removed = await act(admin, `/admin/connections/${spare.id}/remove`);
  assert.deepEqual([removed.status, removed.path], [200, "/admin/connections"]);
  assert.equal((await names(admin)).includes("Old scale"), false);
  assert.deepEqual(await names(admin, "?status=removed"), ["Old scale"]);
  assert.equal((await connectionList(admin, "?q=nothing")).hasAny, true);
});

void test("every old Integrations address leads to the page that replaced it", async (context) => {
  const { database, admin } = await pages(context);
  const scale = addScale(database, "Scale 1");
  const old = "/admin/integrations";
  for (const [from, to] of [
    ["", "/admin/connections"],
    ["/telemetry", "/admin/connections"],
    ["/outbound", "/admin/connections"],
    ["/telemetry/new", "/admin/connections/new/scale"],
    ["/outbound/new", "/admin/connections/new/home-assistant"],
    ["/outbound/new?transport=webhook", "/admin/connections/new/webhook"],
    ["/brewfather", "/admin/connections/new/brewfather"],
    [`/telemetry-sources/${scale.id}`, `/admin/connections/${scale.id}`],
    [`/outbound/${scale.id}`, `/admin/connections/${scale.id}`],
  ] as const)
    assert.equal(await admin.redirect(old + from), to, from);
  await act(admin, "/admin/connections/brewfather/account", {
    userId: "brewer",
    updatedAt: "",
  });
  assert.equal(await admin.redirect(`${old}/brewfather`), "/admin/connections/default");
  // An address carrying something else can't lead off the site.
  assert.match(
    await admin.redirect(`${old}/outbound/%2F%2Fevil.invalid`),
    /^\/admin\/connections\/%2F%2F/u,
  );
});

void test("header rows left empty are not saved, and a secret one never comes back", async (context) => {
  const { admin } = await pages(context);
  const path = await addConnection(admin, "webhook", {
    label: "Phone",
    webhookUrl: ENDPOINT,
    static_header_0_name: "X-Source",
    static_header_0_value: "tapboard",
    static_header_1_name: "",
    static_header_1_value: "",
    secret_header_0_name: "X-Key",
    secret_header_0_value: "PRIVATE-HEADER",
    secret_header_1_name: "",
    secret_header_1_value: "",
  });
  const page = await connectionPage(admin, path);
  assert.deepEqual(page.destination!.staticHeaders, [{ name: "X-Source", value: "tapboard" }]);
  assert.deepEqual(
    page.destination!.secretHeaders.map(({ name, label }) => [name, label]),
    [["X-Key", "Saved"]],
  );
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE/u);
});

void test("a test's result reads as a sentence with no secret, and a retry doesn't test again", async (context) => {
  const { database, admin } = await pages(context);
  const path = await addConnection(admin, "webhook", {
    label: "Phone",
    webhookUrl: "http://127.0.0.1:9/PRIVATE-PATH",
    allowPrivateNetwork: "on",
  });
  assert.equal((await connectionPage(admin, path)).canTest, true);
  const once = { "idempotency-key": randomUUID() };
  const failed = await act(admin, `${path}/test`, {}, once);
  // The server's own address stays blocked, even when private addresses are allowed.
  assert.match(failed.said, /private network or this server/u);
  const tests = () => database.prepare("SELECT * FROM connection_log").all().length;
  const before = tests();
  assert.ok(before > 0);
  assert.match((await act(admin, `${path}/test`, {}, once)).said, /private network|was started/u);
  assert.equal(tests(), before);
  const page = await connectionPage(admin, path);
  assert.match(
    page.history[0]!.sentence,
    /^Test failed: That address is on a private network or this server/u,
  );
  assert.doesNotMatch(JSON.stringify(page), /webhook_dns_unsafe|PRIVATE/u);
  assert.equal(page.badge.label, "Off", "testing doesn't turn it on");
});

void test("a key is only in the reply that made it, and a retry makes no second one", async (context) => {
  const { database, admin } = await pages(context);
  const tables = database
    .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all();
  const stored = () =>
    JSON.stringify(tables.map(({ name }) => database.prepare(`SELECT * FROM "${name}"`).all()));
  const hidden = (key: string) => {
    assert.equal(stored().includes(key), false, "it is kept nowhere");
    assert.equal(stored().includes(key.split(".").at(-1)!), false);
  };
  const lost = /was created but can't be shown again\. Replace it/u;
  let count = 0;
  for (const [kind, values] of [
    ["scale", { name: "Scale" }],
    ["json-webhook", { name: "Hook", keyPlace: "address" }],
    ["read-key", { name: "Display", taps: "all" }],
    ["maintenance-key", { name: "Button" }],
  ] as const) {
    const once = { "idempotency-key": randomUUID() };
    const create = () => act(admin, `/admin/connections/new/${kind}`, values, once);
    const made = await create();
    const key = made.key!;
    assert.match(key.key, /^tbk_/u, kind);
    assert.equal(made.path, key.href);
    assert.equal(made.path.includes(key.key), false);
    hidden(key.key);
    const again = await create();
    assert.equal(again.status, 200);
    assert.equal(again.key, undefined);
    assert.equal(again.path, key.href);
    assert.match(again.said, lost);
    assert.equal(again.raw.includes("tbk_"), false);
    count += 1;
    assert.equal((await connectionList(admin)).connections.length, count, "one was made");
    assert.equal(JSON.stringify(await connectionPage(admin, key.href)).includes(key.key), false);

    const rotate = { "idempotency-key": randomUUID() };
    const replace = () => act(admin, `${key.href}/rotate`, { keyPlace: "address" }, rotate);
    const replaced = (await replace()).key!;
    assert.notEqual(replaced.key, key.key);
    hidden(replaced.key);
    const { keyId } = (await connectionPage(admin, key.href)).access!;
    const second = await replace();
    assert.equal(second.key, undefined);
    assert.match(second.said, lost);
    assert.equal((await connectionPage(admin, key.href)).access!.keyId, keyId, "replaced once");
  }
});

void test("a secret can't be guessed from what is kept for a retry", async (context) => {
  const { database, admin } = await pages(context);
  const values = { label: "House", baseUrl: "http://house.invalid", token: "PRIVATE-TOKEN" };
  const once = { "idempotency-key": randomUUID() };
  const created = await act(admin, "/admin/connections/new/home-assistant", values, once);
  assert.equal(created.status, 200, created.said);
  const kept = JSON.stringify(database.prepare("SELECT * FROM admin_idempotency").all());
  assert.doesNotMatch(kept, /PRIVATE/u);
  const { createHash } = await import("node:crypto");
  assert.equal(
    kept.includes(createHash("sha256").update(JSON.stringify(values)).digest("hex")),
    false,
  );
  // The same request again is the same one, and another body with its key is refused.
  assert.deepEqual(
    await act(admin, "/admin/connections/new/home-assistant", values, once),
    created,
  );
  assert.equal((await connectionList(admin)).connections.length, 1);
  const other = { ...values, token: "OTHER" };
  assert.equal(
    (await act(admin, "/admin/connections/new/home-assistant", other, once)).status,
    409,
  );
});

void test("a delivery doesn't make an open page's save look outdated", async (context) => {
  const { database, admin } = await pages(context);
  const path = await addConnection(admin, "webhook", { label: "Phone", webhookUrl: ENDPOINT });
  const updatedAt = await connectionRevision(admin, path, "settings");
  database
    .prepare("UPDATE outbound_destinations SET updated_at = '2030-01-01T00:00:00.000Z'")
    .run();
  const saved = await act(admin, `${path}/settings`, { updatedAt, label: "Phones" });
  assert.equal(saved.status, 200, saved.said);
  const stale = await act(admin, `${path}/settings`, { updatedAt, label: "Old page" });
  assert.equal(stale.status, 409);
  assert.equal((await connectionPage(admin, path)).name, "Phones");
});

void test("a second device can't replace or remove a Brewfather account it hasn't seen", async (context) => {
  const { database, admin } = await pages(context);
  const beverages = createBeverageService(database);
  const send = (action: string, values: Record<string, string>) =>
    act(admin, `/admin/connections/brewfather/${action}`, values);
  const refused = async (action: string, values: Record<string, string>) => {
    const { status, raw } = await send(action, values);
    assert.equal(status, 409, `${action} ${raw}`);
    // Neither the User ID nor the key is ever shown, so a refusal doesn't name them either.
    assert.doesNotMatch(raw, /brewer|PRIVATE/u);
    return (JSON.parse(raw) as { error: { revision: string; current: unknown } }).error;
  };
  // Both devices had the page for a first account open.
  const first = { userId: "brewer-one", apiKey: "PRIVATE-1", updatedAt: "" };
  assert.equal((await send("account", first)).status, 200);
  await refused("account", { userId: "brewer-two", apiKey: "PRIVATE-2", updatedAt: "" });

  const page = "/admin/connections/default";
  const opened = await connectionRevision(admin, page, "account");
  await new Promise((resolve) => setTimeout(resolve, 2));
  const second = { userId: "brewer-three", apiKey: "PRIVATE-3", updatedAt: opened };
  assert.equal((await send("account", second)).status, 200);
  const now = await connectionRevision(admin, page, "account");
  const stale = await refused("account", { userId: "brewer-four", updatedAt: opened });
  assert.deepEqual([stale.revision, stale.current], [now, { isKeySaved: true }]);
  await refused("remove-key", { updatedAt: opened });
  const { account, apiKeyConfigured } = beverages.getBrewfatherStatus();
  assert.equal(account?.userId, "brewer-three");
  assert.equal(
    (await connectionPage(admin, page)).brewfather!.isKeySaved,
    true,
    String(apiKeyConfigured),
  );
  assert.equal((await send("remove-key", { updatedAt: now })).status, 200);
  assert.equal((await connectionPage(admin, page)).brewfather!.isKeySaved, false);
});

/** Codes that reach a connection's history or status, as the source files write them. */
function writtenCodes(): readonly string[] {
  const codes = new Set<string>();
  const read = (path: string, pattern: RegExp) => {
    const source = readFileSync(new URL(`../src/features/${path}`, import.meta.url), "utf8");
    for (const match of source.matchAll(pattern)) codes.add(match[1]!);
  };
  for (const file of readdirSync(new URL("../src/features/outbound/transports/", import.meta.url)))
    read(`outbound/transports/${file}`, /["'`]((?:ha|webhook|mqtt)_[a-z_]+)["'`]/gu);
  for (const file of ["outbound/worker.ts", "outbound/repository.ts"])
    read(file, /["'`]([a-z]+_(?:missing|unreadable|changed|exception|failed|permanent))["'`]/gu);
  read("outbound/service.ts", /["'`]([a-z]+_(?:missing|secret))["'`]/gu);
  read(
    "connectors/status.ts",
    /["'`]((?:brewfather|telemetry|secrets)\.[a-z_]+|[a-z]+_missing)["'`]/gu,
  );
  read("beverages/brewfather/adapter.ts", /["'`](brewfather\.[a-z_]+)["'`]/gu);
  read("telemetry/service.ts", /outcome: "rejected",\s*code: "([a-z_.]+)"/gu);
  read("telemetry/service.ts", /code: "(taps\.[a-z_]+)"/gu);
  for (const file of [
    "signals/message.ts",
    "signals/service.ts",
    "signals/polling.ts",
    "signals/fetch-json.ts",
    "signals/mqtt.ts",
  ])
    read(file, /"((?:signal|polling)\.[a-z_]+|secret[a-z_.]+)"/gu);
  codes.delete("signal.message_arrived"); // Not a problem; checked with the others that worked.
  for (const metric of Object.keys(MAPPED_METRICS))
    for (const state of ["not_a_number", "out_of_bounds"]) codes.add(`signal.${state}.${metric}`);
  return [...codes].sort();
}

void test("every code that can reach a connection's history has a sentence", () => {
  const codes = writtenCodes();
  assert.ok(codes.length > 45, `found only ${codes.length} codes`);
  const missing = codes.filter(
    (code) => problemSentence(code, { tapNumber: 3 }) === UNKNOWN_PROBLEM,
  );
  assert.deepEqual(missing, []);
  assert.equal(problemSentence("a_code_from_a_newer_version"), UNKNOWN_PROBLEM);
  assert.equal(problemSentence("webhook_http_401"), "The receiver refused the sign-in (401)");
  const entry = {
    repeatCount: 1,
    firstAt: "",
    lastAt: "",
    eventType: null,
    tapNumber: 3,
    equipmentId: null,
    equipment: null,
  };
  for (const code of [
    "delivered",
    "connected",
    "tested",
    "account_saved",
    "synced",
    "signal.message_arrived",
    "readings_started",
  ])
    assert.notEqual(historySentence({ ...entry, kind: "sync", outcome: "ok", code }), "Worked");
});
