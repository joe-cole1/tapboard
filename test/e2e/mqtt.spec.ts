/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { addBroker, addReadKey, signIn } from "./helpers.ts";
import { createTapFixture, retireTapFixture, signInForEta } from "./helpers.ts";

// A broker from adding it to a reading and live state, and a program that asks with a read key.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const [width, tapNumber, javaScriptEnabled] of [
  [768, 68, true],
  [1024, 69, true],
  [1024, 71, false],
] as const)
  test.describe(`${width}px with JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled, viewport: { width, height: 900 } });

    test("topics are found and read, live state is sent, and a key reads it", async ({
      page,
    }, info) => {
      const shot = async (name: string) => {
        if (javaScriptEnabled) await expectNoSidewaysScroll(page);
        await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
      };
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

      const path = await addBroker(page, `Broker ${tapNumber}`);
      await expect(page.getByText("Nothing to do yet.")).toBeVisible();
      await shot("broker");
      await page.getByRole("link", { name: "Choose topics" }).click();
      await page.getByLabel("Topic to listen to").fill("cellar/#");
      await page.getByRole("button", { name: "Find topics" }).click();
      await expect(page.getByRole("row", { name: /cellar\/keg-1\.kg 23\.5/u })).toBeVisible();
      await expect(
        page.getByRole("row", {
          name: /cellar\/keg-9\.kg 12\.5 Stored by the broker, not counted/u,
        }),
      ).toBeVisible();

      const first = page.getByRole("group", { name: "Topic 1", exact: true });
      await expect(first.getByLabel("Topic", { exact: true })).toHaveValue("cellar/keg-1.kg");
      await first.getByLabel("What it is").selectOption("total_weight:kg");
      await first.locator("select[name$=_belongs]").selectOption(`tap:${tapNumber}`);
      if (!javaScriptEnabled)
        await page.getByRole("button", { name: "Preview", exact: true }).click();
      await expect(
        page.getByText(new RegExp(`23\\.5 → .* → Tap ${tapNumber} level`, "u")),
      ).toBeVisible();
      await shot("mapping");
      await page.getByRole("button", { name: "Save mapping" }).click();
      await expect(page.getByText("Mapping saved.")).toBeVisible();
      await expect(async () => {
        await page.goto(path);
        await expect(page.getByText(/^Last reading/u)).toBeVisible({ timeout: 200 });
      }).toPass();

      await page.getByRole("link", { name: "Live state", exact: true }).click();
      await page.getByText("Send live state").click();
      await page.getByLabel("Topic word").fill(`tap-${tapNumber}`);
      await page.getByText("Add them to Home Assistant").click();
      await page.getByRole("button", { name: "Save live state" }).click();
      await expect(page.getByText("Live state saved.")).toBeVisible();
      await expect(async () => {
        await page.goto(path);
        await expect(page.getByText("Live state sent").first()).toBeVisible({ timeout: 200 });
      }).toPass();
      await shot("connected");
      await page.goto(`${path}/live-state`);
      await expect(
        page.getByRole("row", { name: new RegExp(`Tap ${tapNumber} tap-`, "u") }),
      ).toBeVisible();
      await shot("live-state");

      const reader = await addReadKey(page, `Screen ${tapNumber}`);
      await expect(page.getByText("Not used yet.")).toBeVisible();
      const answer = await fetch(new URL("/api/v1/state", page.url()), {
        headers: { authorization: `Bearer ${reader.key}` },
      });
      expect(answer.status).toBe(200);
      const { states } = (await answer.json()) as { states: { tap?: { number: number } }[] };
      expect(states.some(({ tap }) => tap?.number === tapNumber)).toBe(true);
      await page.goto(reader.path);
      await expect(page.getByText(/^Last used/u)).toBeVisible();
      await expect(page.getByText(reader.key)).toHaveCount(0);
      await shot("read-key");

      // Turned off, so later specs share the taproom without it.
      await page.goto(path);
      await page.getByRole("switch", { name: "Turned on" }).click();
      await expect(page.getByText("Turned off.").first()).toBeVisible();
      // Other specs count the Taps on its display.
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
