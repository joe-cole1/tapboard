/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { addHomeAssistant, signIn } from "./helpers.ts";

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
      if (javaScriptEnabled) await signIn(page);
      else {
        await page.goto("/admin/login");
        await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
        await page.getByRole("button", { name: "Sign in" }).click();
      }
      await page.goto("/admin/taps/new");
      await page.getByLabel("Tap number").fill(String(tapNumber));
      await page.getByRole("button", { name: "Add Tap" }).click();
      await expect(page.getByText("Tap added.")).toBeVisible();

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
      await page.goto("/admin/taps");
      await page.getByRole("link", { name: `Open Tap ${tapNumber}`, exact: true }).click();
      await page.getByRole("link", { name: "Identity", exact: true }).click();
      await page.locator("summary", { hasText: "Retire Tap" }).click();
      await page.getByRole("button", { name: "Retire Tap" }).click();
      await expect(page.getByText(/retired tap/iu).first()).toBeVisible();
    });
  });
