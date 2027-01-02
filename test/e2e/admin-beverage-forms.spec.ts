/// <reference lib="dom" />

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  createBeverageFixture,
  deleteBeverageFixture,
  logOut,
  secondDevice,
  signIn,
  unlock,
} from "./helpers.ts";

const BEERXML = readFileSync(
  new URL("../fixtures/recipe-files/pale-ale.beerxml.xml", import.meta.url),
  "utf8",
);

/** What the server holds, whatever the page shows. */
async function saved(page: Page, id: string): Promise<Record<string, unknown>> {
  const response = await page.request.get(`/api/admin/beverages/${id}/view`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { values: Record<string, unknown> }).values;
}

const abvOf = (page: Page) => page.getByRole("spinbutton", { name: "ABV (%)" });
const ibuOf = (page: Page) => page.getByRole("spinbutton", { name: "IBU", exact: true });

test("a refused Add beverage keeps everything typed and moves to the field", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/beverages/new");
  const name = page.getByLabel("Name", { exact: true });
  const og = page.getByLabel("Original gravity");
  await name.fill("Half <b>typed</b>");
  await page.getByLabel("Type", { exact: true }).selectOption("cider");
  await page.getByLabel("Description").fill("Crisp");
  await page.getByLabel("Display color", { exact: true }).fill("#336699");
  await page.locator("summary", { hasText: "Advanced settings" }).click();
  await page.getByLabel("Recipe JSON").fill('{"notes":"kept"}');
  await og.evaluate((input: HTMLInputElement) => input.removeAttribute("max"));
  await og.fill("3");
  await page.getByRole("button", { name: "Add beverage" }).click();
  await expect(page.getByRole("alert")).toHaveText("Original gravity must be between 0.5 and 2.");
  await expect(og).toBeFocused();
  await expect(og).toHaveValue("3");
  await expect(name).toHaveValue("Half <b>typed</b>");
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue("cider");
  await expect(page.getByLabel("Description")).toHaveValue("Crisp");
  await expect(page.getByLabel("Display color", { exact: true })).toHaveValue("#336699");
  await expect(page.getByRole("switch", { name: "Pick a display color" })).toBeChecked();
  await expect(page.getByLabel("Recipe JSON")).toHaveValue('{"notes":"kept"}');
});

test("two devices on one beverage keep each other's changes, and ask about the same field", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const name = "Two Device Pale";
  const id = await createBeverageFixture(page, { name, abv: 5, ibu: 30 });
  const other = await secondDevice(browser);
  try {
    await page.goto(`/admin/beverages/${id}`);
    await other.goto(`/admin/beverages/${id}`);
    await expect(abvOf(other)).toHaveValue("5");
    await expect(abvOf(page)).toHaveValue("5");

    // A change on the other device arrives, and saving another field keeps it.
    await abvOf(other).fill("5.5");
    await abvOf(other).blur();
    await expect(abvOf(page)).toHaveValue("5.5");
    await ibuOf(page).fill("35");
    await ibuOf(page).blur();
    await expect.poll(() => saved(page, id)).toMatchObject({ abv: 5.5, ibu: 35 });

    // A tasting style saved elsewhere moves the beverage's revision without a word to this page.
    // The next save finds out, reads the beverage again and still goes through.
    await expect(ibuOf(other)).toHaveValue("35");
    await other.getByText("Set BJCP tasting style").click();
    await other.getByLabel("BJCP style").selectOption("18B");
    await other.getByRole("button", { name: "Save BJCP style" }).click();
    await expect(other.getByText("Change BJCP tasting style")).toBeVisible();
    await expect(page.getByText("Set BJCP tasting style")).toBeVisible();
    await abvOf(page).fill("6");
    await abvOf(page).blur();
    await expect.poll(() => saved(page, id)).toMatchObject({ abv: 6, ibu: 35 });
    await expect(page.getByText("Change BJCP tasting style")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);

    // Both devices change the same field: the one that is still typing is asked.
    await expect(abvOf(other)).toHaveValue("6");
    await abvOf(page).fill("6.5");
    await abvOf(other).fill("7");
    await abvOf(other).blur();
    await expect(page.getByText("ABV (%) changed on another device to “7”.")).toBeVisible();
    await expect(abvOf(page)).toHaveValue("6.5");
    await page.getByRole("button", { name: "Keep the other change" }).click();
    await expect(abvOf(page)).toHaveValue("7");
    expect(await saved(page, id)).toMatchObject({ abv: 7, ibu: 35 });
  } finally {
    await other.context().close();
    await deleteBeverageFixture(page, id, name);
  }
});

test("a delete that was read before a change is refused, and says so", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const name = "Changed Before Delete";
  const id = await createBeverageFixture(page, { name });
  const other = await secondDevice(browser);
  try {
    await page.goto(`/admin/beverages/${id}/delete`);
    await page.getByRole("textbox", { name: /to confirm$/u }).fill(name);
    // The page doesn't hear of the change in time.
    await page.route(`**/api/admin/beverages/${id}/view/delete`, (route) => route.abort());
    await other.goto(`/admin/beverages/${id}`);
    await abvOf(other).fill("4.4");
    await abvOf(other).blur();
    await expect.poll(() => saved(other, id)).toMatchObject({ abv: 4.4 });
    await page.getByRole("button", { name: "Delete beverage" }).click();
    await expect(page.getByText(/This Beverage changed elsewhere/u)).toBeVisible();
    expect(await saved(other, id)).toMatchObject({ abv: 4.4 });
  } finally {
    await other.context().close();
    await deleteBeverageFixture(page, id, name);
  }
});

test("a lock during an edit brings back what was typed, in a new and a saved beverage", async ({
  page,
}) => {
  await signIn(page);
  const name = "Locked Pale";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto("/admin/beverages/new");
    await page.getByLabel("Name", { exact: true }).fill("Half-typed beer");
    await page.locator("label.srm-swatch").filter({ hasText: /^10$/u }).click();
    await logOut(page);
    await unlock(page);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Half-typed beer");
    await expect(page.getByRole("radio", { name: "10", exact: true })).toBeChecked();
    await expect(page.getByText(/What you typed before the lock is back/u)).toBeVisible();

    await page.goto(`/admin/beverages/${id}/presentation`);
    const description = page.getByLabel("Description");
    await description.pressSequentially("Typed before the lock");
    await logOut(page);
    await unlock(page);
    await expect(description).toHaveValue("Typed before the lock");
    expect((await saved(page, id)).description).toBeNull();
    await page.getByRole("button", { name: "Save presentation" }).click();
    await expect
      .poll(async () => (await saved(page, id)).description)
      .toBe("Typed before the lock");
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("recipe files that are broken, too large or repeated say so, and nothing is added", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/beverages/from-file");
  const file = page.getByLabel("Recipe file", { exact: true });
  const contents = page.getByLabel("Recipe file contents");
  const read = page.getByRole("button", { name: "Read file" });

  await contents.fill("<RECIPES><RECIPE>");
  await read.click();
  await expect(page.getByRole("alert")).toContainText(/not well-formed XML/u);
  await expect(contents).toHaveValue("<RECIPES><RECIPE>");

  await file.setInputFiles({
    name: "large.xml",
    mimeType: "text/xml",
    buffer: Buffer.alloc(5 * 1_048_576 + 1, " "),
  });
  await expect(page.getByText("That file is larger than 5 MiB.")).toBeVisible();
  await expect(contents).toHaveValue("<RECIPES><RECIPE>");

  // A file in an old encoding reads as it was written.
  const recipe = /<RECIPE>[\s\S]*<\/RECIPE>/u
    .exec(BEERXML)![0]
    .replace("Fixture Pale Ale", "Kölsch <![CDATA[<b>]]> twice");
  await file.setInputFiles({
    name: "twice.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(
      `<?xml version="1.0" encoding="ISO-8859-1"?><RECIPES>${recipe}${recipe}</RECIPES>`,
      "latin1",
    ),
  });
  await expect(page.getByText("twice.xml is ready to import.")).toBeVisible();
  await expect(contents).toHaveValue(/Kölsch/u);
  await read.click();
  await expect(page.getByRole("heading", { name: "Choose recipes" })).toBeVisible();
  const boxes = page.getByRole("checkbox", { name: "Kölsch <b> twice" });
  await expect(boxes).toHaveCount(2);
  await expect(page.getByText("Twice in this file")).toHaveCount(1);
  for (const box of await boxes.all()) await box.uncheck();
  await page.getByRole("button", { name: "Add chosen recipes" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Choose recipes" })).toBeVisible();

  await page.goto("/admin/beverages/from-file?file=00000000-0000-4000-8000-000000000000");
  await expect(page.getByText("That file is no longer waiting. Choose it again.")).toBeVisible();
  await expect(read).toBeVisible();
});

/** A beer whose recipe gives estimates, in a style that has guidance. */
async function tastedBeer(page: Page, name: string): Promise<string> {
  const id = await createBeverageFixture(page, { name, style: "American Porter", abv: 6, ibu: 27 });
  await page.goto(`/admin/beverages/${id}/recipe`);
  await page.getByLabel("Recipe file contents").fill(BEERXML);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await expect(page.getByRole("heading", { name: "Imported recipe", exact: true })).toBeVisible();
  return id;
}

const answer = (page: Page, bar: string, value: number) =>
  page.locator(`input[name="${bar}"][value="${value}"]`);

/** Sets the switches of a solo tasting, which the next one opens with. */
async function guide(page: Page, { hints, range }: { hints: boolean; range: boolean }) {
  await page.getByRole("switch", { name: "Recipe hints" }).setChecked(hints);
  await page.getByRole("switch", { name: "BJCP style range" }).setChecked(range);
}

test("a tasting shows only the guidance that was asked for, and style guidance keeps the answers", async ({
  page,
}) => {
  await signIn(page);
  const name = "Guided Porter";
  const id = await tastedBeer(page, name);
  const taste = `/admin/beverages/${id}/taste`;
  const main = page.locator("main");
  const range = page.locator(".taste-range");
  const hint = page.locator(".taste-step[data-hint=true]");
  try {
    await page.goto(taste);
    await expect(page.locator(".taste-axis")).toHaveCount(6);
    await guide(page, { hints: false, range: false });
    await expect(main).not.toContainText(
      /\(recipe hint\)|Why the recipe|American Porter|IBU|Usual for/u,
    );
    await expect(range.or(hint)).toHaveCount(0);

    await guide(page, { hints: true, range: false });
    await expect(main).toContainText(/Why the recipe/u);
    await expect(hint.first()).toBeVisible();
    await expect(range).toHaveCount(0);

    await guide(page, { hints: false, range: true });
    await expect(main).toContainText("Usual for American Porter");
    await expect(range.first()).toBeVisible();
    await expect(hint).toHaveCount(0);
    await expect(main).not.toContainText(/Why the recipe|27 IBU/u);

    await guide(page, { hints: true, range: true });
    await expect(range.first()).toBeVisible();
    await expect(main).toContainText(/Why the recipe/u);
    await expect(main).toContainText("27 IBU");
    await answer(page, "body", 4).check({ force: true });
    await page.getByRole("button", { name: "Save tasting" }).click();
    await expect(page.getByText("Tasting saved.")).toBeVisible();

    // Changing a saved tasting: the range comes and goes without touching the draft.
    await page.getByRole("link", { name: "Change this tasting" }).click();
    await expect(answer(page, "body", 4)).toBeChecked();
    await answer(page, "body", 2).check({ force: true });
    await page.getByRole("textbox", { name: "Note" }).fill("Working note");
    const toggle = page.getByRole("switch", { name: "BJCP style range" });
    await toggle.uncheck();
    await expect(range).toHaveCount(0);
    await toggle.check();
    await expect(range.first()).toBeVisible();
    await expect(answer(page, "body", 2)).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Working note");
    await page.getByRole("button", { name: "Save tasting" }).click();
    await expect(page.getByText("Tasting saved.")).toBeVisible();

    await page.goto(`/admin/beverages/${id}/flavor`);
    await expect(page.getByRole("link", { name: "Taste it again" })).toBeVisible();
    // A page that missed another device's change refuses, then reads the tasting again by itself.
    await page.route("**/api/admin/events*", (route) => route.abort());
    await page.goto(`/admin/beverages/${id}/flavor`);
    await page.getByText("Delete this tasting permanently").click();
    const other = await page.context().newPage();
    await other.goto(`/admin/beverages/${id}/flavor`);
    await other.getByRole("link", { name: "Change this tasting" }).click();
    await other.getByRole("textbox", { name: "Note" }).fill("Second thoughts");
    await other.getByRole("button", { name: "Save tasting" }).click();
    await expect(other.getByText("Tasting saved.")).toBeVisible();
    await other.close();
    await page.getByRole("button", { name: "Delete tasting" }).click();
    await expect(page.getByText("This tasting has changed.")).toBeVisible();
    await page.getByRole("button", { name: "Delete tasting" }).click();
    await expect(page.getByText("Not tasted yet")).toBeVisible();
  } finally {
    page.once("dialog", (dialog) => void dialog.accept());
    await deleteBeverageFixture(page, id, name);
  }
});

test("a beer without a style says how to get guidance, and one with none of the words saves", async ({
  page,
}) => {
  await signIn(page);
  const name = "Unstyled Pale";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/beverages/${id}/taste`);
    await expect(page.getByRole("switch", { name: "BJCP style range" })).toBeDisabled();
    await expect(page.getByText("This beverage has no BJCP style yet.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Set the style" })).toBeVisible();
    const save = page.getByRole("button", { name: "Save tasting" });
    await save.click();
    await expect(page.getByRole("alert")).toContainText("Nothing to save yet.");

    // Words stop at three, until one is taken back.
    const words = page.locator('.taste-words input[name^="word_"]');
    await expect(words).toHaveCount(148);
    const chips = page.locator(".taste-words .taste-chip", {
      has: page.locator('[name^="word_"]'),
    });
    await page.getByText("More words", { exact: true }).click();
    for (const index of [2, 0, 1]) await chips.nth(index).click();
    for (const index of [2, 0, 1]) await expect(words.nth(index)).toBeChecked();
    await chips.nth(3).click();
    await expect(words.nth(3)).not.toBeChecked();
    await expect(page.getByText("That’s three. Tap one again to remove it.")).toBeVisible();
    await chips.nth(2).click();
    await expect(words.nth(2)).not.toBeChecked();
    await chips.nth(3).click();
    await expect(words.nth(3)).toBeChecked();
    await page.getByRole("checkbox", { name: "None of these" }).check();
    await expect(page.locator('.taste-words input[name^="word_"]:checked')).toHaveCount(0);

    // A note the server refuses stays, and says why beside it.
    const note = page.getByRole("textbox", { name: "Note" });
    const long = "é".repeat(1_001);
    await note.fill(long);
    await save.click();
    await expect(note).toHaveAttribute("aria-invalid", "true");
    await expect(note).toHaveAccessibleDescription(/./u);
    await expect(note).toBeFocused();
    await expect(note).toHaveValue(long);
    await expect(page.getByRole("checkbox", { name: "None of these" })).toBeChecked();
    await note.fill("é".repeat(1_000));
    await save.click();
    await expect(page.getByText("Tasting saved.")).toBeVisible();
    await expect(page.getByText("Nothing to show yet.")).toBeVisible();
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("an open tasting keeps its estimates while the beverage changes, and a newer tasting never replaces it", async ({
  browser,
  page,
}) => {
  await signIn(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const name = "Contested Porter";
  const id = await tastedBeer(page, name);
  const other = await secondDevice(browser);
  const taste = `/admin/beverages/${id}/taste`;
  try {
    // The form opens with the answers of the tasting that it changes.
    await other.goto(taste);
    await answer(other, "body", 3).check({ force: true });
    await other.getByRole("button", { name: "Save tasting" }).click();
    await expect(other.getByText("Tasting saved.")).toBeVisible();

    const reads: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/view/taste")) reads.push(request.url());
    });
    await page.goto(`/admin/beverages/${id}/flavor`);
    await page.getByRole("link", { name: "Change this tasting" }).click();
    await expect(answer(page, "body", 3)).toBeChecked();
    await answer(page, "body", 4).check({ force: true });
    await page.getByRole("textbox", { name: "Note" }).fill("Private draft");
    const before = await page.locator(".taste-form").ariaSnapshot();

    await other.goto(`/admin/beverages/${id}`);
    const synced = page.waitForResponse(
      (response) => response.url().includes("/api/admin/overview"),
      {
        timeout: 3_000,
      },
    );
    await abvOf(other).fill("9.9");
    await abvOf(other).blur();
    await expect.poll(() => saved(other, id)).toMatchObject({ abv: 9.9 });
    await synced.catch(() => undefined);
    await expect(page.locator("main")).toContainText("6%");
    expect(await page.locator(".taste-form").ariaSnapshot()).toBe(before);
    expect(reads).toHaveLength(1);

    await other.goto(taste);
    await answer(other, "body", 1).check({ force: true });
    await other.getByRole("button", { name: "Save tasting" }).click();
    await expect(other.getByText("Tasting saved.")).toBeVisible();

    const save = page.getByRole("button", { name: "Save tasting" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await save.click();
      await expect(page.getByRole("heading", { name: "This draft was not saved" })).toBeVisible();
      await expect(save).toBeEnabled();
    }
    await expect(answer(page, "body", 4)).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Private draft");
    await page.getByRole("button", { name: "Copy note" }).click();
    await expect(page.getByText("Copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Private draft");
    await expect(page.getByRole("link", { name: "Open Flavor (new tab)" })).toHaveAttribute(
      "href",
      `/admin/beverages/${id}/flavor`,
    );
    const history = await page.request.get(`/api/admin/beverages/${id}/view/flavor`);
    expect(((await history.json()) as { history: unknown[] }).history).toHaveLength(2);
  } finally {
    await other.context().close();
    await deleteBeverageFixture(page, id, name);
  }
});

test("a lock during a tasting brings back the answers, the words in their order and the note", async ({
  page,
}) => {
  await signIn(page);
  const name = "Locked Tasting Pale";
  const id = await createBeverageFixture(page, { name });
  try {
    await page.goto(`/admin/beverages/${id}/taste`);
    await answer(page, "roast", 3).check({ force: true });
    const chips = page.locator(".taste-words .taste-chip", {
      has: page.locator('[name^="word_"]'),
    });
    await chips.nth(1).click();
    await chips.nth(0).click();
    await page.getByRole("textbox", { name: "Note" }).fill("Before the lock");
    await logOut(page);
    await unlock(page);
    await expect(answer(page, "roast", 3)).toBeChecked();
    const words = chips.locator("input");
    await expect(words.nth(0)).toBeChecked();
    await expect(words.nth(1)).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Before the lock");
    await expect(page.getByText("1 of 6 bars")).toBeVisible();
    const picked = [
      await words.nth(1).getAttribute("name"),
      await words.nth(0).getAttribute("name"),
    ];
    const saving = page.waitForRequest("**/actions/tastings");
    await page.getByRole("button", { name: "Save tasting" }).click();
    expect((await saving).postDataJSON()).toMatchObject({
      order: picked.map((word) => word!.replace("word_", "")).join(","),
    });
    await expect(page.getByText("Tasting saved.")).toBeVisible();
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});
