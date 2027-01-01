import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { ApiError } from "../src/shared/web/admin.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { tapTab } from "./fixtures/tap-views.ts";

const failure = (body: string) => (JSON.parse(body) as { error: ApiError }).error;

void test("a save based on an older revision gets the record it lost to, and another conflict does not", async (t) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(t, database);
  for (const tapNumber of ["1", "2"])
    await admin.post("/admin/taps/create", { tapNumber, units: "us" });
  const { id } = database
    .prepare<[], { id: string }>("SELECT id FROM taps WHERE tap_number = 1")
    .get()!;
  const path = `/api/admin/taps/${id}/actions/update`;
  const { identity } = (await tapTab(admin, id, "identity")).tap;
  const first = await admin.api("POST", path, { updatedAt: identity.updatedAt, name: "Porch" });
  assert.equal(first.status, 200, first.body);
  const { revision } = JSON.parse(first.body) as { revision: string };

  const lost = await admin.api("POST", path, { updatedAt: identity.updatedAt, name: "Patio" });
  assert.equal(lost.status, 409);
  assert.deepEqual(failure(lost.body).current, {
    tapNumber: 1,
    name: "Porch",
    enabled: true,
    gasType: null,
    notes: null,
    servingPressureKpa: null,
    lineLengthMm: null,
    lineDiameterMm: null,
    updatedAt: revision,
  });
  assert.equal(failure(lost.body).revision, revision);

  const taken = await admin.api("POST", path, {
    updatedAt: revision,
    tapNumber: "2",
    enabled: "true",
    units: "us",
    acknowledgeTelemetryEndpointImpact: "true",
  });
  assert.equal(taken.status, 409);
  assert.equal(failure(taken.body).revision, undefined);

  const staleRetire = await admin.api("POST", `/api/admin/taps/${id}/actions/retire`, {
    updatedAt: identity.updatedAt,
  });
  assert.equal(staleRetire.status, 409);
  assert.equal(failure(staleRetire.body).revision, revision);
});

void test("a refused value names its field and its rule", async (t) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(t, database);
  const refused = await admin.api("POST", "/api/admin/taps/actions/create", {
    tapNumber: "1",
    lineLengthMm: "-1",
    units: "metric",
  });
  assert.equal(refused.status, 400);
  assert.match(failure(refused.body).fields!.lineLengthMm!, /^This must be /u);
  // A rule that is a sentence of its own stays as it is.
  const { beverage } = createBeverageService(database).createCustomBeverage({
    name: "Porter",
    beverageType: "beer",
  });
  const judging = await admin.refused("/api/admin/tasting-parties/actions/start", {
    id: randomUUID(),
    beverage: beverage.id,
    fill: "",
    structured: "1",
    format: "beer",
    styleId: "20A",
    serving: "",
  });
  assert.equal(judging.fields?.serving, "Choose a serving format.");
});

void test("a refused Add Tap from an older page leads to the new page with the reason", async (t) => {
  const admin = await adminApp(t, openDatabase(":memory:"));
  assert.match(
    await admin.postForm("/admin/taps/create", { tapNumber: "1", units: "us" }),
    /^\/admin\/taps\?notice=/u,
  );
  const location = await admin.postForm("/admin/taps/create", { tapNumber: "1", units: "us" });
  assert.match(location, /^\/admin\/taps\/new\?error=Tap%201%20already%20exists/u);
});

void test("the menu's former link pages lead to their sections", async (t) => {
  const admin = await adminApp(t, openDatabase(":memory:"));
  assert.equal(await admin.redirect("/admin/sections/taps"), "/admin/taps");
  assert.equal(await admin.redirect("/admin/sections/beers"), "/admin/beverages");
  assert.equal(await admin.redirect("/admin/sections/display"), "/admin/display");
});

void test("a one-time action that is sent again answers as it did the first time", async (t) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(t, database);
  await admin.post("/admin/taps/create", { tapNumber: "1", units: "us" });
  const { id } = database.prepare<[], { id: string }>("SELECT id FROM taps").get()!;
  const { identity } = (await tapTab(admin, id, "identity")).tap;
  const key = { "idempotency-key": randomUUID() };
  const retire = () =>
    admin.api(
      "POST",
      `/api/admin/taps/${id}/actions/retire`,
      { updatedAt: identity.updatedAt },
      key,
    );
  const first = await retire();
  assert.equal(first.status, 200, first.body);
  assert.deepEqual(await retire(), first);
});
