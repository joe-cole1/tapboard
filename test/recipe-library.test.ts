import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { sanitizeBatchSummary } from "../src/features/beverages/brewfather/sanitizer.ts";
import { readRecipeFile } from "../src/features/beverages/recipe-files/import.ts";
import { RecipeLibraryService } from "../src/features/beverages/recipe-files/library.ts";
import { upsertCandidate } from "../src/features/beverages/repository.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { recipeFile } from "./fixtures/beverage-views.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/recipe-files/${name}`, import.meta.url), "utf8");
const BEERXML = fixture("pale-ale.beerxml.xml");
const RECIPE = /<RECIPE>[\s\S]*<\/RECIPE>/u.exec(BEERXML)![0];
const beerXml = (...names: string[]) =>
  `<RECIPES>${names
    .map((name) => RECIPE.replace("<NAME>Fixture Pale Ale</NAME>", name && `<NAME>${name}</NAME>`))
    .join("")}</RECIPES>`;
/** A made-up batch in the shape of a Brewfather export. */
const batch = (id: string, name: string, more: object = {}) => ({
  _type: "batch",
  _id: id,
  name: "Batch",
  brewer: "Private Brewer",
  measuredOg: 1.061,
  measuredFg: 1.012,
  measuredAbv: 6.4,
  notes: [{ note: "Private words" }],
  recipe: {
    name,
    author: "Private Author",
    description: "Private description",
    teaser: "Private teaser",
    type: "All Grain",
    og: 1.055,
    fg: 1.01,
    abv: 5.9,
    style: { name: "Märzen" },
  },
  ...more,
});

function setup(context: TestContext) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  let now = Date.parse("2026-12-25T12:00:00.000Z");
  const beverages = createBeverageService(database);
  const library = new RecipeLibraryService(database, {
    beverageService: beverages,
    now: () => new Date(now),
  });
  return {
    database,
    beverages,
    library,
    wait: (minutes: number) => (now += minutes * 60_000),
    names: () =>
      beverages
        .listBeverages()
        .map((item) => item.effectivePresentation.name)
        .sort(),
    notes: (id: string, session = "s1") =>
      library.list(id, session)!.choices.map((choice) => {
        if ("problem" in choice) return choice.problem;
        return choice.addedAs ? `added: ${choice.addedAs.name}` : choice.repeated ? "twice" : "new";
      }),
  };
}

void test("a file with several recipes becomes several beverages, and one broken recipe doesn't stop it", (context) => {
  const h = setup(context);
  const id = h.library.open(beerXml("Amber", "", "Bitter", "Amber"), "s1");
  assert.deepEqual(h.notes(id), ["new", "This recipe has no name.", "new", "twice"]);
  assert.throws(() => h.library.add(id, "s1", [0, 1]), /from the list/u);
  assert.throws(() => h.library.add(id, "s1", [0, 9]), /from the list/u);
  assert.throws(() => h.library.add(id, "s1", []), /at least one/u);
  assert.deepEqual(h.names(), []);

  const [amber] = h.library.add(id, "s1", [0, 2, 0]);
  assert.deepEqual(h.names(), ["Amber", "Bitter"]);
  const detail = h.beverages.getBeverage(amber!);
  assert.equal(detail.effectivePresentation.abv, 5.6);
  assert.equal(detail.recipeSnapshot?.state, "detached");
  assert.doesNotMatch(JSON.stringify(detail), /Private/u);
  // The list is gone once it has been used, so a second press adds nothing.
  assert.throws(() => h.library.add(id, "s1", [2]), /no longer waiting/u);

  const again = h.library.open(beerXml("Cider", "Bitter"), "s1");
  assert.deepEqual(h.notes(again), ["new", "added: Bitter"]);
  // Still allowed: brewers do make the same recipe twice.
  h.library.add(again, "s1", [1]);
  assert.deepEqual(h.names(), ["Amber", "Bitter", "Bitter"]);
});

void test("a Brewfather batch brings its measurements, without anyone's words or names", (context) => {
  const h = setup(context);
  h.beverages.setBrewfatherAccount({ userId: "fake-user" });
  upsertCandidate(h.database, {
    ...sanitizeBatchSummary({ _id: "fake-1", name: "Batch", status: "Completed", recipe: {} })!,
    accountId: "default",
    sourceBatchId: "fake-1",
    syncedAt: "2026-12-25T12:00:00.000Z",
  });
  h.beverages.linkBrewfatherCandidate({ sourceBatchId: "fake-1" });
  const text = JSON.stringify([
    batch("fake-1", "Linked Lager"),
    batch("fake-2", "Fest"),
    { _type: "water" },
  ]);
  const id = h.library.open(text, "s1");
  assert.deepEqual(h.notes(id), [
    "added: Batch",
    "new",
    "This isn't a Brewfather batch or recipe export.",
  ]);
  const [fest] = h.library.add(id, "s1", [1]);
  const detail = h.beverages.getBeverage(fest!);
  assert.deepEqual(
    [detail.effectivePresentation.og, detail.effectivePresentation.abv],
    [1.061, 6.4],
  );
  assert.equal(detail.effectivePresentation.style, "Märzen");
  assert.doesNotMatch(
    JSON.stringify([
      detail,
      h.database.prepare("SELECT * FROM beverage_source_recipe_snapshots").all(),
    ]),
    /Private/u,
  );
});

void test("a waiting file is for one session, one file and a quarter of an hour", (context) => {
  const h = setup(context);
  const first = h.library.open(beerXml("Amber"), "s1");
  assert.equal(h.library.list(first, "s2"), undefined);
  assert.throws(() => h.library.add(first, "s2", [0]), /no longer waiting/u);
  h.wait(14);
  assert.ok(h.library.list(first, "s1"));
  h.wait(1);
  assert.equal(h.library.list(first, "s1"), undefined);

  const second = h.library.open(beerXml("Bitter"), "s1");
  h.library.open(beerXml("Cider"), "s1");
  assert.equal(h.library.list(second, "s1"), undefined);
  // A file that can't be read leaves the waiting one alone.
  const third = h.library.open(beerXml("Dubbel"), "s1");
  assert.throws(() => h.library.open("<RECIPES>", "s1"), /not well-formed/u);
  assert.ok(h.library.list(third, "s1"));
});

void test("broken, dangerous and oversized files are refused with a fixed message", () => {
  for (const [text, message] of [
    ["just words", /couldn't recognise/u],
    ["<RECIPES></RECIPES>", /no recipe/u],
    ["[]", /no recipe/u],
    ['{"beerjson":{"version":1,"recipes":[]}}', /no recipe/u],
    [`<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]>${beerXml("A")}`, /DOCTYPE/u],
    [beerXml(...Array.from({ length: 501 }, (_, index) => `R${index}`)), /up to 500/u],
    [`${beerXml("A")}${" ".repeat(5_242_880)}`, /larger than 5 MiB/u],
  ] as const)
    assert.throws(
      () => readRecipeFile(text),
      (error: unknown) => {
        const { clientMessage } = error as { clientMessage: string };
        assert.match(clientMessage, message);
        assert.doesNotMatch(clientMessage, /passwd/u);
        return true;
      },
    );
  // As large as allowed, and quick enough that scales aren't kept waiting.
  const filler = "x".repeat(8_800);
  const large = beerXml(...Array.from({ length: 400 }, (_, index) => `R${index}`)).replaceAll(
    "Private brewing notes",
    filler,
  );
  assert.ok(Buffer.byteLength(large) > 4_500_000 && Buffer.byteLength(large) <= 5_242_880);
  assert.equal(readRecipeFile(large).entries.length, 400);
});

void test("BeerXML's fourth step, aging, is kept", () => {
  const text = beerXml("Lager").replace(
    "</RECIPE>",
    "<AGE>30</AGE><AGE_TEMP>3</AGE_TEMP></RECIPE>",
  );
  const [entry] = readRecipeFile(text).entries;
  assert.ok(entry && "recipe" in entry);
  assert.match(entry.recipe.recipeJson, /"Aging"/u);
});

void test("the page reads a file, shows the choice and adds it, and explains a lost list", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  assert.match(
    await admin.post("/admin/beverages/from-file", { recipeFile: "<RECIPES>" }),
    /^\/admin\/beverages\/from-file\?error=/u,
  );
  const list = await admin.post("/admin/beverages/from-file", {
    recipeFile: beerXml("Amber &lt;b&gt;", "Bitter"),
  });
  const waiting = (await recipeFile(admin, list)).file!;
  assert.deepEqual(
    waiting.rows.map((row) => [row.row, row.name, row.problem === null && row.chosen]),
    [
      [0, "Amber <b>", true],
      [1, "Bitter", true],
    ],
  );
  const file = waiting.id;
  const nothing = await admin.post("/admin/beverages/from-file/add", { file });
  assert.match(decodeURIComponent(nothing), new RegExp(`file=${file}.*at least one`, "u"));
  assert.match(
    await admin.post("/admin/beverages/from-file/add", { file, recipe0: "true", recipe1: "true" }),
    /^\/admin\/beverages\?notice=2/u,
  );
  const lost = await recipeFile(admin, list);
  assert.deepEqual([lost.gone, lost.file], [true, null]);
});
