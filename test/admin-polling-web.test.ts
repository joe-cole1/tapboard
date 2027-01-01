import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import type { FetchJsonResult, FetchJsonTarget } from "../src/features/signals/fetch-json.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  connectionList,
  connectionPage,
  mappingPage,
  saveConnection,
} from "./fixtures/connection-views.ts";

const SECRET = "fake-header-value";
const form = (values: Record<string, string> = {}) => ({
  name: "Flow meter",
  url: "http://192.168.1.50/status",
  interval: "10",
  allowPrivateNetwork: "on",
  ...values,
});

/** One Tap and a fake device behind every JSON address. */
async function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  createTapService(database).createTap({ tapNumber: 1 });
  const reads: FetchJsonTarget[] = [];
  const device: { answer: FetchJsonResult } = { answer: { text: '{"liters":12.5,"id":"tap"}' } };
  const admin = await adminApp(context, database, {
    secretKey: Buffer.alloc(32, 7).toString("base64url"),
    fetchJson: (target) => {
      reads.push(target);
      return Promise.resolve(device.answer);
    },
  });
  return {
    database,
    admin,
    reads,
    device,
    add: async (values: Record<string, string> = {}) => {
      const added = await act(admin, "/admin/connections/new/json-polling", form(values));
      return { added, page: /^\/admin\/connections\/[0-9a-f-]{36}/u.exec(added.path!)![0] };
    },
    save: (page: string, values: Record<string, string>) =>
      saveConnection(admin, page, "polling", form(values)),
  };
}

void test("an address is added, read once and mapped", async (context) => {
  const { admin, add } = await taproom(context);
  const { added, page } = await add();
  assert.deepEqual([added.path, added.said], [`${page}/mapping`, "Connection added."]);
  const mapping = await mappingPage(admin, page);
  assert.deepEqual(
    mapping.received!.fields.map(({ field, type, value }) => [field, type, value]),
    [
      ["liters", "Number", "12.5"],
      ["id", "Text", ""],
    ],
    "its fields are already listed",
  );

  const unmapped = await connectionPage(admin, page);
  assert.equal(unmapped.kindLabel, "JSON address");
  assert.equal(unmapped.statusNote, "The device answered. Choose what its fields mean.");
  assert.deepEqual(unmapped.latest?.shape, [
    { field: "liters", type: "Number" },
    { field: "id", type: "Text" },
  ]);
  assert.equal(unmapped.access, null, "it has no key to show");

  const saved = await act(admin, `${page}/mapping`, {
    updatedAt: mapping.revision,
    timeField: "",
    row_0_field: "liters",
    row_0_is: "dispensed_volume:l",
    row_0_scale: "",
    row_0_offset: "",
    row_0_belongs: "tap:1",
  });
  assert.deepEqual([saved.path, saved.said], [page, "Mapping saved."]);
  assert.equal((await act(admin, `${page}/test`)).said, "Test worked.");
  const working = await connectionPage(admin, page);
  assert.equal(working.badge.label, "Working");
  assert.match(working.statusNote, /^Last reading/u);
  const [liters] = working.latest!.rows;
  assert.deepEqual([liters?.field, liters?.received], ["liters", "12.5"]);
  assert.match(liters!.goesTo, /^Tap 1/u);
  assert.ok(working.history.some(({ sentence }) => sentence === "Test worked"));
});

void test("a retry adds no second address and reads the device no second time", async (context) => {
  const { admin, reads } = await taproom(context);
  const once = { "idempotency-key": randomUUID() };
  const send = () => act(admin, "/admin/connections/new/json-polling", form(), once);
  const first = await send();
  assert.equal(first.status, 200, first.said);
  const count = reads.length;
  const again = await send();
  assert.deepEqual([again.status, again.said], [200, "Connection added."]);
  assert.equal(reads.length, count);
  assert.equal((await connectionList(admin)).connections.length, 1);
});

void test("an address that doesn't work is still added, and its page says why", async (context) => {
  const { admin, add, device } = await taproom(context);
  device.answer = { problem: "polling.address_not_allowed" };
  const { added, page } = await add();
  assert.equal(added.path, page);
  assert.match(
    added.said,
    /Connection added\. Reading it failed: That address is on a private network or this server/u,
  );
  const shown = await connectionPage(admin, page);
  assert.equal(shown.badge.label, "Waiting for first data");
  assert.equal(shown.latest?.nothingYet, "No answer yet.");
  assert.match(shown.history[0]!.sentence, /^Test failed: That address is on a private network/u);
  device.answer = { problem: "polling.http_404" };
  assert.match(
    (await act(admin, `${page}/test`)).said,
    /Test failed: The device answered with an error \(404\)\./u,
  );
});

void test("the header's value is never shown again, and a new host discards it", async (context) => {
  const { admin, add, save, reads, database } = await taproom(context);
  const { page } = await add({ headerName: "X-API-Key", headerValue: SECRET });
  const isSaved = async () => (await connectionPage(admin, page)).polling!.isHeaderSaved;
  assert.deepEqual(reads.at(-1)!.headers, { "X-API-Key": SECRET });
  assert.equal(await isSaved(), true);

  assert.equal(
    (await save(page, { headerName: "X-API-Key", interval: "30" })).said,
    "Settings saved.",
  );
  assert.deepEqual(reads.at(-1)!.headers, { "X-API-Key": SECRET });

  const before = reads.length;
  assert.match(
    (await save(page, { headerName: "X-API-Key", url: "http://192.168.1.99/status" })).said,
    /Settings saved\. Reading it failed: A secret header has no value\./u,
  );
  assert.equal(reads.length, before, "nothing was sent to the new host");
  assert.equal(await isSaved(), false);

  for (const path of [
    page,
    `${page}/mapping`,
    `${page}/mapping.json`,
    "/admin/connections",
    "/admin/logs",
    "/admin/system",
  ])
    assert.equal((await admin.get(adminViewPath(path) ?? path)).includes(SECRET), false, path);
  const history = JSON.stringify([
    database.prepare("SELECT * FROM connection_log").all(),
    database.prepare("SELECT * FROM activity_log").all(),
  ]);
  assert.equal(history.includes(SECRET), false);
  assert.equal(history.includes("192.168.1."), false, "history never names the address");
});

void test("an older page can't overwrite newer settings", async (context) => {
  const { admin, add, save } = await taproom(context);
  const { page } = await add();
  const old = (await connectionPage(admin, page)).polling!.revision;
  await save(page, { interval: "60" });
  const refused = await act(admin, `${page}/polling`, form({ updatedAt: old, interval: "5" }));
  assert.equal(refused.status, 409);
  assert.match(refused.said, /These settings changed/u);
  // The page reads the newer settings only when the refusal says which ones they are.
  const { error } = JSON.parse(refused.raw) as {
    error: { revision: string; current: { intervalSeconds: number } };
  };
  assert.equal(error.revision, (await connectionPage(admin, page)).polling!.revision);
  assert.equal(error.current.intervalSeconds, 60);
  assert.equal((await connectionPage(admin, page)).polling!.intervalSeconds, 60);
});

void test("Remove stops the reads and discards the header's value; its key can't be replaced", async (context) => {
  const { admin, add, database } = await taproom(context);
  const { page } = await add({ headerName: "X-API-Key", headerValue: SECRET });
  for (const values of [{}, { keyPlace: "header" }])
    assert.match((await act(admin, `${page}/rotate`, values)).said, /it has no key to replace/u);
  assert.match((await connectionPage(admin, page)).remove!.impact, /Tapboard stops reading it/u);
  assert.equal((await act(admin, `${page}/remove`)).said, "Connection removed.");
  assert.equal(database.prepare("SELECT * FROM encrypted_secrets").all().length, 0);
  const removed = await connectionPage(admin, page);
  assert.deepEqual(
    [removed.badge.label, removed.statusNote, removed.canTest, removed.polling],
    ["Off", "Removed.", false, null],
  );
  assert.doesNotMatch(JSON.stringify(removed), /192\.168/u);
});

void test("the Admin API can't stop an address without discarding its header's value", async (context) => {
  const { admin, add, database } = await taproom(context);
  const { page } = await add({ headerName: "X-API-Key", headerValue: SECRET });
  const id = page.split("/").at(-1)!;
  const refused = await admin.api("POST", `/api/admin/telemetry/sources/${id}/disable`);
  assert.equal(refused.status, 409);
  assert.match(refused.body, /Remove this connection under Connections/u);
  assert.equal(database.prepare("SELECT * FROM encrypted_secrets").all().length, 1);
  const scale = await admin.api("POST", "/api/admin/telemetry/sources", { name: "Scale" });
  const { source } = JSON.parse(scale.body) as { source: { id: string } };
  assert.equal(
    (await admin.api("POST", `/api/admin/telemetry/sources/${source.id}/disable`)).status,
    200,
    "a scale still can be",
  );
});

void test("what the operator typed never reaches the page's own markup", async (context) => {
  const { admin, add, device } = await taproom(context);
  device.answer = { text: '{"<img src=x>":1}' };
  const url = 'http://192.168.1.50/"><script>x</script>';
  const { page } = await add({ url });
  for (const path of [page, `${page}/mapping`])
    assert.doesNotMatch(await admin.get(path), /<script>x|<img src=x>/u, path);
  assert.match((await connectionPage(admin, page)).polling!.url, /^http:\/\/192\.168\.1\.50\//u);
});
