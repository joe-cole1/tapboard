/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createBeverageFixture, deleteBeverageFixture, logOut, signIn, unlock } from "./helpers.ts";

/** One guest's answers, from a browser of their own. */
async function answer(browser: Browser, link: string, choices: Record<string, string>) {
  const guest = await browser.newContext();
  try {
    expect((await guest.request.get(link)).ok()).toBe(true);
    const sent = await guest.request.post(`${link}/casual`, {
      headers: { origin: new URL(link).origin },
      data: { id: randomUUID(), ...choices },
    });
    expect(sent.status()).toBe(200);
  } finally {
    await guest.close();
  }
}

async function startParty(page: Page, beverage: string): Promise<string> {
  await page.goto(`/admin/tasting-parties?beverage=${beverage}`);
  await page.getByRole("button", { name: "Start party" }).click();
  await expect(page.getByText("Tasting party started.")).toBeVisible();
  return page.getByLabel("Guest link", { exact: true }).inputValue();
}

test("two hosts run one tasting party, and a decision made elsewhere never changes an open review", async ({
  page,
  browser,
  context,
}) => {
  await page.clock.install();
  await signIn(page);
  const name = "Two Hosts Tripel";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/tasting-parties?beverage=${id}`);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 2 })).toHaveText(["Off tap"]);
    // The start arrives, but its answer never does. Trying again leads to the same party.
    await page.route("**/actions/start", async (route) => {
      await route.fetch();
      await route.abort();
    });
    const days = main.getByLabel("Days after voting closes");
    await expect(days).toBeHidden();
    await main.getByLabel("Guest result access").selectOption("timed");
    await days.fill("7");
    await main.getByRole("switch", { name: "Show group results immediately" }).check();
    await main.getByRole("button", { name: "Start party" }).click();
    await expect(main.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
    await page.unroute("**/actions/start");
    await main.getByRole("button", { name: "Start party" }).click();
    await expect(main.getByText("Tasting party started.")).toBeVisible();
    await expect(main.getByText("Group comparison shown after submission")).toBeVisible();
    const link = await main.getByLabel("Guest link", { exact: true }).inputValue();
    const party = new URL(page.url()).pathname;

    const other = await context.newPage();
    await other.goto(party);
    await expect(other.locator(".party-count strong")).toHaveText("0");
    for (const [index, body] of ["1", "1", "3", "3"].entries())
      await answer(browser, link, { body, ...(index < 3 ? { roast: "2" } : {}) });
    // Both pages follow the guests without a reload.
    await page.clock.runFor(5_000);
    for (const host of [page, other])
      await expect(host.locator(".party-count strong")).toHaveText("4", { timeout: 15_000 });

    await other.getByRole("button", { name: "End voting" }).click();
    await expect(other.getByText("Voting closed.", { exact: true })).toBeVisible();
    await page.clock.runFor(5_000);
    await expect(main.getByText("Voting is closed. 4 answers received.")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByLabel("Guest link", { exact: true })).toHaveCount(0);

    // Both read the same review. The other host decides while this one is still picking.
    const pick = main.getByRole("group", { name: "Pick one of the two middle answers" });
    await expect(pick.getByRole("radio")).toHaveCount(2);
    await pick.getByRole("radio").first().check();
    await other.getByRole("radio").last().check();
    await other.getByRole("button", { name: "Approve tasting" }).click();
    await expect(other.getByText("Tasting approved.", { exact: true })).toBeVisible();
    const newer = main.getByText("This party changed while you were reviewing it.");
    await page.clock.runFor(5_000);
    await expect(newer).toBeVisible({ timeout: 15_000 });
    await expect(pick.getByRole("radio").first()).toBeChecked();
    await expect(main.getByRole("button", { name: "Approve tasting" })).toBeVisible();
    // Deciding anyway is refused, and then the page shows what happened.
    await main.getByRole("button", { name: "Approve tasting" }).click();
    await expect(main.getByRole("alert")).toBeVisible();
    await expect(newer).toHaveCount(0);
    await expect(main.getByText("Approved as one tasting.")).toBeVisible();
    await main.getByRole("link", { name: "Open tasting" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/beverages/${id}/tastings/`, "u"));
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a party page asks for answers only while it is on screen, and rejects after a confirmation", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const name = "Quiet Quad";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.clock.install();
    const link = await startParty(page, id);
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
    await expect(page.locator(".party-count strong")).toHaveText("0");
    // It catches up as soon as someone looks at it.
    await show(true);
    await expect(page.locator(".party-count strong")).toHaveText("1");

    await page.getByRole("button", { name: "End voting" }).click();
    await expect(page.getByText("At least three answers are needed")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve tasting" })).toHaveCount(0);
    await page.getByText("Reject this result", { exact: true }).click();
    await page.getByRole("button", { name: "Reject result" }).click();
    await expect(page.getByText("Tasting result rejected.")).toHaveCount(0);
    await page.getByRole("switch", { name: "Confirm rejection" }).check();
    await page.getByRole("button", { name: "Reject result" }).click();
    await expect(page.getByText("Tasting result rejected.", { exact: true })).toBeVisible();
    await expect(page.getByText("Result rejected.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reject result" })).toHaveCount(0);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("the presentation fills the screen, follows the guests and shows only the approved result", async ({
  page,
  browser,
  context,
}) => {
  await page.clock.install();
  await signIn(page);
  const name = "Presented Porter";
  const id = await createBeverageFixture(page, { name });
  try {
    const link = await startParty(page, id);
    const party = new URL(page.url()).pathname;
    await page.getByRole("link", { name: "Open presentation" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    await expect(page).toHaveTitle(new RegExp(`^${name} · `, "u"));
    // Nothing of Admin is around it.
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByRole("banner")).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Scan to join the tasting party" })).toBeVisible();
    await expect(page.getByText("0 participants · 0 answers")).toBeVisible();
    for (const body of ["1", "1", "1"]) await answer(browser, link, { body });
    await page.clock.runFor(5_000);
    await expect(page.getByText("3 participants · 3 answers")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Party result" })).toHaveCount(0);

    const host = await context.newPage();
    await host.goto(party);
    await host.getByRole("button", { name: "End voting" }).click();
    await page.clock.runFor(5_000);
    await expect(page.getByText("The host is reviewing the result.")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("img")).toHaveCount(0);
    await host.getByRole("button", { name: "Approve tasting" }).click();
    await page.clock.runFor(5_000);
    await expect(page.getByRole("heading", { name: "Party result" })).toBeVisible({
      timeout: 15_000,
    });

    // A session that ends hides the result until someone unlocks it.
    await logOut(page);
    await expect(page.getByRole("heading", { name: "Party result" })).toHaveCount(0);
    await unlock(page);
    await expect(page.getByRole("heading", { name: "Party result" })).toBeVisible();
    await page.getByRole("link", { name: "Close presentation" }).click();
    await expect(page).toHaveURL(new RegExp(`${party}$`, "u"));
    await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
  } finally {
    await deleteBeverageFixture(page, id, name);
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
    await expect(main.getByRole("button", { name: "Start party" })).toBeVisible();
    await expect(menu.locator('[aria-current="page"]')).toHaveText("Tastings");
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a lock keeps the choices of a party that hasn't started, and what depends on them", async ({
  page,
}) => {
  await signIn(page);
  const name = "Unfinished Party Pilsner";
  const id = await createBeverageFixture(page, { name, style: "American Pale Ale" });
  try {
    await page.goto(`/admin/tasting-parties?beverage=${id}`);
    const main = page.getByRole("main");
    const bands = main.getByRole("switch", { name: "Show BJCP style bands" });
    await expect(bands).toBeDisabled();
    await main.getByRole("switch", { name: "Show engine predictions" }).check();
    await bands.check();
    await main.getByLabel("Guest result access").selectOption("timed");
    const days = main.getByLabel("Days after voting closes");
    await days.fill("7");
    await logOut(page);
    await unlock(page);
    await expect(main.getByText("What you typed before the lock is back")).toBeVisible();
    await expect(bands).toBeEnabled();
    await expect(bands).toBeChecked();
    await expect(days).toBeVisible();
    await expect(days).toHaveValue("7");
  } finally {
    page.once("dialog", (dialog) => void dialog.accept());
    await page.goto("/admin/overview");
    await deleteBeverageFixture(page, id, name);
  }
});
