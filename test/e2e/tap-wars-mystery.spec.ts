import { expect, test, type Page } from "@playwright/test";
import type { MysteryTapsView, TapWarsView } from "../../src/shared/web/admin-tap-wars.ts";
import { NOT_ON_SCREEN } from "../fixtures/screen-words.ts";
import {
  closeCurrentWar,
  createFilledKegFixture,
  secondDevice,
  signIn,
  startWar,
  visibleWords,
  waitForAdminView,
} from "./helpers.ts";

async function publicTitles(page: Page): Promise<readonly string[]> {
  const response = await page.request.get("/api/public/tap-wars");
  const body = (await response.json()) as {
    tapWars: { side1: { title: string }; side2: { title: string } };
  };
  return [body.tapWars.side1.title, body.tapWars.side2.title];
}

test("the Admin Tap Wars switch makes both competitors Mystery Taps and back", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page);
  await closeCurrentWar(page);
  await startWar(page);
  const mysterySwitch = page.getByRole("switch", { name: "Mystery Tap for both Taps" });
  try {
    await expect(mysterySwitch).not.toBeChecked();
    expect(await publicTitles(page)).toEqual(["Tap Wars Amber", "Tap Wars Lager"]);

    await mysterySwitch.click();
    await expect(page.getByText("Mystery Tap is on for both Tap War Taps.")).toBeVisible();
    await expect(mysterySwitch).toBeChecked();
    expect(await publicTitles(page)).toEqual(["Mystery Tap", "Mystery Tap"]);
    const dashboard = await (await page.request.get("/")).text();
    expect(dashboard).not.toContain("Tap Wars Amber");
    expect(dashboard).not.toContain("Tap Wars Lager");

    await mysterySwitch.click();
    await expect(page.getByText("Mystery Tap is off for both Tap War Taps.")).toBeVisible();
    await expect(mysterySwitch).not.toBeChecked();
    expect(await publicTitles(page)).toEqual(["Tap Wars Amber", "Tap Wars Lager"]);
  } finally {
    await page.goto("/admin/tap-wars");
    await expect(mysterySwitch).toBeVisible();
    if (await mysterySwitch.isChecked()) {
      await mysterySwitch.click();
      await expect(page.getByText("Mystery Tap is off for both Tap War Taps.")).toBeVisible();
    }
    await closeCurrentWar(page);
    await context.close();
  }
});

test("without two Taps that can take part, Tap Wars says what is needed instead of a form (#253)", async ({
  page,
}) => {
  await signIn(page);
  await page.route("**/api/admin/tap-wars/view*", async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as TapWarsView;
    await route.fulfill({
      response,
      json: { ...view, current: null, eligible: view.eligible.slice(0, 1) },
    });
  });
  await page.goto("/admin/tap-wars");
  await waitForAdminView(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Start a Tap War" })).toBeVisible();
  await expect(main.getByRole("note")).toContainText("You need two Taps with a Filled Keg.");
  await expect(main.locator("[data-tap-wars-selector]")).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Start Tap War" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Open Keg Room" })).toHaveAttribute(
    "href",
    "/admin/keg-room",
  );
  await expect(main.getByRole("link", { name: "Open Taps" })).toHaveAttribute(
    "href",
    "/admin/taps",
  );
});

test("a host who acts second is told why, and sees the Tap War as it is now", async ({
  browser,
}) => {
  const first = await secondDevice(browser);
  const second = await secondDevice(browser);
  try {
    await closeCurrentWar(first);
    await startWar(first);
    await second.goto("/admin/tap-wars");
    const stop = second.getByRole("button", { name: "Stop Tap War" });
    await expect(stop).toBeVisible();
    // The second host presses Stop before the page hears that the first host already did.
    await second.route("**/api/admin/tap-wars/*/actions/stop", async (route) => {
      await first.getByRole("button", { name: "Stop Tap War" }).click();
      await expect(first.getByRole("heading", { name: "Published result" })).toBeVisible();
      await route.continue();
    });
    await stop.click();
    await expect(second.getByRole("alert")).toBeVisible();
    await expect(second.getByRole("heading", { name: "Published result" })).toBeVisible();
    await expect(second.getByRole("heading", { name: "Current Tap War" })).toHaveCount(0);
  } finally {
    await closeCurrentWar(first);
    await first.context().close();
    await second.context().close();
  }
});

test("Mystery Taps turns Mystery on and off, and another host's page follows", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const keg = await createFilledKegFixture(page, 9441, "Hidden Page Pale");
  const other = await secondDevice(browser);
  try {
    for (const host of [page, other]) {
      await host.goto("/admin/mystery-taps");
      await expect(host).toHaveTitle(/^Mystery Taps ·/u);
      await expect(host.getByRole("row", { name: /Hidden Page Pale/u })).toContainText("Available");
    }
    const rail = page.getByRole("navigation", { name: "Admin sections" });
    await expect(rail.locator('[aria-current="page"]')).toHaveText("Mystery Taps");
    for (const pattern of NOT_ON_SCREEN) expect(await visibleWords(page)).not.toMatch(pattern);

    const toggle = (host: Page) =>
      host.getByRole("switch", { name: "Mystery for Hidden Page Pale — Keg 9441" });
    await toggle(page).click();
    await expect(toggle(page)).toBeChecked();
    await expect(toggle(other)).toBeChecked();
    const view = async () => {
      const response = await page.request.get("/api/admin/mystery-taps/view");
      const { kegs } = (await response.json()) as MysteryTapsView;
      return kegs.find(({ id }) => id === keg.fillId)?.mystery;
    };
    await expect.poll(view).toBe(true);
    // The second save uses the revision of the first, and the page stays open.
    await toggle(page).click();
    await expect.poll(view).toBe(false);
    await expect(toggle(other)).not.toBeChecked();
    await expect(page).toHaveURL(/\/admin\/mystery-taps$/u);
    await page.getByRole("link", { name: "Hidden Page Pale — Keg 9441", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hidden Page Pale — Keg 9441");
  } finally {
    await keg.remove();
    await other.context().close();
  }
});

test("Events lists its pages in the menu and on its own page", async ({ page }) => {
  await signIn(page);
  const rail = page.getByRole("navigation", { name: "Admin sections" });
  await rail.getByRole("link", { name: "Events", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/sections\/events$/u);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Events");
  for (const [name, href] of [
    ["Tastings", "/admin/tastings"],
    ["BJCP Judging", "/admin/judging"],
    ["Tap Wars", "/admin/tap-wars"],
    ["Mystery Taps", "/admin/mystery-taps"],
  ] as const)
    for (const list of [rail, main])
      await expect(list.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
  await rail.getByRole("link", { name: "Tap Wars", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tap Wars");
  await expect(rail.locator('[aria-current="page"]')).toHaveText("Tap Wars");
});
