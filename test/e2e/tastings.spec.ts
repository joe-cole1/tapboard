/// <reference lib="dom" />
import { test, expect, type Page } from "@playwright/test";
import type { AdminTag } from "../../src/shared/web/admin.ts";
import { logOut, signIn, unlock } from "./helpers.ts";

async function tapTastingLink(page: Page, number: number): Promise<string> {
  const response = await page.request.get(`/api/admin/tags/tap/${number}`);
  expect(response.ok()).toBe(true);
  const tag = (await response.json()) as AdminTag;
  const href = [...tag.actions, ...tag.more].find((action) =>
    action.href?.includes("/taste?"),
  )?.href;
  if (!href) throw new Error(`Expected a tasting link for Tap ${number}.`);
  return href;
}

/** Runs `body` in the sample workspace, and leaves the workspace as it was. */
async function inSimulation(page: Page, body: () => Promise<void>): Promise<void> {
  await signIn(page);
  await page.goto("/admin/simulator");
  const simulation = page.getByRole("switch", { name: "Enable simulation" });
  const wasEnabled = (await simulation.getAttribute("aria-checked")) === "true";
  if (!wasEnabled) {
    await simulation.click();
    await expect(simulation).toHaveAttribute("aria-checked", "true");
  }
  try {
    await body();
  } finally {
    // An unfinished tasting asks before it is left.
    page.once("dialog", (dialog) => void dialog.accept().catch(() => undefined));
    if (!wasEnabled) {
      await page.goto("/admin/simulator");
      await simulation.click();
      await expect(simulation).toHaveAttribute("aria-checked", "false");
    }
  }
}

test("blind tasting conceals the recipes and keeps a full form through a refusal and a lock", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 320, height: 900 });
  await inSimulation(page, async () => {
    let contents: string | undefined;
    for (const tap of [1, 3, 7]) {
      await page.goto(await tapTastingLink(page, tap));
      await page.getByRole("switch", { name: "Show engine predictions" }).uncheck();
      await page.getByRole("button", { name: "Start tasting" }).click();
      await expect(page.locator(".taste-axis")).toHaveCount(6);
      await expect(
        page
          .locator(".taste-form")
          .locator(".taste-dot,.taste-range,.taste-chip--recipe,input:checked"),
      ).toHaveCount(0);
      const snapshot = await page.locator(".taste-form").ariaSnapshot();
      expect(snapshot).not.toContain("(recipe)");
      expect(snapshot).not.toContain("Usual for the style");
      if (contents) expect(snapshot).toEqual(contents);
      contents = snapshot;
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      for (const bar of await page.locator(".taste-axis").all()) {
        expect(
          await bar
            .locator(".taste-brick")
            .evaluateAll(
              (nodes) => new Set(nodes.map((n) => getComputedStyle(n).backgroundColor)).size,
            ),
        ).toBe(1);
      }
    }
    const body = page.locator('input[name=body][value="0"]');
    await body.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('input[name=body][value="1"]')).toBeChecked();
    const words = page.locator('input[name^="word_"]');
    await expect(words).toHaveCount(148);
    // Three at most: ticking them all keeps the first three.
    await page.getByText("More words", { exact: true }).click();
    await words.evaluateAll(async (nodes) => {
      for (const node of nodes) {
        (node as HTMLInputElement).click();
        await new Promise(requestAnimationFrame);
      }
    });
    await expect(page.locator('input[name^="word_"]:checked')).toHaveCount(3);
    const note = "é".repeat(1000);
    await page.getByRole("textbox", { name: "Note" }).fill(note + "é");
    await page.locator("input[name=green]").check();
    const keptForm = async (text: string) => {
      await expect(page.locator('input[name^="word_"]:checked')).toHaveCount(3);
      await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue(text);
      await expect(page.locator('input[name=body][value="1"]')).toBeChecked();
      await expect(page.locator("input[name=green]")).toBeChecked();
    };
    await page.getByRole("button", { name: "Save tasting" }).click();
    await expect(page.getByRole("textbox", { name: "Note" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await keptForm(note + "é");
    await page.getByRole("textbox", { name: "Note" }).fill(note);
    await logOut(page);
    await unlock(page);
    await keptForm(note);
  });
});

test("saving a setup style preserves the switch choices", async ({ page }) => {
  await inSimulation(page, async () => {
    await page.goto((await tapTastingLink(page, 3)) + "&recipe=0&style=1");
    const recipe = page.getByRole("switch", { name: "Show engine predictions" });
    const style = page.getByRole("switch", { name: "Show BJCP style" });
    const visibility = page.getByRole("switch", { name: "Public tasting" });
    await expect(recipe).not.toBeChecked();
    await expect(style).toBeChecked();
    await expect(visibility).toBeChecked();
    await expect(visibility).toHaveAccessibleDescription(
      "Updates the guest Story when this drink is on tap.",
    );
    await recipe.press("Space");
    await style.press("Space");
    await visibility.press("Space");
    await page.getByText("Change BJCP tasting style", { exact: true }).press("Enter");
    await page.getByRole("button", { name: "Save BJCP style" }).press("Enter");
    await expect(page).toHaveURL(/[?&]recipe=1&style=0/u);
    expect(new URL(page.url()).searchParams.has("_csrf")).toBe(false);
    await expect(recipe).toBeChecked();
    await expect(style).not.toBeChecked();
    await expect(visibility).not.toBeChecked();
    await page.getByRole("button", { name: "Start tasting" }).press("Enter");
    await expect(page.getByText("This tasting is private to Admin.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save tasting" })).toBeVisible();
    expect(new URL(page.url()).searchParams.has("_csrf")).toBe(false);
  });
});
