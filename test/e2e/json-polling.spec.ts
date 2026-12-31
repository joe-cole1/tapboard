/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { addAddress, signIn } from "./helpers.ts";
import { createTapFixture, signInForEta } from "./helpers.ts";

// A device's address, from adding it to a mapped reading, as the operator does it.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const [width, tapNumber, javaScriptEnabled] of [
  [768, 63, true],
  [1024, 64, true],
  [1024, 65, false],
] as const)
  test.describe(`${width}px with JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled, viewport: { width, height: 900 } });

    test("an address is added, mapped, tested and changed", async ({ page }, info) => {
      if (javaScriptEnabled) {
        await signIn(page);
        await page.goto("/admin/taps/new");
        await page.getByLabel("Tap number").fill(String(tapNumber));
        await page.getByRole("button", { name: "Add Tap" }).click();
        await expect(page.getByText("Tap added.")).toBeVisible();
      } else {
        await signInForEta(page);
        await createTapFixture(page, tapNumber);
      }

      await page.goto("/admin/connections/new/json-polling");
      await page.screenshot({ path: info.outputPath("add.png"), fullPage: true });
      if (javaScriptEnabled) await expectNoSidewaysScroll(page);

      const name = `Flow meter ${tapNumber}`;
      await addAddress(page, name, "http://device.example/status");
      await expect(page.getByText("Connection added.")).toBeVisible();
      const row = page.getByRole("group", { name: "Field 1", exact: true });
      await expect(row.getByLabel("Field", { exact: true })).toHaveValue("flow.liters");
      await page.screenshot({ path: info.outputPath("mapping.png"), fullPage: true });
      await row.getByLabel("What it is").selectOption("dispensed_volume:l");
      await row.locator("select[name$=_belongs]").selectOption(`tap:${tapNumber}`);
      await page.getByRole("button", { name: "Save mapping" }).click();
      await expect(page.getByText("Mapping saved.")).toBeVisible();

      await page.getByRole("button", { name: "Test connection" }).click();
      await expect(page.getByText("Test worked.", { exact: true })).toBeVisible();
      await expect(page.getByRole("row", { name: /flow\.liters 12\.5/u })).toBeVisible();
      await expect(page.getByRole("button", { name: "Replace key" })).toHaveCount(0);
      if (javaScriptEnabled) await expectNoSidewaysScroll(page);
      await page.screenshot({ path: info.outputPath("connection.png"), fullPage: true });

      await page.getByLabel("Address", { exact: true }).fill("http://broken.example/status");
      await page.getByRole("button", { name: "Save settings" }).click();
      await expect(
        page.getByText(
          "Settings saved. Reading it failed: The device answered with an error (404).",
        ),
      ).toBeVisible();
      await expect(page.getByLabel("Address", { exact: true })).toHaveValue(
        "http://broken.example/status",
      );
      await page.screenshot({ path: info.outputPath("problem.png"), fullPage: true });
    });
  });
