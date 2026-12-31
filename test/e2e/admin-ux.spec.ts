/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { waitForAdminView } from "./helpers.ts";

// Admin UX pass (#192 PR): accent circles, theme cards, the hideable sidebar and the
// label/value lists. Default theme choices save live, so the theme test puts them back.

async function signIn(page: Page): Promise<void> {
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(/\/admin$/u);
}

test("accent circles keep their own colour on hover and theme cards drive the preview", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/display/shared");
  await waitForAdminView(page);
  const form = page.locator('form[action$="/display/actions/shared"]');
  const checked = (name: string) =>
    form.locator(`input[name="${name}"]:checked`).getAttribute("value");
  const original = { theme: await checked("theme"), accent: await checked("accent") };
  const rose = page.locator(".display-accent-swatch--rose");
  const before = await rose.evaluate((node) => getComputedStyle(node).backgroundColor);
  await rose.hover();
  // The circles once took the accent hover colour from the generic button rule.
  expect(await rose.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(before);

  try {
    await page.getByText("Cyberpunk", { exact: true }).click();
    const preview = page.frameLocator("[data-display-frame]");
    await expect(preview.locator("html")).toHaveAttribute("data-theme", "cyberpunk");
    await expect(preview.locator("[data-display-stylesheet]")).toHaveAttribute(
      "href",
      /theme=cyberpunk/u,
    );

    // The custom colour input appears only while Custom is chosen.
    const customColor = page.locator("[data-accent-custom-color]");
    await expect(customColor).toBeHidden();
    await page.getByText("Custom", { exact: true }).click();
    await expect(customColor).toBeVisible();
    await expect(form.getByRole("status")).toHaveText("Saved");
  } finally {
    await page.goto("/admin/display/shared");
    await waitForAdminView(page);
    for (const [name, value] of Object.entries(original)) {
      if (value === null || (await checked(name)) === value) continue;
      await form.locator(`label:has(input[name="${name}"][value="${value}"])`).click();
      await expect(form.getByRole("status")).toHaveText("Saved");
    }
    await page.reload();
    await waitForAdminView(page);
    expect(await checked("theme")).toBe(original.theme);
    expect(await checked("accent")).toBe(original.accent);
  }
});

test("the menu button collapses the sidebar on desktop and brings it back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.goto("/admin/connections");
  const sidebar = page.locator("[data-admin-sidebar]");
  const menu = page.getByRole("button", { name: "Admin menu", exact: true });
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await menu.click();
  await expect(sidebar).toBeHidden();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  // The choice is remembered across pages.
  await page.goto("/admin/connections");
  await expect(sidebar).toBeHidden();
  await menu.click();
  await expect(sidebar).toBeVisible();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
});

test("label/value lists put each value beside its label, and stack on phones", async ({ page }) => {
  await signIn(page);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/admin/display");
    await waitForAdminView(page);
    const rows = await page.locator(".key-value-list dt").evaluateAll((terms) =>
      terms.map((term) => {
        const value = term.nextElementSibling!.getBoundingClientRect();
        const label = term.getBoundingClientRect();
        return {
          sameLine: Math.abs(value.top - label.top) < 2,
          valueLeft: value.left,
          labelLeft: label.left,
        };
      }),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      if (width === 1280) {
        expect(row.sameLine).toBe(true);
        expect(row.valueLeft).toBeGreaterThan(row.labelLeft);
      } else {
        // Stacked, and never indented under the label.
        expect(row.sameLine).toBe(false);
        expect(Math.abs(row.valueLeft - row.labelLeft)).toBeLessThan(2);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
});
