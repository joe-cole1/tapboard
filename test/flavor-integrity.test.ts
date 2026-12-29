import { resolveRecipeFeatures } from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { adjunctDose } from "../src/shared/story/flavor/features.ts";
import { resolveFlavorProfile, publicFlavorGuidance } from "./fixtures/flavor/v4-profile.ts";
import { evaluateFixture } from "./fixtures/flavor/corpus.ts";

type Row = Record<string, unknown>;
const pale = (amount: number) => ({ name: "Pale Malt", type: "Grain", amount });
const yeast = { name: "House X", type: "Ale" };
const berry = { name: "Raspberry (Fruit)", type: "Other", unit: "g" };
const lactose = { name: "Lactose", unit: "g" };
function recipe(patch: Row) {
  return evaluateFixture(
    {
      name: "Test",
      type: "All Grain",
      batchSize: 20,
      ibu: 35,
      fermentables: [pale(4)],
      miscs: [],
      hops: [],
      yeasts: [yeast],
      ...patch,
    },
    "recipe",
  ).calculation;
}
function semantics(c: ReturnType<typeof recipe>) {
  // Source paths, input fingerprints and physical row counts legitimately change.
  return {
    profile: c.profile,
    descriptors: c.descriptors.map(({ label, role }) => [label, role]),
    summary: publicFlavorGuidance(c).summary,
  };
}

void test("adjuncts distinguish an absent dose from incomplete dose evidence in both roles", () => {
  for (const role of ["fermentables", "miscs"]) {
    const run = (doses: Row[], batchSize: number | null = 20) =>
      recipe({
        batchSize,
        [role]: [
          ...(role === "fermentables" ? [pale(4)] : []),
          ...doses.map((d) => ({ ...berry, ...d })),
        ],
      });
    const hasBerry = (c: ReturnType<typeof recipe>) =>
      c.descriptors.some((d) => d.label === "raspberry");
    const absent = run([{ amount: 0 }]);
    assert.equal(hasBerry(absent), false);
    assert.equal(absent.axes.tartness.value, 0);
    assert.equal(absent.diagnostics.includes("adjunct_dose_unknown"), false);
    for (const c of [
      run([{}]),
      run([{ amount: 1, unit: "ml" }]),
      run([{ amount: 1000 }], null),
      run([{ amount: 1000 }], 10001),
      run([{ amount: 40 }, {}]),
    ]) {
      assert.equal(hasBerry(c), false);
      assert.ok(c.diagnostics.includes("adjunct_dose_unknown"));
    }
    assert.equal(hasBerry(run([{ amount: 40 }])), false);
    assert.equal(hasBerry(run([{ amount: 1000 }])), true);
    assert.deepEqual(
      semantics(run([{ amount: 500 }, { amount: 500 }])),
      semantics(run([{ amount: 1000 }])),
    );
  }
});

void test("lactose-only evidence is a bound, never a dry finish or an invented FG", () => {
  const run = (batchSize: number | null, extra: Row[] = []) =>
    recipe({ batchSize, miscs: [{ ...lactose, amount: 200000 }, ...extra] });
  for (const c of [run(10000), run(10000, [lactose]), run(10000, [{ ...lactose, amount: 0 }])]) {
    const axis = c.axes.sweetness;
    assert.equal(axis.value, null);
    assert.deepEqual(axis.bound, { kind: "lower_bound", minimum: 0.8, unit: "proxy_0_5" });
    assert.deepEqual(axis.reasons, ["lactose_floor"]);
    assert.ok(axis.evidenceReferences.includes("recipe.batchSize"));
    assert.ok(axis.evidenceReferences.includes("recipe.miscs[0]"));
    assert.doesNotMatch(publicFlavorGuidance(c).summary ?? "", /finish/i);
    assert.equal(c.profile.sweetness.value, null);
  }
  for (const v of [10001, 0, null]) {
    const c = run(v);
    assert.equal(c.axes.sweetness.bound, undefined);
    assert.equal(c.axes.sweetness.value, null);
  }
  const c = recipe({ fg: 1.02, miscs: [{ ...lactose, amount: 400 }] });
  assert.ok(c.axes.sweetness.reasons.includes("fg_residual_extract_proxy"));
  assert.ok(c.axes.sweetness.reasons.includes("lactose_floor"));
  assert.ok(c.axes.sweetness.evidenceReferences.includes("recipe.fg"));
  assert.ok(c.axes.sweetness.evidenceReferences.includes("recipe.ibu"));
  assert.ok(c.axes.bitterness.evidenceReferences.includes("recipe.fg"));
});

void test("grist thresholds survive splitting, permutation and percent-only imports", () => {
  for (const [row, share] of [
    [{ name: "Honey", type: "Sugar" }, 4],
    [{ name: "Honey", type: "Sugar" }, 5],
    [{ name: "Acidulated Malt", type: "Grain" }, 3],
    [{ name: "Acidulated Malt", type: "Grain" }, 5],
    [{ name: "Mystery X", type: "Grain" }, 5],
    [{ name: "Mystery X", type: "Grain" }, 8],
    [{ name: "Golden Light DME", supplier: "Briess", type: "Dry Extract" }, 8],
  ] as const) {
    for (const byMass of [true, false]) {
      const run = (n: number, reverse = false) => {
        const part = (pct: number) => (byMass ? { amount: pct / 10 } : { percentage: pct });
        const fermentables = [
          { name: "Pale Malt", type: "Grain", ...part(100 - share) },
          ...Array.from({ length: n }, () => ({ ...row, ...part(share / n) })),
        ];
        return recipe({ fermentables: reverse ? fermentables.reverse() : fermentables });
      };
      const original = run(1);
      if (row.name === "Honey") assert.ok(original.descriptors.some((d) => d.label === "honey"));
      if (row.name === "Acidulated Malt")
        assert.equal(original.axes.tartness.value, share > 3 ? null : 0);
      if (share === 8) assert.equal(original.axes.malt.value, null);
      for (const n of [2, 3, 4, 7])
        for (const reverse of [true, false])
          assert.deepEqual(
            semantics(run(n, reverse)),
            semantics(original),
            JSON.stringify({ row, share, n, byMass, reverse }),
          );
    }
  }
});

void test("distinct unresolved grain identities stay separate, acid malt classes add up", () => {
  const run = (a: string, b: string, amount: number) =>
    recipe({
      fermentables: [
        pale(10 - 2 * amount),
        ...[a, b].map((name) => ({ name, type: "Grain", amount })),
      ],
    });
  assert.notEqual(run("Unknown A", "Unknown B", 0.4).axes.malt.value, null);
  assert.equal(run("Unknown A", "  UNKNOWN A ", 0.4).axes.malt.value, null);
  assert.equal(run("Acidulated Malt", "Sauermalz", 0.2).axes.tartness.value, null);
});

void test("split yeast packages contribute the strain once, retaining all references", () => {
  const run = (count: number) =>
    recipe({
      yeasts: Array.from({ length: count }, () => ({
        name: "Hefeweizen IV Ale",
        laboratory: "White Labs",
        productId: "WLP380",
        type: "Wheat",
        amount: 2 / count,
        unit: "pkg",
      })),
      miscs: [{ ...berry, amount: 1000 }],
    });
  const split = run(2);
  assert.deepEqual(semantics(split), semantics(run(1)));
  assert.deepEqual(split.descriptors.find((d) => d.role === "yeasts")?.evidenceReferences, [
    "recipe.yeasts[0]",
    "recipe.yeasts[1]",
  ]);
});

void test("known grams survive a partial dose, but a missing threshold or dose cannot qualify a word", () => {
  const { inputs } = evaluateFixture(
    {
      name: "Adjunct",
      type: "All Grain",
      batchSize: 20,
      miscs: [
        { ...berry, amount: 1000 },
        { ...berry, unit: "items", amount: 1 },
      ],
    },
    "recipe",
  );
  const row = resolveRecipeFeatures(inputs).rows.miscs[0]!;
  assert.deepEqual(adjunctDose(row, 20), {
    state: "ingredient_present",
    salience: null,
    knownGrams: 1000,
  });
  const known = { ...row, missingMass: false };
  assert.deepEqual(adjunctDose({ ...known, mass: 0 }, null), { state: "absent", salience: 0 });
  assert.equal(
    adjunctDose({ ...known, resolution: { ...row.resolution, noticeableGPerL: null } }, 20).state,
    "ingredient_present",
  );
  assert.equal(adjunctDose(known, 20).state, "quantified");
});

void test("manual overrides supersede lactose evidence, and clearing restores only the bound", () => {
  const { inputs } = evaluateFixture(
    {
      name: "Sweet?",
      type: "All Grain",
      style: { name: "Tripel" },
      batchSize: 20,
      ibu: 35,
      miscs: [{ ...lactose, amount: 400 }],
    },
    "recipe",
  );
  const run = (sweetness: number | null) =>
    resolveFlavorProfile({ brewingInputs: inputs, manual: { sweetness } });
  assert.equal(run(8).profile.sweetness.value, 4);
  assert.equal(run(null).profile.sweetness.value, null);
  assert.equal(run(null).axes.sweetness.bound?.minimum, 0.8);
  assert.doesNotMatch(publicFlavorGuidance(run(null)).summary ?? "", /finish/i);
  const attenuation = recipe({ attenuation: 0.8, miscs: [{ ...lactose, amount: 400 }] }).axes
    .sweetness;
  assert.deepEqual(attenuation.reasons, ["limited_attenuation_finish_proxy", "lactose_floor"]);
  assert.ok(attenuation.evidenceReferences.includes("recipe.attenuation"));
  assert.ok(!attenuation.evidenceReferences.includes("recipe.fg"));
});
