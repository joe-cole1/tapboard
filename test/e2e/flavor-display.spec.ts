/// <reference lib="dom" />
import { readFileSync, mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

import {
  DISPLAY_ACCENTS,
  DISPLAY_FONTS,
  DISPLAY_THEMES,
} from "../../src/features/display/types.ts";

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
  ).toBe(false);
}
test("flavor guidance renders one chosen point per visible bar", async ({ page }) => {
  const dashboard = (await (await page.request.get("/api/public/dashboard")).json()) as {
    taps: { tapNumber: number; storyPath: string | null }[];
  };
  const story = dashboard.taps.find((tap) => tap.tapNumber === 1)?.storyPath;
  if (!story) throw new Error("Missing normal fixture Story.");
  for (const width of [320, 360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(story);
    await expect(page.getByRole("heading", { name: "Flavor profile", exact: true })).toBeVisible();
    const rows = page.locator(".flavor-result");
    expect(await rows.count()).toBeGreaterThan(0);
    for (const row of await rows.all()) {
      await expect(row.locator(".taste-brick")).toHaveCount(5);
      await expect(row.locator(".taste-brick--chosen")).toHaveCount(1);
    }
    await noOverflow(page);
  }
  // The brewer's description wins on the page; the generated sentence stays in the JSON.
  const json = (await (await page.request.get(`/api/public${story}`)).json()) as {
    flavor: { summary: string | null } | null;
  };
  const summary = json.flavor?.summary;
  expect(typeof summary).toBe("string");
  await expect(page.getByText(summary!, { exact: true })).toHaveCount(0);
});
test("a Story opens with this device's own theme, accent and font", async ({ page }) => {
  const dashboard = (await (await page.request.get("/api/public/dashboard")).json()) as {
    taps: { tapNumber: number; storyPath: string | null }[];
  };
  const story = dashboard.taps.find((tap) => tap.tapNumber === 1)?.storyPath;
  if (!story) throw new Error("Missing normal fixture Story.");
  await page.goto(story);
  // Every choice the server offers must survive the browser's own checks.
  for (const [name, choices] of [
    ["theme", DISPLAY_THEMES],
    ["accent", DISPLAY_ACCENTS],
    ["font", DISPLAY_FONTS],
  ] as const) {
    for (const choice of choices) {
      await page.evaluate(
        (overrides) =>
          localStorage.setItem(
            "tapboard.v2.display-preferences.v1",
            JSON.stringify({ version: 1, overrides }),
          ),
        { [name]: choice },
      );
      const stylesheet = page.waitForResponse(
        (response) => new URL(response.url()).searchParams.get(name) === choice,
      );
      await page.reload();
      expect((await stylesheet).ok(), `${name} ${choice}`).toBe(true);
    }
  }
  await page.evaluate(() =>
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: "copper_kettle" } }),
    ),
  );
  await page.reload();
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(246, 239, 226)");
});
test("isolated corpus preview displays privacy-safe fixture guidance and captures representative layouts", async ({
  browser,
}) => {
  test.setTimeout(120000);
  test.skip(
    process.env.TAPBOARD_FLAVOR_PREVIEW !== "1",
    "Requires the explicit isolated offline preview server.",
  );
  const manifest = JSON.parse(
    readFileSync("/tmp/tapboard-sensory-preview/manifest.json", "utf8"),
  ) as {
    taps: { label: string; caseId: string; tapId: string; beverageId: string; storyPath: string }[];
  };
  mkdirSync("/tmp/tapboard-sensory-preview/screenshots", { recursive: true });
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  for (const theme of ["modern_dark", "light_minimal"]) {
    await page.goto("/");
    await page.evaluate(
      (theme) =>
        localStorage.setItem(
          "tapboard.v2.display-preferences.v1",
          JSON.stringify({ version: 1, overrides: { theme } }),
        ),
      theme,
    );
    for (const tap of manifest.taps.slice(0, 7))
      for (const width of [320, 360, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(tap.storyPath);
        await expect(page.locator(".flavor-result").first()).toBeVisible();
        await noOverflow(page);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        if (width < 768) await expect(page.locator(".sensory-radar-figure")).toBeHidden();
        if (width === 390 || width === 1280)
          await page.screenshot({
            path: `/tmp/tapboard-sensory-preview/screenshots/${tap.caseId}-${theme}-${width}.png`,
            fullPage: true,
          });
      }
  }
  const incomplete = manifest.taps[6]!;
  await page.goto(incomplete.storyPath);
  await expect(page.locator(".sensory-radar-figure")).toHaveCount(0);
  await expect(page.locator(".sensory-row--unknown")).toHaveCount(0);
  const barrel = manifest.taps[5]!;
  await page.goto(barrel.storyPath);
  await expect(page.locator(".flavor-process-tags")).toContainText("Bourbon barrel-aged");
  await expect(page.locator(".flavor-process-tags")).not.toContainText(/days|years/u);
  const hidden = manifest.taps[7]!;
  await page.goto(hidden.storyPath);
  await expect(page.locator(".flavor-result")).toHaveCount(0);
  await expect(page.locator(".flavor-notes,.flavor-process-tags,.flavor-disclosure")).toHaveCount(
    0,
  );
  const sensoryOnly = manifest.taps[8]!;
  await page.goto(sensoryOnly.storyPath);
  await expect(page.locator(".flavor-result").first()).toBeVisible();
  await expect(page.locator(".flavor-process-tags")).toHaveCount(0);
  const json = await (await page.request.get(`/api/public/taps/${sensoryOnly.tapId}/story`)).text();
  expect(json).not.toContain("sourcePath");
  expect(json).not.toContain("evidenceReferences");
  expect(json).not.toContain("Bourbon barrel-aged");
  await page.goto(manifest.taps[0]!.storyPath);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noOverflow(page);
  await page.screenshot({
    path: "/tmp/tapboard-sensory-preview/screenshots/text-zoom-200.png",
    fullPage: true,
  });
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(/\/admin\/overview$/u);
  await page.goto(`/admin/beverages/${manifest.taps[0]!.beverageId}/flavor`);
  await expect(page.getByRole("heading", { name: "What the estimate uses" })).toBeVisible();
  await page.getByRole("link", { name: "Taste this beer" }).click();
  await page.getByRole("button", { name: "Start tasting" }).click();
  await page.locator('input[name=body][value="4"]').check();
  await page.getByRole("button", { name: "Save tasting" }).click();
  await expect(page.getByText("What guests see")).toBeVisible();
  const after = (await (
    await page.request.get(`/api/public/taps/${manifest.taps[0]!.tapId}/story`)
  ).json()) as { sensory: Record<"body" | "malt", { value: number | null }> };
  expect(after.sensory.body.value).toBe(5);
  expect(after.sensory.malt.value).toBeNull();
  const noJsContext = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 900 },
  });
  const noJsPage = await noJsContext.newPage();
  await noJsPage.goto(manifest.taps[0]!.storyPath);
  await expect(noJsPage.locator(".flavor-result").first()).toBeVisible();
  await noOverflow(noJsPage);
  await noJsPage.screenshot({
    path: "/tmp/tapboard-sensory-preview/screenshots/B064-nojs-390.png",
    fullPage: true,
  });
  await noJsContext.close();
  await context.close();
});

test("wide Story fills the row when Mystery hides flavor", async ({ page }) => {
  const dashboard = (await (await page.request.get("/api/public/dashboard")).json()) as {
    taps: { tapNumber: number; storyPath: string | null }[];
  };
  const story = dashboard.taps.find((tap) => tap.tapNumber === 1)?.storyPath;
  if (!story) throw new Error("Missing normal fixture Story.");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(story);
  await expect(page.getByRole("heading", { name: "Flavor profile", exact: true })).toBeVisible();
  const overview = page.getByRole("region", { name: "Overview" });
  const main = page.getByRole("main");
  const fullWidth = (await main.boundingBox())!.width;
  expect((await overview.boundingBox())!.width).toBeLessThan(fullWidth * 0.65);
  await page.screenshot({ path: test.info().outputPath("story-1920-with-flavor.png") });
  const hiddenStory = dashboard.taps.find((tap) => tap.tapNumber === 3)?.storyPath;
  if (!hiddenStory) throw new Error("Missing Mystery fixture Story.");
  await page.goto(hiddenStory);
  await expect(page.getByRole("heading", { name: "Flavor profile", exact: true })).toHaveCount(0);
  expect((await overview.boundingBox())!.width).toBeGreaterThan(fullWidth * 0.9);
  await noOverflow(page);
  await page.screenshot({ path: test.info().outputPath("story-1920-without-flavor.png") });
});
