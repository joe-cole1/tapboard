import { predictRecipeFlavor } from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { brewingInputsWithoutRecipe } from "../src/features/beverages/brewing-inputs.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { type Stop, type TastingAxis } from "../src/shared/story/flavor/recipe-flavor.ts";
import { createCalibrationReader } from "../src/features/tasting/calibration.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import type { Answer, Tasting } from "../src/shared/tasting/types.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { calibration } from "./fixtures/beverage-views.ts";

const tastedAt = "2026-11-01T00:00:00.000Z";
const later = "2026-11-02T00:00:00.000Z";
const emptyRecipe = predictRecipeFlavor(brewingInputsWithoutRecipe({ beverageType: "beer" }));
const row = (answer: Answer, stop: Stop, recipeStop: Stop | null) => ({ answer, stop, recipeStop });

function taste(
  database: DatabaseConnection,
  beverageId: string,
  axes: Tasting["axes"],
  { green = false, id = randomUUID(), date = tastedAt } = {},
) {
  new TastingRepository(database).write({
    isPublic: true,
    id,
    beverageId,
    axes,
    tastedAt: date,
    updatedAt: date,
    stillGreen: green,
    fillId: null,
    note: "Private calibration fixture note",
    wordsAnswer: "blind",
    words: ["citrus"],
  });
  return id;
}

function compare(summary: {
  n: number;
  exact: number;
  oneOff: number;
  twoPlus: number;
  tooLow: number;
  tooHigh: number;
  missingEstimate: number;
}) {
  return [
    summary.n,
    summary.exact,
    summary.oneOff,
    summary.twoPlus,
    summary.tooLow,
    summary.tooHigh,
    summary.missingEstimate,
  ];
}

void test("blind comparisons use independent denominators and recalculate old answers without changing visible counts", (ctx) => {
  const db = openDatabase(":memory:");
  ctx.after(() => db.close());
  const beers = new Map<string, { name: string; stop: Stop | null }>();
  const calls: string[] = [];
  const read = createCalibrationReader(db, (id) => {
    calls.push(id);
    const beer = beers.get(id);
    if (!beer) return undefined;
    const axes = {
      ...emptyRecipe.axes,
      bitterness: { ...emptyRecipe.axes.bitterness, stop: beer.stop },
    };
    return { name: beer.name, flavor: { ...emptyRecipe, axes }, recipeSavedAt: null };
  });
  assert.equal(read().hasTastings, false);
  const triples = [
    [0, 0, 1],
    [1, 1, 1],
    [2, 2, 2],
    [2, 2, 1],
    [3, 3, 3],
    [4, 4, 2],
    [3, 2, 3],
    [1, 2, 3],
    [4, 1, 4],
    [0, 3, 1],
  ] as const;
  for (const [i, [answer, now, old]] of triples.entries()) {
    const { beverage } = createBeverageService(db).createCustomBeverage({ name: `B${i + 1}` });
    beers.set(beverage.id, { name: `B${i + 1}`, stop: now });
    taste(db, beverage.id, { bitterness: row("blind", answer, old), body: row("left", 2, 2) });
    if (i === 0) {
      assert.deepEqual(compare(read().bars[0]!.today), [1, 1, 0, 0, 0, 0, 0]);
    } else if (i === 8) {
      assert.deepEqual(compare(read().bars[0]!.today), [9, 6, 2, 1, 2, 1, 0]);
    }
  }
  calls.length = 0;
  const [first] = beers.keys();
  const original = read();
  assert.deepEqual(
    calls,
    [...beers.keys()].sort((a, b) => a.localeCompare(b)),
  );
  assert.deepEqual(compare(original.bars[0]!.today), [10, 6, 2, 2, 2, 2, 0]);
  assert.deepEqual(compare(original.bars[0]!.whenTasted), [10, 5, 3, 2, 2, 3, 0]);
  beers.get(first!)!.stop = 2;
  const changed = read();
  assert.deepEqual(compare(changed.bars[0]!.today), [10, 5, 2, 3, 2, 3, 0]);
  assert.deepEqual(changed.bars[0]!.whenTasted, original.bars[0]!.whenTasted);
  assert.deepEqual(
    changed.bars.map((bar) => bar.visible),
    original.bars.map((bar) => bar.visible),
  );
  beers.get(first!)!.stop = null;
  const missing = read();
  assert.equal(missing.bars[0]!.today.n, 9);
  assert.equal(missing.bars[0]!.today.missingEstimate, 1);
  assert.equal(missing.bars[0]!.whenTasted.n, 10);
});

void test("visible answers use stored stops and classify taps in either direction at every stop", (ctx) => {
  const db = openDatabase(":memory:");
  ctx.after(() => db.close());
  const service = createBeverageService(db);
  const read = createCalibrationReader(db, () => ({
    name: "Beer",
    flavor: emptyRecipe,
    recipeSavedAt: null,
  }));
  const answers = [
    row("tapped", 3, 0),
    row("tapped", 2, 1),
    row("tapped", 0, 1),
    row("tapped", 1, 1),
    row("tapped", 4, 2),
    row("tapped", 0, null),
    row("blind", 2, 1),
    row("tapped", 0, 2),
    row("left", 1, 1),
  ];
  for (const [i, hopAroma] of answers.entries()) {
    const { beverage } = service.createCustomBeverage({ name: `Beer ${i}` });
    taste(db, beverage.id, {
      hopAroma,
      ...(i === 0 ? { roast: row("tapped", 1, 0) } : {}),
      ...(i === 1 ? { roast: row("tapped", 0, 0) } : {}),
      ...(i === 2 ? { roast: row("tapped", 0, 1) } : {}),
    });
  }
  const report = read();
  assert.deepEqual(report.bars[3]!.visible, {
    left: 1,
    tappedSame: 1,
    tappedHigher: 3,
    tappedLower: 2,
    missingStored: 1,
  });
  assert.deepEqual(compare(report.bars[3]!.whenTasted), [1, 0, 1, 0, 1, 0, 0]);
  assert.deepEqual(report.bars[4]!.visible, {
    left: 0,
    tappedSame: 1,
    tappedHigher: 1,
    tappedLower: 1,
    missingStored: 0,
  });
});

void test("green recovery follows adjacent surviving rows, with fresh answers taking precedence", (ctx) => {
  const db = openDatabase(":memory:");
  ctx.after(() => db.close());
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Beer",
    sensoryOverrides: { body: 7.5 },
  });
  const repo = new TastingRepository(db);
  const read = createCalibrationReader(db, () => ({
    name: "Beer",
    flavor: emptyRecipe,
    recipeSavedAt: null,
  }));
  const id = beverage.id;
  taste(db, id, { body: row("kept", 3, 3) });
  assert.equal(read().hasEligibleAnswers, false);
  const origin = taste(
    db,
    id,
    { body: row("blind", 3, 2), roast: row("blind", 0, 0) },
    { green: true, id: "f0000000-0000-4000-8000-000000000000" },
  );
  const bridge = taste(db, id, { body: row("kept", 3, 4) }, { green: true });
  const last = taste(
    db,
    id,
    { body: row("kept", 3, 4), roast: row("kept", 0, 1) },
    { id: "00000000-0000-4000-8000-000000000000" },
  );
  const report = read();
  assert.deepEqual(compare(report.bars[1]!.whenTasted), [1, 0, 1, 0, 1, 0, 0]);
  assert.equal(report.bars[4]!.whenTasted.n, 0);
  const fresh = taste(db, id, { body: row("tapped", 0, 0) }, { date: later });
  assert.equal(read().bars[1]!.visible.tappedSame, 1);
  assert.equal(read().bars[1]!.whenTasted.n, 0);
  repo.remove(fresh);
  repo.remove(last);
  const skip = taste(db, id, {});
  taste(db, id, { body: row("kept", 3, 4) });
  assert.equal(read().hasEligibleAnswers, false);
  repo.remove(skip);
  assert.equal(read().hasEligibleAnswers, true);
  repo.remove(origin);
  repo.remove(bridge);
  assert.equal(read().hasEligibleAnswers, false);
});

void test("recipe evidence sorts by name and then ID and tracks a strictly later saved recipe", (ctx) => {
  const db = openDatabase(":memory:");
  ctx.after(() => db.close());
  const names = new Map<string, string>();
  for (const name of ["Zebra", "amber", "Amber"]) {
    const { beverage } = createBeverageService(db).createCustomBeverage({ name });
    names.set(beverage.id, name);
    taste(db, beverage.id, { body: row("blind", 3, 3) });
  }
  const report = createCalibrationReader(db, (id) => ({
    name: names.get(id)!,
    flavor: emptyRecipe,
    recipeSavedAt: later,
  }))();
  assert.deepEqual(
    report.evidence.map((beer) => beer.id),
    [...names.keys()]
      .slice(1)
      .sort((a, b) => a.localeCompare(b))
      .concat([...names.keys()][0]!),
  );
  assert.ok(
    report.evidence.every(
      (beer) => beer.bars[0]!.recipeSavedSinceTasting && !beer.bars[0]!.estimateDiffers,
    ),
  );
});

void test("Calibration is Admin-only and renders counts and percentages with no tasting notes", async (ctx) => {
  const db = openDatabase(":memory:");
  const service = createBeverageService(db);
  const admin = await adminApp(ctx, db);
  const path = "/admin/beverages/calibration";
  assert.equal((await admin.request("GET", path)).status, 303);
  assert.equal((await admin.request("POST", path)).status, 405);
  const view = `/api/admin/beverages/views/calibration`;
  assert.equal((await admin.request("GET", view)).status, 401);
  const empty = await calibration(admin);
  assert.deepEqual([empty.hasTastings, empty.hasEligibleAnswers], [false, false]);
  const cider = service.createCustomBeverage({ name: "Cider", beverageType: "cider" });
  taste(db, cider.beverage.id, { body: row("blind", 4, 2) });
  const ciderOnly = await calibration(admin);
  assert.deepEqual([ciderOnly.hasTastings, ciderOnly.hasEligibleAnswers], [true, false]);
  for (let i = 0; i < 10; i++) {
    const { beverage } = service.createCustomBeverage({
      name: `Beer ${i}`,
      ibu: i === 9 ? null : 0,
    });
    const axis: TastingAxis = "bitterness";
    taste(db, beverage.id, { [axis]: row("blind", 0, 0), body: row("tapped", 0, 1) });
  }
  const repo = new TastingRepository(db);
  const count = repo.count();
  const report = await calibration(admin);
  assert.equal(report.hasEligibleAnswers, true);
  const bar = (axis: TastingAxis) => report.bars.find((item) => item.axis === axis)!;
  // admin-beverage-pages.spec.ts reads the percentages, which need ten beers.
  const { today, whenTasted, allWhenTasted } = bar("bitterness");
  assert.deepEqual([today.n, today.missingEstimate], [9, 1]);
  assert.deepEqual([whenTasted.n, whenTasted.exact], [10, 10]);
  assert.deepEqual([allWhenTasted.n, allWhenTasted.exact], [10, 10]);
  assert.deepEqual([bar("body").allWhenTasted.n, bar("body").allWhenTasted.exact], [10, 0]);
  assert.doesNotMatch(JSON.stringify(report), /Private calibration fixture note|citrus/u);
  assert.equal(repo.count(), count);
});
