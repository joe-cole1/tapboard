import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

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

const names = (html: string) =>
  [...html.matchAll(/<th scope="row"><a href="[^"]+">([^<]+)<\/a>/gu)].map((match) => match[1]);

void test("one list holds every kind of connection, sorted naturally, searched and filtered", async (context) => {
  const { database, admin } = await pages(context);
  assert.match(await admin.get("/admin/connections"), /href="\/admin\/connections\/new"/u);
  for (const name of ["Scale 10", "Scale 2"]) addScale(database, name);
  await admin.post("/admin/connections/brewfather/account", { userId: "brewer", apiKey: "k" });
  await admin.post("/admin/connections/new/webhook", { label: "Phone", webhookUrl: ENDPOINT });
  await admin.post("/admin/connections/new/discord", { label: "Chat", webhookUrl: ENDPOINT });
  await admin.post("/admin/connections/new/home-assistant", {
    label: "House",
    baseUrl: "http://house.invalid",
    token: "PRIVATE-TOKEN",
  });
  assert.deepEqual(names(await admin.get("/admin/connections")), [
    "Brewfather",
    "Chat",
    "House",
    "Phone",
    "Scale 2",
    "Scale 10",
  ]);
  assert.deepEqual(names(await admin.get("/admin/connections?q=scale")), ["Scale 2", "Scale 10"]);
  assert.deepEqual(names(await admin.get("/admin/connections?status=off")), [
    "Chat",
    "House",
    "Phone",
  ]);
  const spare = addScale(database, "Old scale");
  await admin.post(`/admin/connections/${spare.id}/remove`, {});
  assert.equal((await admin.get("/admin/connections")).includes("Old scale"), false);
  assert.deepEqual(names(await admin.get("/admin/connections?status=removed")), ["Old scale"]);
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
  await admin.post("/admin/connections/brewfather/account", { userId: "brewer" });
  assert.equal(await admin.redirect(`${old}/brewfather`), "/admin/connections/default");
  // An address carrying something else can't lead off the site.
  assert.match(
    await admin.redirect(`${old}/outbound/%2F%2Fevil.invalid`),
    /^\/admin\/connections\/%2F%2F/u,
  );
});

void test("headers start with no empty rows, and an added row saves without JavaScript", async (context) => {
  const { database, admin } = await pages(context);
  const form = await admin.get("/admin/connections/new/webhook");
  // Every row on an empty form sits right behind the button that opens it.
  const rows = form.match(/<div class="outbound-header-row">/gu)!.length;
  const behindButton = form.match(/<\/summary>\s*<div class="outbound-header-row">/gu)!.length;
  assert.equal(rows, behindButton);
  assert.match(form, /<summary[^>]*>Add header<\/summary>[\s\S]*?name="static_header_0_name"/u);
  assert.match(form, /<summary[^>]*>Add secret header<\/summary>[\s\S]*?secret_header_0_name/u);

  // A browser sends the rows that were never opened as empty fields.
  await admin.post("/admin/connections/new/webhook", {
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
  const { id } = database
    .prepare<[], { id: string }>("SELECT id FROM outbound_destinations")
    .get()!;
  const page = await admin.get(`/admin/connections/${id}`);
  assert.match(page, /name="static_header_0_value"[^>]*value="tapboard"/u);
  assert.match(page, /These values are shown here and sent with every request\./u);
  assert.doesNotMatch(page, /PRIVATE/u);
  assert.doesNotMatch(page, />Version<|Connectivity/u);
});

void test("the Test button works without JavaScript, and its result reads as a sentence with no secret", async (context) => {
  const { database, admin } = await pages(context);
  await admin.post("/admin/connections/new/webhook", {
    label: "Phone",
    webhookUrl: "http://127.0.0.1:9/PRIVATE-PATH",
    allowPrivateNetwork: "on",
  });
  const { id } = database
    .prepare<[], { id: string }>("SELECT id FROM outbound_destinations")
    .get()!;
  const path = `/admin/connections/${id}`;
  assert.match(await admin.get(path), new RegExp(`method="post" action="${path}/test"`, "u"));
  const failed = decodeURIComponent(await admin.post(`${path}/test`, {}));
  // The server's own address stays blocked, even when private addresses are allowed.
  assert.match(failed, /error=.*private network or this server/u);
  const page = await admin.get(path);
  assert.match(page, /Test failed: That address is on a private network or this server/u);
  assert.doesNotMatch(page, /webhook_dns_unsafe|PRIVATE/u);
  assert.match(page, />Off<\/span>/u, "testing doesn't turn it on");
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
