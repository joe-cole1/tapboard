/// <reference lib="dom" />
import { test, expect, type Page } from "@playwright/test";
import { signInForEta, signIn as signInPage } from "./helpers.ts";

async function tapDetailTasting(page: Page, tap: number) {
  // NFC tags require JavaScript. Tap Detail still hosts a native link to the Eta tasting form.
  await page.goto("/admin/taps");
  await page.getByRole("link", { name: new RegExp(`^Tap ${tap}\\b`) }).click();
  return page.getByRole("link", { name: /^Taste this(?: beer)?$/u });
}

test("blind tasting with no script conceals both recipes and retains a full invalid form", async ({
  browser,
}) => {
  test.setTimeout(90000);
  const ctx = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 900 },
  });
  const page = await ctx.newPage();
  await signInForEta(page);
  await page.goto("/admin/simulator");
  const simulation = page.getByRole("switch", { name: "Enable simulation" });
  const wasEnabled = (await simulation.getAttribute("aria-checked")) === "true";
  if (!wasEnabled) await simulation.click();
  let contents: string | undefined;
  for (const tap of [1, 3, 7]) {
    await (await tapDetailTasting(page, tap)).click();
    await page.getByRole("switch", { name: "Show engine predictions" }).uncheck();
    await page.getByRole("button", { name: "Start tasting" }).click();
    await expect(page.locator(".taste-axis")).toHaveCount(6);
    await expect(
      page
        .locator(".taste-form")
        .locator(".taste-dot,.taste-range,.taste-chip--recipe,input:checked"),
    ).toHaveCount(0);
    const snapshot = await page.locator(".taste-form").ariaSnapshot();
    expect(snapshot).not.toContain("(recipe)");
    expect(snapshot).not.toContain("Usual for the style");
    if (contents) expect(snapshot).toEqual(contents);
    contents = snapshot;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    for (const bar of await page.locator(".taste-axis").all()) {
      expect(
        await bar
          .locator(".taste-brick")
          .evaluateAll(
            (nodes) => new Set(nodes.map((n) => getComputedStyle(n).backgroundColor)).size,
          ),
      ).toBe(1);
    }
  }
  const body = page.locator('input[name=body][value="0"]');
  await body.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('input[name=body][value="1"]')).toBeChecked();
  const words = page.locator('input[name^="word_"]');
  await expect(words).toHaveCount(148);
  await words.evaluateAll((nodes) => {
    for (const n of nodes) (n as HTMLInputElement).checked = true;
  });
  const note = "é".repeat(1000);
  await page.locator("textarea").fill(note);
  await page.locator("input[name=green]").check();
  await page.getByRole("button", { name: "Save tasting" }).click();
  await expect(page.getByRole("alert")).toContainText("three at most");
  await expect(page.locator('input[name^="word_"]:checked')).toHaveCount(148);
  await expect(page.locator("textarea")).toHaveValue(note);
  await expect(page.locator('input[name=body][value="1"]')).toBeChecked();
  await expect(page.locator("input[name=green]")).toBeChecked();
  if (!wasEnabled) {
    await page.goto("/admin/simulator");
    await simulation.click();
  }
  await ctx.close();
});

for (const javaScriptEnabled of [false, true]) {
  test(`saving a setup style preserves the switch choices with scripting ${javaScriptEnabled ? "on" : "off"}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled });
    try {
      const page = await context.newPage();
      if (javaScriptEnabled) await signInPage(page);
      else await signInForEta(page);
      await page.goto("/admin/simulator");
      const simulation = page.getByRole("switch", { name: "Enable simulation" });
      const wasEnabled = (await simulation.getAttribute("aria-checked")) === "true";
      if (!wasEnabled) await simulation.click();
      try {
        if (javaScriptEnabled) await page.goto("/t/3");
        const tasting = javaScriptEnabled
          ? page.locator('a[href*="/taste?"]').first()
          : await tapDetailTasting(page, 3);
        const link = await tasting.getAttribute("href");
        await page.goto(link + "&recipe=0&style=1");
        const recipe = page.getByRole("switch", { name: "Show engine predictions" });
        const style = page.getByRole("switch", { name: "Show BJCP style" });
        const visibility = page.getByRole("switch", { name: "Public tasting" });
        await expect(recipe).not.toBeChecked();
        await expect(style).toBeChecked();
        await expect(visibility).toBeChecked();
        await expect(visibility).toHaveAccessibleDescription(
          "Updates the guest Story when this drink is on tap.",
        );
        await recipe.press("Space");
        await style.press("Space");
        await visibility.press("Space");
        await page.getByText("Change BJCP tasting style", { exact: true }).press("Enter");
        await page.getByRole("button", { name: "Save BJCP style" }).press("Enter");
        await expect(page).toHaveURL(
          new RegExp(`[?&]recipe=${Number(javaScriptEnabled)}&style=${Number(!javaScriptEnabled)}`),
        );
        expect(new URL(page.url()).searchParams.has("_csrf")).toBe(false);
        await expect(recipe).toBeChecked({ checked: javaScriptEnabled });
        await expect(style).toBeChecked({ checked: !javaScriptEnabled });
        await expect(visibility).toBeChecked({ checked: !javaScriptEnabled });
        await visibility.uncheck();
        await page.getByRole("button", { name: "Start tasting" }).press("Enter");
        expect(new URL(page.url()).searchParams.has("_csrf")).toBe(false);
        await expect(page.getByText("This tasting is private to Admin.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Save tasting" })).toBeVisible();
      } finally {
        if (!wasEnabled) {
          await page.goto("/admin/simulator");
          await simulation.click();
        }
      }
    } finally {
      await context.close();
    }
  });
}
