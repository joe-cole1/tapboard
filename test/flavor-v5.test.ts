import {
  predictRecipeFlavor,
  resolveRecipeFeatures,
} from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeBrewfatherBrewingInputs as normalize } from "../src/features/beverages/brewfather/brewing.ts";
import { recipeMetrics, roastShare } from "../src/shared/story/flavor/engine.ts";

import {
  bitternessPositions,
  recipeStop,
  type RecipeFlavor,
  type TastingAxis,
} from "../src/shared/story/flavor/recipe-flavor.ts";
import { flavorReason, wordReasons } from "../src/features/web/admin/flavor-reasons.ts";
import { batchFixture, corpus, evaluateFixture } from "./fixtures/flavor/corpus.ts";

type Row = Record<string, unknown>;
const input = (recipe: Row, batch?: Row) =>
  normalize(recipe, batch, { format: "brewfather-export-v3" });
const beer = (recipe: Row, batch?: Row) => predictRecipeFlavor(input(recipe, batch));
const reason = (result: RecipeFlavor, axis: TastingAxis, units: "us" | "metric" = "us") =>
  flavorReason(axis, result.axes[axis], units);
const close = (actual: number | null, expected: number, delta = 0.00051) =>
  assert.ok(
    actual !== null && Math.abs(actual - expected) < delta,
    `${actual} expected near ${expected}`,
  );
const pale = (amount: number) => ({ name: "Pale Malt", type: "Grain", amount });
const oats = (amount: number) => ({ name: "Flaked Oats", type: "Grain", amount });
const black = (amount: number) => ({ name: "Black Malt", lovibond: 500, amount });
const dry = (amount: number) => ({ name: "Citra", type: "Pellet", use: "Dry Hop", amount });
function metrics(recipe: Row) {
  const i = input(recipe);
  return recipeMetrics(i, resolveRecipeFeatures(i));
}

void test("bitterness averages continuous positions before flooring, including the audit recipes", () => {
  for (const [ibu, og, fg, ip, bp, mean, stop] of [
    [48, 1.088, 1.014, 3.32, 2.546, 2.933, 2],
    [36, 1.06, 1.015, 2.8, 2.563, 2.681, 2],
    [50, 1.065, 1.012, 3.4, 3.359, 3.379, 3],
  ] as const) {
    const p = bitternessPositions(ibu, og, fg);
    close(p.ibuPosition, ip);
    close(p.balancePosition, bp);
    close(p.mean, mean);
    assert.equal(beer({ ibu, og, fg }).axes.bitterness.stop, stop);
  }
  close(bitternessPositions(50, 1.065, 1.012).balance, 0.8076, 0.00001);
  const saison = corpus.recipes.find((x) => x.caseId === "R042")!;
  assert.equal(
    predictRecipeFlavor(evaluateFixture(saison.input, "recipe").inputs).axes.bitterness.stop,
    2,
  );
  assert.equal(
    predictRecipeFlavor(evaluateFixture(batchFixture("B026")).inputs).axes.bitterness.stop,
    3,
  );
  // Rounding B038's balance to 0.44 before interpolation would move it to Moderate.
  close(bitternessPositions(21, 1.052, 1.008).mean, 1.99104475, 0.0000001);
  assert.equal(
    predictRecipeFlavor(evaluateFixture(batchFixture("B038")).inputs).axes.bitterness.stop,
    1,
  );
  assert.equal(bitternessPositions(30, 1.005, null).mean, 2.5);
  assert.equal(bitternessPositions(200, 1.01, null).mean, 4.99);
  close(bitternessPositions(20, 1.04, 0.98).balance, 0.86725);
  for (const fg of [null, 0.99, 1.02]) close(bitternessPositions(10, 1.01, fg).balance, 1);
});

void test("every boundary, including the tolerance below a stop and the bitterness mean", () => {
  for (const [axis, limits] of [
    ["body", [1, 1.6, 2.3, 3.3]],
    ["finish", [0.3, 1, 1.9, 2.8]],
    ["hopAroma", [0.25, 1.5, 4, 12]],
    ["roast", [0.5, 2, 5, 10]],
  ] as const)
    limits.forEach((limit, i) => {
      for (const delta of [-1e-7, -5e-10, 0, 1e-7])
        assert.equal(recipeStop(axis, limit + delta), delta < -1e-9 ? i : i + 1);
    });
  [10, 20, 40, 65].forEach((threshold, i) => {
    const balance = [0.25, 0.45, 0.7, 1][i]!;
    const og = 1 + threshold / balance / 1000;
    for (const delta of [-1e-5, -1e-9, 0, 1e-5]) {
      const ibu = threshold + delta;
      const expected = delta < -1e-8 ? i : i + 1;
      assert.equal(beer({ ibu }).axes.bitterness.stop, expected);
      const estimate = beer({ ibu, og }).axes.bitterness;
      assert.equal(estimate.stop, expected);
      assert.ok(estimate.reason.kind === "balance");
      assert.equal(estimate.reason.balanceStop, expected);
    }
  });
});

void test("missing and invalid quantities abstain, operator null and zero survive", () => {
  const blank = beer({});
  assert.ok(Object.values(blank.axes).every((a) => a.stop === null));
  assert.equal(reason(blank, "body"), "The recipe can't say: no final gravity.");
  assert.equal(reason(blank, "bitterness"), "The recipe can't say: no IBU.");
  assert.equal(reason(blank, "roast"), "The recipe can't say: incomplete grain bill.");
  assert.equal(
    reason(blank, "hopAroma"),
    "The recipe can't say: incomplete or unsupported hop schedule.",
  );
  for (const og of [undefined, 1, 1.005, 1.009999, 1.20001, "bad"]) {
    assert.equal(
      reason(beer({ og, ibu: 30 }), "bitterness"),
      "Moderate: 30 IBU. The strength isn't known.",
    );
  }
  for (const og of [1.01, 1.2])
    assert.equal(beer({ og, ibu: 30 }).axes.bitterness.reason.kind, "balance");
  for (const fg of [0.97999, 1.06001]) assert.equal(beer({ fg }).axes.finish.stop, null);
  for (const fg of [0.98, 1.06]) assert.notEqual(beer({ fg }).axes.body.stop, null);
  for (const ibu of [-1, 200.01]) assert.equal(beer({ ibu }).axes.bitterness.stop, null);
  const base = input({ ibu: 50, fg: 1.014, abv: 9, og: 1.065 });
  const cleared = { ...base.scalars.ibu, value: null, provenance: "operator_override" as const };
  const override = (value: number | null) =>
    predictRecipeFlavor({ ...base, scalars: { ...base.scalars, ibu: { ...cleared, value } } });
  assert.equal(override(null).axes.bitterness.stop, null);
  assert.equal(reason(override(0), "bitterness"), "Very low: 0 IBU.");
  const cider = beer({ type: "Cider", ibu: 50, fg: 1.01, hops: [dry(40)], batchSize: 20 });
  assert.ok(Object.values(cider.axes).every((x) => x.stop === null));
  assert.deepEqual(cider.words, []);
  assert.equal(reason(cider, "body"), "The recipe can't say: estimates are for beer only.");
});

void test("bitterness wording uses the balance stop and the three OG ranges", () => {
  assert.equal(
    reason(beer({ ibu: 48, og: 1.088, fg: 1.014 }), "bitterness"),
    "Moderate: 48 IBU is middling for a beer this strong (1.088).",
  );
  assert.equal(
    reason(beer({ ibu: 36, og: 1.06, fg: 1.015 }), "bitterness"),
    "Moderate: 36 IBU is middling for a 1.060 beer.",
  );
  assert.equal(
    reason(beer({ ibu: 10, og: 1.038 }), "bitterness"),
    "Low: 10 IBU is not much for a beer this light (1.038).",
  );
  for (const [og, words] of [
    [1.04499, "this light"],
    [1.045, "a 1.045 beer"],
    [1.06499, "a 1.065 beer"],
    [1.065, "this strong"],
  ] as const) {
    const line = reason(beer({ ibu: 50, og }), "bitterness");
    assert.ok(line.includes(words) && line.includes("a lot"));
  }
});

void test("body keeps ABV, its cap and the largest qualifying grain, with measured and target wording", () => {
  const base = { fg: 1.014, fermentables: [pale(85), oats(15)] };
  close(metrics({ ...base, abv: 5 }).body, 2.4);
  close(metrics(base).body, 2.24);
  close(metrics({ ...base, abv: 25 }).body, 2.84);
  close(metrics({ ...base, abv: 26 }).body, 2.24);
  assert.equal(
    reason(beer(base), "body"),
    "Medium: it should stop at 1.014, and oats are 15% of the grain.",
  );
  assert.equal(
    reason(beer({ ...base, abv: 5 }), "body"),
    "Medium-full: it should stop at 1.014, oats are 15% of the grain, and 5% alcohol adds a little.",
  );
  assert.equal(
    reason(beer(base, { measuredFg: 1.014, measuredAbv: 9.7 }), "body"),
    "Medium-full: it stopped at 1.014, oats are 15% of the grain, and 9.7% alcohol adds a little.",
  );
  for (const percent of [4.99, 5, 5.01]) {
    const line = reason(
      beer(
        { abv: 3.1, fermentables: [pale(100 - percent), oats(percent)] },
        { estimatedFg: 1.014 },
      ),
      "body",
    );
    assert.equal(line.includes("oats"), percent >= 5);
    assert.doesNotMatch(line, /alcohol/);
  }
});

void test("finish uses the v4 sweetness and only attributes effective offsets and lactose", () => {
  close(metrics({ fg: 1.014, ibu: 48 }).sweetness, 1.471);
  assert.equal(
    reason(beer({ ibu: 48 }, { measuredFg: 1.014 }), "finish"),
    "Balanced: 1.014 leaves a little sweetness, and the hops offset it.",
  );
  assert.doesNotMatch(reason(beer({ fg: 1.014, ibu: 10 }), "finish"), /hops/);
  assert.match(reason(beer({ fg: 1.005, ibu: 35 }), "finish"), /hops/);
  assert.match(reason(beer({ fg: 1.004, ibu: 18 }), "finish"), /hops/);
  const milk = { batchSize: 20, miscs: [{ name: "Lactose", amount: 800, unit: "g" }] };
  assert.equal(beer(milk).axes.finish.stop, null);
  assert.match(reason(beer({ ...milk, fg: 1.001, ibu: 65 }), "finish"), /lactose/);
  assert.doesNotMatch(reason(beer({ ...milk, fg: 1.001, ibu: 65 }), "finish"), /hops/);
  assert.doesNotMatch(reason(beer({ ...milk, fg: 1.02 }), "finish"), /lactose/);
  const attenuation = beer({ attenuation: 0.82 });
  assert.equal(
    reason(attenuation, "finish"),
    "Balanced: 82% attenuation. The final gravity isn't known.",
  );
  assert.equal(
    reason(beer({ attenuation: 0.86 }), "finish"),
    "Dry: 86% attenuation. The final gravity isn't known.",
  );
  assert.equal(
    reason(attenuation, "body"),
    "Light: 82% attenuation. The final gravity isn't known.",
  );
});

void test("hop aroma uses E, combines splits, and reports the two largest weighted stages in operator units", () => {
  const hops = [
    { ...dry(6), unit: "oz" },
    { ...dry(2), unit: "oz", use: "Whirlpool" },
  ];
  const batchSize = 5 * 3.785411784;
  const m = metrics({ hops, batchSize });
  close(m.hopRows.reduce((sum, r) => sum + r.exposure!, 0) / batchSize, 10.8, 0.02);
  const example = beer({ batchSize, hops });
  assert.equal(
    reason(example, "hopAroma"),
    "Pronounced: 6 oz of dry hops in 5 gal, and 2 oz in the whirlpool.",
  );
  assert.equal(
    reason(
      beer({
        batchSize: 20,
        hops: [dry(100), { ...dry(50), use: "Whirlpool" }, { ...dry(200), use: "Boil", time: 60 }],
      }),
      "hopAroma",
      "metric",
    ),
    "Pronounced: 100 g of dry hops in 20 L, and 50 g in the whirlpool.",
  );
  assert.equal(reason(beer({ batchSize: 20, hops: [] }), "hopAroma"), "None: no hops.");
  assert.equal(
    reason(beer({ batchSize: 20, hops: [{ ...dry(20), use: "Boil", time: 60 }] }), "hopAroma"),
    "None: the hops boiled too long to leave much aroma.",
  );
  assert.equal(reason(beer({ hops }), "hopAroma"), "The recipe can't say: no batch size.");
  for (const volume of [0, 10000.01, null])
    assert.equal(beer({ batchSize: volume, hops }).axes.hopAroma.stop, null);
  assert.equal(beer({ batchSize: 10000, hops }).axes.hopAroma.stop, 0);
  for (const row of [{ amount: null }, { use: "Boil" }, { use: "unknown" }, { type: "Cryo" }])
    assert.equal(
      beer({ batchSize, hops: [dry(100), { ...dry(50), ...row }] }).axes.hopAroma.stop,
      null,
    );
});

void test("roast compares weighted percentage, explains actual shares, and abstains on incomplete grist", () => {
  const r = {
    fermentables: [pale(91), black(3), { name: "Chocolate Malt", amount: 6, lovibond: 350 }],
  };
  close(roastShare(metrics(r).grist), 7.8);
  assert.equal(reason(beer(r), "roast"), "Strong: 6% Chocolate Malt and 3% Black Malt.");
  assert.equal(
    reason(beer({ color: 90, fermentables: [pale(100)] }), "roast"),
    "None: no roasted malt.",
  );
  assert.equal(
    reason(beer({ fermentables: [pale(99.7), black(0.3)] }), "roast"),
    "None: only 0.3% Black Malt.",
  );
  assert.equal(beer({ fermentables: [black(10), { name: "Unknown" }] }).axes.roast.stop, null);
});

void test("a zero dose cannot block a hop estimate or give yeast character", () => {
  const hops = [dry(120)];
  const known = beer({ batchSize: 20, hops }).axes.hopAroma;
  assert.deepEqual(beer({ batchSize: 20, hops: [...hops, { amount: 0 }] }).axes.hopAroma, known);
  const yeast = { name: "Wunderbar Hefeweizen", laboratory: "Bootleg Biology" };
  assert.ok(beer({ yeasts: [yeast] }).words.some(({ word }) => word === "banana"));
  assert.deepEqual(beer({ yeasts: [{ ...yeast, amount: 0 }] }).words, []);
});

void test("tartness stays null, even for a recognized culture or finished acid", () => {
  const acid = { name: "Lactic Acid", unit: "ml", amount: 5 };
  for (const recipe of [
    { miscs: [{ ...acid, use: "Mash" }] },
    { miscs: [{ name: "Raspberry (Fruit)" }] },
    {},
  ]) {
    const result = beer(recipe);
    assert.equal(result.souring, false);
    assert.equal(reason(result, "tartness"), "The recipe can't say how tart it is.");
  }
  for (const recipe of [
    { yeasts: [{ name: "Philly Sour" }] },
    { miscs: [{ ...acid, use: "Bottling" }] },
  ]) {
    const result = beer(recipe);
    assert.equal(result.souring, true);
    assert.equal(result.axes.tartness.stop, null);
    assert.match(
      reason(result, "tartness"),
      /^Soured with (Philly Sour|Lactic Acid)\. The recipe can't say how tart it is\.$/,
    );
  }
});

void test("style and splitting a hop addition leave the entire result unchanged", () => {
  const single = beer({ batchSize: 20, hops: [dry(120)], style: "West Coast IPA" });
  for (const grams of [1, 20, 60, 119]) {
    assert.deepEqual(
      beer({ batchSize: 20, hops: [dry(grams), dry(120 - grams)], style: "Hazy IPA" }),
      single,
    );
  }
  assert.deepEqual(single, beer({ batchSize: 20, hops: [dry(120)] }));
  assert.deepEqual(wordReasons(single.words), ["Citra: citrus and tropical fruit."]);
  assert.deepEqual(single.words[0], { word: "citrus", role: "hops", ingredients: ["Citra"] });
});

void test("only ranked words get contributors, unknown doses are separate and never duplicated", () => {
  const fruit = { name: "Raspberry (Fruit)", unit: "g", type: "Other" };
  const result = beer({ batchSize: 20, miscs: [fruit, fruit] });
  assert.deepEqual(result.words, []);
  assert.deepEqual(result.unknownDoseWords, ["raspberry"]);
  assert.deepEqual(beer({ batchSize: 20, miscs: [{ ...fruit, amount: 0 }] }).unknownDoseWords, []);
  const both = beer({
    batchSize: 20,
    miscs: [fruit, { ...fruit, use: "Secondary", amount: 1000 }],
  });
  assert.equal(both.words[0]?.word, "raspberry");
  assert.deepEqual(both.unknownDoseWords, []);
  const rich = predictRecipeFlavor(
    evaluateFixture(corpus.recipes.find((x) => x.caseId === "R016")!.input, "recipe").inputs,
  );
  assert.ok(
    rich.words.length > 6 && rich.words.filter((x) => x.role === "fermentables").length > 3,
  );
  assert.ok(wordReasons(rich.words).length <= 3);
});

void test("unquantified hops offer catalog words only and carry no estimated aroma", () => {
  const result = beer({ batchSize: 20, hops: [{ name: "Citra", use: "Dry Hop" }] });
  assert.equal(result.axes.hopAroma.stop, null);
  assert.deepEqual(result.words, []);
  assert.ok(result.unknownDoseWords.includes("citrus"));
  const unknown = beer({
    batchSize: 20,
    hops: [{ ...dry(120), name: "Unknown", aroma: { floral: 100 } }],
  });
  assert.equal(unknown.axes.hopAroma.stop, 3);
  assert.deepEqual(unknown.words, []);
});

void test("credit follows strength, while v4 retains source order and weak words stay below the floor", () => {
  const fixture = corpus.recipes.find((x) => x.caseId === "R042")!;
  const { inputs, calculation } = evaluateFixture(fixture.input, "recipe");
  const saison = predictRecipeFlavor(inputs);
  assert.deepEqual(
    saison.words.map(({ word, ingredients }) => [word, ingredients]),
    [
      ["pepper", ["French Saison"]],
      ["spicy", ["French Saison"]],
      ["citrus", ["French Saison"]],
    ],
  );
  assert.deepEqual(wordReasons(saison.words), ["French Saison: pepper, spicy, and citrus."]);
  assert.match(calculation.descriptors[0]!.evidenceReferences[0]!, /^recipe\.hops/);
  const ipa = predictRecipeFlavor(evaluateFixture(batchFixture("B001")).inputs);
  assert.deepEqual(ipa.words[0]?.ingredients, ["Citra", "Voss Kveik", "Simcoe"]);
  assert.deepEqual(wordReasons(ipa.words), [
    "Citra: citrus and tropical fruit.",
    "Pale Ale Malt 2-Row: malty and biscuit.",
  ]);
  assert.deepEqual(beer({ batchSize: 20, hops: [dry(1)] }).words, []);
});

void test("sugar credits combine split doses, include exactly 20%, and keep a leader even below 20%", () => {
  const honey = (name: string, amount: number) => ({
    name: name + " Honey",
    type: "Sugar",
    amount,
  });
  const credits = (...fermentables: Row[]) => beer({ fermentables }).words[0]?.ingredients;
  assert.deepEqual(
    credits(honey("Raw", 19), honey("Clover", 10), honey("Forest", 61), honey("Clover", 10)),
    ["Forest Honey", "Clover Honey"],
  );
  assert.deepEqual(
    credits(
      ...["Raw", "Forest", "Clover", "Acacia", "Wildflower", "Orange Blossom"].map((n, i) =>
        honey(n, 10 + i * 0.2),
      ),
    ),
    ["Orange Blossom Honey"],
  );
  const sugars = ["Honey", "Maple Syrup", "Treacle"].map((name) => ({ name, type: "Sugar" }));
  const missing = beer({ fermentables: [pale(4), ...sugars] });
  assert.deepEqual(missing.words, []);
  assert.deepEqual(missing.unknownDoseWords, ["honey", "maple", "molasses"]);
  assert.deepEqual(
    beer({ fermentables: sugars.map((row) => ({ ...row, amount: 0 })) }).unknownDoseWords,
    [],
  );
});

void test("roast names the actual grains, combines like names and distinguishes excessive extract from catalog gaps", () => {
  const barley = { name: "Roasted Barley", lovibond: 500 };
  const mixed = beer({
    fermentables: [
      pale(92.64),
      { ...barley, amount: 2 },
      black(3),
      { ...barley, amount: 2.36, supplier: "Other" },
    ],
  });
  assert.equal(reason(mixed, "roast"), "Strong: 4.4% Roasted Barley and 3% Black Malt.");
  const unknown = beer({
    fermentables: [pale(95), black(4), { name: "Mystery X", type: "Grain", amount: 1 }],
  });
  assert.equal(unknown.axes.roast.stop, null);
  assert.ok(unknown.catalogGaps.some((g) => g.includes("Mystery X")));
  assert.ok(unknown.diagnostics.includes("Ingredient identity is outside the reviewed catalog."));
  const extract = beer({
    fermentables: [
      pale(90),
      black(4),
      { name: "Golden Light DME", supplier: "Briess", type: "Dry Extract", amount: 6 },
    ],
  });
  assert.equal(extract.axes.roast.stop, null);
  assert.equal(
    reason(extract, "roast"),
    "The recipe can't say: too much malt extract to judge the grain.",
  );
});

void test("bitterness positions continue with the previous width above the last threshold", () => {
  close(bitternessPositions(77.5, null, null).ibuPosition, 4.5);
  close(bitternessPositions(90, null, null).ibuPosition, 4.99);
  close(bitternessPositions(57.5, 1.05, null).balancePosition, 4.5);
  close(bitternessPositions(65, 1.05, null).balancePosition, 4.99);
});

void test("finish wording follows the unmasked sweetness, with gravity provenance and attenuation endings", () => {
  for (const [fg, phrase] of [
    [1, "very little"],
    [1.004, "a little"],
    [1.014, "a little"],
    [1.015, "some"],
    [1.021, "a lot of"],
  ] as const) {
    const line = reason(beer({ fg, ibu: 100 }), "finish");
    assert.ok(line.includes(phrase + " sweetness"), line);
  }
  const original = input({ fg: 1.01 });
  const overridden = predictRecipeFlavor({
    ...original,
    scalars: {
      ...original.scalars,
      fg: { ...original.scalars.fg, value: 1.014, provenance: "operator_override" },
    },
  });
  assert.equal(reason(overridden, "body"), "Medium: it stopped at 1.014.");
  assert.equal(
    reason(beer({ attenuation: 0.82, ibu: 48 }), "finish"),
    "Balanced: 82% attenuation. The final gravity isn't known, and the hops offset some sweetness.",
  );
});

void test("None explains early hops only when every positive addition is early", () => {
  const line = (...hops: Row[]) => reason(beer({ batchSize: 20, hops }), "hopAroma", "metric");
  const first = { ...dry(10), use: "First Wort" };
  const boil = { ...dry(50), use: "Boil", time: 60 };
  assert.equal(
    line(first, boil, { ...dry(1), use: "Mash" }),
    "None: the hops boiled too long to leave much aroma.",
  );
  assert.equal(line({ ...boil, time: 0, amount: 2 }), "None: 2 g at flameout in 20 L.");
  assert.equal(line({ ...first, amount: 300 }), "Subtle: 300 g in the first wort in 20 L.");
  assert.equal(
    line(first, boil, dry(0.1)),
    "None: 50 g with 60 minutes left in 20 L, 10 g in the first wort, and 0.1 g of dry hops.",
  );
  assert.equal(line({ ...dry(1), use: "Whirlpool" }), "None: 1 g in the whirlpool in 20 L.");
});

void test("secondary and bottling acids require a nonzero or unspecified dose", () => {
  for (const use of ["Secondary", "Bottling"]) {
    const acid = { use, name: "Lactic Acid", unit: "ml" };
    assert.equal(beer({ miscs: [{ ...acid, amount: 0 }] }).souring, false);
    assert.equal(beer({ miscs: [{ ...acid, amount: 1 }] }).souring, true);
    assert.equal(beer({ miscs: [acid] }).souring, true);
    assert.equal(
      beer({
        miscs: [
          { ...acid, amount: 0 },
          { ...acid, amount: 1 },
        ],
      }).souring,
      true,
    );
  }
});
