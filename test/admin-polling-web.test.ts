import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { FetchJsonResult, FetchJsonTarget } from "../src/features/signals/fetch-json.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
import { adminApp } from "./fixtures/admin-app.ts";

const text = (html: string) =>
  html
    .replace(/<(script|style|datalist)[\s\S]*?<\/\1>/gu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replaceAll("&#39;", "'")
    .replace(/\s+/gu, " ");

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
  const revision = async (page: string) =>
    /name="revision" value="([^"]+)"/u.exec(await admin.get(page))![1]!;
  return {
    database,
    admin,
    reads,
    device,
    revision,
    add: async (values: Record<string, string> = {}) => {
      const location = await admin.post("/admin/connections/new/json-polling", form(values));
      return { location, page: /\/admin\/connections\/[0-9a-f-]{36}/u.exec(location)?.[0] ?? "" };
    },
    save: async (page: string, values: Record<string, string>) =>
      decodeURIComponent(
        await admin.post(`${page}/polling`, form({ revision: await revision(page), ...values })),
      ),
  };
}

void test("an address is added, read once and mapped without JavaScript", async (context) => {
  const { admin, add } = await taproom(context);
  const { location, page } = await add();
  assert.equal(location, `${page}/mapping?notice=Connection%20added.`);
  const mapping = await admin.get(`${page}/mapping`);
  assert.match(mapping, /name="row_0_field" value="liters"/u, "its fields are already listed");

  const unmapped = text(await admin.get(page));
  assert.match(unmapped, /JSON address/u);
  assert.match(unmapped, /The device answered\. Choose what its fields mean\./u);
  assert.match(unmapped, /liters Number id Text/u);
  assert.doesNotMatch(unmapped, /Replace key|Key ID|tbk_/u, "it has no key to show");

  assert.equal(
    await admin.post(`${page}/mapping`, {
      revision: /name="revision" value="([^"]+)"/u.exec(mapping)![1]!,
      timeField: "",
      row_0_field: "liters",
      row_0_is: "dispensed_volume:l",
      row_0_scale: "",
      row_0_offset: "",
      row_0_belongs: "tap:1",
    }),
    `${page}?notice=Mapping%20saved.`,
  );
  assert.equal(await admin.post(`${page}/test`, {}), `${page}?notice=Test%20worked.`);
  const working = text(await admin.get(page));
  assert.match(working, /Working Last reading/u);
  assert.match(working, /liters 12\.5 .*Tap 1/u);
  assert.match(working, /Test worked/u);
});

void test("an address that doesn't work is still added, and its page says why", async (context) => {
  const { admin, add, device } = await taproom(context);
  device.answer = { problem: "polling.address_not_allowed" };
  const { location, page } = await add();
  assert.ok(location.startsWith(`${page}?error=`));
  assert.match(
    decodeURIComponent(location),
    /Connection added\. Reading it failed: That address is on a private network or this server/u,
  );
  const shown = text(await admin.get(page));
  assert.match(shown, /Waiting for first data No answer yet\./u);
  assert.match(shown, /Test failed: That address is on a private network/u);
  device.answer = { problem: "polling.http_404" };
  assert.match(
    decodeURIComponent(await admin.post(`${page}/test`, {})),
    /Test failed: The device answered with an error \(404\)\./u,
  );
});

void test("the header's value is never shown again, and a new host discards it", async (context) => {
  const { admin, add, save, reads, database } = await taproom(context);
  const { page } = await add({ headerName: "X-API-Key", headerValue: SECRET });
  assert.deepEqual(reads.at(-1)!.headers, { "X-API-Key": SECRET });
  assert.match(await admin.get(page), /placeholder="Saved"/u);

  assert.match(await save(page, { headerName: "X-API-Key", interval: "30" }), /notice=Settings/u);
  assert.deepEqual(reads.at(-1)!.headers, { "X-API-Key": SECRET });

  const before = reads.length;
  assert.match(
    await save(page, { headerName: "X-API-Key", url: "http://192.168.1.99/status" }),
    /Settings saved\. Reading it failed: A secret header has no value\./u,
  );
  assert.equal(reads.length, before, "nothing was sent to the new host");
  assert.doesNotMatch(await admin.get(page), /placeholder="Saved"/u);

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
  const { admin, add, save, revision } = await taproom(context);
  const { page } = await add();
  const old = await revision(page);
  await save(page, { interval: "60" });
  assert.match(
    decodeURIComponent(await admin.post(`${page}/polling`, form({ revision: old, interval: "5" }))),
    /error=These settings changed since you opened the page/u,
  );
  assert.match(await admin.get(page), /<option value="60" selected>1 minute/u);
});

void test("Remove stops the reads and discards the header's value; its key can't be replaced", async (context) => {
  const { admin, add, database } = await taproom(context);
  const { page } = await add({ headerName: "X-API-Key", headerValue: SECRET });
  for (const values of [{}, { keyPlace: "header" }])
    assert.match(
      decodeURIComponent(await admin.post(`${page}/rotate`, values)),
      /it has no key to replace/u,
    );
  assert.match(await admin.get(page), /Tapboard stops reading it/u);
  assert.match(await admin.post(`${page}/remove`, {}), /Connection%20removed/u);
  assert.equal(database.prepare("SELECT * FROM encrypted_secrets").all().length, 0);
  const removed = await admin.get(page);
  assert.doesNotMatch(removed, /Save settings|Test connection|192\.168/u);
  assert.match(text(removed), /Off Removed\./u);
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

void test("what the operator typed is escaped", async (context) => {
  const { admin, add, device } = await taproom(context);
  device.answer = { text: '{"<img src=x>":1}' };
  const { page } = await add({ url: 'http://192.168.1.50/"><script>x</script>' });
  assert.doesNotMatch(await admin.get(page), /<script>x|<img src=x>/u);
  assert.doesNotMatch(await admin.get(`${page}/mapping`), /<img src=x>/u);
});
