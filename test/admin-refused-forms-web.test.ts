import assert from "node:assert/strict";
import test from "node:test";

import { connectionsBadge } from "../src/features/web/admin/connection-presentation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { session } from "./fixtures/judging-session.ts";

void test("a refused Add form says why, names the field and adds nothing", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  await admin.post("/admin/kegs/create", { kegNumber: "1", capacityMl: "5", units: "us" });

  // The form keeps what was typed: admin-kegs.spec.ts and admin-beverage-pages.spec.ts cover that.
  const typedKeg = {
    kegNumber: "1",
    label: "Dented",
    capacityMl: "2.5",
    currentTareG: "9",
    units: "us",
  };
  const keg = await admin.api("POST", "/api/admin/kegs/actions/create", typedKeg);
  assert.equal(keg.status, 409);
  assert.match(keg.body, /already a Keg with this number/u);
  assert.equal(database.prepare<[], { n: number }>("SELECT count(*) AS n FROM kegs").get()!.n, 1);

  const typedBeverage = {
    name: "Typed Cider",
    beverageType: "cider",
    og: "3",
    srm: "exact",
    srmExact: "7.5",
    displayColorCustom: "true",
    displayColor: "#123456",
    description: "Crisp",
    recipeJson: '{"notes":"kept"}',
  };
  const beverage = await admin.api("POST", "/api/admin/beverages/actions/create", typedBeverage);
  assert.equal(beverage.status, 400);
  assert.deepEqual((JSON.parse(beverage.body) as { error: { fields?: unknown } }).error.fields, {
    og: "Original gravity must be between 0.5 and 2.",
  });
  assert.equal(
    database.prepare<[], { n: number }>("SELECT count(*) AS n FROM beverages").get()!.n,
    0,
  );
});

void test("a form that isn't from this session is never shown again", async (context) => {
  const admin = await adminApp(context, openDatabase(":memory:"));
  const forged = await admin.api(
    "POST",
    "/api/admin/taps/actions/create",
    { tapNumber: "1", name: "Forged", units: "us" },
    { "x-csrf-token": "wrong" },
  );
  assert.equal(forged.status, 403);
  assert.doesNotMatch(forged.body, /Forged/u);
});

void test("a form of a page from before the update changes nothing and says to open it again", async (context) => {
  const { admin, database, code, guest } = await session(context);
  const cookie = await guest();
  const taps = () => database.prepare<[], { n: number }>("SELECT count(*) AS n FROM taps").get()!.n;
  const before = taps();
  const post = (path: string, contentType = "application/x-www-form-urlencoded") =>
    admin.request("POST", path, {
      headers: { "content-type": contentType, cookie, origin: "http://127.0.0.1:3000" },
      body: "displayName=Typed+Name&tapNumber=99&share=1",
    });
  for (const path of [
    "/admin/taps/create",
    // This address still has a page, and these take JSON now.
    "/admin/display/shared",
    "/party",
    `/party/${code}`,
    `/party/${code}/casual`,
    `/party/${code}/scoring`,
    `/party/${code}/switch`,
    "/party/recover",
  ]) {
    const page = await post(path);
    assert.equal(page.status, 410, path);
    assert.match(page.body, /<h1>Open this page again<\/h1>/u);
    assert.match(page.body, /href="\/"/u);
    assert.doesNotMatch(page.body, /<script|Typed|Secret Stout/u);
    assert.equal(page.headers["set-cookie"], undefined, path);
  }
  assert.equal(taps(), before);
  // Devices and the pages' own requests keep their JSON answers.
  for (const [path, type, status] of [
    ["/api/admin/taps/actions/create", undefined, 401],
    ["/api/public/nope", undefined, 404],
    ["/api/v1/telemetry/taps/1", undefined, 401],
    ["/admin/display/shared", "application/json", 405],
    // An older page's background save takes a redirect to the sign-in page for "Saved".
    ["/admin/kegs/1/update", "application/json", 404],
    ["/healthz", undefined, 405],
  ] as const) {
    const answer = await post(path, type);
    assert.equal(answer.status, status, path);
    assert.ok("error" in (JSON.parse(answer.body) as object), path);
  }
});

void test("an unknown address is a page for people and stays JSON for devices", async (context) => {
  const admin = await adminApp(context, openDatabase(":memory:"));
  const accept = "text/html,application/xhtml+xml,*/*;q=0.8";
  const page = await admin.request("GET", "/nope", { headers: { accept } });
  assert.equal(page.status, 404);
  assert.match(page.body, /<h1>Page not found<\/h1>/u);
  assert.match(page.body, /href="\/"/u);
  assert.doesNotMatch(page.body, /<script/u);
  for (const [path, headers] of [
    ["/nope", {}],
    ["/api/public/nope", { accept }],
  ] as const) {
    const answer = await admin.request("GET", path, { headers });
    assert.equal(answer.status, 404);
    assert.match(answer.body, /"http\.not_found"/u);
  }
});

void test("one failing connection doesn't make the working ones disconnected", () => {
  const words = (...list: string[]) => list.map((word) => ({ status: { word } }));
  const label = (...args: Parameters<typeof connectionsBadge>) => connectionsBadge(...args).label;
  assert.equal(label("disconnected", []), "Nothing connected yet");
  assert.equal(label("healthy", words("working")), "Connected");
  assert.equal(label("disconnected", words("working", "attention")), "Partly connected");
  assert.equal(label("degraded", words("waiting")), "Partly connected");
  assert.equal(label("disconnected", words("attention")), "Disconnected");
});
