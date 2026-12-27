/// <reference lib="dom" />
import { test, expect } from "@playwright/test";

test("blind tasting with no script conceals both recipes and retains a full invalid form", async ({
  browser,
}) => {
  test.setTimeout(90000);
  const ctx = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 900 },
  });
  const page = await ctx.newPage();
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.goto("/admin/simulator");
  const simulation = page.getByRole("switch", { name: "Enable simulation" });
  const wasEnabled = (await simulation.getAttribute("aria-checked")) === "true";
  if (!wasEnabled) await simulation.click();
  let contents: string | undefined;
  for (const tap of [1, 3, 7]) {
    await page.goto("/t/" + tap);
    await page.locator('a[href*="/taste?"]').first().click();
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
