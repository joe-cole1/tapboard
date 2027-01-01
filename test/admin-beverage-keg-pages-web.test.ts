import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import type { ApiError } from "../src/shared/web/admin.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { keg as kegPage, kegList } from "./fixtures/keg-room-views.ts";
import { beverageTab, newBeverage } from "./fixtures/beverage-views.ts";

function services(database: DatabaseConnection) {
  return {
    beverages: createBeverageService(database),
    kegs: createKegService(database),
    fills: createFillService(database),
  };
}

/** A Brewfather-linked Beverage from a cached candidate; no API key, so nothing syncs. */
function linkedBeverage(database: DatabaseConnection) {
  const beverages = createBeverageService(database);
  beverages.setBrewfatherAccount({ userId: "linked-user" });
  database
    .prepare(
      `INSERT INTO brewfather_candidate_cache
       (id, account_id, source_batch_id, batch_name, status, raw_summary_json,
        summary_fingerprint, synced_at)
       VALUES (?, 'default', ?, ?, 'Completed', ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      "linked-batch",
      "Linked Lager",
      '{"beverageType":"beer"}',
      "l".repeat(64),
      "2026-11-01T00:00:00.000Z",
    );
  return beverages.linkBrewfatherCandidate({ sourceBatchId: "linked-batch" });
}

/** The `<section>` whose heading has this id, or "" when the page has none. */
void test("the Beverage page is six link tabs, and each form returns to its own tab", async (context) => {
  const database = openDatabase(":memory:");
  const { beverages, kegs } = services(database);
  const beer = beverages.createCustomBeverage({ name: "Tabbed Pale", srm: 4 });
  kegs.createKeg({ kegNumber: 1, capacityMl: 19_000 });
  const admin = await adminApp(context, database);
  const id = beer.beverage.id;
  const base = `/admin/beverages/${id}`;

  const tabs = [
    ["", "Info"],
    ["/presentation", "Presentation"],
    ["/usage", "Current usage"],
    ["/recipe", "Recipe"],
    ["/flavor", "Flavor"],
    ["/delete", "Delete"],
  ] as const;
  for (const [path, label] of tabs) {
    const view = await beverageTab(admin, id, path === "" ? "info" : (path.slice(1) as "usage"));
    assert.deepEqual(
      view.tabs.items.map((tab) => [tab.href, tab.label, tab.current]),
      tabs.map(([href, name]) => [`${base}${href}`, name, name === label]),
    );
    assert.equal(view.header.title, "Tabbed Pale");
  }

  // Presentation holds the colour picker. admin-beverage-pages.spec.ts reads each tab's fields.
  const { colourPicker } = await beverageTab(admin, id, "presentation");
  assert.deepEqual(
    colourPicker.swatches.filter(({ selected }) => selected).map(({ value }) => value),
    ["4"],
  );
  assert.equal(colourPicker.colourOverridden, false);
  assert.equal(colourPicker.colourLabels.inherited, "Matches SRM");

  const back = (location: string, tab: string) =>
    assert.match(location, new RegExp(`^${base}${tab}\\?notice=`, "u"), tab);
  back(await admin.post(`${base}/update`, { name: "Tabbed Pale", abv: "5.1" }), "");
  back(await admin.post(`${base}/update`, { description: "Hazy." }), "/presentation");
  back(await admin.post(`${base}/update`, { srm: "exact", srmExact: "7.5" }), "/presentation");
  back(await admin.post(`${base}/update`, { displayColor: "" }), "/presentation");
  back(await admin.post(`${base}/recipe`, { recipeJson: "" }), "/recipe");
  assert.ok((await admin.refused(`${base}/create-fill`, { kegId: "" })).fields?.kegId);
  // A deletion that names another beverage is refused; a deletion goes back to the list.
  const updatedAt = beverages.getBeverage(id).beverage.updatedAt;
  await admin.refused(`${base}/delete`, { updatedAt, confirmationName: "Wrong" });
  assert.equal(beverages.getBeverage(id).beverage.updatedAt, updatedAt);
  assert.match(
    await admin.post(`${base}/delete`, { updatedAt, confirmationName: "Tabbed Pale" }),
    /^\/admin\/beverages\?notice=/u,
  );

  // Unlinking a Brewfather beverage returns to its Info tab.
  const linked = linkedBeverage(database);
  assert.match(
    await admin.post(`/admin/beverages/${linked.beverage.id}/unlink`, {
      updatedAt: linked.beverage.updatedAt,
    }),
    new RegExp(`^/admin/beverages/${linked.beverage.id}\\?notice=`, "u"),
  );
});

void test("Beverage settings save live: identity, the colour picker, and the recipe", async (context) => {
  const database = openDatabase(":memory:");
  const { beverages } = services(database);
  const beer = beverages.createCustomBeverage({
    name: "Live Amber",
    srm: 12,
    fillGlass: "tulip_glass",
    description: "Kept",
  });
  const admin = await adminApp(context, database);
  const id = beer.beverage.id;
  const path = (action: string) => `/admin/beverages/${id}/${action}`;
  const revision = () => beverages.getBeverage(id).beverage.updatedAt;
  const effective = () => beverages.getBeverage(id).effectivePresentation;

  // Info saves its own fields; the rest of the Beverage stays as it is.
  const identity = await admin.act(path("update"), {
    updatedAt: revision(),
    name: "Live Amber Ale",
    abv: "5.6",
  });
  assert.equal(identity.status, 200);
  assert.equal(identity.body.revision, revision());
  assert.equal(effective().name, "Live Amber Ale");
  assert.equal(effective().srm, 12);
  assert.equal(effective().description, "Kept");
  // A value the service rejects comes back against its field.
  const invalid = await admin.refused(path("update"), { updatedAt: revision(), abv: "500" });
  assert.equal(invalid.status, 400);
  assert.ok(Object.hasOwn(invalid.fields ?? {}, "abv"));

  // A swatch posts its number; "Exact value" posts the number field, read only then.
  const swatch = await admin.act(path("update"), {
    updatedAt: revision(),
    srm: "20",
    srmExact: "99",
  });
  assert.equal(swatch.status, 200);
  assert.equal(effective().srm, 20);
  const picker = async () => (await beverageTab(admin, id, "presentation")).colourPicker;
  const chosen = ({ swatches }: Awaited<ReturnType<typeof picker>>) =>
    swatches.filter(({ selected }) => selected).map(({ value }) => value);
  const swatched = await picker();
  assert.deepEqual(chosen(swatched), ["20"]);
  assert.equal(swatched.colour, "#530C00");
  assert.equal(swatched.colourOverridden, false);
  const exact = await admin.act(path("update"), {
    updatedAt: revision(),
    srm: "exact",
    srmExact: "7.5",
  });
  assert.equal(exact.status, 200);
  assert.equal(effective().srm, 7.5);
  assert.equal((await picker()).exactSelected, true);

  // A picked colour overrides SRM until the reset clears it. Neither touches the glass.
  const picked = await admin.act(path("update"), {
    updatedAt: revision(),
    displayColor: "#123abc",
  });
  assert.equal(picked.status, 200);
  assert.equal(effective().displayColor, "#123abc");
  assert.equal((await picker()).colourOverridden, true);
  const reset = await admin.act(path("update"), { updatedAt: revision(), displayColor: "" });
  assert.equal(reset.status, 200);
  assert.equal(effective().displayColor, null);
  assert.equal((await picker()).colourOverridden, false);
  assert.equal(effective().fillGlass, "tulip_glass");

  // A stale revision is a conflict, never a silent overwrite.
  const stale = await admin.refused(path("update"), {
    updatedAt: "2000-01-01T00:00:00.000Z",
    displayColor: "#000000",
  });
  assert.equal(stale.status, 409);
  assert.equal(effective().displayColor, null);

  const staleName = await admin.refused(path("update"), {
    updatedAt: "2000-01-01T00:00:00.000Z",
    name: "Stale Name",
  });
  assert.match(staleName.message, /changed/u);
  assert.equal(effective().name, "Live Amber Ale");
  const staleRecipe = await admin.refused(path("recipe"), {
    updatedAt: "2000-01-01T00:00:00.000Z",
    recipeJson: '{"notes":"Stale"}',
  });
  assert.match(staleRecipe.message, /changed/u);
  assert.equal(beverages.getBeverage(id).customRecipe, undefined);

  // The custom recipe saves live, beyond the usual 16 KiB JSON limit, and rejects bad JSON.
  const recipe = {
    notes: "n".repeat(4_000),
    ingredients: Array.from({ length: 100 }, (_, index) => ({
      name: `Ingredient ${index} ${"x".repeat(140)}`,
      amount: index,
      unit: "g",
    })),
    steps: [],
  };
  const recipeJson = JSON.stringify(recipe);
  assert.ok(recipeJson.length > 16_384);
  const savedRecipe = await admin.act(path("recipe"), { updatedAt: revision(), recipeJson });
  assert.equal(savedRecipe.status, 200);
  assert.equal(beverages.getBeverage(id).customRecipe?.ingredients.length, 100);
  assert.equal(savedRecipe.body.revision, revision());
  const badRecipe = await admin.refused(path("recipe"), {
    updatedAt: revision(),
    recipeJson: "{",
  });
  assert.equal(badRecipe.status, 400);
  assert.equal(beverages.getBeverage(id).customRecipe?.ingredients.length, 100);
});

void test("a linked Beverage's colour picker overrides and resets Brewfather's SRM and colour", async (context) => {
  const database = openDatabase(":memory:");
  const linked = linkedBeverage(database);
  const beverages = createBeverageService(database);
  const admin = await adminApp(context, database);
  const id = linked.beverage.id;
  const path = `/admin/beverages/${id}/presentation`;
  const revision = () => beverages.getBeverage(id).beverage.updatedAt;
  const overrides = () => beverages.getBeverage(id).presentationOverrides;

  const { colourPicker, overrides: rows } = await beverageTab(admin, id, "presentation");
  assert.equal(colourPicker.colourLabels.inherited, "From Brewfather");
  assert.deepEqual([colourPicker.srmOverridden, colourPicker.colourOverridden], [false, false]);
  // The picker, not the overrides form, holds SRM and colour.
  const fields = (rows ?? []).map(({ field }): string => field);
  assert.ok(fields.includes("fillGlass"));
  assert.ok(!fields.includes("srm") && !fields.includes("displayColor"));

  // A swatch overrides SRM without a mode; the picker's reset posts the mode alone.
  const srm = await admin.act(path, { updatedAt: revision(), srm: "9" });
  assert.equal(srm.status, 200);
  assert.equal(overrides()?.overrideSrmPresent, true);
  assert.equal(overrides()?.srm, 9);
  assert.equal((await beverageTab(admin, id, "presentation")).colourPicker.srmOverridden, true);
  const colour = await admin.act(path, { updatedAt: revision(), displayColor: "#abcdef" });
  assert.equal(colour.status, 200);
  assert.equal(overrides()?.overrideDisplayColorPresent, true);
  // An empty exact SRM clears it for this beverage rather than reading as 0.
  const cleared = await admin.act(path, { updatedAt: revision(), srm: "exact", srmExact: "" });
  assert.equal(cleared.status, 200);
  assert.equal(overrides()?.overrideSrmPresent, true);
  assert.equal(overrides()?.srm, null);
  for (const field of ["srmMode", "displayColorMode"]) {
    const reset = await admin.act(path, { updatedAt: revision(), [field]: "inherit" });
    assert.equal(reset.status, 200, field);
  }
  assert.equal(overrides()?.overrideSrmPresent, false);
  assert.equal(overrides()?.overrideDisplayColorPresent, false);
  // None of these posts touched the Fill Glass override.
  assert.equal(overrides()?.overrideFillGlassPresent, false);

  // An empty number is refused, whoever sends it, rather than shown to guests as 0.
  for (const [field, value] of [
    ["abv", ""],
    ["ibu", " "],
    ["og", ""],
  ] as const) {
    const refused = await admin.api("POST", `/api/admin/beverages/${id}/actions/presentation`, {
      updatedAt: revision(),
      [`${field}Mode`]: "value",
      [field]: value,
    });
    assert.equal(refused.status, 400, field);
    const { error } = JSON.parse(refused.body) as { error: ApiError };
    assert.deepEqual(error.fields, { [field]: "Enter a number, or use another choice." });
  }
  assert.equal(overrides()?.overrideAbvPresent, false);

  // A stale revision is refused here too.
  const stale = await admin.refused(path, {
    updatedAt: "2000-01-01T00:00:00.000Z",
    nameMode: "value",
    name: "Stale Linked Override",
  });
  assert.match(stale.message, /changed/u);
  assert.equal(overrides()?.overrideNamePresent, false);
});

void test("New Beverage reads SRM from the swatches and a colour only when its switch is on", async (context) => {
  const database = openDatabase(":memory:");
  const { beverages } = services(database);
  const admin = await adminApp(context, database);
  const created = (name: string) =>
    beverages.listBeverages().find((item) => item.effectivePresentation.name === name)!
      .effectivePresentation;

  const { colourPicker } = await newBeverage(admin);
  assert.deepEqual([colourPicker.linked, colourPicker.exactSelected], [false, false]);
  assert.ok(colourPicker.swatches.every(({ selected }) => !selected));

  await admin.post("/admin/beverages/create", {
    name: "Swatch Stout",
    beverageType: "beer",
    srm: "40",
    displayColor: "#d97706",
  });
  assert.equal(created("Swatch Stout").srm, 40);
  assert.equal(created("Swatch Stout").displayColor, null);
  await admin.post("/admin/beverages/create", {
    name: "Painted Cider",
    beverageType: "cider",
    srm: "exact",
    srmExact: "",
    displayColorCustom: "true",
    displayColor: "#336699",
  });
  assert.equal(created("Painted Cider").srm, null);
  assert.equal(created("Painted Cider").displayColor, "#336699");
});

void test("Keg detail forms save live, return to the Keg, and keep a reason for the tare change", async (context) => {
  const database = openDatabase(":memory:");
  const { beverages, kegs, fills } = services(database);
  const keg = kegs.createKeg({ kegNumber: 4, label: "Old label", capacityMl: 19_000 });
  const empty = kegs.createKeg({ kegNumber: 5, capacityMl: 19_000 });
  fills.createFill({
    beverageId: beverages.createCustomBeverage({ name: "Kegged Kölsch" }).beverage.id,
    kegId: keg.id,
  });
  const admin = await adminApp(context, database);
  const page = `/admin/keg-room/kegs/${keg.id}`;
  const action = `/admin/kegs/${keg.id}/update`;
  const current = () => kegs.getKeg(keg.id);

  // Deletion is replaced by a linked blocker while Keg 4 holds an active fill. admin-kegs.spec.ts
  // reads the page's sections, and which of them are closed.
  const view = await kegPage(admin, keg.id);
  assert.equal(view.title, "Keg 4 — Old label");
  assert.equal(view.deletion.blockers.length, 1);
  assert.deepEqual((await kegPage(admin, empty.id)).deletion.blockers, []);
  assert.deepEqual([view.holds?.label, view.holds?.state], ["Kegged Kölsch", "Available"]);

  // The label saves on its own (it used to fail on a missing number).
  const labelled = await admin.post(action, { updatedAt: current().keg.updatedAt, label: "New" });
  assert.match(labelled, new RegExp(`^${page}\\?notice=`, "u"));
  assert.equal(current().keg.label, "New");
  assert.equal(current().keg.kegNumber, 4);
  assert.match(
    await admin.post(`/admin/kegs/${keg.id}/maintenance`, { maintenanceType: "Cleaned" }),
    new RegExp(`^${page}\\?notice=`, "u"),
  );
  const undeleted = await admin.refused(`/admin/kegs/${keg.id}/delete`, { confirmation: "wrong" });
  assert.equal(undeleted.status, 409);

  // Live: the details form saves its whole form and answers with the new revision.
  const details = await admin.act(action, {
    updatedAt: current().keg.updatedAt,
    units: "metric",
    kegNumber: "6",
    capacityMl: "20",
    isActive: "true",
  });
  assert.equal(details.status, 200);
  assert.equal(details.body.revision, current().keg.updatedAt);
  assert.equal(current().keg.kegNumber, 6);
  assert.equal(current().keg.capacityMl, 20_000);
  const taken = await admin.refused(action, {
    updatedAt: current().keg.updatedAt,
    kegNumber: "5",
  });
  assert.equal(taken.status, 409);

  // A reason alone changes nothing; it is recorded with the tare change, then clears.
  const before = current().keg.updatedAt;
  const reasonOnly = await admin.act(action, {
    units: "metric",
    updatedAt: before,
    currentTareG: String(current().keg.currentTareG / 1000),
    reason: "Weighed empty",
  });
  assert.equal(reasonOnly.status, 200);
  assert.equal(current().keg.updatedAt, before);
  const tare = await admin.act(action, {
    units: "metric",
    updatedAt: before,
    currentTareG: "4.3",
    reason: "Weighed empty",
  });
  assert.equal(tare.status, 200);
  assert.equal(current().keg.currentTareG, 4300);
  assert.equal(
    current().tareHistory.find((item) => item.newTareG === 4300)?.reason,
    "Weighed empty",
  );

  // The label keeps its revision check.
  const staleLabel = await admin.refused(action, {
    updatedAt: "2000-01-01T00:00:00.000Z",
    label: "Stale",
  });
  assert.equal(staleLabel.status, 409);

  // Kegs list: the corny keg icon, filled for the keg with a Fill and empty for the other.
  const { kegs: list } = await kegList(admin);
  const drawn = (id: string) => {
    const vessel = list.find((item) => item.id === id)?.vessel;
    return [vessel?.graphic.id, vessel?.fillPercent];
  };
  assert.deepEqual(drawn(keg.id), ["corny_keg", 100]);
  assert.deepEqual(drawn(empty.id), ["corny_keg", 0]);
});

void test("a Keg form that is behind another device's change saves nothing, whatever it changes", async (context) => {
  const database = openDatabase(":memory:");
  const { kegs } = services(database);
  const { id, updatedAt } = kegs.createKeg({ kegNumber: 4, capacityMl: 19_000 });
  const admin = await adminApp(context, database);
  const save = async (form: Record<string, string>) => {
    const { status, body } = await admin.api("POST", `/api/admin/kegs/${id}/actions/update`, form);
    return { status, body: JSON.parse(body) as { revision?: string; error?: ApiError } };
  };
  await new Promise((resolve) => setTimeout(resolve, 2));
  const label = await save({ updatedAt, label: "Dented" });
  assert.equal(label.status, 200);
  const { revision } = label.body;
  assert.notEqual(revision, updatedAt);
  for (const form of [
    { label: "Old" },
    { kegNumber: "5", capacityMl: "19", isActive: "true", units: "metric" },
    { kegNumber: "4", capacityMl: "19", isActive: "false", units: "metric" },
    { currentTareG: "4.1", reason: "", units: "metric" },
  ]) {
    const refused = await save({ updatedAt, ...form });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error?.code, "keg.changed");
    assert.equal(refused.body.error?.revision, revision, "the form learns what it lost to");
    assert.deepEqual(refused.body.error?.current, {
      kegNumber: 4,
      label: "Dented",
      capacityMl: 19_000,
      currentTareG: kegs.getKeg(id).keg.currentTareG,
      isActive: true,
      updatedAt: revision,
    });
  }
  const { keg } = kegs.getKeg(id);
  assert.deepEqual([keg.label, keg.kegNumber, keg.isActive], ["Dented", 4, true]);
  assert.equal(
    (await save({ updatedAt: revision!, currentTareG: "4.1", reason: "", units: "metric" })).status,
    200,
  );
  assert.equal(kegs.getKeg(id).keg.currentTareG, 4_100);
});
