/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  createBeverageFixture,
  deleteBeverageFixture,
  logOut,
  signIn,
  startGuestParty,
  unlock,
} from "./helpers.ts";

/** One guest's answers, from a browser of their own. */
async function answer(browser: Browser, link: string, choices: Record<string, string>) {
  const guest = await browser.newContext();
  try {
    expect((await guest.request.get(link)).ok()).toBe(true);
    const sent = await guest.request.post(`${link}/casual`, {
      headers: { origin: new URL(link).origin },
      data: { id: randomUUID(), beer: "1", ...choices },
    });
    expect(sent.status()).toBe(200);
  } finally {
    await guest.close();
  }
}

/** Goes through the steps of starting a tasting, and gives the guests' link. */
async function startTasting(page: Page, beverage: string): Promise<string> {
  await page.goto(`/admin/tasting-parties?beverage=${beverage}`);
  for (const next of ["Next: beverages", "Next: set up", "Next: what guests see", "Start tasting"])
    await page.getByRole("button", { name: next }).click();
  return page.getByLabel("Guest link", { exact: true }).inputValue();
}

const row = (page: Page) =>
  page.getByRole("region", { name: "Answers so far" }).getByRole("listitem");

test("two hosts run one tasting, and a result saved elsewhere never changes an open check", async ({
  page,
  browser,
  context,
}) => {
  await page.clock.install();
  await signIn(page);
  const name = "Two Hosts Tripel";
  const id = await createBeverageFixture(page, { name });
  try {
    const main = page.getByRole("main");
    await page.goto(`/admin/tasting-parties?beverage=${id}`);
    await expect(main.getByText("Step 1 of 4 · Who")).toBeVisible();
    await main.getByRole("button", { name: "Next: beverages" }).click();
    await expect(main.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(main.getByRole("checkbox", { name: new RegExp(`^${name}`, "u") })).toBeChecked();
    await expect(main.getByText("1 chosen")).toBeVisible();
    await main.getByRole("button", { name: "Next: set up" }).click();
    const days = main.getByLabel("Days", { exact: true });
    await expect(days).toHaveCount(0);
    await main.getByLabel("Guests can open their results").selectOption("days");
    await days.fill("7");
    await main.getByRole("button", { name: "Next: what guests see" }).click();
    // The browser's own Back goes one step back, with what was chosen.
    await page.goBack();
    await expect(days).toHaveValue("7");
    await main.getByRole("button", { name: "Next: what guests see" }).click();
    await main.getByRole("switch", { name: "Recipe hints" }).check();

    // The start arrives, but its answer never does. Trying again leads to the same tasting.
    await page.route("**/actions/start", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await main.getByRole("button", { name: "Start tasting" }).click();
    await expect(main.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
    await page.unroute("**/actions/start");
    await main.getByRole("button", { name: "Start tasting" }).click();
    await expect(main.getByRole("heading", { name: "Invite guests" })).toBeVisible();
    const link = await main.getByLabel("Guest link", { exact: true }).inputValue();
    const party = new URL(page.url()).pathname;

    const other = await context.newPage();
    await other.goto(party);
    await expect(row(other)).toContainText(name);
    // A switch saves as it changes, and the other host sees it.
    await expect(other.getByRole("switch", { name: "Recipe hints" })).toBeChecked();
    await main.getByRole("switch", { name: "Recipe hints" }).uncheck();
    for (const [index, body] of ["1", "1", "3", "3"].entries())
      await answer(browser, link, { body, ...(index < 3 ? { roast: "2" } : {}) });
    // Both pages follow the guests without a reload.
    await page.clock.runFor(5_000);
    for (const host of [page, other])
      await expect(row(host)).toContainText("4 of 4", { timeout: 15_000 });
    await expect(other.getByRole("switch", { name: "Recipe hints" })).not.toBeChecked();

    await other.getByRole("button", { name: "End tasting" }).click();
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("Check the result");
    await page.clock.runFor(5_000);
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Check the result", {
      timeout: 15_000,
    });
    await expect(page.getByLabel("Guest link", { exact: true })).toHaveCount(0);

    // Both check the same result. The other host saves while this one is still choosing.
    await expect(main.getByText("Medium is closest to the average.")).toBeVisible();
    await main.getByRole("button", { name: "Use Light instead for Body" }).click();
    await expect(main.getByText("You chose Light.")).toBeVisible();
    await other.getByRole("button", { name: "Use Medium-full instead for Body" }).click();
    await other.getByRole("button", { name: "Save result" }).click();
    const saved = { name: `Open tasting of ${name}` };
    await expect(other.getByRole("link", saved)).toBeVisible();
    const newer = main.getByText("Someone changed this tasting while you were checking it.");
    await page.clock.runFor(5_000);
    await expect(newer).toBeVisible({ timeout: 15_000 });
    await expect(main.getByText("You chose Light.")).toBeVisible();
    // Saving anyway is refused, and then the page shows what happened.
    await main.getByRole("button", { name: "Save result" }).click();
    await expect(main.getByRole("alert")).toBeVisible();
    await expect(newer).toHaveCount(0);
    await main.getByRole("link", saved).click();
    await expect(page).toHaveURL(new RegExp(`/admin/beverages/${id}/tastings/`, "u"));
    await expect(main.getByText("Medium-full").first()).toBeVisible();
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("the filled-in days start a tasting, and its beverage can still be tasted alone", async ({
  page,
}) => {
  await signIn(page);
  const name = "Shared Saison";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/tasting-parties?beverage=${id}&step=3`);
    await page.getByLabel("Guests can open their results").selectOption("days");
    await expect(page.getByLabel("Days", { exact: true })).toHaveValue("90");
    await page.getByRole("button", { name: "Next: what guests see" }).click();
    const starting = page.waitForRequest("**/actions/start");
    await page.getByRole("button", { name: "Start tasting" }).click();
    expect((await starting).postDataJSON()).toMatchObject({
      retention: "timed",
      retentionDays: "90",
    });
    await expect(page.getByLabel("Guest link", { exact: true })).toBeVisible();

    await page.goto("/admin/tasting-parties?step=2");
    const choice = { name: new RegExp(`^${name}`, "u") };
    await expect(page.getByRole("checkbox", choice)).toBeDisabled();
    await page.goto("/admin/tasting-parties?who=solo&step=2");
    await page.getByRole("radio", choice).check();
    await page.getByRole("button", { name: "Start tasting" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/beverages/${id}/taste$`, "u"));
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a tasting asks for answers only while it is on screen, and can end without saving", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const name = "Quiet Quad";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.clock.install();
    const link = await startTasting(page, id);
    let asked = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/status")) asked += 1;
    });
    const show = (isShown: boolean) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      }, !isShown);
    await page.clock.runFor(5_000);
    await expect.poll(() => asked).toBe(1);
    await show(false);
    await answer(browser, link, { body: "2" });
    await page.clock.runFor(30_000);
    expect(asked).toBe(1);
    await expect(row(page)).not.toContainText("1 of 1");
    // It catches up as soon as someone looks at it.
    await show(true);
    await expect(row(page)).toContainText("1 of 1");

    await page.getByRole("button", { name: "End tasting" }).click();
    // One answer is enough for a result.
    await expect(page.getByRole("button", { name: "Save result" })).toBeVisible();
    const leave = page.getByRole("button", { name: `Leave out ${name}` });
    await leave.click();
    await page.getByRole("button", { name: `Put back ${name}` }).click();
    await expect(page.getByRole("button", { name: "Save result" })).toBeVisible();
    await leave.click();
    await page.getByRole("button", { name: "Finish without saving" }).click();
    await expect(
      page.getByText("Left out, so nothing was saved for this beer.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save result" })).toHaveCount(0);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("the big screen follows the guests live, one beer at a time", async ({
  page,
  browser,
  context,
}) => {
  await page.clock.install();
  await signIn(page);
  const names = ["Presented Porter", "Second Saison"];
  const ids: string[] = [];
  for (const name of names) ids.push(await createBeverageFixture(page, { name }));
  try {
    const { link } = await startGuestParty(page, ids, { identity: "1", group: "1" });
    const party = new URL(page.url()).pathname;
    await page.getByRole("link", { name: "Open big screen" }).click();
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(names[0]!);
    await expect(page).toHaveTitle(new RegExp(`^${names[0]!} · `, "u"));
    // Nothing of Admin is around it.
    await expect(page.getByRole("navigation", { name: "Admin sections" })).toHaveCount(0);
    await expect(page.getByRole("banner")).toHaveCount(0);
    await expect(page.getByRole("img", { name: "QR code to join the tasting" })).toBeVisible();
    const mark = page.locator(".taste-mark");
    await expect(mark).toHaveCount(0);
    await answer(browser, link, { body: "1" });
    await answer(browser, link, { body: "3" });
    await page.clock.runFor(5_000);
    const body = page.locator(".taste-axis").filter({ hasText: "Body" });
    await expect(body).toContainText("Medium", { timeout: 15_000 });
    await expect(mark).toHaveCount(1);

    // The other beer has no answers yet. Going there keeps the page.
    const beers = page.getByRole("navigation", { name: "Beers of this tasting" });
    await page.evaluate(() => Object.assign(window, { isSamePage: true }));
    await beers.getByRole("link", { name: new RegExp(names[1]!, "u") }).click();
    await expect(heading).toHaveText(names[1]!);
    await expect(mark).toHaveCount(0);
    expect(await page.evaluate(() => "isSamePage" in window)).toBe(true);
    await beers.getByRole("link", { name: new RegExp(names[0]!, "u") }).click();

    // The host can hide the group from the screen and from the phones.
    await page.getByRole("switch", { name: "Live results" }).uncheck();
    await expect(mark).toHaveCount(0);
    const host = await context.newPage();
    await host.goto(party);
    await expect(host.getByRole("switch", { name: "Live results" })).not.toBeChecked();
    await host.getByRole("button", { name: "End tasting" }).click();
    await host.getByRole("button", { name: "Save result" }).click();
    await expect(host.getByRole("link", { name: `Open tasting of ${names[0]!}` })).toBeVisible();
    await page.clock.runFor(5_000);
    await expect(mark).toHaveCount(1, { timeout: 15_000 });
    await expect(page.getByRole("img", { name: "QR code to join the tasting" })).toHaveCount(0);

    // A session that ends hides the result until someone unlocks it.
    await logOut(page);
    await expect(mark).toHaveCount(0);
    await unlock(page);
    await expect(mark).toHaveCount(1);
    await page.getByRole("link", { name: "Close", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${party}$`, "u"));
    await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
  } finally {
    for (const [index, id] of ids.entries()) await deleteBeverageFixture(page, id, names[index]!);
  }
});

test("a judging session is set up by its style, and keeps what is typed about the entry", async ({
  page,
}) => {
  await signIn(page);
  const name = "Setup Saison";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/tasting-parties?beverage=${id}&structured=1`);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Start a judging session");
    // Nothing starts without a style, and its menu item is the one for judging.
    await expect(main.getByRole("button", { name: "Start judging session" })).toHaveCount(0);
    const menu = page.getByRole("navigation", { name: "Admin sections" });
    await expect(menu.locator('[aria-current="page"]')).toHaveText("BJCP Judging");
    await main.getByLabel("Judging style").selectOption("25B");
    await main.getByLabel("Entry number").fill("7");
    await main.getByLabel("Judging style").selectOption("26C");
    await expect(page).toHaveURL(/styleId=26C/u);
    await expect(main.getByLabel("Entry number")).toHaveValue("7");
    // The style that was chosen last also comes back after a lock.
    await logOut(page);
    await unlock(page);
    await expect(main.getByLabel("Judging style")).toHaveValue("26C");
    await expect(main.getByLabel("Entry number")).toHaveValue("7");
    await main.getByRole("button", { name: "Start judging session" }).click();
    await expect(page.getByText("Judging session started.")).toBeVisible();
    await page.goto(`/admin/tasting-parties?beverage=${id}&structured=1`);
    await expect(main.getByRole("link", { name: "Open current session" })).toBeVisible();
    // Judging and tasting the same beverage are separate.
    await page.goto(`/admin/tasting-parties?beverage=${id}`);
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Who is tasting?");
    await expect(menu.locator('[aria-current="page"]')).toHaveText("Tastings");
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a lock keeps the choices of a tasting that hasn't started", async ({ page }) => {
  await signIn(page);
  const name = "Unfinished Tasting Pilsner";
  const id = await createBeverageFixture(page, { name, style: "American Pale Ale" });
  try {
    await page.goto(`/admin/tasting-parties?beverage=${id}`);
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "Next: beverages" }).click();
    await main.getByRole("button", { name: "Next: set up" }).click();
    await main.getByRole("switch", { name: "Live results" }).uncheck();
    await main.getByLabel("Guests can open their results").selectOption("days");
    await main.getByLabel("Days", { exact: true }).fill("7");
    await main.getByRole("button", { name: "Next: what guests see" }).click();
    const range = main.getByRole("switch", { name: "BJCP style range" });
    await expect(range).toBeChecked();
    // A range gives the style away, so a blind tasting opens without it.
    await main.getByRole("radio", { name: /^Blind tasting/u }).check();
    await expect(range).not.toBeChecked();
    await main.getByRole("switch", { name: "Public result" }).uncheck();
    await logOut(page);
    await unlock(page);
    await expect(main.getByRole("radio", { name: /^Blind tasting/u })).toBeChecked();
    await expect(main.getByRole("switch", { name: "Public result" })).not.toBeChecked();
    await main.getByRole("button", { name: "Back" }).click();
    await expect(main.getByRole("switch", { name: "Live results" })).not.toBeChecked();
    await expect(main.getByLabel("Days", { exact: true })).toHaveValue("7");
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});
