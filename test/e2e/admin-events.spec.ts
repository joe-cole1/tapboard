import { expect, test } from "@playwright/test";
import {
  createBeverageFixture,
  deleteBeverageFixture,
  fillSheet,
  logOut,
  signIn,
  submitSheet,
  unlock,
  waitForAdminView,
} from "./helpers.ts";

test("Tastings and BJCP Judging start separately and keep separate histories", async ({ page }) => {
  await signIn(page);
  const main = page.getByRole("main");
  const rail = page.getByRole("navigation", { name: "Admin sections" });

  await page.goto("/admin/tastings");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Tastings");
  const start = main.getByRole("form", { name: "Start" });
  await expect(start.getByRole("button")).toHaveText(["Start party", "Taste it yourself"]);
  // Nothing starts before a beverage is chosen.
  await start.getByRole("button", { name: "Start party" }).click();
  await expect(page).toHaveURL(/\/admin\/tastings$/u);
  const option = start.locator("option").filter({ hasText: "E2E Pale Ale" }).first();
  const beverage = (await option.getAttribute("value"))!;
  await start.getByLabel("Beverage").selectOption(beverage);
  await start.getByRole("button", { name: "Taste it yourself" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/beverages/${beverage}/taste$`, "u"));

  await page.goto("/admin/tastings");
  await main.getByRole("link", { name: "History" }).click();
  const find = main.getByRole("search", { name: "Find a tasting party" });
  await find.getByLabel("From").fill("2001-01-01");
  await find.getByLabel("Through").fill("2001-01-02");
  await find.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/from=2001-01-01&through=2001-01-02/u);
  await expect(find.getByLabel("From")).toHaveValue("2001-01-01");
  await expect(main.getByText("None match these filters.")).toBeVisible();
  await find.getByRole("link", { name: "Clear" }).click();
  await expect(page).toHaveURL(/\/admin\/tastings\/history$/u);

  await rail.getByRole("link", { name: "BJCP Judging", exact: true }).click();
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("BJCP Judging");
  await start.getByLabel("Beverage").selectOption(beverage);
  await start.getByRole("button", { name: "Start judging session" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/tasting-parties\\?beverage=${beverage}&structured=1$`, "u"),
  );

  // Addresses from when judging was part of Tastings.
  await page.goto("/admin/tastings/history?type=solo&status=approved");
  await expect(page).toHaveURL(/\/admin\/judging\/history\?type=solo&status=approved$/u);
  await expect(
    main.getByRole("search", { name: "Find BJCP judging" }).getByLabel("Judged by"),
  ).toHaveValue("solo");
});

test("an unfinished solo scoresheet survives a reload, a lock and leaving the page", async ({
  page,
}) => {
  await signIn(page);
  const name = "Unfinished Stout";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/tastings/solo/start?beverage=${id}`);
    await page.getByLabel("Judging style").selectOption("20A");
    await page.getByLabel("Entry number").fill("12");
    // A choice of style keeps what is typed about the entry.
    await page.getByLabel("Judging style").selectOption("20B");
    await expect(page).toHaveURL(/styleId=20B/u);
    await expect(page.getByLabel("Entry number")).toHaveValue("12");
    await page.getByLabel("Serving format").selectOption("Bottle");
    await page.getByRole("button", { name: "Start evaluation" }).click();
    await expect(page.getByText("Entry 12 · Beer · Bottle")).toBeVisible();

    const flavor = page.getByRole("slider", { name: "Flavor score" });
    const kept = page.getByText("What you filled in before is back. Submit it to save it.");
    await page.getByLabel("Display name").fill("Sam");
    await page.getByLabel("Bottle inspection (optional)").fill("Good fill level");
    await flavor.fill("14");
    await page.reload();
    await expect(kept).toBeVisible();
    await expect(flavor).toHaveValue("14");
    await expect(page.getByLabel("Display name")).toHaveValue("Sam");
    await expect(page.locator("[data-progress]")).toHaveText("14 / 50 · 1 of 5 scored");

    await page.getByRole("slider", { name: "Aroma score" }).fill("9");
    await logOut(page);
    await expect(page.getByText("Good fill level")).toHaveCount(0);
    await unlock(page);
    await expect(page.locator("[data-progress]")).toHaveText("23 / 50 · 2 of 5 scored");
    await expect(page.getByLabel("Bottle inspection (optional)")).toHaveValue("Good fill level");

    // The Solo page leads back to it.
    await page.goto("/admin/judging/solo");
    await page.getByRole("link", { name, exact: true }).click();
    await expect(flavor).toHaveValue("14");

    await fillSheet(page, "3");
    await page.getByText("Descriptors (optional)").click();
    await page.locator('select[name="descriptor.Roast"]').selectOption("Medium");
    await submitSheet(page);
    await expect(page).toHaveURL(/\/admin\/tastings\/solo\/[^/?]+$/u);
    await expect(page.getByText("Saved · 15 / 50 · Fair")).toBeVisible();
    // A saved sheet opens with every answer it has, or the next save would drop them.
    await expect(page.locator('select[name="descriptor.Roast"]')).toHaveValue("Medium");
    await page.goto("/admin/judging/solo");
    await waitForAdminView(page);
    await expect(page.getByRole("heading", { name: "Unfinished on this device" })).toHaveCount(0);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a solo scoresheet never replaces an open sheet, and a lost answer never saves it twice", async ({
  page,
  context,
}) => {
  // Two tabs take turns, and the browser slows the one behind.
  test.setTimeout(60_000);
  await signIn(page);
  const name = "Two Judges Porter";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/tastings/solo/start?beverage=${id}&format=beer&styleId=20A`);
    await page.getByRole("button", { name: "Start evaluation" }).click();
    await page.getByLabel("Display name").fill("Sam");
    await fillSheet(page, "2");
    // The save arrives, but its answer never does.
    await page.route("**/actions/save", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await submitSheet(page);
    await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
    await page.unroute("**/actions/save");
    // After a reload, the sheet is found saved, and nothing is left to submit.
    await page.reload();
    await expect(page.getByText("Saved · 10 / 50 · Problematic")).toBeVisible();
    await expect(page.getByText("kept on this device")).toHaveCount(0);

    const other = await context.newPage();
    await other.goto(page.url());
    await fillSheet(other, "3");
    await submitSheet(other);
    await expect(other.getByText("Saved · 15 / 50 · Fair")).toBeVisible();

    await fillSheet(page, "1");
    await submitSheet(page);
    await expect(page.getByText("Revision 2 was saved elsewhere.")).toBeVisible();
    // The refused sheet is still there after a reload.
    await page.reload();
    await expect(page.getByText("What you filled in before is back.")).toBeVisible();
    await expect(page.locator("[data-progress]")).toHaveText(
      "5 / 50 · 5 of 5 scored · Problematic",
    );
    // A third revision, so there is something to choose between again.
    await other.getByRole("slider", { name: "Aroma score" }).fill("4");
    await submitSheet(other);
    await expect(other.getByText("Saved · 16 / 50 · Fair")).toBeVisible();
    await submitSheet(page);
    await expect(page.getByText("Revision 3 was saved elsewhere.")).toBeVisible();
    await expect(page.locator("[data-progress]")).toHaveText(
      "5 / 50 · 5 of 5 scored · Problematic",
    );
    await page.getByRole("button", { name: "Save this one after it" }).click();
    await expect(page.getByText("Saved · 5 / 50 · Problematic")).toBeVisible();
    await expect(page.getByText("was saved elsewhere")).toHaveCount(0);

    // What is typed while a save is on its way is not part of it, and stays.
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/actions/save", async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    const feedback = page.locator('textarea[name="observation.overall"]');
    await feedback.fill("Sent.");
    await submitSheet(page);
    await feedback.fill("Sent. Typed later.");
    answer();
    await expect(page.getByText("Revision 5 · 5 / 50")).toBeAttached();
    await expect(feedback).toHaveValue("Sent. Typed later.");
    await expect(page.getByText("This sheet is kept on this device")).toBeVisible();
    await page.unroute("**/actions/save");
    await submitSheet(page);
    await expect(page.getByText("Revision 6 · 5 / 50")).toBeAttached();
    await expect(page.getByText("kept on this device")).toHaveCount(0);

    // Both sheets stay in the history, and an older one can only be read.
    await page.getByText("Revision history").click();
    await page.getByRole("link", { name: "Revision 2 · 15 / 50" }).click();
    await expect(page.getByText("Revision 2 · 15 / 50 · Fair")).toBeVisible();
    await expect(page.getByRole("slider")).toHaveCount(0);
    await page.getByRole("link", { name: "Open the latest revision" }).click();

    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("slider", { name: "Aroma score" }).fill("7");
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.locator("[data-progress]")).toHaveText(
      "5 / 50 · 5 of 5 scored · Problematic",
    );
    await page.reload();
    await expect(page.getByRole("slider", { name: "Aroma score" })).toHaveValue("1");
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a cleared judge profile leaves the device, and a save is found although its answer was lost", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const name = "Shared Tablet Schwarzbier";
  const id = await createBeverageFixture(page, { name });
  const stored = () => page.evaluate(() => JSON.stringify(localStorage));
  const PROFILE = /judge@home|TEST42|Ada/u;
  const withoutAnswer = async (press: () => Promise<void>) => {
    await page.route("**/actions/save", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await press();
    await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
    await page.unroute("**/actions/save");
  };
  try {
    await page.goto(`/admin/tastings/solo/start?beverage=${id}&format=beer&styleId=20A`);
    await page.getByRole("button", { name: "Start evaluation" }).click();
    const judge = page.getByLabel("Display name");
    await judge.fill("Ada");
    await page.getByText("Judge details (optional)", { exact: true }).click();
    await page.getByLabel("Email (optional)").fill("judge@home");
    await page.getByLabel("BJCP ID (optional)").fill("TEST42");
    await page.getByLabel("Remember my judge profile on this device").check();
    await fillSheet(page, "2");
    // The server refuses the address, so the sheet was sent once with the profile.
    await submitSheet(page);
    await expect(page.getByLabel("Email (optional)")).toHaveAttribute("aria-invalid", "true");
    expect(await stored()).toMatch(PROFILE);
    await page.getByRole("button", { name: "Clear saved judge profile" }).click();
    expect(await stored()).not.toMatch(PROFILE);

    await page.getByLabel("Email (optional)").fill("");
    await withoutAnswer(() => submitSheet(page));
    expect(await stored()).not.toMatch(PROFILE);
    await page.reload();
    await expect(page.getByText("Saved · 10 / 50 · Problematic")).toBeVisible();
    await expect(page.getByText("kept on this device")).toHaveCount(0);

    // Saving after another device's revision is found as well.
    const other = await context.newPage();
    await other.goto(page.url());
    await fillSheet(other, "3");
    await submitSheet(other);
    await expect(other.getByText("Saved · 15 / 50 · Fair")).toBeVisible();
    await fillSheet(page, "1");
    await submitSheet(page);
    await expect(page.getByText("Revision 2 was saved elsewhere.")).toBeVisible();
    await withoutAnswer(() => page.getByRole("button", { name: "Save this one after it" }).click());
    await page.reload();
    await expect(page.getByText("Saved · 5 / 50 · Problematic")).toBeVisible();
    await expect(page.getByText("kept on this device")).toHaveCount(0);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a solo scoresheet can be filled in while the browser refuses storage", async ({ page }) => {
  await signIn(page);
  const name = "No Storage Saison";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Storage is blocked.", "SecurityError");
        },
      });
    });
    await page.goto(`/admin/tastings/solo/start?beverage=${id}&format=beer&styleId=20A`);
    await page.getByLabel("Entry number").fill("7");
    await page.getByRole("button", { name: "Start evaluation" }).click();
    await expect(page.getByText("Entry 7 · Beer")).toBeVisible();
    await page.getByLabel("Display name").fill("Sam");
    await fillSheet(page, "3");
    await submitSheet(page);
    await expect(page.getByText("Saved · 15 / 50 · Fair")).toBeVisible();
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("an unfinished sheet from an older revision never replaces the newer unfinished one", async ({
  page,
  context,
}) => {
  await signIn(page);
  const name = "Two Tabs Tripel";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/tastings/solo/start?beverage=${id}&format=beer&styleId=20A`);
    await page.getByRole("button", { name: "Start evaluation" }).click();
    await page.getByLabel("Display name").fill("Sam");
    await fillSheet(page, "2");
    await submitSheet(page);
    await expect(page.getByText("Saved · 10 / 50 · Problematic")).toBeVisible();

    // One tab stays on revision 1. The other saves revision 2, and then both have a change.
    const other = await context.newPage();
    await other.goto(page.url());
    await fillSheet(other, "3");
    await submitSheet(other);
    await expect(other.getByText("Saved · 15 / 50 · Fair")).toBeVisible();
    await page.getByRole("slider", { name: "Aroma score" }).fill("1");
    const aroma = other.getByRole("slider", { name: "Aroma score" });
    await aroma.fill("8");

    await other.reload();
    await expect(other.getByText("What you filled in before is back.")).toBeVisible();
    await expect(aroma).toHaveValue("8");
    // Saving or discarding the newer one settles the older one too. It never comes back over it.
    other.on("dialog", (dialog) => void dialog.accept());
    await other.getByRole("button", { name: "Discard" }).click();
    await expect(aroma).toHaveValue("3");
    await page.getByRole("slider", { name: "Aroma score" }).fill("2");
    await aroma.fill("8");
    await submitSheet(other);
    await expect(other.getByText("Saved · 20 / 50 · Fair")).toBeVisible();
    await expect(aroma).toHaveValue("8");
    await other.reload();
    await expect(other.getByText("Saved · 20 / 50 · Fair")).toBeVisible();
    await expect(aroma).toHaveValue("8");
    await expect(other.getByText("What you filled in before is back.")).toHaveCount(0);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});
