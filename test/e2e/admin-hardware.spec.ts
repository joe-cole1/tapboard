/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";
import type { SystemView } from "../../src/shared/web/admin-system.ts";
import {
  addEquipment,
  enterSimulation,
  logOut,
  resetSimulation,
  saveLive,
  secondDevice,
  signIn,
  unlock,
  waitForAdminView,
  holdLiveSignal,
} from "./helpers.ts";

// Equipment, System, Activity log and Simulation in the console.

/** Leaves half-typed forms behind without asking. */
const leaveFreely = (page: Page) => page.on("dialog", (dialog) => void dialog.accept());

async function removeEquipment(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.locator("summary", { hasText: "Remove Equipment" }).click();
  await page.getByRole("button", { name: "Remove Equipment" }).click();
  await expect(page).toHaveURL(/\/admin\/equipment$/u);
  await expect(page.getByText("Equipment removed.")).toBeVisible();
}

test("Hardware & Settings opens into its pages, which name themselves", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sections/hardware");
  const menu = page.getByRole("navigation", { name: "Admin sections" });
  for (const [label, path, title, main] of [
    // Equipment opens at its Kegs.
    ["Equipment", "/admin/keg-room/kegs", "Kegs", 1],
    ["System", "/admin/system", "System", 0],
    ["Activity log", "/admin/logs", "Activity log", 0],
    ["Sandbox", "/admin/simulator", "Simulation", 0],
  ] as const) {
    await menu.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`, "u"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page).toHaveTitle(`${title} · Tapboard`);
    await expect(menu.getByRole("link", { name: label, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.locator("main .button--primary")).toHaveCount(main);
    // Log out never looks like the page's main action.
    await expect(page.getByRole("button", { name: "Log out", exact: true })).toHaveClass(
      /button--secondary/u,
    );
  }
  await page.goto("/admin/keg-room/kegs");
  await page.getByRole("link", { name: "Other equipment", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/equipment$/u);
  await expect(page.locator("main .button--primary")).toHaveCount(1);
  for (const [path, title] of [
    ["/admin/equipment", "Equipment"],
    ["/admin/equipment/new", "Add Equipment · Equipment"],
    ["/admin/logs/sessions", "Admin sessions · Activity log"],
    ["/admin/logs/retention", "Retention · Activity log"],
  ] as const) {
    await page.goto(path);
    await waitForAdminView(page);
    await expect(page).toHaveTitle(`${title} · Tapboard`);
  }
});

test("Equipment details save by themselves, Undo takes a save back, and two devices agree", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  leaveFreely(page);
  const signal = await holdLiveSignal(page);
  const { path } = await addEquipment(page, "Cellar <i>fridge</i>");
  const other = await secondDevice(browser);
  try {
    const name = page.getByLabel("Name", { exact: true });
    await name.fill("Cellar fridge");
    await name.blur();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cellar fridge");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cellar <i>fridge</i>");

    // Another device's change arrives with the stream's next heartbeat, and leaves an edit alone.
    await other.goto(path);
    const theirs = other.getByLabel("Name", { exact: true });
    await expect(theirs).toBeVisible();
    await name.fill("Mine, half-typed");
    await theirs.fill("Theirs");
    await theirs.blur();
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("Theirs");
    await signal();
    await expect(
      page.getByRole("alert").filter({ hasText: "changed on another device" }),
    ).toContainText("Theirs", { timeout: 25_000 });
    await expect(name).toHaveValue("Mine, half-typed");
  } finally {
    await removeEquipment(page, path);
    await other.context().close();
  }
});

test("an edit survives a lock, but a PIN never does", async ({ page }) => {
  await signIn(page);
  leaveFreely(page);
  await page.goto("/admin/equipment/new");
  await page.getByLabel("Name").fill("Half-typed keezer");
  await page.getByLabel("Kind").selectOption({ label: "CO₂ tank" });
  await logOut(page);
  await unlock(page);
  await expect(page.getByLabel("Name")).toHaveValue("Half-typed keezer");
  await expect(page.getByLabel("Kind")).toHaveValue("co2_tank");

  await page.goto("/admin/system");
  const labels = ["Current PIN", "New PIN", "Confirm new PIN"];
  for (const label of labels) await page.getByLabel(label, { exact: true }).fill("1234");
  await logOut(page);
  await unlock(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("System");
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveValue("");
  // Nothing else was typed, so only the page can say that the PIN is gone.
  const dropped = page.getByText(/The lock removed the password, key or PIN/u);
  await expect(dropped).toBeVisible();
  await page.getByLabel("Current PIN", { exact: true }).fill("1");
  await expect(dropped).toHaveCount(0);
});

test("an edit survives a lock after another device changed the units", async ({
  page,
  browser,
}) => {
  await signIn(page);
  leaveFreely(page);
  const other = await secondDevice(browser);
  await other.goto("/admin/system");
  const form = other.locator('form[action$="/system/actions/units"]');
  const choose = async (units: string) => {
    await form.getByLabel("Units").selectOption(units);
    await saveLive(form, "Save units and time zone");
  };
  await expect(form.getByLabel("Units")).toHaveValue("us");
  try {
    await page.goto("/admin/keg-room/kegs");
    await page
      .getByRole("link", { name: /^Open /u })
      .first()
      .click();
    await expect(page.getByLabel(/^Capacity \(gal/u)).toBeVisible();
    await choose("metric");
    await expect(page.getByLabel(/^Capacity \(L/u)).toBeVisible({ timeout: 15_000 });
    // The units belong to this field's form, and it saves only once the field is left.
    const number = page.getByLabel("Keg number", { exact: true });
    await number.fill("4321");
    await logOut(page);
    await unlock(page);
    await expect(number).toHaveValue("4321");
  } finally {
    await choose("us");
    await other.context().close();
  }
});

test("empty lists say so, and a wrong address shows the way back", async ({ page }) => {
  await signIn(page);
  await page.route("**/equipment/views/list", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...((await response.json()) as object), equipment: [] },
    });
  });
  await page.goto("/admin/equipment");
  await expect(page.getByText("No Equipment yet.")).toBeVisible();
  await page.route("**/logs/views/activity*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...((await response.json()) as object), items: [], olderHref: null },
    });
  });
  await page.goto("/admin/logs?category=integration");
  await expect(page.getByText("No activity matches this view.")).toBeVisible();
  const missing = await page.goto("/admin/equipment/0b7f3c2e-1111-4222-8333-444455556666");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Home" })).toBeVisible();
});

test("changing the PIN says what is wrong, then signs out every open page", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  leaveFreely(page);
  const other = await secondDevice(browser);
  await other.goto("/admin/system");
  await expect(other.getByRole("heading", { level: 1 })).toHaveText("System");
  const change = async (current: string, next: string, confirm = next) => {
    await page.goto("/admin/system");
    await page.getByLabel("Current PIN").fill(current);
    await page.getByLabel("New PIN", { exact: true }).fill(next);
    await page.getByLabel("Confirm new PIN").fill(confirm);
    await page.getByRole("button", { name: "Change PIN and sign out everywhere" }).click();
  };
  const refusal = page.getByRole("alert");
  await change("1234", "5678", "5679");
  await expect(refusal.filter({ hasText: "The new PINs must match" }).first()).toBeVisible();
  await change("4321", "5678");
  await expect(refusal.filter({ hasText: "The current PIN is wrong" }).first()).toBeVisible();
  const bodies: string[] = [];
  page.on("request", (request) => void bodies.push(request.url()));
  let pin = "1234";
  try {
    await change("1234", "5678");
    await expect(page).toHaveURL(/\/admin\/login/u);
    pin = "5678";
    await expect(page.getByText("PIN changed. Sign in again.")).toBeVisible();
    expect(bodies.join("\n")).not.toMatch(/1234|5678/u);

    // A page that was open keeps its place behind the sign-in, and takes only the new PIN.
    const curtain = other.getByRole("dialog", { name: "Admin session locked" });
    await expect(curtain).toBeVisible({ timeout: 40_000 });
    await curtain.getByLabel("Admin PIN").fill("1234");
    await expect(curtain.getByRole("alert")).toBeVisible();
    await curtain.getByLabel("Admin PIN").fill("5678");
    await expect(curtain).toHaveCount(0);
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("System");
  } finally {
    if (pin !== "1234") {
      await page.goto("/admin/login");
      await page.getByRole("textbox", { name: "Admin PIN" }).fill(pin);
      await expect(page).toHaveURL(/\/admin$/u);
      await change(pin, "1234");
      await expect(page).toHaveURL(/\/admin\/login/u);
    }
    await other.context().close();
  }
});

test("a page left open while Simulation turns on or off locks, follows it and never saves across", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const other = await secondDevice(browser);
  await other.goto("/admin/system");
  const own = other.getByText("These settings and numbers belong to the Simulation.");
  const serving = other.getByLabel("Default serving size (fl oz)");
  const live = await serving.inputValue();
  await expect(own).toHaveCount(0);
  try {
    await serving.fill("11");
    await enterSimulation(page);
    await unlock(other);
    await expect(own).toBeVisible();
    // What was typed for the real taproom never reaches the Simulation.
    await expect(serving).not.toHaveValue("11");
    await serving.fill("13");
    await resetSimulation(page);
    await unlock(other);
    await expect(own).toHaveCount(0);
    await expect(serving).toHaveValue(live);
    const view = await other.request.get("/api/admin/system/view");
    expect(((await view.json()) as SystemView).calculation.servingSize).toBe(live);
  } finally {
    await resetSimulation(page);
    await other.context().close();
  }
});

test("System says what each setting really does", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/system");
  const main = page.getByRole("main");
  // Only the longer "in any case" time waits; a longer idle time reaches signed-in browsers.
  await expect(main).toContainText(
    "A longer idle time applies the next time a browser is used, and a longer “in any case” time from the next sign-in.",
  );
  await expect(main).toContainText("Changing the PIN signs out every browser, including this one.");
});

test("Connections never shows an account, a key or a token", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/connections");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Connections");
  for (const secret of ["PRIVATE_BREWFATHER_API_KEY", "PRIVATE_BREWFATHER_USER", "tbk_"])
    await expect(page.locator("body")).not.toContainText(secret);
});
