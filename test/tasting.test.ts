import { predictRecipeFlavor, vocabulary } from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { openDatabase, snapshotDatabase } from "../src/infrastructure/database/connection.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import type { Tasting } from "../src/shared/tasting/types.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const at = "2026-01-02T00:00:00.000Z";
function fixture(path = ":memory:") {
  const db = openDatabase(path);
  const beverageId = randomUUID(),
    fillId = randomUUID(),
    keg = randomUUID();
  db.prepare(
    "INSERT INTO beverages(id,ownership_type,created_at,updated_at) VALUES(?,'custom',?,?)",
  ).run(beverageId, at, at);
  db.prepare(
    "INSERT INTO kegs(id,keg_number,capacity_ml,current_tare_g,created_at,updated_at) VALUES(?,1,19000,4000,?,?)",
  ).run(keg, at, at);
  db.prepare(
    "INSERT INTO fills(id,beverage_id,keg_id,fill_date,created_at,updated_at) VALUES(?,?,?,'2026-01-01',?,?)",
  ).run(fillId, beverageId, keg, at, at);
  const t: Tasting = {
    isPublic: true,
    id: randomUUID(),
    beverageId,
    fillId,
    tastedAt: at,
    updatedAt: at,
    stillGreen: false,
    note: "private",
    axes: { body: { stop: 0, recipeStop: 0, answer: "left" } },
    words: ["pine", "citrus"],
    wordsAnswer: "blind",
  };
  return { db, t, repo: new TastingRepository(db), beverageId, fillId };
}
void test("tasting order survives snapshot, fill deletion preserves answers and beverage deletion cascades", (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "tasting-"));
  ctx.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "db");
  const { db, t, repo, beverageId, fillId } = fixture(path);
  ctx.after(() => db.close());
  repo.write(t);
  const next = { ...t, id: randomUUID(), words: [] };
  repo.write(next);
  assert.equal(repo.latest(beverageId)?.id, next.id);
  assert.throws(
    () => db.withTransaction(() => repo.write({ ...t, id: randomUUID(), words: ["pine", "pine"] })),
    /UNIQUE/,
  );
  assert.equal(repo.count(), 2);
  snapshotDatabase(path, path + ".copy");
  const copy = openDatabase(path + ".copy");
  try {
    assert.deepEqual(new TastingRepository(copy).history(beverageId), repo.history(beverageId));
  } finally {
    copy.close();
  }
  db.prepare("DELETE FROM fills WHERE id=?").run(fillId);
  assert.deepEqual(repo.get(t.id), { ...t, fillId: null, kegNumber: null });
  db.prepare("DELETE FROM beverages WHERE id=?").run(beverageId);
  assert.equal(repo.count(), 0);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});

import { common, decide } from "../src/shared/tasting/answers.ts";
import { parseForm } from "../src/shared/tasting/tasting-validation.ts";
const form = {
  id: randomUUID(),
  fill: "",
  hidden: "0",
  shown_roast: "0",
  shown_body: "2",
  initial: "",
  order: "",
  top: "pine,citrus",
};
void test("visible agreement including None, typed zero, explicit pick, blind, reviewed empty and edit", () => {
  function answers(overrides: Record<string, string>) {
    const p = parseForm(vocabulary, { ...form, ...overrides }, true);
    return decide(p.opening, p.choices);
  }
  const left = answers({});
  assert.equal(left.axes.body?.answer, "left");
  assert.deepEqual(left.axes.roast, { answer: "left", stop: 0, recipeStop: 0 });
  assert.equal(answers({ body: "2" }).axes.body?.answer, "tapped");
  assert.equal(answers({ body: "0", initial_body: "0" }).axes.body?.answer, "kept");
  assert.equal(answers({ initial_body: "0" }).axes.body?.answer, "left");
  assert.equal(answers({ roast: "0" }).axes.roast?.answer, "tapped");
  assert.equal(answers({ hidden: "1" }).wordsAnswer, null);
  assert.equal(answers({ hidden: "1", body: "2" }).axes.body?.answer, "blind");
  assert.equal(answers({ more: "roast" }).axes.roast, undefined);
  assert.equal(answers({ more: "roast", roast: "2" }).axes.roast?.answer, "tapped");
  assert.equal(answers({ initial_body: "0", body: "clear" }).axes.body?.answer, "left");
  assert.equal(answers({ hidden: "1", body: "clear" }).axes.body, undefined);
  assert.equal(answers({ none: "1" }).wordsAnswer, "tapped");
  assert.deepEqual(answers({ order: "pine", word_citrus: "1", word_pine: "1" }).words, [
    "pine",
    "citrus",
  ]);
  const { opening, choices } = parseForm(vocabulary, form, true);
  assert.deepEqual(decide(opening, choices, left), left);
  assert.equal(
    decide(opening, { ...choices, stops: { body: 2 } }, left).axes.body?.answer,
    "tapped",
  );
});
void test("bounded plain opening fields and complete vocabulary", () => {
  assert.equal(vocabulary.length, 148);
  assert.ok(common.every((w) => vocabulary.includes(w)));
  for (const bad of [
    { body: "1.5" },
    { shown_body: "5" },
    { hidden: "true" },
    { word_fake: "1" },
    { top: "pine,pine" },
    { fill: "bad" },
  ])
    assert.throws(() => parseForm(vocabulary, { ...form, ...bad }, true));
  assert.throws(() => parseForm(vocabulary, { ...form, more: "finish" }, true));
  const post = {
    ...form,
    note: "a".repeat(2000),
    ...Object.fromEntries(vocabulary.map((w) => ["word_" + w, "1"])),
  };
  const parsed = parseForm(vocabulary, post, true);
  assert.equal(parsed.choices.words?.length, 148);
  assert.deepEqual(parsed.error, { field: "words", message: "Choose three at most." });
});

import { TastingService } from "../src/features/tasting/service.ts";
void test("idempotency, stale edits, deleted fill, private activity and transactional rollback", (ctx) => {
  const { db, beverageId, fillId } = fixture();
  ctx.after(() => db.close());
  const events: string[] = [];
  const service = new TastingService(
    db,
    (id) => events.push(id),
    () => new Date(at),
  );
  const post = { ...form, fill: fillId, note: "secret note" };
  service.save(beverageId, post, true);
  service.save(beverageId, post, true);
  assert.deepEqual(events, [beverageId]);
  const edit = { ...post, revision: at, note: "changed", body: "2" };
  assert.throws(
    () => service.save(beverageId, { ...edit, initial_body: "1" }, true, post.id),
    /opening selections/,
  );
  const other = randomUUID();
  db.prepare(
    "INSERT INTO beverages(id,ownership_type,created_at,updated_at) VALUES(?,'custom',?,?)",
  ).run(other, at, at);
  assert.throws(() => service.save(other, { ...post, id: randomUUID() }, true), /another beverage/);
  service.save(beverageId, edit, true, post.id);
  assert.equal(service.latest(beverageId)?.axes.body?.answer, "tapped");
  assert.throws(() => service.save(beverageId, edit, true, post.id), /no longer/);
  db.prepare("DELETE FROM fills WHERE id=?").run(fillId);
  const next = { ...post, id: randomUUID() };
  service.save(beverageId, next, true);
  assert.equal(service.latest(beverageId)?.fillId, null);
  assert.throws(
    () =>
      service.save(
        beverageId,
        { ...edit, revision: new Date(Date.parse(at) + 1).toISOString() },
        true,
        post.id,
      ),
    /no longer/,
  );
  assert.equal(service.delete(beverageId, next.id, at), true);
  assert.equal(service.delete(beverageId, next.id, at), false);
  assert.equal(events.length, 4);
  assert.ok(
    !JSON.stringify(db.prepare("SELECT * FROM activity_log").all()).includes("secret note"),
  );
  db.execute(
    "CREATE TRIGGER fail BEFORE INSERT ON activity_log BEGIN SELECT RAISE(ABORT,'injected'); END",
  );
  assert.throws(() => service.save(beverageId, next, true), /injected/);
  assert.equal(events.length, 4);
  assert.equal(service.count(), 1);
});

import { effective } from "../src/shared/story/profile.ts";

import { brewingInputsWithoutRecipe } from "../src/features/beverages/brewing-inputs.ts";
void test("one projection keeps skipped estimates, reviewed-empty and suppressed None distinct", () => {
  const input = brewingInputsWithoutRecipe({ beverageType: "beer", ibu: 22, fg: 1.014 });
  const recipe = {
    ...predictRecipeFlavor(input),
    words: [{ word: "pine", role: "hops" as const, ingredients: ["Simcoe"] }],
  };
  const first = effective(recipe, input);
  assert.equal(first.flavorProfile.estimated, true);
  assert.equal(first.flavor.descriptors[0]?.role, "hops");
  const saved = effective(recipe, input, undefined, {
    axes: { roast: { answer: "blind", stop: 0, recipeStop: null } },
    words: [],
    wordsAnswer: "blind",
  });
  assert.equal(saved.sensory.roast.value, 0);
  assert.equal(saved.sensory.malt.source, "unavailable");
  assert.equal(saved.sensory.body.source, "manual");
  assert.equal(saved.sensory.body.value, first.sensory.body.value);
  assert.equal(
    saved.flavorProfile.axes.some((a) => a.key === "roast"),
    false,
  );
  assert.deepEqual(saved.flavor.descriptors, []);
  assert.equal(saved.flavorProfile.estimated, false);
});

void test("public completeness is independent of private souring evidence", () => {
  const input = brewingInputsWithoutRecipe({ beverageType: "beer", ibu: 22, fg: 1.014 });
  const recipe = predictRecipeFlavor(input);
  const axes = {
    ...recipe.axes,
    hopAroma: { ...recipe.axes.hopAroma, stop: 0 as const },
    roast: { ...recipe.axes.roast, stop: 0 as const },
  };
  for (const souring of [false, true]) {
    assert.equal(effective({ ...recipe, axes, souring }, input).flavor.incomplete, false);
  }
  assert.equal(effective(recipe, input).flavor.incomplete, true);
});
