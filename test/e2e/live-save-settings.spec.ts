/// <reference lib="dom" />

import { expect, test, type Browser, type Page } from "@playwright/test";

import { closeCurrentWar, saveLive, signIn, startWar, waitForAdminView } from "./helpers.ts";
import { signInForEta } from "./helpers.ts";

/** Signs in with JavaScript off, where the PIN form is submitted with its button. */
async function signInWithoutJavaScript(page: Page): Promise<void> {
  await signInForEta(page);
}

async function adminPage(browser: Browser, javaScriptEnabled: boolean) {
  const context = await browser.newContext({ javaScriptEnabled });
  const page = await context.newPage();
  if (javaScriptEnabled) await signIn(page);
  else await signInWithoutJavaScript(page);
  return { context, page };
}

/** The first Filled Keg page that still has its Featured switch. */
async function openActiveFill(page: Page): Promise<void> {
  await page.goto("/admin/keg-room");
  await waitForAdminView(page);
  const hrefs = await page
    .locator('a[href^="/admin/keg-room/fills/"]:not([href$="/new"])')
    .evaluateAll((links) => [...new Set(links.map((link) => link.getAttribute("href")!))]);
  for (const href of hrefs) {
    await page.goto(href);
    await waitForAdminView(page);
    if (await page.getByRole("switch", { name: "Featured" }).count()) return;
  }
  throw new Error("Expected a Filled Keg that has not ended.");
}

test("Filled Keg Featured switch saves without moving the page", async ({ page }) => {
  await signIn(page);
  await openActiveFill(page);
  const featured = page.getByRole("switch", { name: "Featured" });
  const status = page.locator("form", { has: featured }).locator("[data-autosave-status]");
  const original = await featured.isChecked();
  try {
    await page.setViewportSize({ width: 1280, height: 400 });
    await featured.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => window.scrollY);
    await featured.click();
    await expect(featured).toBeChecked({ checked: !original });
    await expect(status).toContainText("Saved");
    expect(new URL(page.url()).search).toBe("");
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await page.reload();
    await expect(featured).toBeChecked({ checked: !original });
  } finally {
    await page.reload();
    await featured.setChecked(original);
    await expect(status).toContainText("Saved");
  }
});

for (const javaScriptEnabled of [true, false]) {
  const mode = javaScriptEnabled ? "with JavaScript" : "without JavaScript";

  test(`System sign-in times save ${mode}`, async ({ browser }) => {
    const { context, page } = await adminPage(browser, javaScriptEnabled);
    await page.goto("/admin/system");
    const form = page.locator('form[action="/admin/system/session-policy"]');
    const inactivity = form.getByLabel("Sign out when idle for (minutes)");
    const absolute = Number(
      await form.getByLabel("Sign out in any case after (minutes)").inputValue(),
    );
    const original = await inactivity.inputValue();
    const changed = String(Number(original) < absolute ? Number(original) + 1 : absolute - 1);
    const save = form.getByRole("button", { name: "Save sign-in times" });
    try {
      if (javaScriptEnabled) await expect(save).toBeHidden();
      else await expect(save).toBeVisible();
      await inactivity.fill(changed);
      await saveLive(form, "Save sign-in times");
      if (javaScriptEnabled) await expect(page).toHaveURL(/\/admin\/system$/u);
      else await expect(page).toHaveURL(/\/admin\/system\?notice=/u);
      await page.goto("/admin/system");
      await expect(inactivity).toHaveValue(changed);
    } finally {
      await page.goto("/admin/system");
      await inactivity.fill(original);
      await saveLive(form, "Save sign-in times");
      await page.goto("/admin/system");
      await expect(inactivity).toHaveValue(original);
      await context.close();
    }
  });

  test(`Brewfather Batch discovery statuses save ${mode}, including empty selection`, async ({
    browser,
  }) => {
    const { context, page } = await adminPage(browser, javaScriptEnabled);
    await page.goto("/admin/connections/default");
    const form = page.locator('form[action="/admin/connections/brewfather/discovery-statuses"]');
    const statuses = ["Planning", "Brewing", "Fermenting", "Conditioning", "Completed", "Archived"];
    const save = form.getByRole("button", { name: "Save batch statuses" });
    const originals = new Map<string, boolean>();
    for (const label of statuses) {
      originals.set(label, await form.getByRole("switch", { name: label }).isChecked());
    }

    try {
      if (javaScriptEnabled) await expect(save).toBeHidden();
      else await expect(save).toBeVisible();

      const target = form.getByRole("switch", { name: "Planning" });
      const flipped = !originals.get("Planning");
      await target.setChecked(flipped);
      await saveLive(form, "Save batch statuses");
      await page.goto("/admin/connections/default");
      await expect(form.getByRole("switch", { name: "Planning" })).toBeChecked({
        checked: flipped,
      });

      // Uncheck every status and verify empty selection persists across reload.
      for (const label of statuses) {
        const toggle = form.getByRole("switch", { name: label });
        if (await toggle.isChecked()) {
          await toggle.setChecked(false);
          if (javaScriptEnabled) await saveLive(form, "Save batch statuses");
        }
      }
      if (!javaScriptEnabled) await saveLive(form, "Save batch statuses");
      await page.goto("/admin/connections/default");
      for (const label of statuses) {
        await expect(form.getByRole("switch", { name: label })).not.toBeChecked();
      }
    } finally {
      await page.goto("/admin/connections/default");
      for (const label of statuses) {
        const toggle = form.getByRole("switch", { name: label });
        const wanted = originals.get(label) ?? false;
        if ((await toggle.isChecked()) !== wanted) {
          await toggle.setChecked(wanted);
          if (javaScriptEnabled) await saveLive(form, "Save batch statuses");
        }
      }
      if (!javaScriptEnabled) await saveLive(form, "Save batch statuses");
      await context.close();
    }
  });
}

test("System and Logs settings save live with no Save buttons", async ({ browser }) => {
  const { context, page } = await adminPage(browser, true);
  await page.goto("/admin/system");
  for (const name of ["Save default values", "Save units and time zone", "Save sign-in times"]) {
    await expect(page.getByRole("button", { name })).toBeHidden();
  }
  // The PIN change stays an explicit action.
  await expect(
    page.getByRole("button", { name: "Change PIN and sign out everywhere" }),
  ).toBeVisible();

  const calculation = page.locator('form[action="/admin/system/calculation"]');
  const serving = calculation.getByLabel("Default serving size (fl oz)");
  const originalServing = await serving.inputValue();
  const retentionForm = page.locator('form[action="/admin/logs/retention"]');
  const activity = retentionForm.getByLabel("Activity log (days)");
  let originalActivity: string | undefined;
  try {
    await serving.fill(originalServing === "10" ? "16" : "10");
    await saveLive(calculation, "Save default values");
    await expect(page).toHaveURL(/\/admin\/system$/u);
    await page.reload();
    await expect(serving).toHaveValue(originalServing === "10" ? "16" : "10");

    // An invalid value is reported on its field and isn't saved.
    await serving.fill("0");
    await serving.blur();
    await expect(calculation.locator("[data-autosave-status]")).toHaveAttribute(
      "data-autosave-state",
      "error",
    );
    await expect(serving).toHaveAttribute("aria-invalid", "true");

    await page.goto("/admin/logs/retention");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeHidden();
    originalActivity = await activity.inputValue();
    const nextActivity = String(
      Number(originalActivity) < 3650 ? Number(originalActivity) + 1 : 3649,
    );
    await activity.fill(nextActivity);
    await saveLive(retentionForm, "Save");
    await page.reload();
    await expect(activity).toHaveValue(nextActivity);
  } finally {
    await page.goto("/admin/system");
    await serving.fill(originalServing);
    await saveLive(calculation, "Save default values");
    if (originalActivity !== undefined) {
      await page.goto("/admin/logs/retention");
      await activity.fill(originalActivity);
      await saveLive(retentionForm, "Save");
    }
    await context.close();
  }
});

test("the Tap Wars Mystery switch saves live and redraws what guests see", async ({ browser }) => {
  const { context, page } = await adminPage(browser, true);
  await closeCurrentWar(page);
  await startWar(page);
  const mystery = page.getByRole("switch", { name: "Mystery Tap for both Taps" });
  const form = page.locator('form[action$="/actions/mystery"]');
  const publicTitle = page.locator('[data-war-side="1"] .tap-wars-public-title');
  try {
    await expect(mystery).not.toBeChecked();
    const before = page.url();
    await mystery.click();
    await expect(mystery).toBeChecked();
    await expect(form.locator("[data-autosave-status]")).toHaveText(
      "Mystery Tap is on for both Tap War Taps.",
    );
    await expect(form).toContainText("Guests see “Mystery Tap” instead of either beer.");
    await expect(publicTitle).toHaveText("Public: Mystery Tap");
    expect(page.url()).toBe(before);

    await mystery.click();
    await expect(mystery).not.toBeChecked();
    await expect(form).toContainText("Guests see both beers.");
    await expect(publicTitle).toHaveText("Public: Tap Wars Amber");
    await page.reload();
    await expect(mystery).not.toBeChecked();
  } finally {
    await page.goto("/admin/tap-wars");
    await expect(mystery).toBeVisible();
    if (await mystery.isChecked()) {
      await mystery.click();
      await expect(mystery).not.toBeChecked();
    }
    await closeCurrentWar(page);
    await context.close();
  }
});

const SHARED_FORM = 'form[action$="/display/actions/shared"]';

/** The radio card for `value` in a Display choice group (the radio itself is visually hidden). */
function choice(page: Page, name: string, value: string) {
  return page.locator(`${SHARED_FORM} label:has(input[name="${name}"][value="${value}"])`);
}

async function checkedValue(page: Page, name: string): Promise<string> {
  return page
    .locator(`${SHARED_FORM} input[name="${name}"]:checked`)
    .getAttribute("value") as Promise<string>;
}

async function openDefaultTheme(page: Page): Promise<void> {
  await page.goto("/admin/display/shared");
  await waitForAdminView(page);
}

const preview = (page: Page) => page.frameLocator("[data-display-frame]");

test("Display Default theme saves live and the preview and public page follow", async ({
  browser,
}) => {
  const { context, page } = await adminPage(browser, true);
  await openDefaultTheme(page);
  const form = page.locator(SHARED_FORM);
  const originalTheme = await checkedValue(page, "theme");
  const theme = originalTheme === "warm_pub" ? "cyberpunk" : "warm_pub";
  try {
    await expect(form.getByRole("button", { name: "Save default theme" })).toBeHidden();
    await choice(page, "theme", theme).click();
    await saveLive(form, "Save default theme");
    await expect(form.locator("[data-autosave-status]")).toHaveText("Saved");
    await expect(page).toHaveURL(/\/admin\/display\/shared$/u);
    await expect(preview(page).locator("html")).toHaveAttribute("data-theme", theme);
    const guest = await context.newPage();
    await guest.goto("/");
    await expect(guest.locator("html")).toHaveAttribute("data-theme", theme);
    await guest.close();
    await openDefaultTheme(page);
    expect(await checkedValue(page, "theme")).toBe(theme);
  } finally {
    await openDefaultTheme(page);
    if ((await checkedValue(page, "theme")) !== originalTheme) {
      await choice(page, "theme", originalTheme).click();
      await saveLive(form, "Save default theme");
      await openDefaultTheme(page);
      expect(await checkedValue(page, "theme")).toBe(originalTheme);
    }
    await context.close();
  }
});

test("Display Tap-card metrics save live and the preview follows", async ({ browser }) => {
  const { context, page } = await adminPage(browser, true);
  await openDefaultTheme(page);
  const form = page.locator('form[action$="/display/actions/tap-card"]');
  const srm = form.getByRole("switch", { name: "SRM", exact: true });
  // The fixture beers have no SRM, so ABV shows that the preview follows.
  const abv = form.getByRole("switch", { name: "ABV", exact: true });
  const previewCard = preview(page).locator('[data-tap-number="4"]');
  const wasShown = await srm.isChecked();
  await expect(abv).toBeChecked();
  await expect(previewCard).toContainText("5.0%");
  try {
    await page.setViewportSize({ width: 1280, height: 500 });
    await srm.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => window.scrollY);
    await srm.setChecked(!wasShown);
    await saveLive(form, "Save Tap cards");
    await expect(form.locator("[data-autosave-status]")).toHaveText("Saved");
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await expect(page).toHaveURL(/\/admin\/display\/shared$/u);
    await abv.setChecked(false);
    await expect(previewCard).not.toContainText("5.0%");
    await openDefaultTheme(page);
    await expect(srm).toBeChecked({ checked: !wasShown });
    await expect(abv).not.toBeChecked();
    await expect(previewCard).toContainText("Fixture style");
    await expect(previewCard).not.toContainText("5.0%");
  } finally {
    await openDefaultTheme(page);
    for (const [control, shown] of [
      [srm, wasShown],
      [abv, true],
    ] as const) {
      if ((await control.isChecked()) === shown) continue;
      await control.setChecked(shown);
      await saveLive(form, "Save Tap cards");
    }
    await openDefaultTheme(page);
    await expect(srm).toBeChecked({ checked: wasShown });
    await expect(abv).toBeChecked();
    await context.close();
  }
});

test("a Units save on System and a Default theme save each make the other form stale", async ({
  browser,
}) => {
  const { context, page } = await adminPage(browser, true);
  const system = await context.newPage();
  await openDefaultTheme(page);
  const form = page.locator(SHARED_FORM);
  const originalTheme = await checkedValue(page, "theme");
  const theme = originalTheme === "warm_pub" ? "cyberpunk" : "warm_pub";
  await system.goto("/admin/system");
  const units = system.locator('form[action="/admin/system/units"]');
  const unitSystem = units.getByLabel("Units");
  const originalUnits = await unitSystem.inputValue();
  const otherUnits = originalUnits === "us" ? "metric" : "us";
  const { promise: late, resolve: hear } = Promise.withResolvers<void>();
  const status: number[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/display/actions/shared")) status.push(response.status());
  });
  try {
    // The page hears of the save too late, so its next one is based on an older revision. The
    // server refuses it, and the form sends it again, because Units are none of its fields.
    await page.route("**/api/admin/display/shared/view", async (route) => {
      await late;
      await route.continue();
    });
    await unitSystem.selectOption(otherUnits);
    await saveLive(units, "Save units and time zone");
    await choice(page, "theme", theme).click();
    await expect.poll(() => status).toEqual([409]);
    hear();
    await expect.poll(() => status).toEqual([409, 200]);
    await openDefaultTheme(page);
    expect(await checkedValue(page, "theme")).toBe(theme);
    await expect(form.getByRole("alert")).toHaveCount(0);

    // System was opened before that save.
    await unitSystem.selectOption(originalUnits);
    await expect(units.getByRole("status")).toHaveText(
      "Conflict — reload to review the current value",
    );
    await system.reload();
    await expect(unitSystem).toHaveValue(otherUnits);
  } finally {
    hear();
    await openDefaultTheme(page);
    if ((await checkedValue(page, "theme")) !== originalTheme) {
      await choice(page, "theme", originalTheme).click();
      await saveLive(form, "Save default theme");
    }
    await system.goto("/admin/system");
    if ((await unitSystem.inputValue()) !== originalUnits) {
      await unitSystem.selectOption(originalUnits);
      await saveLive(units, "Save units and time zone");
    }
    await context.close();
  }
});

test("the System time zone saves live and Admin dates follow it", async ({ browser }) => {
  const { context, page } = await adminPage(browser, true);
  await page.goto("/admin/system");
  const units = page.locator('form[action="/admin/system/units"]');
  const zone = units.getByLabel("Time zone");
  const original = await zone.inputValue();
  try {
    await zone.selectOption("America/New_York");
    await saveLive(units, "Save units and time zone");
    await page.goto("/admin/logs");
    await expect(page.getByRole("columnheader", { name: "Time", exact: true })).toBeVisible();
    await expect(page.locator("table time").first()).toHaveText(/ [AP]M E[SD]T$/u);
    await page.goto("/admin/system");
    await expect(zone).toHaveValue("America/New_York");
  } finally {
    await page.goto("/admin/system");
    if ((await zone.inputValue()) !== original) {
      await zone.selectOption(original);
      await saveLive(units, "Save units and time zone");
    }
    await context.close();
  }
});
