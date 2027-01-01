/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { addHomeAssistant, addReceiver, signIn } from "./helpers.ts";

// What a connection gets, in which format and when, as the operator sets it up.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const width of [768, 1024])
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });
    test.beforeEach(({ page }) => signIn(page));

    test("a webhook gets a filter and its own JSON", async ({ page }, info) => {
      await addReceiver(page, `Receiver ${width}`);
      const row = (name: string) => page.getByRole("row", { name: new RegExp(`^${name}`, "u") });
      const shoot = async (name: string) => {
        await expectNoSidewaysScroll(page);
        await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
      };
      await row("Filter").getByRole("link").click();
      await expect(page.getByRole("heading", { level: 1, name: "Filter" })).toBeVisible();
      const taps = page.getByRole("group", { name: "Taps" });
      await expect(taps.getByRole("checkbox").first()).toBeHidden();
      await taps.getByText("Only these Taps").click();
      await taps.getByRole("checkbox").first().check();
      await page.getByLabel("Health warnings and low kegs").selectOption("critical");
      await shoot("filter");
      await page.getByRole("button", { name: "Save filter" }).click();
      await expect(page.getByText("Filter saved.")).toBeVisible();
      await expect(row("Filter")).toContainText("1 Tap, critical warnings only");

      await row("Message format").getByRole("link").click();
      await page.getByLabel("Message format").selectOption({ label: "My own JSON" });
      await page
        .getByLabel("Template for events")
        .fill('{"text":"{{event.summary}}, {{tap.nam}}"}');
      await expect(
        page
          .locator("form")
          .getByText(/\{\{tap\.nam\}\}/u)
          .last(),
      ).toBeVisible();
      await page
        .getByLabel("Template for events")
        .fill('{"text":"{{event.summary}}, {{tap.name}}"}');
      await expect(page.getByRole("region", { name: "Event preview" })).toContainText("Sample tap");
      await page.getByRole("button", { name: "Brewfather" }).click();
      await expect(page.getByRole("region", { name: "Live state preview" })).toContainText(
        '"volume_unit": "L"',
      );
      await shoot("format");
      await page.getByRole("button", { name: "Save format" }).click();
      await expect(page.getByText("Format saved.")).toBeVisible();
      await expect(row("Message format")).toContainText("My own JSON");
      await shoot("connection");
    });

    test("Home Assistant gets live state and sensors to paste", async ({ page }, info) => {
      const path = await addHomeAssistant(page, `Live ${width}`);
      await page.goto(`${path}/live-state`);
      await page.getByText("Send live state").click();
      await page.getByRole("button", { name: "Save live state" }).click();
      await expect(page.getByText("Live state saved.")).toBeVisible();
      await expect(async () => {
        await page.goto(path);
        await expect(page.getByText(/^On, last sent/u)).toBeVisible({ timeout: 200 });
      }).toPass();
      await page.goto(`${path}/live-state`);
      await expect(page.getByRole("textbox", { name: "For configuration.yaml" })).toHaveValue(
        /tapboard_state/u,
      );
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: info.outputPath("live-state.png"), fullPage: true });
      // Other specs share this taproom: nothing goes on being sent.
      await page.goto(path);
      await page.getByRole("switch", { name: "Turned on" }).click();
      await expect(page.getByText("Turned off.").first()).toBeVisible();
    });
  });
