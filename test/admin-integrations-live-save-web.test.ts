import assert from "node:assert/strict";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  addConnection,
  connectionPage,
  connectionRevision,
  saveConnection,
  statusOf,
} from "./fixtures/connection-views.ts";

const SECRET_KEY = Buffer.alloc(32, 7).toString("base64url");
const ENDPOINT = "https://hooks.example.invalid/private-path-sentinel";

void test("a destination's settings and switches save live, and a secret header without a value stops it", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database, { secretKey: SECRET_KEY });
  const page = await addConnection(admin, "webhook", {
    label: "Receiver",
    webhookUrl: ENDPOINT,
    enabled: "on",
    subscription_pour_completed: "on",
  });
  const view = () => connectionPage(admin, page);
  const save = (action: string, values: Record<string, string>) =>
    saveConnection(admin, page, action, values);
  assert.doesNotMatch(JSON.stringify(await view()), /private-path-sentinel/u);
  assert.equal((await view()).destination!.isRequired, false);

  const saved = await save("settings", {
    label: "Renamed receiver",
    subscription_fill_assigned: "true",
    subscription_pour_completed: "false",
    allowPrivateNetwork: "false",
  });
  assert.deepEqual([saved.status, saved.path], [200, page]);
  assert.equal(saved.raw.includes("private-path-sentinel"), false);
  const renamed = await view();
  assert.equal(renamed.name, "Renamed receiver");
  assert.equal(saved.revision, renamed.destination!.revision);
  assert.deepEqual(
    renamed.destination!.events.filter(({ checked }) => checked).map(({ name }) => name),
    ["subscription_fill_assigned"],
  );
  assert.equal(renamed.destination!.allowPrivateNetwork, false);

  const invalid = await save("settings", { label: "" });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.fields?.label);

  assert.equal((await save("enabled", { enabled: "false" })).said, "Turned off.");
  assert.equal(await statusOf(admin, page), "Off: Turned off.");
  assert.equal((await save("enabled", { enabled: "true" })).said, "Turned on.");
  assert.equal(
    (await view()).statusNote,
    "Nothing sent yet.",
    "and the page says so without a reload",
  );
  const maybe = await save("enabled", { enabled: "maybe" });
  assert.equal(maybe.status, 400);
  assert.equal((await view()).power!.isOn, true);

  assert.equal((await save("required", { required: "true" })).status, 200);
  assert.equal((await view()).destination!.isRequired, true);

  // A secret header with no value yet pauses delivery, and the switch says why it can't resume.
  assert.equal((await save("headers", { secret_header_0_name: "Authorization" })).status, 200);
  const blocked = await save("enabled", { enabled: "true" });
  assert.notEqual(blocked.status, 200);
  assert.match(blocked.said, /secret header requires a value/u);

  assert.equal(
    (await save("endpoint", { url: "https://hooks.example.invalid/second" })).status,
    200,
  );
  assert.equal((await save("required", { required: "false" })).status, 200);
  assert.equal((await view()).destination!.isRequired, false);
});

void test("a save from an outdated page changes nothing, on every form of a destination", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database, { secretKey: SECRET_KEY });
  const page = await addConnection(admin, "webhook", {
    label: "Receiver",
    webhookUrl: ENDPOINT,
    static_header_0_name: "X-Kept",
    static_header_0_value: "yes",
    secret_header_0_name: "X-Key",
    secret_header_0_value: "PRIVATE-HEADER",
  });
  const { revision } = (await connectionPage(admin, page)).destination!;
  await saveConnection(admin, page, "settings", { label: "Newer" });
  const now = (await connectionPage(admin, page)).destination!.revision;
  for (const [action, values] of [
    ["settings", { label: "Old page" }],
    ["endpoint", { url: "https://elsewhere.example.invalid/hook" }],
    ["headers", { static_header_0_name: "X-Old", static_header_0_value: "page" }],
    ["enabled", { enabled: "true" }],
    ["required", { required: "true" }],
  ] as const) {
    const refused = await act(admin, `${page}/${action}`, { updatedAt: revision, ...values });
    assert.equal(refused.status, 409, action);
    const { error } = JSON.parse(refused.raw) as {
      error: { revision: string; current: Record<string, unknown> };
    };
    assert.equal(error.revision, now, action);
    if (action === "endpoint" || action === "headers") {
      assert.equal(error.current.label, "Newer", action);
      assert.deepEqual(error.current.staticHeaders, [{ name: "X-Kept", value: "yes" }], action);
      assert.deepEqual(error.current.secretHeaders, ["X-Key"], action);
    }
    assert.equal(refused.raw.includes("PRIVATE") || refused.raw.includes(ENDPOINT), false, action);
  }
  const { name, power, destination } = await connectionPage(admin, page);
  assert.deepEqual(
    [name, power!.isOn, destination!.isRequired, destination!.staticHeaders],
    ["Newer", false, false, [{ name: "X-Kept", value: "yes" }]],
  );
});

void test("Brewfather: the switch saves live and the account form keeps it", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const status = () => createBeverageService(database).getBrewfatherStatus().account;
  const page = "/admin/connections/default";
  const account = (userId: string) =>
    act(admin, "/admin/connections/brewfather/account", {
      userId,
      updatedAt: status()?.updatedAt ?? "",
    });

  assert.equal(
    (await act(admin, `${page}/enabled`, { enabled: "true", updatedAt: "" })).status,
    404,
    "there is no account to switch yet",
  );

  const added = await account("brewer-one");
  assert.deepEqual([added.status, added.path], [200, page]);
  assert.equal(status()?.enabled, true);
  const view = await connectionPage(admin, page);
  assert.equal(view.power?.isOn, true);
  assert.equal(JSON.stringify(view).includes("brewer-one"), false, "the User ID is never shown");

  assert.equal((await saveConnection(admin, page, "enabled", { enabled: "false" })).status, 200);
  assert.equal(await statusOf(admin, page), "Off: Turned off.");
  assert.equal(status()?.enabled, false);
  assert.equal((await saveConnection(admin, page, "enabled", { enabled: "maybe" })).status, 400);

  // Saving the account again keeps sync off.
  assert.equal((await account("brewer-two")).status, 200);
  assert.equal(status()?.userId, "brewer-two");
  assert.equal(status()?.enabled, false);
});

void test("Brewfather: the account form and the switch keep the batch statuses, which save live", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const beverages = () => createBeverageService(database);
  const saved = () => beverages().getBrewfatherStatus().account?.discoveryStatuses;
  const page = "/admin/connections/default";

  beverages().setBrewfatherAccount({ userId: "brewer-one" });
  beverages().setBrewfatherDiscoveryStatuses(["Fermenting"]);
  // Once there is an account, its add page leads to it.
  assert.deepEqual(JSON.parse(await admin.get("/api/admin/connections/views/new/brewfather")), {
    moved: page,
  });

  const changed = await act(admin, "/admin/connections/brewfather/account", {
    userId: "brewer-two",
    updatedAt: await connectionRevision(admin, page, "account"),
  });
  assert.equal(changed.status, 200, changed.said);
  assert.deepEqual(saved(), ["Fermenting"]);
  await saveConnection(admin, page, "enabled", { enabled: "false" });
  assert.deepEqual(saved(), ["Fermenting"]);
  assert.equal(beverages().getBrewfatherStatus().account?.enabled, false);

  const statuses = async () => {
    const { brewfather } = await connectionPage(admin, page);
    return {
      revision: brewfather!.revision,
      checked: brewfather!.statuses.filter(({ checked }) => checked).map(({ label }) => label),
    };
  };
  assert.deepEqual((await statuses()).checked, ["Fermenting"]);
  const old = (await statuses()).revision;
  const save = (values: Record<string, string>, updatedAt: string) =>
    act(admin, "/admin/connections/brewfather/discovery-statuses", { updatedAt, ...values });
  const updated = await save({ status_brewing: "true", status_conditioning: "true" }, old);
  assert.equal(updated.status, 200, updated.said);
  assert.deepEqual(saved(), ["Brewing", "Conditioning"]);
  const stale = await save({ status_archived: "true" }, old);
  assert.equal(stale.status, 409);
  assert.deepEqual(saved(), ["Brewing", "Conditioning"]);

  // An empty selection is a choice too.
  assert.equal((await save({}, (await statuses()).revision)).status, 200);
  assert.deepEqual(saved(), []);
});
