import { vocabulary } from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { axes } from "../src/shared/tasting/answers.ts";
import {
  BEER_STYLES,
  matchStyle,
  styleBar,
  styleByCode,
  styleRangeLine,
} from "../src/shared/tasting/styles.ts";
import { sanitizeBatchToSourceProfile } from "../src/features/beverages/brewfather/sanitizer.ts";
import { batchFixture, corpus } from "./fixtures/flavor/corpus.ts";

void test("approved styles and their aliases match whole names and use catalog words and valid stops", () => {
  assert.equal(BEER_STYLES.length, 23);
  for (const style of BEER_STYLES) {
    assert.equal(styleByCode(style.code), style);
    assert.equal(matchStyle(style.code), undefined);
    for (const name of [style.name, ...(style.aliases ?? [])]) {
      assert.equal(matchStyle(name), style);
      assert.equal(matchStyle(name.toUpperCase()), style);
      assert.equal(matchStyle("Special " + name), undefined);
      assert.equal(matchStyle(name + " Experimental"), undefined);
    }
    assert.ok(style.words.length <= 5);
    assert.equal(new Set(style.words).size, style.words.length);
    assert.ok(style.words.every((word) => vocabulary.includes(word)));
    for (const axis of axes) {
      const [first, last, sentence] = styleBar(style, axis);
      assert.ok(first >= 0 && first <= last && last <= 4);
      assert.ok(sentence.endsWith("."));
    }
  }
  assert.equal(matchStyle("Kolsch")?.code, "5B");
  assert.equal(matchStyle("hazy-ipa / new england, neipa")?.code, "21C");
  assert.equal(matchStyle("Oktoberfest"), undefined);
  assert.equal(matchStyle("21B"), undefined);
});

void test("the saved style name covers 98 corpus entries including Brewfather provisional tags", () => {
  const recipes = corpus.recipes.map(({ input }) => input);
  const batches = corpus.batches.map(({ input }) => input.recipe as Record<string, unknown>);
  const names = [...recipes, ...batches].map((recipe) =>
    typeof recipe.style === "object" &&
    recipe.style !== null &&
    "name" in recipe.style &&
    typeof recipe.style.name === "string"
      ? recipe.style.name
      : "",
  );
  assert.equal(names.length, 107);
  assert.equal(names.filter((name) => matchStyle(name) !== undefined).length, 98);
  assert.deepEqual(names.filter((name) => !matchStyle(name)).sort(), [
    "",
    "",
    "Autumn Seasonal Beer",
    "Autumn Seasonal Beer",
    "Autumn Seasonal Beer",
    "Specialty Saison",
    "Winter Seasonal Beer",
    "Winter Seasonal Beer",
    "Winter Seasonal Beer",
  ]);
  for (const id of ["B033", "B063"])
    assert.equal(matchStyle(sanitizeBatchToSourceProfile(batchFixture(id))!.style)?.code, "21C");
});

void test("style comparisons use displayed precision, inclusive limits and only known numeric values", () => {
  const style = styleByCode("5B")!;
  const inside = "Strength, bitterness and color are all usual for the style.";
  assert.equal(styleRangeLine(style, { abv: 4.37, ibu: 18, srm: 3.5 }), inside);
  assert.equal(styleRangeLine(style, { abv: 5.2, ibu: 30.04, srm: 5 }), inside);
  assert.match(
    styleRangeLine(style, { abv: 4.34, ibu: 17.9, srm: 3.4 })!,
    /^Weaker.*% ABV\)\. Less bitter.*IBU\)\. Lighter.*SRM\)\.$/u,
  );
  assert.match(
    styleRangeLine(style, { abv: 5.26, ibu: 30.06, srm: 5.06 })!,
    /^Stronger.*% ABV\)\. More bitter.*IBU\)\. Darker.*SRM\)\.$/u,
  );
  assert.equal(styleRangeLine(style, { abv: 4.9, ibu: null, srm: NaN }), null);
  assert.match(styleRangeLine(style, { abv: null, ibu: 0, srm: null })!, /^Less bitter/u);
  const saison = styleByCode("25B")!;
  assert.equal(styleRangeLine(saison, { abv: 8.3, ibu: 25, srm: 20 }), inside);
  assert.match(
    styleRangeLine(saison, { abv: 4.3, ibu: 25, srm: 14.5 })!,
    /between the usual ranges/u,
  );
});
