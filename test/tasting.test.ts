import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { openDatabase, snapshotDatabase } from "../src/infrastructure/database/connection.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import type { Tasting } from "../src/features/tasting/types.ts";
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
