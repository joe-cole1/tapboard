import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AdminSession, ApiError } from "../src/shared/web/admin.ts";
import test from "node:test";
import { AdminIdempotency } from "../src/features/admin-api/idempotency.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp, storedRows } from "./fixtures/admin-app.ts";

const request = (key: string, url = "/api/admin/taps") => ({
  method: "POST",
  url,
  headers: { "idempotency-key": key },
});

const parseError = (body: string) => (JSON.parse(body) as { error: ApiError }).error;

void test("Admin session and mutations enforce the canonical protection and error contract", async (t) => {
  const app = await adminApp(t, openDatabase(":memory:"));
  const guest = await app.request("GET", "/api/admin/session");
  assert.equal(guest.status, 401);
  assert.equal(parseError(guest.body).code, "auth.unauthorized");
  const session = await app.api("GET", "/api/admin/session");
  assert.equal(session.status, 200);
  const signedIn = JSON.parse(session.body) as AdminSession;
  assert.equal(signedIn.authenticated, true);
  assert.equal(signedIn.workspace, "live");
  assert.equal("idleReturnMinutes" in signedIn, false);
  assert.match(signedIn.csrfToken, /^[\w-]{43}$/u);
  assert.ok(signedIn.buildId);
  const input = { kegNumber: 444, capacityMl: 19000, currentTareG: 4500 };
  const path = "/api/admin/kegs";
  const badOrigin = await app.api("POST", path, input, { origin: "https://invalid.example" });
  assert.equal(badOrigin.status, 403);
  assert.equal(parseError(badOrigin.body).code, "http.origin_forbidden");
  const stale = await app.api("POST", path, input, { "x-tapboard-workspace": "simulation" });
  assert.equal(stale.status, 409);
  assert.deepEqual(parseError(stale.body).current, { workspace: "live" });
  const badCsrf = await app.api("POST", path, input, { "x-csrf-token": "stale" });
  assert.equal(badCsrf.status, 403);
  assert.equal(parseError(badCsrf.body).code, "csrf.invalid");
  const badKey = await app.api("POST", path, input, { "idempotency-key": "" });
  assert.equal(badKey.status, 400);
  assert.equal(parseError(badKey.body).code, "idempotency.invalid_key");
  const key = { "idempotency-key": randomUUID() };
  const replies = await Promise.all([
    app.api("POST", path, input, key),
    app.api("POST", path, input, key),
  ]);
  assert.equal(replies[0].status, 201);
  assert.deepEqual(replies[0], replies[1]);
  const conflict = await app.api("POST", path, { ...input, kegNumber: 445 }, key);
  assert.equal(conflict.status, 409);
  assert.equal(parseError(conflict.body).code, "idempotency.request_conflict");
  const kegs = JSON.parse((await app.api("GET", path)).body) as { kegs: unknown[] };
  assert.equal(kegs.kegs.length, 1);
});

void test("no change goes through without this session's token, and Activity names the session of each", async (t) => {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database);
  const taps = createTapService(database);
  const beer = beverages.createCustomBeverage({ name: "Guarded Gose" }).beverage.id;
  const [keg, emptyKeg, endedKeg] = [1, 2, 3].map(
    (kegNumber) => kegs.createKeg({ kegNumber, capacityMl: 19_000 }).id,
  );
  const fill = fills.createFill({ beverageId: beer, kegId: keg! }).id;
  const ended = fills.createFill({ beverageId: beer, kegId: endedKeg! }).id;
  await fills.kickFill(ended, { reason: "kicked" });
  const [tap, spare] = [1, 2].map((tapNumber) => taps.createTap({ tapNumber, name: "Bar" }).id);
  const admin = await adminApp(t, database, {
    secretKey: Buffer.alloc(32, 5).toString("base64url"),
  });
  const session = database.prepare<[], { id: string }>("SELECT id FROM admin_sessions").get()!.id;
  const connection = await admin.act("/admin/connections/new/webhook", {
    label: "Receiver",
    webhookUrl: "https://receiver.invalid/hook",
  });
  const scale = await admin.act("/admin/connections/new/scale", { name: "Scale" });

  const entries = () =>
    database
      .prepare<[], { action: string; actor: string; session: string | null }>(
        "SELECT action, actor_type AS actor, session_id AS session FROM activity_log ORDER BY rowid",
      )
      .all();
  const changes: readonly (readonly [string, Record<string, string>])[] = [
    ["/admin/display/tap-card", { updatedAt: "1", remainingMode: "pours" }],
    [`/admin/beverages/${beer}/update`, { name: "Renamed Gose" }],
    [`/admin/beverages/${beer}/recipe`, { recipeJson: '{"notes":"Salt"}' }],
    [`/admin/beverages/${beer}/create-fill`, { kegId: emptyKeg! }],
    [`/admin/taps/${tap!}/assign`, { fillId: fill }],
    [`/admin/fills/${fill}/featured`, { featured: "true" }],
    [`/admin/taps/${tap!}/update`, { name: "Porch" }],
    [`/admin/taps/${tap!}/display`, { showAbv: "hide" }],
    [`/admin/taps/${tap!}/mystery`, { enabled: "true" }],
    ["/admin/taps/create", { tapNumber: "9", enabled: "true", units: "metric" }],
    [`${connection.body.path}/required`, { required: "true" }],
    [`${scale.body.path}/rotate`, {}],
    [`${scale.body.path}/remove`, {}],
    [`/admin/fills/${ended}/delete`, { confirmation: "Renamed Gose — Keg 3" }],
    [`/admin/kegs/${endedKeg!}/delete`, { confirmation: "Keg 3" }],
    [`/admin/taps/${spare!}/delete`, { confirmation: "Tap 2 — Bar" }],
  ];
  for (const [path, values] of changes) {
    const address = `/api${path.replace(/\/([^/]+)$/u, "/actions/$1")}`;
    const before = storedRows(database);
    for (const headers of [
      // The right form, from another session.
      { "x-csrf-token": randomBytes(32).toString("base64url") },
      { "x-csrf-token": "wrong" },
      { "x-csrf-token": "" },
      { origin: "https://elsewhere.invalid" },
      { origin: "" },
    ])
      assert.equal((await admin.api("POST", address, values, headers)).status, 403, path);
    assert.equal(storedRows(database), before, path);

    const count = entries().length;
    const id = connection.body.path.split("/").at(-1)!;
    const revision = path.endsWith("/required")
      ? {
          updatedAt: (
            JSON.parse((await admin.api("GET", `/api/admin/connections/${id}/view`)).body) as {
              destination: { revision: string };
            }
          ).destination.revision,
        }
      : {};
    const accepted = await admin.act(path, { ...values, ...revision });
    assert.equal(accepted.status, 200, `${path} ${JSON.stringify(accepted.body)}`);
    assert.notEqual(storedRows(database, ["admin_sessions"]), before, path);
    const added = entries().slice(count);
    assert.ok(added.length > 0, path);
    // A destination's change names Admin, without the session.
    const expected = path.endsWith("/required") ? null : session;
    for (const entry of added)
      assert.deepEqual([entry.actor, entry.session], ["admin", expected], path);
  }
});

void test("idempotency isolates workspaces, rejects request changes and expires independently", () => {
  const database = openDatabase(":memory:");
  try {
    let now = 0;
    const live = new AdminIdempotency(database, "live", () => now);
    const simulation = new AdminIdempotency(database, "simulation", () => now);
    const key = randomUUID();
    let writes = 0;
    const work = () => ({ status: 201, body: { write: ++writes } });
    const first = live.run(request(key), { name: "one" }, work);
    assert.deepEqual(live.run(request(key), { name: "one" }, work), first);
    assert.throws(() => live.run(request(key, "/api/admin/kegs"), { name: "one" }, work), {
      code: "idempotency.request_conflict",
    });
    now = 60_000;
    const absent = request(randomUUID());
    live.run(absent, undefined, work);
    assert.throws(() => live.run(absent, null, work), { code: "idempotency.request_conflict" });
    const sample = simulation.run(request(key), { name: "sample" }, work);
    assert.equal(sample.body.write, 3);
    now = 601_000;
    assert.deepEqual(simulation.run(request(key), { name: "sample" }, work), sample);
    assert.equal(live.run(request(key), { name: "new" }, work).body.write, 4);
    now = 661_000;
    assert.equal(simulation.run(request(key), { name: "sample" }, work).body.write, 5);
  } finally {
    database.close();
  }
});

void test("a secret can't be guessed from the stored request, and its retry after a restart is refused", async () => {
  const database = openDatabase(":memory:");
  const key = request(randomUUID());
  const guess = (body: unknown) =>
    createHash("sha256")
      .update(JSON.stringify([key.method, key.url, "", JSON.stringify(body)]))
      .digest("hex");
  const stored = () =>
    database.prepare<[], Record<string, unknown>>("SELECT * FROM admin_idempotency").all();
  try {
    const idempotency = new AdminIdempotency(database, "live");
    let writes = 0;
    const work = () => ({ status: 200, body: { write: ++writes } });
    const input = { token: "PRIVATE_TOKEN" };
    const first = idempotency.run(key, input, work, true);
    assert.deepEqual(idempotency.run(key, input, work, true), first);
    const rows = JSON.stringify(stored());
    assert.doesNotMatch(rows, /PRIVATE_TOKEN/u);
    assert.ok(!rows.includes(guess(input)), "the hash alone would confirm a guess");
    // A request without a secret is stored with the plain hash, so the check above can tell.
    const plain = { ...key, headers: { "idempotency-key": randomUUID() } };
    idempotency.run(plain, { name: "open" }, work);
    assert.ok(JSON.stringify(stored()).includes(guess({ name: "open" })));

    // Another copy of the module has another random value, as a new process does.
    const restarted = (await import(
      `../src/features/admin-api/idempotency.ts?restarted=${randomUUID()}`
    )) as { AdminIdempotency: typeof AdminIdempotency };
    assert.throws(
      () => new restarted.AdminIdempotency(database, "live").run(key, input, work, true),
      { code: "idempotency.request_conflict", clientMessage: /may have been saved already/u },
    );
    assert.equal(writes, 2);
  } finally {
    database.close();
  }
});

for (const workspace of ["live", "simulation"] as const) {
  void test(`idempotency recovers interrupted local writes and follow-up in ${workspace}`, async () => {
    const database = openDatabase(":memory:");
    try {
      database.execute("CREATE TABLE action_count (id INTEGER PRIMARY KEY)");
      const storage = new AdminIdempotency(database, workspace);
      const key = request(randomUUID());
      const insert = () => database.prepare("INSERT INTO action_count DEFAULT VALUES").run();
      const count = () =>
        database.prepare<[], { count: number }>("SELECT count(*) AS count FROM action_count").get()!
          .count;
      assert.throws(
        () =>
          storage.run(key, null, () => {
            insert();
            throw new Error("interrupted before commit");
          }),
        /interrupted/u,
      );
      assert.equal(count(), 0);

      const fallback = { status: 200, body: { state: "committed" } };
      const { promise, reject } = Promise.withResolvers<never>();
      const first = storage.runWithFollowUp(key, null, (record) => {
        database.withTransaction(() => {
          insert();
          record(fallback);
        });
        return promise;
      });
      assert.equal(count(), 1);
      await assert.rejects(
        storage.runWithFollowUp(key, null, () => assert.fail("duplicate write")),
        {
          code: "idempotency.in_progress",
        },
      );
      await assert.rejects(
        storage.runWithFollowUp(key, { changed: true }, () => assert.fail("conflicting write")),
        {
          code: "idempotency.request_conflict",
        },
      );
      reject(new Error("interrupted after commit"));
      await assert.rejects(first, /interrupted after commit/u);
      const restarted = new AdminIdempotency(database, workspace);
      assert.deepEqual(
        await restarted.runWithFollowUp(key, null, () => assert.fail("replayed write")),
        fallback,
      );
      assert.equal(count(), 1);
    } finally {
      database.close();
    }
  });
}

void test("the idempotency store preserves existing replies when full and admits new actions after expiry", () => {
  const database = openDatabase(":memory:");
  try {
    let now = 0;
    const store = new AdminIdempotency(database, "live", () => now);
    const first = request(randomUUID());
    const reply = { status: 200, body: { ok: true } };
    store.run(first, null, () => reply);
    for (let index = 1; index < 512; index += 1) {
      store.run(request(randomUUID()), null, () => reply);
    }
    const next = request(randomUUID());
    assert.throws(() => store.run(next, null, () => assert.fail("capacity")), {
      code: "idempotency.capacity",
    });
    assert.deepEqual(
      store.run(first, null, () => assert.fail("replay")),
      reply,
    );
    now = 600_000;
    assert.deepEqual(
      store.run(next, null, () => reply),
      reply,
    );
  } finally {
    database.close();
  }
});

void test("moving around Admin keeps the session, while views that refresh on their own do not", async (t) => {
  const database = openDatabase(":memory:");
  const app = await adminApp(t, database);
  const expiry = () =>
    database.prepare<[], { at: string }>("SELECT expires_at AS at FROM admin_sessions").get()!.at;
  // Last used half an hour less a minute ago, so the session ends for inactivity in a minute.
  const soon = new Date(Date.now() + 60_000).toISOString();
  const used = new Date(Date.now() - 29 * 60_000).toISOString();
  database
    .prepare<[string, string, string]>(
      "UPDATE admin_sessions SET created_at = ?, last_used_at = ?, expires_at = ?",
    )
    .run(used, used, soon);
  for (const path of [
    "/api/admin/session",
    "/api/admin/overview",
    "/api/admin/taps/views/list",
    "/api/admin/tap-wars",
    // Every guest page asks this when it loads.
    "/api/admin/display/access",
  ])
    assert.equal((await app.api("GET", path)).status, 200);
  // Display Studio's preview loads by itself, too.
  const preview = await app.api("GET", "/admin/display/preview");
  assert.equal(preview.status, 200);
  assert.match(preview.body, /"data":\{"page":"preview"\}/u);
  assert.equal(expiry(), soon);
  const signedOut = await app.request("GET", "/admin/display/preview");
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.location, "/admin/display/shared");
  const wrong = await app.api("POST", "/api/admin/session", {}, { "x-csrf-token": "wrong" });
  assert.equal(wrong.status, 403);
  assert.equal((await app.request("POST", "/api/admin/session")).status, 401);
  assert.equal(expiry(), soon);
  assert.equal((await app.api("POST", "/api/admin/session", {})).status, 200);
  assert.ok(expiry() > soon);
});
