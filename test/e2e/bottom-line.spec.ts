/// <reference lib="dom" />

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

import { signIn } from "./helpers.ts";

const BEERXML = readFileSync(
  new URL("../fixtures/recipe-files/pale-ale.beerxml.xml", import.meta.url),
  "utf8",
);
const NAMES = {
  conditioning: "Bottom Line Lager",
  cold_crashing: "Bottom Line Porter",
  fermenting: "Bottom Line Secret",
};

const line = (page: Page) => page.locator("[data-on-deck]");

/** Where the line and the last row of cards are. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const next = document.querySelector("[data-on-deck]")!.getBoundingClientRect();
    const grid = document.querySelector(".tap-grid")!.getBoundingClientRect();
    return { height: next.height, top: next.top, cards: grid.height, cardsEnd: grid.bottom };
  });
}

/** Turns the groups on that are named, and the others off, and waits for each save. */
async function show(page: Page, groups: readonly string[]): Promise<void> {
  await page.goto("/admin/display/shared");
  for (const group of ["On Deck", "Conditioning", "Cold crashing", "Fermenting"]) {
    const control = page.getByRole("switch", { name: group, exact: true });
    if ((await control.isChecked()) === groups.includes(group)) continue;
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/admin/display/bottom-line"),
    );
    await control.click();
    expect((await saved).ok()).toBe(true);
  }
}

test("the bottom line shows what is brewing, keeps its height, and gives its space away", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const added: string[] = [];
  const guests = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const dashboard = await guests.newPage();
  try {
    for (const [stage, name] of Object.entries(NAMES)) {
      await page.goto("/admin/beverages/new");
      await page.getByRole("textbox", { name: "Name" }).fill(name);
      await page.getByRole("button", { name: "Add beverage" }).click();
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
      const address = new URL(page.url()).pathname;
      added.push(address);
      const form = page.locator('form[action$="/brewing"]');
      const status = form.locator("[data-autosave-status]");
      if (stage === "fermenting") {
        await form.getByRole("switch", { name: "Mystery" }).click();
        await expect(status).toHaveAttribute("data-autosave-state", "saved");
      }
      const saved = page.waitForResponse(
        (response) => response.request().method() === "POST" && response.url().endsWith("/brewing"),
      );
      await form.getByRole("combobox", { name: "Stage" }).selectOption(stage);
      await form.getByRole("combobox", { name: "Stage" }).blur();
      expect((await saved).ok()).toBe(true);
    }

    await show(page, ["On Deck"]);
    await dashboard.goto("/");
    await expect(line(dashboard)).toContainText("On Deck:");
    await expect(line(dashboard)).not.toContainText("Conditioning:");
    const one = await layout(dashboard);

    // The open display follows by itself.
    await show(page, ["On Deck", "Conditioning", "Cold crashing", "Fermenting"]);
    await expect(line(dashboard)).toContainText("Fermenting:");
    await expect(line(dashboard)).toContainText(`${NAMES.conditioning}, since today`);
    await expect(line(dashboard)).toContainText("Mystery beer, since today");
    await expect(line(dashboard)).not.toContainText(NAMES.fermenting);
    const four = await layout(dashboard);
    expect(four.height).toBe(one.height);
    expect(four.cards).toBe(one.cards);
    expect(four.cardsEnd).toBeLessThanOrEqual(four.top);
    await dashboard.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await layout(dashboard)).height).toBe(one.height);
    expect(
      await dashboard.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);

    // Without JavaScript the server's page says the same.
    const plain = await browser.newContext({ javaScriptEnabled: false });
    const page2 = await plain.newPage();
    await page2.goto("/");
    await expect(line(page2)).toContainText(`${NAMES.cold_crashing}, since today`);
    await plain.close();

    // With reduced motion nothing moves, and the line can still be scrolled.
    await dashboard.emulateMedia({ reducedMotion: "reduce" });
    await dashboard.goto("/");
    await expect(dashboard.locator("[data-on-deck-toggle]")).toBeHidden();
    const viewport = dashboard.locator("[data-on-deck-viewport]");
    expect(await viewport.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(0);

    await dashboard.setViewportSize({ width: 1920, height: 1080 });
    await show(page, []);
    await expect(line(dashboard)).toBeHidden();
    const none = await dashboard.locator(".tap-grid").evaluate((grid) => grid.clientHeight);
    expect(none).toBeGreaterThan(one.cards);
  } finally {
    await show(page, ["On Deck"]);
    for (const address of added) {
      await page.goto(`${address}/delete`);
      await page
        .getByRole("button", { name: /delete/iu })
        .last()
        .click();
    }
    await guests.close();
  }
});

for (const javaScriptEnabled of [true, false])
  test(`recipes in a file become beverages, JavaScript ${javaScriptEnabled ? "on" : "off"}`, async ({
    browser,
  }) => {
    const suffix = javaScriptEnabled ? "scripted" : "plain";
    const recipe = /<RECIPE>[\s\S]*<\/RECIPE>/u.exec(BEERXML)![0];
    const named = (name: string) => recipe.replace("Fixture Pale Ale", name);
    const file = `<RECIPES>${named(`Amber ${suffix}`)}${named("")}${named(`Bitter ${suffix}`)}</RECIPES>`;
    const context = await browser.newContext({ javaScriptEnabled });
    const page = await context.newPage();
    await page.goto("/admin/login");
    await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
    if (!javaScriptEnabled) await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/admin\/overview$/u);

    const read = async () => {
      await page.goto("/admin/beverages");
      await page.getByRole("link", { name: "Add from a file" }).click();
      if (javaScriptEnabled)
        await page.getByLabel("Recipe file", { exact: true }).setInputFiles({
          name: "recipes.xml",
          mimeType: "text/xml",
          buffer: Buffer.from(file),
        });
      if (javaScriptEnabled)
        await expect(page.getByRole("textbox", { name: "Recipe file contents" })).toHaveValue(file);
      else await page.getByRole("textbox", { name: "Recipe file contents" }).fill(file);
      await page.getByRole("button", { name: "Read file" }).click();
      await expect(page.getByRole("heading", { name: "Choose recipes" })).toBeVisible();
    };
    await read();
    await expect(page.getByText("This recipe has no name.")).toBeVisible();
    await page.getByRole("checkbox", { name: `Bitter ${suffix}` }).uncheck();
    await page.getByRole("button", { name: "Add chosen recipes" }).click();
    // The only one that was added opens; the unticked one was left out.
    await expect(page.getByRole("heading", { name: `Amber ${suffix}`, level: 1 })).toBeVisible();

    await read();
    await expect(page.getByRole("checkbox", { name: `Amber ${suffix}` })).not.toBeChecked();
    await expect(page.getByText(`Already added as Amber ${suffix}`)).toBeVisible();
    await expect(page.getByRole("checkbox", { name: `Bitter ${suffix}` })).toBeChecked();
    await context.close();
  });

test("a wall screen reads well: a long line moves without rushing the browser, and text ends in …", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  // A long description and a value on a real card, as a live update would leave them.
  const card = page.locator("a.tap-card").first();
  await card.locator(".tap-metrics").evaluate((node) => {
    node.innerHTML = "<div><dt>OG</dt><dd>1.050</dd></div>";
    node.removeAttribute("hidden");
  });
  await card.locator(".description").evaluate((node) => {
    node.textContent = "A long description of this beer. ".repeat(60);
    node.removeAttribute("hidden");
  });
  await page.setViewportSize({ width: 1900, height: 1080 });
  await expect(card.locator(".description")).toHaveAttribute("data-lines", /^\d+$/u);
  const fit = await card.evaluate((node) => {
    const text = node.querySelector(".description")!;
    const badges = node.querySelector(".tap-badges")!;
    return {
      clamped: text.scrollHeight > text.clientHeight,
      clear: text.getBoundingClientRect().bottom <= badges.getBoundingClientRect().top + 1,
      metric: Number.parseFloat(getComputedStyle(node.querySelector(".tap-metrics dd")!).fontSize),
    };
  });
  expect(fit).toMatchObject({ clamped: true, clear: true });
  expect(fit.metric).toBeGreaterThanOrEqual(15);
  // What is left is read after the link's name.
  await expect(card).toHaveAccessibleDescription(/remaining|reading|servings/iu);

  const moves = await page.locator("[data-on-deck-viewport]").evaluate(async (viewport) => {
    const item = viewport.querySelector("li")!;
    for (let index = 0; index < 30; index += 1) item.after(item.cloneNode(true));
    window.dispatchEvent(new Event("resize"));
    let count = 0;
    viewport.addEventListener("scroll", () => (count += 1));
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    return count;
  });
  expect(moves).toBeGreaterThan(10);
  expect(moves).toBeLessThan(45);
});
