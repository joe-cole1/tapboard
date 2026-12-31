/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { addHomeAssistant, signIn } from "./helpers.ts";
import { startFakeHomeAssistant } from "../fixtures/fake-home-assistant.ts";
import { createTapFixture, retireTapFixture, signInForEta } from "./helpers.ts";

// A sensor that is already in Home Assistant, from picking it to a reading, as the operator does it.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const [width, tapNumber, javaScriptEnabled] of [
  [768, 73, true],
  [1024, 74, true],
  [1024, 75, false],
] as const)
  test.describe(`${width}px with JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled, viewport: { width, height: 900 } });

    test("a sensor is picked, mapped and gives a reading", async ({ page }, info) => {
      let fixture: string | undefined;
      if (javaScriptEnabled) {
        await signIn(page);
        await page.goto("/admin/taps/new");
        await page.getByLabel("Tap number").fill(String(tapNumber));
        await page.getByRole("button", { name: "Add Tap" }).click();
        await expect(page.getByText("Tap added.")).toBeVisible();
      } else {
        await signInForEta(page);
        fixture = await createTapFixture(page, tapNumber);
      }

      const path = await addHomeAssistant(page, `Home Assistant ${tapNumber}`);
      if (javaScriptEnabled) await expectNoSidewaysScroll(page);
      await page.screenshot({ path: info.outputPath("before.png"), fullPage: true });
      await page.getByRole("link", { name: "Choose sensors" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Choose sensors" })).toBeVisible();
      await expect(page.locator("#mapping-fields option")).toHaveCount(1_002);
      await expect(page.locator('#mapping-fields option[value="sensor.keg_1_weight"]')).toHaveText(
        "Keg 1 weight, 23.5 kg",
      );
      await expect(page.getByText("Time field")).toHaveCount(0);

      const weight = page.getByRole("group", { name: "Sensor 1", exact: true });
      await weight.getByLabel("Sensor", { exact: true }).fill("sensor.keg_1_weight");
      await weight.getByLabel("What it is").selectOption("total_weight:lb");
      await weight.locator("select[name$=_belongs]").selectOption(`tap:${tapNumber}`);
      const temperature = page.getByRole("group", { name: "Sensor 2", exact: true });
      await temperature.getByLabel("Sensor", { exact: true }).fill("sensor.keg_1_temperature");
      await temperature.getByLabel("What it is").selectOption("temperature:f");
      await temperature.locator("select[name$=_belongs]").selectOption(`tap:${tapNumber}`);
      if (!javaScriptEnabled)
        await page.getByRole("button", { name: "Preview", exact: true }).click();
      await expect(page.getByText("Home Assistant gives this in kg.")).toBeVisible();
      await page.screenshot({ path: info.outputPath("mapping.png"), fullPage: true });
      if (javaScriptEnabled) await expectNoSidewaysScroll(page);

      await weight.getByLabel("What it is").selectOption("total_weight:kg");
      await page.getByRole("button", { name: "Save mapping" }).click();
      await expect(page.getByText("Mapping saved.")).toBeVisible();
      await expect(async () => {
        await page.goto(path);
        await expect(page.getByText(/^Last reading/u)).toBeVisible({ timeout: 200 });
      }).toPass();
      await expect(page.getByRole("row", { name: /sensor\.keg_1_weight 23\.5/u })).toBeVisible();
      if (javaScriptEnabled) await expectNoSidewaysScroll(page);
      await page.screenshot({ path: info.outputPath("connection.png"), fullPage: true });

      // Turned off, nothing is read and the list of sensors can't be fetched.
      await page.getByRole("switch", { name: "Turned on" }).click();
      await expect(page.getByText("Turned off.").first()).toBeVisible();

      // Other specs share this taproom and count the Taps on its display.
      if (fixture !== undefined) {
        await retireTapFixture(page, fixture);
      } else {
        await page.goto("/admin/taps");
        await page.getByRole("link", { name: `Open Tap ${tapNumber}`, exact: true }).click();
        await page.getByRole("link", { name: "Identity", exact: true }).click();
        await page.locator("summary", { hasText: "Retire Tap" }).click();
        await page.getByRole("button", { name: "Retire Tap" }).click();
        await expect(page.getByText(/retired tap/iu).first()).toBeVisible();
      }
    });
  });

test("ADR-0010 h: static and secret headers survive an Eta settings edit and reach Home Assistant", async ({
  page,
}) => {
  const fake = await startFakeHomeAssistant();
  try {
    await signIn(page);
    await page.goto("/admin/connections/new/home-assistant");
    await page.getByLabel("Name", { exact: true }).fill("Proxy headers");
    await page.getByLabel("Address", { exact: true }).fill(fake.baseUrl);
    await page.getByLabel("Access token").fill("fixture-ha-token");
    await page.getByText("Add header", { exact: true }).first().click();
    await page.locator('[name="static_header_0_name"]').fill("X-Site");
    await page.locator('[name="static_header_0_value"]').fill("cellar");
    await page.getByText("Add secret header", { exact: true }).first().click();
    await page.locator('[name="secret_header_0_name"]').fill("X-Proxy-Key");
    await page.locator('[name="secret_header_0_value"]').fill("fixture-proxy-key");
    await page.getByRole("button", { name: "Add Home Assistant" }).click();
    await expect(page.getByText("Connection added.")).toBeVisible();
    const settings = page.locator('form[action$="/settings"]');
    await settings.getByRole("textbox", { name: "Name", exact: true }).fill("Proxy headers edited");
    await settings.getByRole("textbox", { name: "Name", exact: true }).press("Tab");
    await expect(settings.locator("[data-autosave-status]")).toContainText(/Saved/u);
    await page.reload();
    await expect(settings.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
      "Proxy headers edited",
    );
    expect(await page.content()).not.toContain("fixture-proxy-key");
    const before = fake.upgrades.length;
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText("Test worked.")).toBeVisible();
    expect(fake.upgrades.slice(before)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ "x-site": "cellar", "x-proxy-key": "fixture-proxy-key" }),
      ]),
    );
    await page.getByRole("switch", { name: "Turned on" }).click();
    await expect(page.getByText("Turned off.").first()).toBeVisible();
  } finally {
    await fake.close();
  }
});
