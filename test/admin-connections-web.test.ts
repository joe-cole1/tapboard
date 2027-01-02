import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { MAPPED_METRICS } from "../src/features/signals/mapping.ts";
import { createTapService } from "../src/features/taps/service.ts";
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
import type { IssuedKey } from "../src/shared/web/admin-connections.ts";
import { adminApp, storedRows } from "./fixtures/admin-app.ts";
import { fakeReceivers } from "./fixtures/fake-receivers.ts";
import {
  act,
  addConnection,
  connectionList,
  connectionPage,
  connectionRevision,
  formatPage,
  saveConnection,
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
  // Searching keeps the chosen filter.
  const searched = await connectionList(admin, "?q=old&status=removed");
  assert.deepEqual(
    searched.connections.map(({ name }) => name),
    ["Old scale"],
  );
  const chosen = searched.filter.selects[0]!.options.filter(({ selected }) => selected);
  assert.deepEqual(
    chosen.map(({ value }) => value),
    ["removed"],
  );
  const brewfather = (await connectionList(admin)).connections.find(
    ({ name }) => name === "Brewfather",
  );
  assert.equal(brewfather?.href, "/admin/connections/default");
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
  const stored = () => storedRows(database);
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

void test("a scale's page says how to send to it, and a new key carries the scale's name", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-08-01T00:00:00.000Z") });
  const { database, admin } = await pages(context);
  const labels = () =>
    database
      .prepare<[], { label: string }>("SELECT label FROM machine_api_keys ORDER BY rowid")
      .all()
      .map(({ label }) => label);
  const send = "http://127.0.0.1:3000/api/v1/telemetry/taps";
  /** The key itself is nowhere else in the answer, and nothing keeps the answer. */
  const issue = async (path: string, values: Record<string, string>) => {
    const { status, headers, body } = await admin.api("POST", path, values);
    assert.equal(status, 200, path);
    assert.equal(headers.location, undefined);
    assert.equal(headers["cache-control"], "no-store");
    const reply = JSON.parse(body) as { path: string; key: IssuedKey };
    const { key, ...rest } = reply.key;
    assert.match(key, /^tbk_/u);
    assert.equal(reply.key.endpointUrl, `${send}/1`);
    assert.equal(JSON.stringify([reply.path, rest]).includes(key), false);
    return reply.path;
  };
  const page = await issue("/api/admin/connections/new/actions/scale", {
    name: "Keezer scale",
    label: "Posted label",
  });
  const { access, remove } = await connectionPage(admin, page);
  assert.notEqual(remove, null);
  assert.deepEqual([access!.method, access!.endpointUrl], ["POST", `${send}/{tapNumber}`]);
  assert.notEqual(access!.keyId, "");
  assert.deepEqual(
    [access!.keyIssued, access!.added],
    [
      { datetime: "2026-08-01T00:00:00.000Z", label: "Aug 1, 2026, 12:00 AM UTC" },
      { datetime: "2026-08-01T00:00:00.000Z", label: "Aug 1, 2026, 12:00 AM UTC" },
    ],
  );
  await issue(`/api${page}/actions/rotate`, { label: "Posted label" });
  assert.deepEqual(labels(), ["Keezer scale", "Keezer scale"]);

  const removed = await act(admin, `${page}/remove`);
  assert.deepEqual([removed.status, removed.path], [200, "/admin/connections"]);
  assert.ok(removed.said);
  const gone = await connectionPage(admin, page);
  assert.deepEqual([gone.statusNote, gone.access, gone.remove], ["Removed.", null, null]);
});

/** A receiver in memory, and every secret that the database keeps, in plain text. */
async function receiver(context: TestContext) {
  const database = openDatabase(":memory:");
  const receivers = fakeReceivers();
  const admin = await adminApp(context, database, {
    secretKey: SECRET_KEY,
    createOutboundRuntime: (options) => receivers.createOutboundRuntime(options),
  });
  const secrets = () => {
    const service = createSecretsService(database, { rootKey: SECRET_KEY });
    return service
      .list()
      .map(({ integrationType, recordId, fieldName }) =>
        service.revealPrivileged(integrationType, recordId, fieldName),
      )
      .sort();
  };
  /** Nothing that was sent here as a secret is in a log or readable in the database. */
  const kept = (secret = /PRIVATE/u) => {
    assert.ok(!secret.test(storedRows(database)), "stored in plain text");
    assert.ok(!admin.logs.join("").includes("PRIVATE"), "logged");
  };
  return { database, admin, receivers, secrets, kept };
}

const EVENTS = [
  "fill_assigned",
  "fill_ended",
  "pour_completed",
  "keg_low",
  "keg_empty_soon",
  "health_transitioned",
  "integration_status_changed",
].map((name) => `subscription_${name}`);

void test("Home Assistant's address, token and headers are saved, and shown nowhere", async (context) => {
  const { database, admin, secrets, kept } = await receiver(context);
  const address = () =>
    database
      .prepare<[], { url: string }>(
        "SELECT json_extract(config_json, '$.baseUrl') AS url FROM outbound_destination_configs ORDER BY rowid DESC",
      )
      .get()?.url;
  const guest = await admin.request("GET", "/admin/connections");
  assert.deepEqual(
    [guest.status, guest.location],
    [303, "/admin/login?next=%2Fadmin%2Fconnections"],
  );
  const house = "https://house.invalid/PRIVATE-PATH";
  const made = await act(admin, "/admin/connections/new/home-assistant", {
    label: "Kitchen",
    baseUrl: house,
    token: "PRIVATE-TOKEN",
    static_header_0_name: "X-Source",
    static_header_0_value: "tapboard",
    secret_header_0_name: "X-Secret",
    secret_header_0_value: "PRIVATE-HEADER",
    ...Object.fromEntries(EVENTS.map((name) => [name, "on"])),
  });
  assert.equal(made.status, 200, made.said);
  const page = made.path!;
  const unseen = async () => {
    const shown = [await connectionList(admin), await connectionPage(admin, page)];
    assert.doesNotMatch(JSON.stringify(shown), /PRIVATE/u);
    // Home Assistant's address is no secret to the database; its token and headers are.
    kept(/PRIVATE-(?!PATH)/u);
  };
  assert.doesNotMatch(made.raw, /PRIVATE/u);
  await unseen();
  assert.deepEqual(secrets(), ["PRIVATE-HEADER", "PRIVATE-TOKEN"]);
  assert.deepEqual(await names(admin), ["Kitchen"]);
  const first = await connectionPage(admin, page);
  assert.deepEqual([first.power?.isOn, first.destination!.isRequired], [false, false]);
  assert.equal(first.power?.revision, first.destination!.revision);
  const chosen = ({ destination }: typeof first) =>
    destination!.events.filter(({ checked }) => checked).map(({ name }) => name);
  assert.deepEqual(chosen(first).sort(), [...EVENTS].sort());

  // Fields of the other forms are ignored on this one.
  const settings = await saveConnection(admin, page, "settings", {
    label: "Renamed",
    subscription_fill_assigned: "on",
    subscription_pour_completed: "on",
    token: "PRIVATE-OTHER",
    baseUrl: "http://elsewhere.invalid",
  });
  assert.equal(settings.status, 200);
  const renamed = await connectionPage(admin, page);
  assert.equal(renamed.name, "Renamed");
  assert.deepEqual(chosen(renamed), ["subscription_fill_assigned", "subscription_pour_completed"]);
  assert.equal(address(), house);
  assert.deepEqual(secrets(), ["PRIVATE-HEADER", "PRIVATE-TOKEN"]);

  // A new value replaces a header's secret, and a row without one keeps what it has.
  const header = (index: number, name: string, value?: string) => ({
    [`secret_header_${index}_name`]: name,
    [`secret_header_${index}_slot`]:
      renamed.destination!.secretHeaders.find((saved) => saved.name === name)?.slot ?? "",
    ...(value === undefined ? {} : { [`secret_header_${index}_value`]: value }),
  });
  const headers = await saveConnection(admin, page, "headers", {
    ...header(0, "X-Secret"),
    ...header(1, "X-New", "PRIVATE-NEW"),
  });
  assert.equal(headers.status, 200, headers.said);
  assert.deepEqual(secrets(), ["PRIVATE-HEADER", "PRIVATE-NEW", "PRIVATE-TOKEN"]);

  const endpoint = await saveConnection(admin, page, "endpoint", {
    url: `${house}-2`,
    token: "PRIVATE-TOKEN-2",
  });
  assert.equal(endpoint.status, 200, endpoint.said);
  assert.equal(address(), `${house}-2`);
  assert.doesNotMatch(endpoint.raw, /PRIVATE/u);
  assert.ok(secrets().includes("PRIVATE-TOKEN-2") && !secrets().includes("PRIVATE-TOKEN"));
  await unseen();

  const { slot } = (await connectionPage(admin, page)).destination!.secretHeaders[0]!;
  for (const [action, values] of [
    ["token", { token: "PRIVATE-TOKEN-3" }],
    ["header-secret", { slot, secret: "PRIVATE-HEADER-3" }],
  ] as const) {
    const replaced = await act(admin, `${page}/${action}`, values);
    assert.equal(replaced.status, 200, replaced.said);
    assert.doesNotMatch(replaced.raw, /PRIVATE/u);
  }
  assert.ok(secrets().includes("PRIVATE-TOKEN-3") && secrets().includes("PRIVATE-HEADER-3"));
  await unseen();
  assert.equal((await act(admin, `${page}/token/remove`)).status, 200);
  assert.equal((await act(admin, `${page}/header-secret/remove`, { slot })).status, 200);
  assert.deepEqual(secrets(), ["PRIVATE-NEW"]);

  const removed = await act(admin, `${page}/remove`);
  assert.equal(removed.status, 200, removed.said);
  assert.deepEqual(secrets(), []);
  const gone = await connectionPage(admin, page);
  // Without these, the page has none of its forms.
  assert.deepEqual(
    [gone.isRemoved, gone.statusNote, gone.canTest, gone.power, gone.remove],
    [true, "Removed.", false, null, null],
  );
});

void test("Activity says which session changed a webhook or Home Assistant", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database, { secretKey: SECRET_KEY });
  const session = database.prepare<[], { id: string }>("SELECT id FROM admin_sessions").get()!.id;
  const hook = await addConnection(admin, "webhook", {
    label: "Hook",
    webhookUrl: "https://receiver.invalid/hook",
  });
  const home = await addConnection(admin, "home-assistant", {
    label: "House",
    baseUrl: "http://house.invalid",
    token: "PRIVATE-TOKEN",
  });
  await admin.post(`${home}/token`, { token: "OTHER-TOKEN" });
  await saveConnection(admin, home, "settings", { label: "Cabin" });
  await admin.post(`${hook}/remove`, {});
  const changes = database
    .prepare<[], { change: string; session: string | null }>(
      `SELECT json_extract(details_json, '$.change') AS change, session_id AS session FROM activity_log
       WHERE entity_type = 'outbound_destination' AND action = 'configuration_changed' ORDER BY rowid`,
    )
    .all();
  assert.deepEqual(
    changes,
    ["created", "created", "token_configured", "metadata", "retired"].map((change) => ({
      change,
      session,
    })),
  );
});

void test("a webhook is added turned off, and a refused one says so without its secrets", async (context) => {
  const { admin, secrets, kept } = await receiver(context);
  for (const [kind, values, isPrivate] of [
    ["discord", { webhookUrl: ENDPOINT }, false],
    ["webhook", { webhookUrl: "http://n8n.invalid/hook", allowPrivateNetwork: "on" }, true],
  ] as const) {
    const page = await addConnection(admin, kind, { label: kind, ...values });
    const { power, destination } = await connectionPage(admin, page);
    assert.deepEqual([power?.isOn, destination!.allowPrivateNetwork], [false, isPrivate], kind);
    const { payloadFormat } = await formatPage(admin, page);
    assert.equal(payloadFormat === "discord", kind === "discord");
  }
  const before = secrets();
  for (const [kind, values] of [
    [
      "home-assistant",
      {
        baseUrl: "",
        token: "PRIVATE-TOKEN",
        secret_header_0_name: "X-Secret",
        secret_header_0_value: "PRIVATE-HEADER",
      },
    ],
    ["home-assistant", { baseUrl: "http://house.invalid", token: "PRIVATE-TOKEN\n" }],
    [
      "webhook",
      {
        webhookUrl: ENDPOINT,
        secret_header_0_name: "Authorization",
        secret_header_0_value: "PRIVATE-HEADER\n",
      },
    ],
  ] as const) {
    const refused = await act(admin, `/admin/connections/new/${kind}`, { label: "Bad", ...values });
    assert.equal(refused.status, 400, kind);
    assert.doesNotMatch(refused.raw, /PRIVATE/u);
    kept();
  }
  assert.deepEqual(await names(admin), ["discord", "webhook"]);
  assert.deepEqual(secrets(), before);
});

void test("a message that didn't arrive is listed in words, and can be sent again or dismissed", async (context) => {
  const { database, admin, receivers } = await receiver(context);
  const page = await addConnection(admin, "webhook", {
    label: "Phone",
    webhookUrl: ENDPOINT,
    enabled: "on",
    subscription_fill_assigned: "on",
    secret_header_0_name: "X-Secret",
    secret_header_0_value: "PRIVATE-HEADER",
  });
  const beverageId = createBeverageService(database).createCustomBeverage({ name: "Ale" }).beverage
    .id;
  const kegId = createKegService(database).createKeg({ kegNumber: 1, capacityMl: 19_000 }).id;
  const fill = createFillService(database).createFill({ beverageId, kegId });
  const tap = createTapService(database).createTap({ tapNumber: 1 });
  receivers.onMessage(() => 401);
  const assigned = await admin.act(`/admin/taps/${tap.id}/assign`, { fillId: fill.id });
  assert.equal(assigned.status, 200);
  const states = () =>
    database
      .prepare<[], { state: string }>("SELECT state FROM outbound_deliveries")
      .all()
      .map(({ state }) => state);
  const arrive = async (state: string) => {
    for (let turn = 0; turn < 50 && !states().includes(state); turn += 1) {
      await receivers.worker.pollOnce();
      await setImmediate();
    }
    assert.deepEqual(states(), [state]);
  };
  await arrive("terminal");
  // The receiver got what Admin saved, and the page shows none of it.
  const [message] = receivers.received;
  assert.equal(message?.to, "receiver.invalid/hooks/PRIVATE-PATH");
  assert.equal(message.headers["x-secret"], "PRIVATE-HEADER");
  const undelivered = async () => (await connectionPage(admin, page)).destination!.undelivered;
  const [lost] = await undelivered();
  assert.equal(lost?.problem, "The receiver refused the sign-in (401)");
  assert.equal(lost.event, "Filled Keg put on a Tap");
  const shown = JSON.stringify(await connectionPage(admin, page));
  assert.ok(!shown.includes("PRIVATE") && !shown.includes("webhook_http_401"));

  const delivery = `${page}/deliveries/${lost.id}`;
  const again = await act(admin, `${delivery}/retry`);
  assert.equal(again.status, 200, again.said);
  assert.deepEqual(await undelivered(), []);
  await arrive("terminal");
  assert.equal(receivers.received.length, 2);
  assert.equal((await act(admin, `${delivery}/dismiss`)).status, 200);
  assert.deepEqual([states(), await undelivered()], [["dismissed"], []]);
});

void test("Brewfather's page says when its data last changed", async (context) => {
  const { database, admin } = await pages(context);
  const account = { userId: "brewer", updatedAt: "" };
  assert.equal((await act(admin, "/admin/connections/brewfather/account", account)).status, 200);
  const page = "/admin/connections/default";
  assert.equal((await connectionPage(admin, page)).brewfather!.lastDataUpdate, null);
  database
    .prepare(
      `INSERT INTO brewfather_candidate_cache
       (id, account_id, source_batch_id, batch_name, status, raw_summary_json,
        summary_fingerprint, synced_at)
       VALUES (?, 'default', 'batch', 'Lager', 'Completed', '{}', ?, '2026-08-03T00:00:00.000Z')`,
    )
    .run(randomUUID(), "l".repeat(64));
  assert.deepEqual((await connectionPage(admin, page)).brewfather!.lastDataUpdate, {
    datetime: "2026-08-03T00:00:00.000Z",
    label: "Aug 3, 2026, 12:00 AM UTC",
  });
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
  assert.equal(problemSentence("webhook_http_503"), "The receiver answered with an error (503)");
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
