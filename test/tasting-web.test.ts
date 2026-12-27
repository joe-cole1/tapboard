import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import { vocabulary } from "../src/features/tasting/answers.ts";
import { adminApp } from "./fixtures/admin-app.ts";

function fields(html: string) {
  return Object.fromEntries(
    [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/gu)]
      .filter((m) => m[1] !== "_csrf")
      .map((m) => [m[1]!, m[2]!]),
  );
}
void test("an open tasting survives restart with the same valid session and keeps shown values", async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "tasting-web-"));
  const path = join(dir, "db");
  const db = openDatabase(path);
  const beverages = createBeverageService(db);
  const { beverage } = beverages.createCustomBeverage({
    name: "Test IPA",
    beverageType: "beer",
    ibu: 40,
    fg: 1.014,
  });
  const root = "/admin/beverages/" + beverage.id;
  const first = await adminApp(ctx, db);
  const initial = fields(await first.get(root + "/taste"));
  assert.equal(initial.shown_bitterness, "3");
  const existingLogin = await first.stopForRestart();
  const reopened = openDatabase(path);
  const second = await adminApp(ctx, reopened, { existingLogin });
  const owner = createBeverageService(reopened);
  owner.updateCustomBeverage(beverage.id, beverage.updatedAt, { ibu: 5 });
  const post = root + "/tastings";
  const saved = await second.post(post, initial);
  assert.equal(saved, post + "/" + initial.id);
  assert.equal(await second.post(post, initial), saved);
  assert.match(await second.get(saved), /Guests will see it once this is on tap/u);
  const repo = new TastingRepository(reopened);
  assert.deepEqual(repo.latest(beverage.id)?.axes.bitterness, {
    stop: 3,
    recipeStop: 3,
    answer: "left",
  });
  const beforeDate = repo.latest(beverage.id)!.tastedAt;
  const edit = fields(await second.get(root + "/taste?tasting=" + initial.id));
  assert.equal(edit.initial_bitterness, "3");
  await second.post(saved, { ...edit, bitterness: "3", note: "green sample" });
  const latest = repo.latest(beverage.id)!;
  assert.equal(latest.note, "green sample");
  assert.equal(latest.axes.bitterness?.recipeStop, 3);
  assert.equal(latest.tastedAt, beforeDate);
  assert.match(await second.get(root + "/flavor"), /Delete this tasting permanently/u);
  for (const notice of ["deleted", "already"])
    assert.match(
      await second.post(saved + "/delete", { revision: latest.updatedAt }),
      new RegExp(notice),
    );
  await second.stopForRestart();
  rmSync(dir, { recursive: true, force: true });
});
void test("Admin tasting retains all 148 checked words and a full UTF-8 note on validation errors", async (ctx) => {
  const db = openDatabase(":memory:");
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Hazy",
    beverageType: "beer",
  });
  const root = "/admin/beverages/" + beverage.id;
  const admin = await adminApp(ctx, db);
  const f = fields(await admin.get(root + "/taste?hide=1"));
  const note = "é".repeat(1000);
  const post = root + "/tastings";
  const full = {
    ...f,
    ...Object.fromEntries(vocabulary.map((w) => ["word_" + w, "1"])),
    body: "0",
    green: "1",
    note,
  };
  const response = await admin.submit(post, full);
  assert.match(response.body, /three at most/u);
  assert.equal([...response.body.matchAll(/name="word_[^"]+" value="1" checked/gu)].length, 148);
  assert.ok(response.body.includes(note));
  assert.match(response.body, /name="body" value="0" checked/u);
  assert.match(response.body, /name="green" value="1" checked/u);
  assert.match((await admin.submit(post, { ...f, note, green: "1" })).body, /Nothing to save yet/u);
  assert.match((await admin.submit(post, { ...f, word_pine: "1", none: "1" })).body, /not both/u);
  assert.match(await admin.post(post, { ...f, body: "5" }), /error=/u);
  assert.match(await admin.post(post, { ...f, body: "1", _csrf: "bad" }), /error=/u);
  assert.equal(new TastingRepository(db).count(), 0);
});
