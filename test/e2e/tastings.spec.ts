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
      await expect(page.locator(".taste-axis")).toHaveCount(6);
      await page.getByRole("switch", { name: "Recipe hints" }).uncheck();
      await expect(page.locator(".taste-step[data-hint=true]")).toHaveCount(0);
      await page.getByRole("switch", { name: "BJCP style range" }).uncheck();
      await expect(page.locator(".taste-range")).toHaveCount(0);
      await expect(
        page
          .locator(".taste-form")
          .locator(".taste-dot,.taste-range,.taste-chip--recipe,[data-hint=true],input:checked"),
      ).toHaveCount(0);
      const snapshot = await page.locator(".taste-form").ariaSnapshot();
      expect(snapshot).not.toContain("(recipe hint)");
      expect(snapshot).not.toContain("Usual for the style");
      if (contents) expect(snapshot).toEqual(contents);
      contents = snapshot;
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      for (const bar of await page.locator(".taste-axis").all()) {
        // A color that changes glides there.
        await expect
          .poll(() =>
            bar
              .locator(".taste-step")
              .evaluateAll(
                (nodes) => new Set(nodes.map((n) => getComputedStyle(n).backgroundColor)).size,
              ),
          )
          .toBe(1);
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
    await page.getByRole("textbox", { name: "Private note" }).fill(note + "é");
    await page.locator("input[name=green]").check();
    const keptForm = async (text: string) => {
      await expect(page.locator('input[name^="word_"]:checked')).toHaveCount(3);
      await expect(page.getByRole("textbox", { name: "Private note" })).toHaveValue(text);
      await expect(page.locator('input[name=body][value="1"]')).toBeChecked();
      await expect(page.locator("input[name=green]")).toBeChecked();
    };
    await page.getByRole("button", { name: "Save tasting" }).click();
    await expect(page.getByRole("textbox", { name: "Private note" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await keptForm(note + "é");
    await page.getByRole("textbox", { name: "Private note" }).fill(note);
    await logOut(page);
    await unlock(page);
    await keptForm(note);
  });
});

test("switches keep what is answered, and a tasting that showed hints stays hinted", async ({
  page,
}) => {
  await inSimulation(page, async () => {
    await page.goto(await tapTastingLink(page, 3));
    const hints = page.getByRole("switch", { name: "Recipe hints" });
    const range = page.getByRole("switch", { name: "BJCP style range" });
    const visibility = page.getByRole("switch", { name: "Public result" });
    await expect(visibility).toHaveAccessibleDescription("Shows on the beverage’s public Story.");
    const third = page.getByRole("group", { name: "Body", exact: true }).getByRole("radio").nth(2);
    await third.check();
    const words = page.locator("fieldset.taste-words > .cluster");
    for (const word of ["Roast", "Citrus"])
      await words.getByRole("checkbox", { name: word, exact: true }).check();
    await hints.press("Space");
    await expect(page.locator(".taste-step[data-hint=true]").first()).toBeVisible();
    await range.uncheck();
    await expect(page.locator(".taste-range")).toHaveCount(0);
    await range.check();
    await expect(page.locator(".taste-range").first()).toBeVisible();
    await visibility.uncheck();
    await hints.press("Space");
    await expect(page.locator(".taste-step[data-hint=true]")).toHaveCount(0);
    await expect(third).toBeChecked();
    // The next tasting starts with the switches as they were left, and a lock keeps them too.
    await logOut(page);
    await unlock(page);
    await expect(third).toBeChecked();
    await expect(visibility).not.toBeChecked();
    const saving = page.waitForRequest("**/actions/tastings");
    await page.getByRole("button", { name: "Save tasting" }).click();
    expect((await saving).postDataJSON()).toMatchObject({
      hinted: "1",
      public: "0",
      body: "2",
      order: "roast,citrus",
    });
    await expect(page.getByText("Saved to Admin as a private tasting.")).toBeVisible();
    await page.goto(await tapTastingLink(page, 1));
    await expect(visibility).not.toBeChecked();
    await visibility.check();
  });
});
