import assert from "node:assert/strict";
import test from "node:test";

import { connectionsBadge } from "../src/features/web/admin/connection-presentation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";

void test("a refused Add form leads back to its page with the reason, and names the field", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  await admin.post("/admin/kegs/create", { kegNumber: "1", capacityMl: "5", units: "us" });

  // An older page's form post leads to the Add page with the reason. The page's own form keeps what
  // was typed, which admin-kegs.spec.ts and admin-beverage-pages.spec.ts cover.
  const typedKeg = {
    kegNumber: "1",
    label: "Dented",
    capacityMl: "2.5",
    currentTareG: "9",
    units: "us",
  };
  assert.equal(
    decodeURIComponent(await admin.postForm("/admin/kegs/create", typedKeg)),
    "/admin/keg-room/kegs/new?error=There is already a Keg with this number.",
  );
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
  assert.equal(
    decodeURIComponent(await admin.postForm("/admin/beverages/create", typedBeverage)),
    "/admin/beverages/new?error=Original gravity must be between 0.5 and 2.",
  );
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
  const forged = await admin.submit("/admin/taps/create", {
    _csrf: "wrong",
    tapNumber: "1",
    name: "Forged",
    units: "us",
  });
  assert.equal(forged.status, 303);
  assert.doesNotMatch(forged.body, /Forged/u);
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
