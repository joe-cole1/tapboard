/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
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

/** One guest's scoresheet, from a browser of their own. */
async function judge(browser: Browser, link: string, name: string, flavor = "16") {
  const guest = await browser.newContext();
  try {
    expect((await guest.request.get(link)).ok()).toBe(true);
    const sent = await guest.request.post(`${link}/scoring`, {
      headers: { origin: new URL(link).origin },
      form: {
        submissionId: randomUUID(),
        expectedRevision: "0",
        displayName: name,
        "score.aroma": "9",
        "score.appearance": "3",
        "score.flavor": flavor,
        "score.mouthfeel": "4",
        "score.overall": "8",
        "observation.overall": `Judged by ${name}`,
      },
    });
    expect(sent.status()).toBe(200);
  } finally {
    await guest.close();
  }
}

/** Starts a session and returns its guest link. */
async function startSession(page: Page, beverage: string, isHostJudging = true): Promise<string> {
  await page.goto(
    `/admin/tasting-parties?beverage=${beverage}&structured=1&format=beer&styleId=20B`,
  );
  if (!isHostJudging)
    await page.getByRole("switch", { name: "I am not judging this session" }).check();
  await page.getByRole("button", { name: "Start judging session" }).click();
  await expect(page.getByText("Judging session started.")).toBeVisible();
  await expect(page).toHaveURL(/\/judging$/u);
  return page.getByLabel("Guest link", { exact: true }).inputValue();
}

test("the host's scoresheet survives a lock and a reload, and nothing that happens elsewhere changes it", async ({
  page,
  browser,
  context,
}) => {
  await signIn(page);
  const name = "Hosted Stout";
  const id = await createBeverageFixture(page, { name });
  try {
    const link = await startSession(page, id);
    const session = page.url();
    const main = page.getByRole("main");
    await judge(browser, link, "Guest Gail");
    // The page follows the guests by itself, and says nothing about their scores.
    await expect(main.getByText("1 participant so far.")).toBeVisible({ timeout: 15_000 });
    await expect(main.getByText("Incoming scores are hidden")).toBeVisible();
    await expect(main.getByText("Guest Gail")).toHaveCount(0);

    await main.getByRole("link", { name: "Judge this entry" }).click();
    const aroma = page.getByRole("slider", { name: "Aroma score" });
    await page.getByLabel("Display name").fill("Host Hank");
    await aroma.fill("9");
    await page.reload();
    await expect(aroma).toHaveValue("9");
    await logOut(page);
    await expect(aroma).toHaveCount(0);
    await unlock(page);
    await expect(aroma).toHaveValue("9");
    await expect(page.getByLabel("Display name")).toHaveValue("Host Hank");
    await main.getByRole("link", { name: "Back to the session" }).click();
    await main.getByRole("link", { name: "Continue my scoresheet" }).click();
    await expect(aroma).toHaveValue("9");

    // Another judge joins, and another host closes scoring. The open sheet stays as it is.
    await judge(browser, link, "Guest Gus");
    const changed = main.getByText("This session changed. What you fill in stays.");
    await expect(changed).toBeVisible({ timeout: 15_000 });
    await expect(aroma).toHaveValue("9");
    const other = await context.newPage();
    await other.goto(session);
    await other.getByRole("button", { name: "Close scoring" }).click();
    await expect(other.getByText("Scoring closed.", { exact: true })).toBeVisible();
    await fillSheet(page, "3");
    await submitSheet(page);
    await expect(page.getByText("Scoring has closed. Your draft was kept.")).toBeVisible();
    await main.getByRole("button", { name: "Show the latest" }).click();
    await expect(main.getByText("What you filled in is kept on this device")).toBeVisible();
    await expect(aroma).toHaveValue("3");
    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Discard" }).click();
    await main.getByRole("link", { name: "Back to the session" }).click();
    await expect(main.getByRole("article")).toHaveCount(2);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a late scoresheet never changes the review that a host is reading, or a Story preview", async ({
  page,
  browser,
  context,
}) => {
  // It waits for three refreshes, five seconds apart.
  test.setTimeout(60_000);
  await signIn(page);
  const name = "Reviewed Rauchbier";
  const id = await createBeverageFixture(page, { name });
  try {
    const link = await startSession(page, id);
    const session = page.url();
    const main = page.getByRole("main");
    const sheets = main.getByRole("article");
    await main.getByRole("link", { name: "Judge this entry" }).click();
    await page.getByLabel("Display name").fill("Host Hank");
    await fillSheet(page, "3");
    // The save arrives, but its answer never does. Sending it again saves it once.
    await page.route("**/actions/score", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await submitSheet(page);
    await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
    await page.unroute("**/actions/score");
    await submitSheet(page);
    await expect(main.getByText("Evaluation saved.")).toBeVisible();
    await expect(page).toHaveURL(session);
    await expect(sheets).toHaveCount(1);
    await expect(sheets.getByRole("link", { name: "Host Hank" })).toBeVisible();

    await judge(browser, link, "Guest Gail", "20");
    const changed = main.getByText("This session changed while you were reading it.");
    await expect(changed).toBeVisible({ timeout: 15_000 });
    await expect(sheets).toHaveCount(1);
    await main.getByRole("button", { name: "Show the latest" }).click();
    await expect(sheets).toHaveCount(2);
    await expect(changed).toHaveCount(0);
    await judge(browser, link, "Guest Gus");
    await expect(changed).toBeVisible({ timeout: 15_000 });
    // Deciding on a review that is behind is refused, and then the page shows what is new.
    await main.getByRole("button", { name: "Close scoring" }).click();
    await expect(main.getByRole("alert")).toContainText("Someone changed this first.");
    await expect(sheets).toHaveCount(3);
    await main.getByRole("button", { name: "Close scoring" }).click();
    const approve = main.getByRole("button", { name: "Approve scoresheet" });
    for (const left of [2, 1, 0]) {
      await approve.first().click();
      await expect(approve).toHaveCount(left);
    }
    await main
      .getByRole("switch", { name: "Publish the approved scoresheets to eligible guests" })
      .check();
    // The publication arrives, but its answer never does. Trying again leaves one publication.
    await page.route("**/actions/control", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await main.getByRole("button", { name: "Publish results" }).click();
    await expect(main.getByRole("alert")).toBeVisible();
    await page.unroute("**/actions/control");
    await main.getByRole("button", { name: "Publish results" }).click();
    await expect(main.getByText("Publication 1 · 3 scoresheets included")).toBeVisible();

    // A second host leaves a scoresheet out while this one reads the preview for the Story.
    await main.getByRole("link", { name: "Preview Story score" }).click();
    const offer = main.getByText(/^BJCP Scoring · \d+ \/ 50 · .+ · 3 judges$/u);
    await expect(offer).toBeVisible();
    const other = await context.newPage();
    await other.goto(session);
    await other.getByRole("article").last().getByRole("link", { name: "Exclude" }).click();
    await other.getByLabel("Private reason").fill("Wrong glass");
    await other.getByRole("switch", { name: "Confirm exclusion" }).check();
    await other.getByRole("button", { name: "Exclude scoresheet" }).click();
    await expect(other.getByText("Scoresheet excluded.")).toBeVisible();
    // Left open in front, it would slow every click on this host's page.
    await other.close();
    await expect(changed).toBeVisible({ timeout: 15_000 });
    await expect(offer).toBeVisible();
    await main.getByRole("switch", { name: "Publish this score for the beverage" }).check();
    await main.getByRole("button", { name: "Publish score to Story" }).click();
    await expect(main.getByRole("alert")).toContainText("Someone changed this first.");
    await expect(offer).toHaveCount(0);
    await expect(main.getByRole("heading", { name: "Story score" })).toHaveCount(0);

    // Taking it back asks first, and brings the offer back.
    await main.getByRole("link", { name: "Restore scoresheet" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Restore this scoresheet?");
    await page.getByRole("switch", { name: "Confirm restoration" }).check();
    await page.getByRole("button", { name: "Restore scoresheet" }).click();
    await main.getByRole("link", { name: "Preview Story score" }).click();
    await main.getByRole("switch", { name: "Publish this score for the beverage" }).check();
    await main.getByRole("button", { name: "Publish score to Story" }).click();
    await expect(main.getByText("This session supplies the published Story score.")).toBeVisible();
    await expect(page).toHaveURL(session);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("the host can leave an unfinished scoresheet for the one saved on another device", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const name = "Two Tablets Tripel";
  const id = await createBeverageFixture(page, { name });
  const second = await browser.newContext();
  try {
    await startSession(page, id);
    const sheet = `${page.url()}?host=1`;
    await page.goto(sheet);
    const aroma = page.getByRole("slider", { name: "Aroma score" });
    await page.getByLabel("Display name").fill("Host Hank");
    await aroma.fill("2");

    const tablet = await second.newPage();
    await signIn(tablet);
    await tablet.goto(sheet);
    await tablet.getByLabel("Display name").fill("Host Hank");
    await fillSheet(tablet, "3");
    await submitSheet(tablet);
    await expect(tablet.getByText("Evaluation saved.")).toBeVisible();

    await page.getByRole("button", { name: "Show the latest" }).click({ timeout: 15_000 });
    await expect(aroma).toHaveValue("2");
    await page.getByRole("button", { name: "Open revision 1 instead" }).click();
    await expect(aroma).toHaveValue("3");
    await page.reload();
    await expect(aroma).toHaveValue("3");
    await expect(page.getByText("What you filled in before is back.")).toHaveCount(0);
  } finally {
    await second.close();
    await deleteBeverageFixture(page, id, name);
  }
});

test("a session ends for one guest or for all of them, after a confirmation", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const name = "Revoked Rye";
  const id = await createBeverageFixture(page, { name });
  try {
    const link = await startSession(page, id, false);
    const main = page.getByRole("main");
    await judge(browser, link, "Guest Gail");
    await judge(browser, link, "Guest Gus");
    await page.reload();
    const revoke = main.getByRole("button", { name: "Revoke access" });
    await expect(revoke).toHaveCount(2);
    page.once("dialog", (dialog) => void dialog.dismiss());
    await revoke.first().click();
    await expect(revoke).toHaveCount(2);
    page.once("dialog", (dialog) => void dialog.accept());
    await revoke.first().click();
    await expect(main.getByText("Access ended")).toBeVisible();
    await expect(revoke).toHaveCount(1);
    await main.getByText("Revoke all guest access", { exact: true }).first().click();
    await main
      .getByRole("switch", { name: "Revoke all guest sessions and recovery links" })
      .check();
    await main.getByRole("button", { name: "Revoke all guest access" }).click();
    await expect(main.getByText("Guest access revoked.").first()).toBeVisible();
    await expect(main.getByRole("table", { name: "Participants" })).toHaveCount(0);

    // One judge's scoresheet, and its print, open from the review.
    await main.getByRole("link", { name: "Guest Gail" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Guest Gail");
    await expect(main.getByText("Judged by Guest Gail")).toBeVisible();
    await expect(main.getByText("Revision 1 · 40 / 50 · First version")).toBeVisible();
    await main.getByRole("link", { name: "Print evaluation" }).click();
    await expect(page.getByRole("heading", { name: "BJCP Scoresheet" })).toBeVisible();
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("Simulation has its own judging session to review", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/simulator");
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6);
  try {
    await page.goto("/admin/judging");
    await waitForAdminView(page);
    const main = page.getByRole("main");
    await main.getByRole("table").getByRole("link").first().click();
    await expect(main.getByText("BJCP judging session")).toBeVisible();
    await expect(main.getByRole("article")).toHaveCount(3);
    await expect(main.getByRole("link", { name: "Sample Judge 1" })).toBeVisible();
    await main.getByRole("button", { name: "Approve scoresheet" }).first().click();
    await expect(main.getByText("Approved for publication")).toHaveCount(1);
  } finally {
    await page.goto("/admin/simulator");
    await page
      .getByRole("switch", { name: "I want to replace my simulation and its history." })
      .check();
    await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("reset");
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    await expect(page.locator("[data-simulation-sensor]")).toHaveCount(0);
  }
});
