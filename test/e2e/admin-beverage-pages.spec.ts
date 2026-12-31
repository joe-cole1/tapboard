/// <reference lib="dom" />

import { expect, test, type Dialog } from "@playwright/test";
import type { BeverageListView, CalibrationView } from "../../src/shared/web/admin-beverages.ts";
import { NOT_ON_SCREEN } from "../fixtures/screen-words.ts";
import {
  createBeverageFixture,
  deleteBeverageFixture,
  signIn,
  visibleWords,
  waitForAdminView,
} from "./helpers.ts";

const LINKED = "Fixture Linked Lager";

test("each Beverage page names itself, keeps to plain words and has at most one main button", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const name = "Plainly Named Pale";
  const id = await createBeverageFixture(page, { name, style: "American Pale Ale" });
  const beverage = `/admin/beverages/${id}`;
  try {
    const pages: readonly (readonly [string, string, string])[] = [
      ["/admin/beverages", "Beverages", "Beverages"],
      ["/admin/beverages/new", "Add beverage · Beverages", "Add beverage"],
      ["/admin/beverages/from-file", "Add from a file · Beverages", "Add from a file"],
      ["/admin/beverages/calibration", "Calibration · Beverages", "Calibration"],
      [beverage, `${name} · Info`, name],
      [`${beverage}/presentation`, `${name} · Presentation`, name],
      [`${beverage}/usage`, `${name} · Current usage`, name],
      [`${beverage}/recipe`, `${name} · Recipe`, name],
      [`${beverage}/flavor`, `${name} · Flavor`, name],
      [`${beverage}/delete`, `${name} · Delete`, name],
      [`${beverage}/taste`, "Tasting", `Taste ${name}`],
      [`${beverage}/taste?start=1&style=1`, "Tasting", `Taste ${name}`],
    ];
    const found: string[] = [];
    for (const [path, title, heading] of pages) {
      await page.goto(path);
      await waitForAdminView(page);
      await expect(page.locator("main h1"), path).toHaveText(heading);
      if (!(await page.title()).startsWith(`${title} · `))
        found.push(`${path} is titled ${await page.title()}`);
      const levels = await page
        .locator("h1, h2, h3, h4")
        .evaluateAll((nodes) => nodes.map(({ tagName }) => tagName));
      if (levels[0] !== "H1" || levels.lastIndexOf("H1") !== 0)
        found.push(`${path} headings: ${levels.join(" ")}`);
      const main = await page.locator(".button--primary:visible").allTextContents();
      if (main.length > 1) found.push(`${path} main buttons: ${main.join(", ")}`);
      const words = await visibleWords(page);
      for (const pattern of NOT_ON_SCREEN) {
        const match = pattern.exec(words);
        if (match !== null)
          found.push(
            `${path}: "${match[0]}" in "${words.slice(Math.max(0, match.index - 40), match.index + 40)}"`,
          );
      }
    }
    expect(found).toEqual([]);
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("each tab holds its own settings, and the breadcrumb leads back to the beverage", async ({
  page,
}) => {
  await signIn(page);
  const name = "Tabbed Fixture Pale";
  const id = await createBeverageFixture(page, {
    name,
    srm: 4,
    // An older form stored its line breaks this way.
    description: "Two\r\nlines",
  });
  const beverage = `/admin/beverages/${id}`;
  const fields = () =>
    page
      .locator("main form :is(input, select, textarea)[name]")
      .evaluateAll((nodes) => [
        ...new Set(nodes.map((node) => node.getAttribute("name")!).filter((name) => name !== "")),
      ]);
  try {
    await page.goto(beverage);
    await waitForAdminView(page);
    const info = await fields();
    for (const field of ["name", "beverageType", "style", "abv", "ibu", "og", "fg", "stage"])
      expect(info).toContain(field);
    for (const field of ["srm", "description", "fillGlass", "displayColor"])
      expect(info).not.toContain(field);
    await expect(page.getByText(/^Last updated /u)).toBeVisible();

    const tabs = page.getByRole("navigation", { name: `${name} pages` });
    await tabs.getByRole("link", { name: "Presentation", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Display color" })).toBeVisible();
    await expect(tabs.locator('[aria-current="page"]')).toHaveText("Presentation");
    expect((await fields()).sort()).toEqual([
      "description",
      "displayColor",
      "fillGlass",
      "srm",
      "srmExact",
    ]);
    await expect(page.getByRole("radio", { name: "4", exact: true })).toBeChecked();
    await expect(page.getByText("Matches SRM")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Reset/u })).toHaveCount(0);
    await expect(page.locator(".admin-breadcrumbs__trail").getByRole("link")).toHaveText([
      "Admin",
      "Beverages",
      name,
    ]);

    // Nothing was typed, so there is nothing to ask before leaving.
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    await tabs.getByRole("link", { name: "Current usage", exact: true }).click();
    expect(asked).toEqual([]);
    await expect(page.getByText("No current Filled Kegs use this beverage.")).toBeVisible();
    await expect(page.locator("main").getByRole("link", { name: "Keg Room" })).toHaveAttribute(
      "href",
      "/admin/keg-room",
    );
    await expect(page.getByText("No ratings yet.")).toBeVisible();

    // Flavor is read here and changed by a tasting.
    await tabs.getByRole("link", { name: "Flavor", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Past tastings" })).toBeVisible();
    await expect(page.getByText("Not tasted yet")).toBeVisible();
    expect(await fields()).toEqual([]);
    await expect(page.getByRole("link", { name: "Taste this beer" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start tasting party" })).toHaveAttribute(
      "href",
      `/admin/tasting-parties?beverage=${id}`,
    );
  } finally {
    await deleteBeverageFixture(page, id, name);
  }
});

test("a new beverage starts without a color, and names its settings for a beer", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/beverages/new");
  const custom = page.getByRole("switch", { name: "Pick a display color" });
  await expect(custom).not.toBeChecked();
  await expect(page.locator('input[name="srm"]:checked')).toHaveCount(0);
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue("beer");
  await expect(page.getByLabel("Type", { exact: true })).toContainText("Kombucha");
  // Picking a color turns it on.
  await page.getByLabel("Display color", { exact: true }).fill("#336699");
  await expect(custom).toBeChecked();
});

test("the list filters with one Apply, offers Clear while filtered, and one way to add the first beverage", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/beverages");
  const filter = page.getByRole("search", { name: "Search beverages" });
  await expect(filter.getByRole("button")).toHaveText(["Apply"]);
  await expect(filter.getByRole("link", { name: "Clear" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Calibration", exact: true })).toHaveAttribute(
    "href",
    "/admin/beverages/calibration",
  );
  await expect(page.getByRole("link", { name: "Add from a file" })).toHaveAttribute(
    "href",
    "/admin/beverages/from-file",
  );
  const rows = page.getByRole("table", { name: "Beverages", exact: true }).locator("tbody tr");
  await filter.getByLabel("Search").fill("Tap Wars Amber");
  await filter.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/\?q=Tap\+Wars\+Amber$/u);
  await expect(rows).toHaveCount(1);
  // The address keeps the search.
  await page.reload();
  await expect(rows).toHaveCount(1);
  await filter.getByLabel("Search").fill("no such drink");
  await filter.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("heading", { name: "No matching beverages" })).toBeVisible();
  await filter.getByRole("link", { name: "Clear" }).click();
  await expect(page).toHaveURL(/\/admin\/beverages$/u);
  await expect(filter.getByLabel("Search")).toHaveValue("");

  // A click anywhere in a row opens it.
  await rows.filter({ hasText: "Tap Wars Lager" }).locator("td").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tap Wars Lager");

  await page.route("**/api/admin/beverages/views/list", async (route) => {
    const response = await route.fetch();
    const { coming, ...view } = (await response.json()) as BeverageListView;
    expect(coming).toBeDefined();
    await route.fulfill({
      response,
      json: { ...view, beverages: [], pagination: { ...view.pagination, total: 0 } },
    });
  });
  await page.goto("/admin/beverages");
  await expect(page.getByRole("heading", { name: "No beverages yet" })).toBeVisible();
  await expect(page.locator('main a[href="/admin/beverages/new"]')).toHaveCount(1);
});

test("a batch from Brewfather is added as a mystery, and one that is ready leads to a keg", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/beverages");
  const ready = page.getByRole("table", { name: "Beverages ready to keg" });
  await expect(ready.getByRole("link", { name: `Fill a keg with ${LINKED}` })).toHaveAttribute(
    "href",
    /\/admin\/beverages\/[0-9a-f-]{36}\/usage$/u,
  );
  const batches = page.getByRole("table", { name: "Brewfather batches" });
  await expect(batches.getByRole("row", { name: new RegExp(LINKED, "u") })).toHaveCount(0);
  const waiting = batches.getByRole("checkbox", { name: "Fixture Waiting Bock", exact: true });
  await expect(waiting).not.toBeChecked();

  // A search, or a click on another beverage's row, would lose the choice, so each asks first.
  await waiting.check();
  const asked: string[] = [];
  const refuse = (dialog: Dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  };
  page.on("dialog", refuse);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.locator("tr[data-row-href]").first().locator("td").first().click();
  expect(asked).toEqual(["Leave without saving?", "Leave without saving?"]);
  await expect(page).toHaveURL(/\/admin\/beverages$/u);
  await expect(waiting).toBeChecked();
  page.off("dialog", refuse);
  await waiting.uncheck();

  // Nothing is chosen yet.
  await page.getByRole("button", { name: "Add chosen batches" }).click();
  await expect(page.getByRole("alert")).toHaveText("Choose at least one batch to add.");

  await waiting.check();
  await page.getByRole("checkbox", { name: "Keep Fixture Waiting Bock a mystery" }).check();
  await page.getByRole("button", { name: "Add chosen batches" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fixture Waiting Bock");
  try {
    await expect(page.getByText("Batch added.")).toBeVisible();
    await expect(page.getByRole("switch", { name: "Mystery" })).toBeChecked();
  } finally {
    await deleteBeverageFixture(
      page,
      new URL(page.url()).pathname.split("/").at(-1)!,
      "Fixture Waiting Bock",
    );
  }
});

test("a linked beverage follows Brewfather until a value of its own is typed", async ({ page }) => {
  await signIn(page);
  await page.goto(`/admin/beverages?q=${encodeURIComponent(LINKED)}`);
  await page.getByRole("link", { name: LINKED }).click();
  await expect(page.getByText("Brewfather supplies these values.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Unlink" })).toBeVisible();
  await expect(page.locator('main input[name="abv"]')).toHaveCount(0);

  await page.getByRole("link", { name: "Presentation", exact: true }).first().click();
  const abv = page.getByRole("group", { name: "ABV", exact: true });
  await expect(abv).toContainText("From recipe: 4.8");
  await expect(abv.getByLabel("Use")).toHaveValue("inherit");
  // Emptying the box chooses nothing, and an empty box is no 0%.
  await abv.getByLabel("Your value").fill("");
  await expect(abv.getByLabel("Use")).toHaveValue("inherit");
  await abv.getByLabel("Your value").blur();
  await expect(abv).toContainText("Used by Tapboard: 4.8");
  await expect(page.locator('main select[name="srmMode"]')).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("inherit");

  await abv.getByLabel("Your value").fill("5.1");
  await expect(abv.getByLabel("Use")).toHaveValue("value");
  await abv.getByLabel("Your value").blur();
  await expect(abv).toContainText("Used by Tapboard: 5.1");
  await page.reload();
  await expect(abv.getByLabel("Use")).toHaveValue("value");
  await abv.getByLabel("Use").selectOption("inherit");
  await expect(abv).toContainText("Used by Tapboard: 4.8");

  // SRM and the display color go back to Brewfather's with their own buttons.
  await page.getByLabel("Exact SRM").fill("12.5");
  await page.getByLabel("Exact SRM").blur();
  const reset = page.getByRole("button", { name: "Reset SRM to the Brewfather value" });
  await expect(reset).toBeVisible();
  await expect(page.getByRole("radio", { name: "Exact value" })).toBeChecked();
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect(page.getByLabel("Exact SRM")).toHaveValue("");
});

test("Delete says what goes, asks for the beverage's name, and keeps it after a wrong one", async ({
  page,
}) => {
  await signIn(page);
  const name = 'Spare "Pale" & more';
  const id = await createBeverageFixture(page, { name });
  await page.goto(`/admin/beverages/${id}/delete`);
  await expect(page.getByRole("button", { name: `Copy ${name}` })).toBeVisible();
  await expect(
    page.getByText("Private evaluations for this beverage are also deleted."),
  ).toBeVisible();
  const phrase = page.getByRole("textbox", { name: `Type "${name}" to confirm` });
  await phrase.fill("Spare");
  await page.getByRole("button", { name: "Delete beverage" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(phrase).toHaveValue("Spare");
  expect((await page.request.get(`/api/admin/beverages/${id}`)).status()).toBe(200);
  await phrase.fill(name);
  await page.getByRole("button", { name: "Delete beverage" }).click();
  await expect(page.getByText("Beverage deleted.")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/beverages$/u);
  await page.goto(`/admin/beverages/${id}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/not found/iu);
});

test("Calibration gives percentages from ten beers, and says what is missing below that", async ({
  page,
}) => {
  await signIn(page);
  const none = {
    n: 0,
    exact: 0,
    oneOff: 0,
    twoPlus: 0,
    tooLow: 0,
    tooHigh: 0,
    missingEstimate: 0,
  };
  const visible = { left: 1, tappedSame: 2, tappedHigher: 3, tappedLower: 4, missingStored: 5 };
  const ten = { ...none, n: 10, exact: 10 };
  const nine = { ...none, n: 9, exact: 7, oneOff: 1, twoPlus: 1, tooLow: 2, missingEstimate: 1 };
  const view: CalibrationView = {
    bars: [
      {
        axis: "body",
        label: "Body",
        allToday: ten,
        allWhenTasted: { ...none, n: 10, twoPlus: 10, tooHigh: 10 },
        today: ten,
        whenTasted: nine,
        styleOnly: 1,
        visible,
      },
      {
        axis: "roast",
        label: "Roast",
        allToday: nine,
        allWhenTasted: none,
        today: nine,
        whenTasted: none,
        styleOnly: 0,
        visible,
      },
    ],
    evidence: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Evidence Ale",
        bars: [{ axis: "Body", estimateDiffers: true, recipeSavedSinceTasting: false }],
      },
    ],
    hasEligibleAnswers: true,
    hasTastings: true,
  };
  let reply = view;
  await page.route("**/api/admin/beverages/views/calibration", (route) =>
    route.fulfill({ json: reply }),
  );
  await page.goto("/admin/beverages/calibration");
  const blind = page.getByRole("region", { name: "Blind answers" });
  const body = blind.getByRole("row", { name: /Body/u });
  await expect(body.getByRole("cell").nth(0)).toContainText("10 beers");
  await expect(body.getByRole("cell").nth(0)).toContainText("10 exact (100%)");
  await expect(body.getByRole("cell").nth(1)).toContainText("9 beers · 1 more needed");
  await expect(body.getByRole("cell").nth(1)).toContainText("7 exact · 1 one off");
  await expect(body.getByRole("cell").nth(1)).toContainText("1 beer without a stored estimate");
  await expect(blind.getByText(/\(\d+%\)/u)).toHaveCount(1);
  await expect(blind.getByRole("row", { name: /Roast/u })).toContainText(
    "1 beer without a current estimate",
  );
  const all = page.getByRole("region", { name: "All tasting modes" });
  await expect(all.getByRole("row", { name: /Body/u })).toContainText("0 exact (0%)");
  await expect(all.getByText("1 with style guidance only")).toBeVisible();
  await expect(blind.getByText("1 with style guidance only")).toHaveCount(0);
  const shown = page.getByRole("table", {
    name: "Counts for answers given with the recipe showing",
  });
  await expect(shown.getByRole("row", { name: /Roast/u }).getByRole("cell")).toHaveText([
    "1",
    "2",
    "3",
    "4",
    "5",
  ]);
  await page.getByText("Recipe evidence").click();
  await expect(page.getByRole("link", { name: "Evidence Ale" })).toBeVisible();
  await expect(page.getByText("Current estimate differs from stored estimate")).toBeVisible();

  for (const hasTastings of [true, false]) {
    reply = { bars: [], evidence: [], hasEligibleAnswers: false, hasTastings };
    await page.reload();
    await expect(page.getByRole("heading", { name: "No calibration answers yet" })).toBeVisible();
    await expect(page.getByText(/none has an eligible beer answer/u)).toHaveCount(
      hasTastings ? 1 : 0,
    );
  }
});
