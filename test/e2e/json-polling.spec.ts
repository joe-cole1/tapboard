/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { addAddress, mapField, signIn } from "./helpers.ts";

// A device's address, from adding it to a mapped reading, as the operator does it.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const [width, tapNumber] of [
  [768, 63],
  [1024, 64],
] as const)
  test(`an address is added, mapped, tested and changed at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page);
    await page.goto("/admin/taps/new");
    await page.getByLabel("Tap number").fill(String(tapNumber));
    await page.getByRole("button", { name: "Add Tap" }).click();
    await expect(page.getByText("Tap added.")).toBeVisible();

    await page.goto("/admin/connections/new/json-polling");
    await expect(page.getByRole("button", { name: "Add JSON address" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("add.png"), fullPage: true });
    await expectNoSidewaysScroll(page);

    const name = `Flow meter ${tapNumber}`;
    await addAddress(page, name, "http://device.example/status");
    await expect(page.getByText("Connection added.")).toBeVisible();
    await mapField(page, "flow.liters");
    const row = page.getByRole("group", { name: "Field 1", exact: true });
    await expect(row.getByLabel("Field", { exact: true })).toHaveValue("flow.liters");
    await page.screenshot({ path: info.outputPath("mapping.png"), fullPage: true });
    await row.getByLabel("What it is").selectOption("dispensed_volume:l");
    await row.getByLabel("Belongs to").selectOption(`tap:${tapNumber}`);
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();

    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText("Test worked.", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("row", { name: /flow\.liters 12\.5/u })).toBeVisible();
    await expect(page.getByText("Replace key")).toHaveCount(0);
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath("connection.png"), fullPage: true });

    await page.getByRole("textbox", { name: "Address" }).fill("http://broken.example/status");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(
      page.getByText("Settings saved. Reading it failed: The device answered with an error (404)."),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Address" })).toHaveValue(
      "http://broken.example/status",
    );
    await page.screenshot({ path: info.outputPath("problem.png"), fullPage: true });
  });
