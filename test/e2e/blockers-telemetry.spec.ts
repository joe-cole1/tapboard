/// <reference lib="dom" />

// #253 PR 4: blockers that link to their fix, inline copy-then-type confirmation, and adding a
// scale on its own page, each with and without JavaScript.
import { expect, test, type Browser, type Page } from "@playwright/test";

async function signIn(browser: Browser, javaScriptEnabled: boolean): Promise<Page> {
  const context = await browser.newContext({ javaScriptEnabled });
  if (javaScriptEnabled) await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  if (!javaScriptEnabled) await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/u);
  return page;
}

for (const javaScriptEnabled of [true, false]) {
  const mode = javaScriptEnabled ? "on" : "off";

  test(`Tap deletion confirms inline, with a copy icon only when it works (JavaScript ${mode})`, async ({
    browser,
  }) => {
    const page = await signIn(browser, javaScriptEnabled);
    await page.goto("/admin/taps");
    await page.getByRole("link", { name: "Open Tap 6 — Fixture Tap 6" }).click();
    await page.getByRole("link", { name: "Identity", exact: true }).click();
    const deletion = page.locator("section", {
      has: page.getByRole("heading", { name: "Delete Tap" }),
    });
    const value = "Tap 6 — Fixture Tap 6";
    const input = deletion.getByRole("textbox", { name: `Type "${value}" to confirm` });
    await expect(input).toBeVisible();
    await expect(deletion.locator(".confirm-prompt__value")).toHaveText(value);
    await expect(deletion.locator("input[readonly]")).toHaveCount(0);
    const copy = deletion.getByRole("button", { name: `Copy ${value}` });
    if (javaScriptEnabled) {
      await copy.click();
      await expect(deletion.locator("[data-copy-status]")).toHaveText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);
      await expect(input).toHaveValue("");
    } else {
      await expect(copy).toBeHidden();
    }
    await page.context().close();
  });

  test(`a blocked action links to its fix, and Add connection opens a page (JavaScript ${mode})`, async ({
    browser,
  }) => {
    const page = await signIn(browser, javaScriptEnabled);
    await page.goto("/admin/connections");
    await page.getByRole("link", { name: "Private fixture source" }).first().click();
    const remove = page.locator("section", {
      has: page.getByRole("heading", { name: "Remove this connection" }),
    });
    await expect(remove).toContainText("Tap 1 uses this, so it can't be removed.");
    await expect(remove.getByRole("button", { name: "Remove connection" })).toHaveCount(0);
    await expect(page.getByText("Key label")).toHaveCount(0);
    await remove.getByRole("link", { name: "Change Tap 1's sensors" }).click();
    await expect(page).toHaveURL(/\/admin\/taps\/[^/]+\/sensors$/u);

    await page.goto("/admin/keg-room/kegs");
    await page.getByRole("link", { name: "Open Keg 2 — Measured fixture keg" }).click();
    const kegDeletion = page.locator("section", {
      has: page.getByRole("heading", { name: "Delete Keg" }),
    });
    await expect(kegDeletion).toContainText(
      "Keg 2 holds a Filled Keg that is still in use, so it can't be deleted.",
    );
    await expect(kegDeletion.getByRole("button", { name: "Delete Keg" })).toHaveCount(0);
    await kegDeletion.getByRole("link", { name: "Open the Filled Keg" }).click();
    await expect(page).toHaveURL(/\/admin\/keg-room\/fills\/[^/]+$/u);

    await page.goto("/admin/connections");
    await page.getByRole("link", { name: "Add connection" }).click();
    await page.getByRole("link", { name: "Scale or sensor" }).click();
    await expect(page).toHaveURL(/\/admin\/connections\/new\/scale$/u);
    await expect(page.getByRole("textbox", { name: "Key label" })).toHaveCount(0);
    await page.getByRole("textbox", { name: "Name" }).fill(`E2E added source ${mode}`);
    await page.getByRole("button", { name: "Add scale or sensor" }).click();
    await expect(page.getByRole("heading", { name: "Scale or sensor added" })).toBeVisible();
    await expect(page.locator("#machine-key")).toHaveText(/^tbk_/u);
    await page.context().close();
  });
}
