/// <reference lib="dom" />

// #253 PR 3 and #258: Beverage detail as link tabs with live save and the display colour
// picker, and Keg detail with its everyday forms open and the empty weight behind Advanced settings,
// which also works without JavaScript.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { saveLive } from "./helpers.ts";
import { signInForEta, signIn as signInPage } from "./helpers.ts";

async function signIn(browser: Browser, javaScriptEnabled: boolean): Promise<Page> {
  const context = await browser.newContext({ javaScriptEnabled });
  const page = await context.newPage();
  if (javaScriptEnabled) await signInPage(page);
  else await signInForEta(page);
  return page;
}

/** An SRM swatch: its radio is visually hidden, so a click lands on the label around it. */
function swatch(page: Page, srm: string): Locator {
  return page.locator("label.srm-swatch", {
    has: page.getByRole("radio", { name: srm, exact: true }),
  });
}

test("a new beer's tabs save live, and its colour follows SRM until picked", async ({ page }) => {
  await signInPage(page);
  const name = `Tabbed Amber ${Date.now()}`;
  await page.goto("/admin/beverages/new");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await swatch(page, "10").click();
  await page.getByRole("button", { name: "Add beverage" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);

  // Six link tabs, each a real URL that names the Beverage in the breadcrumb.
  const tabs = page.getByRole("navigation", { name: `${name} pages` });
  for (const label of ["Info", "Presentation", "Current usage", "Recipe", "Flavor", "Delete"])
    await expect(tabs.getByRole("link", { name: label, exact: true })).toBeVisible();

  // Info: identity saves live, and the Save button waits for a reason to be there.
  const details = page.locator("form", {
    has: page.getByRole("spinbutton", { name: "ABV (%)" }),
  });
  await expect(details.getByRole("button", { name: "Save details" })).toBeHidden();
  await details.getByRole("spinbutton", { name: "ABV (%)" }).fill("5.4");
  await saveLive(details, "Save details");
  await page.reload();
  await expect(page.getByRole("spinbutton", { name: "ABV (%)" })).toHaveValue("5.4");

  // Presentation: open, with the swatch chosen at creation and the colour matching it.
  await tabs.getByRole("link", { name: "Presentation", exact: true }).click();
  await expect(page.getByRole("radio", { name: "10", exact: true })).toBeChecked();
  await expect(page.locator("main details.disclosure")).toHaveCount(0);
  const colour = page.locator('input[name="displayColor"]');
  const reset = page.getByRole("button", { name: "Reset display color to match SRM" });
  const colourForm = page.locator("form", { has: colour });
  const srmForm = page.locator("form", { has: page.getByLabel("Exact SRM") });
  await expect(colour).toHaveValue("#a73d00");
  await expect(colour).toHaveAccessibleDescription("Matches SRM");
  await expect(reset).toHaveCount(0);

  // A swatch saves at once; the colour and the header cue follow it.
  const urlBefore = page.url();
  await swatch(page, "20").click();
  await saveLive(srmForm, "Save SRM");
  await expect(page.getByRole("radio", { name: "20", exact: true })).toBeChecked();
  await expect(colour).toHaveValue("#530c00");
  await expect(page.locator("[data-beverage-colour-cue] circle")).toHaveAttribute(
    "fill",
    /#530C00/iu,
  );

  // A picked colour overrides SRM, and its reset clears the override.
  await colour.fill("#336699");
  await saveLive(colourForm, "Save color");
  await expect(colour).toHaveAccessibleDescription("Custom color");
  await expect(reset).toBeVisible();
  const box = (await reset.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(48);
  expect(box.height).toBeGreaterThanOrEqual(47.5);
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect(colour).toHaveAccessibleDescription("Matches SRM");
  await expect(colour).toHaveValue("#530c00");
  await expect(colour).toBeFocused();
  expect(page.url()).toBe(urlBefore);

  await tabs.getByRole("link", { name: "Flavor", exact: true }).click();
  await page.getByRole("link", { name: "Taste this beer" }).click();
  await page.getByRole("button", { name: "Start tasting" }).click();
  await page.locator('input[name="body"][value="4"]').check();
  await page.getByRole("button", { name: "Save tasting" }).click();
  await expect(page.getByText("Full", { exact: true }).first()).toBeVisible();
});

for (const javaScriptEnabled of [true, false]) {
  const mode = javaScriptEnabled ? "on" : "off";

  test(`Keg detail keeps everyday forms open and the empty weight behind Advanced settings (JavaScript ${mode})`, async ({
    browser,
  }) => {
    const page = await signIn(browser, javaScriptEnabled);
    // A fresh number per run, since specs share one fixture server.
    const number = String(1_000 + ((Date.now() * 2 + (javaScriptEnabled ? 1 : 0)) % 8_000));
    await page.goto("/admin/keg-room/kegs/new");
    await page.getByRole("spinbutton", { name: "Keg number" }).fill(number);
    await page.getByRole("spinbutton", { name: "Capacity (gal)" }).fill("5");
    await page.getByRole("button", { name: "Add Keg" }).click();
    await page.getByRole("link", { name: new RegExp(`^Open Keg ${number}$`, "u") }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Keg ${number}`);
    const kegPage = new URL(page.url()).pathname;

    const label = page.locator("form", { has: page.getByRole("textbox", { name: "Label" }) });
    await label.getByRole("textbox", { name: "Label" }).fill("Spare");
    await saveLive(label, "Save label");
    const details = page.locator("form", {
      has: page.getByRole("spinbutton", { name: "Capacity (gal)" }),
    });
    await details.getByRole("spinbutton", { name: "Capacity (gal)" }).fill("4.9");
    await saveLive(details, "Save details");
    expect(new URL(page.url()).pathname).toBe(kegPage);

    // The empty weight is expert tuning: closed until opened, and its reason travels with the change.
    const advanced = page.locator("details.disclosure", { hasText: "Advanced settings" });
    await expect(advanced).not.toHaveAttribute("open", "");
    await advanced.locator("summary").click();
    const tare = page.locator("form", {
      has: page.getByRole("spinbutton", { name: "Empty keg weight (lb)" }),
    });
    await tare.getByRole("textbox", { name: "Correction reason" }).fill("Weighed empty");
    await tare.getByRole("spinbutton", { name: "Empty keg weight (lb)" }).fill("9.5");
    await saveLive(tare, "Save weight");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Keg ${number} — Spare`);
    await expect(page.getByRole("spinbutton", { name: "Capacity (gal)" })).toHaveValue("4.9");
    await page
      .locator("details.disclosure", { hasText: "Advanced settings" })
      .locator("summary")
      .click();
    await expect(page.getByText(/→ 9\.5 lb .*Weighed empty/u)).toBeVisible();
    await page.context().close();
  });
}
