import assert from "node:assert/strict";
import test from "node:test";

import { connectionsBadge } from "../src/features/web/admin/connection-presentation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";

/** The value a refused page's text field comes back with. */
const typed = (page: string, name: string): string | undefined =>
  new RegExp(`<input[^>]*name="${name}"[^>]*?value="([^"]*)"`, "u").exec(page)?.[1];
const chosen = (page: string, value: string): boolean =>
  new RegExp(`<option value="${value}" selected`, "u").test(page);

void test("a refused Add form comes back with everything typed, in the units it was typed in", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  await admin.post("/admin/taps/create", { tapNumber: "1", units: "us" });
  await admin.post("/admin/kegs/create", { kegNumber: "1", capacityMl: "5", units: "us" });

  const tap = await admin.submit("/admin/taps/create", {
    tapNumber: "1",
    name: 'Left "one"',
    enabled: "false",
    gasType: "Nitro",
    lineLengthMm: "3.5",
    units: "metric",
    notes: "By the window",
  });
  assert.equal(tap.status, 409);
  assert.match(tap.body, /role="alert">Tap 1 already exists\./u);
  assert.equal(typed(tap.body, "name"), "Left &quot;one&quot;");
  assert.equal(typed(tap.body, "gasType"), "Nitro");
  assert.equal(typed(tap.body, "lineLengthMm"), "3.5");
  assert.equal(typed(tap.body, "units"), "metric");
  assert.ok(chosen(tap.body, "false"));
  assert.match(tap.body, /By the window<\/textarea>/u);

  const keg = await admin.submit("/admin/kegs/create", {
    kegNumber: "1",
    label: "Dented",
    capacityMl: "2.5",
    currentTareG: "9",
    units: "us",
  });
  assert.equal(keg.status, 409);
  assert.match(keg.body, /already a Keg with this number/u);
  assert.deepEqual(
    ["kegNumber", "label", "capacityMl", "currentTareG"].map((name) => typed(keg.body, name)),
    ["1", "Dented", "2.5", "9"],
  );

  const beverage = await admin.submit("/admin/beverages/create", {
    name: "Typed Cider",
    beverageType: "cider",
    og: "3",
    srm: "exact",
    srmExact: "7.5",
    displayColorCustom: "true",
    displayColor: "#123456",
    description: "Crisp",
    malt: "2",
    recipeJson: '{"notes":"kept"}',
  });
  assert.equal(beverage.status, 400);
  assert.match(beverage.body, /role="alert">Original gravity must be between 0\.5 and 2\./u);
  assert.ok(chosen(beverage.body, "cider"));
  assert.deepEqual(
    ["name", "og", "srmExact", "displayColor", "malt"].map((name) => typed(beverage.body, name)),
    ["Typed Cider", "3", "7.5", "#123456", "2"],
  );
  assert.match(beverage.body, /name="displayColorCustom"[^>]*checked/u);
  assert.match(beverage.body, /Crisp<\/textarea>/u);
  assert.match(beverage.body, /kept/u);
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
