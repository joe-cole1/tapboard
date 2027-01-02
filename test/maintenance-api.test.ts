import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { ClientKeyService } from "../src/features/read-api/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { act, addKey, connectionPage } from "./fixtures/connection-views.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";

const START = Date.parse("2026-12-25T18:00:00.000Z");
const contract = JSON.parse(
  readFileSync(new URL("../openapi/maintenance-v1.json", import.meta.url), "utf8"),
) as { readonly paths: Record<string, { post: { readonly responses: object } }> };

async function taproom(context: TestContext) {
  context.mock.timers.enable({ apis: ["Date"], now: START });
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  for (const tapNumber of ["1", "2", "3"])
    await admin.post("/admin/taps/create", { tapNumber, enabled: "true", units: "us" });
  const tapId = (number: number) =>
    database
      .prepare<[number], { id: string }>("SELECT id FROM taps WHERE tap_number = ?")
      .get(number)!.id;
  await admin.post(`/admin/taps/${tapId(3)}/retire`, {});
  createKegService(database).createKeg({ kegNumber: 3, capacityMl: 19_000 });
  const { key } = await addKey(admin, "maintenance-key", { name: "Button" });
  assert.match(key, /^tbk_[\w-]{60}$/u);
  const send = async (body: unknown, bearer: string | null = key) => {
    const answer = await admin.request("POST", "/api/v1/maintenance", {
      headers: {
        "content-type": "application/json",
        ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.ok(
      String(answer.status) in contract.paths["/api/v1/maintenance"]!.post.responses,
      `${answer.status} is documented`,
    );
    return { status: answer.status, body: JSON.parse(answer.body) as Record<string, unknown> };
  };
  const count = (table: string) =>
    database.prepare<[], { n: number }>(`SELECT count(*) AS n FROM ${table}`).get()!.n;
  return {
    admin,
    database,
    key,
    send,
    tapId,
    lines: () => count("tap_line_maintenance_records"),
    kegs: () => count("keg_maintenance_records"),
    keyId: () =>
      database
        .prepare<[], { id: string }>(
          "SELECT id FROM connections WHERE adapter_id = 'maintenance-key'",
        )
        .get()!.id,
    tick: (ms: number) => context.mock.timers.tick(ms),
  };
}

void test("a maintenance key logs lines and kegs, and the same again soon only once", async (context) => {
  const t = await taproom(context);
  const line = { type: "line_cleaned", tap: 2 };
  assert.deepEqual(await t.send(line), { status: 201, body: { status: "logged" } });
  assert.deepEqual(await t.send(line), { status: 200, body: { status: "already_logged" } });
  assert.equal(t.lines(), 1);
  assert.equal((await t.send({ type: "sanitized", tap: 2 })).status, 201);
  // Tap 2 was just done and Tap 3 is retired.
  assert.equal((await t.send({ type: "line_cleaned", tap: "all" })).status, 201);
  assert.equal(t.lines(), 3);
  assert.equal((await t.send({ type: "line_cleaned", tap: "all" })).status, 200);
  t.tick(10 * 60_000 + 1);
  assert.equal((await t.send(line)).status, 201);

  assert.equal((await t.send({ type: "keg_cleaned", keg: 3 })).status, 201);
  assert.equal((await t.send({ type: "keg_cleaned", keg: 3 })).status, 200);
  assert.equal(t.kegs(), 1);
  assert.match(await t.admin.get(adminViewPath("/admin/logs")!), /./u);
  const { history } = await connectionPage(t.admin, `/admin/connections/${t.keyId()}`);
  assert.ok(history.some(({ sentence }) => sentence.includes("Got a maintenance message")));
});

void test("a message that isn't exactly right logs nothing", async (context) => {
  const t = await taproom(context);
  for (const [body, status] of [
    [{ type: "line_cleaned", tap: 3 }, 404],
    [{ type: "line_cleaned", tap: 9 }, 404],
    [{ type: "keg_cleaned", keg: 9 }, 404],
    [{ type: "line_cleaned" }, 422],
    [{ type: "line_cleaned", tap: "2" }, 422],
    [{ type: "line_cleaned", tap: 2, keg: 3 }, 422],
    [{ type: "line_cleaned", tap: 2, performedAt: "2020-01-01" }, 422],
    [{ type: "keg_cleaned", tap: 2 }, 422],
    [{ type: "kick", tap: 2 }, 422],
    [[], 422],
    ["{", 400],
  ] as const)
    assert.equal((await t.send(body)).status, status, JSON.stringify(body));
  assert.equal(t.lines() + t.kegs(), 0);
});

void test("each kind of key opens its own door only", async (context) => {
  const t = await taproom(context);
  const machineKeyService = createMachineKeyService(t.database);
  const read = new ClientKeyService({ database: t.database, machineKeyService, kind: "read-key" });
  const readKey = read.create({
    name: "Display",
    scope: { tapIds: null, equipmentIds: [], showMysteryNames: false },
  });
  const scale = new TelemetryService({ database: t.database, machineKeyService }).createSource({
    name: "Scale",
  });
  const line = { type: "line_cleaned", tap: 1 };
  for (const other of [readKey.token, scale.initialToken, null, "tbk_wrong"])
    assert.equal((await t.send(line, other)).status, 401);
  assert.equal(t.lines(), 0);
  const authorization = `Bearer ${t.key}`;
  for (const [method, path] of [
    ["GET", "/api/v1/state"],
    ["POST", "/api/v1/telemetry/taps/1"],
    ["GET", "/api/admin/taps"],
  ] as const) {
    const { status } = await t.admin.request(method, path, {
      headers: { authorization, "content-type": "application/json" },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    assert.ok(status === 401 || status === 403 || status === 404, `${path} ${status}`);
  }
  // Neither service manages the other's keys.
  assert.throws(() => read.get(t.keyId()), /not found/u);
  assert.throws(() => read.remove(t.keyId()), /not found/u);
  assert.equal(read.list().length, 1);
  assert.equal((await t.send(line)).status, 201);
});

void test("a replaced or removed maintenance key stops at once", async (context) => {
  const t = await taproom(context);
  const page = `/admin/connections/${t.keyId()}`;
  const next = (await act(t.admin, `${page}/rotate`)).key!.key;
  assert.equal((await t.send({ type: "other", tap: 1 })).status, 401);
  assert.equal((await t.send({ type: "other", tap: 1 }, next)).status, 201);
  assert.equal(JSON.stringify(await connectionPage(t.admin, page)).includes(next), false);
  assert.equal((await act(t.admin, `${page}/remove`)).status, 200);
  assert.equal((await t.send({ type: "repair", tap: 1 }, next)).status, 401);
});

void test("a key that sends too fast is slowed down", async (context) => {
  const t = await taproom(context);
  const statuses = [];
  for (let index = 0; index < 62; index += 1)
    statuses.push((await t.send({ type: "line_cleaned", tap: 1 })).status);
  assert.equal(statuses[59], 200);
  assert.equal(statuses[61], 429);
  assert.equal(t.lines(), 1);
});

void test("a read key sees when lines were cleaned and are due, and guests never do", async (context) => {
  const t = await taproom(context);
  const { token } = new ClientKeyService({
    database: t.database,
    machineKeyService: createMachineKeyService(t.database),
    kind: "read-key",
  }).create({
    name: "Display",
    scope: { tapIds: null, equipmentIds: [], showMysteryNames: false },
  });
  const tap = async () => {
    const { body } = await t.admin.request("GET", "/api/v1/state", {
      headers: { authorization: `Bearer ${token}` },
    });
    return (JSON.parse(body) as { states: Record<string, unknown>[] }).states[0]!;
  };
  assert.equal((await tap()).line_cleaned_at, null);
  assert.equal((await tap()).line_cleaning_due_at, null);
  await t.send({ type: "line_cleaned", tap: 1 });
  const cleaned = await tap();
  assert.equal(cleaned.line_cleaned_at, new Date(START).toISOString());
  assert.equal(cleaned.line_cleaning_due_at, null, "the reminder is off");
  const { status, body } = await t.admin.api("PATCH", "/api/admin/health/settings", {
    line_cleaning_due: { enabled: true, intervalDays: 14 },
  });
  assert.equal(status, 200, body);
  assert.equal((await tap()).line_cleaning_due_at, new Date(START + 14 * 86_400_000).toISOString());
  for (const path of ["/", "/api/public/dashboard", `/api/public/taps/${t.tapId(1)}/story`])
    assert.doesNotMatch(
      (await t.admin.request("GET", path)).body,
      /line_clean|lineClean|cleaning_due/u,
      path,
    );
});
