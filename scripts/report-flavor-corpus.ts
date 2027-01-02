import { predictRecipeFlavor } from "../src/features/story/flavor/server-catalog.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { format } from "prettier";
import { TASTING_AXES, type TastingAxis } from "../src/shared/story/flavor/recipe-flavor.ts";
import { corpus, evaluateFixture, corpusReport } from "../test/fixtures/flavor/corpus.ts";

const output = resolve(process.argv[2] ?? "docs/reports/flavor-corpus.json");
const report = corpusReport();
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, await format(JSON.stringify(report), { parser: "json" }));
// The archived report stays on v4. Compare the parallel engine by fixture ID on stdout.
const comparison = (["batches", "recipes"] as const).flatMap((group) =>
  corpus[group].map(({ caseId, input }) => {
    const { inputs, calculation } = evaluateFixture(
      input,
      group === "batches" ? "batch" : "recipe",
    );
    const { axes, words, unknownDoseWords } = predictRecipeFlavor(inputs);
    const before = calculation.descriptors.map((d) => d.label);
    const after = words.map((w) => w.word);
    return { caseId, axes, before, after, unknownDoseWords };
  }),
);
const stops = Object.fromEntries(
  (Object.keys(TASTING_AXES) as TastingAxis[]).map((axis) => [
    axis,
    [0, 1, 2, 3, 4, null].map(
      (stop) => comparison.filter((c) => c.axes[axis].stop === stop).length,
    ),
  ]),
);
const wordChanges = comparison.flatMap(({ caseId, before, after, unknownDoseWords }) =>
  before.length === after.length &&
  before.every((word, i) => after[i] === word) &&
  unknownDoseWords.length === 0
    ? []
    : [{ caseId, before, after, unknownDoseWords }],
);
process.stdout.write(
  `${JSON.stringify({ output, counts: report.counts, maximumSnapshotBytes: report.maximumSnapshotBytes, perAxis: report.perAxis, v5: { stops, wordChanges } }, null, 2)}\n`,
);
