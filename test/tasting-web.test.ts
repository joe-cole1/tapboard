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

import { createTapService } from "../src/features/taps/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";

void test("two lines share answers and keep their keg context, reminder and private fields separate", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const beverages = createBeverageService(db);
  const kegs = createKegService(db);
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const { beverage } = beverages.createCustomBeverage({
    name: "Same beer",
    beverageType: "beer",
    ibu: 40,
    fg: 1.014,
  });
  const root = "/admin/beverages/" + beverage.id;
  const lines = [1, 2].map((n) => {
    const keg = kegs.createKeg({ kegNumber: n, capacityMl: 19000, currentTareG: 4100 });
    const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
    const tap = taps.createTap({ tapNumber: n });
    taps.assignFill(tap.id, { fillId: fill.id });
    return { tap, fill };
  });
  const post = root + "/tastings";
  const f = fields(await admin.get(root + "/taste?tap=1&hide=1"));
  assert.equal(f.fill, lines[0]!.fill.id);
  assert.equal(fields(await admin.get(root + "/taste")).fill, "");
  const saved = await admin.post(post, {
    ...f,
    green: "1",
    note: "private sample",
    body: "4",
    none: "1",
  });
  assert.match(await admin.get(saved), /Guests see it on the Story now/u);
  assert.match(await admin.get("/t/1"), /Taste it again/u);
  assert.match(await admin.get("/t/2"), /Not tasted yet/u);
  for (const { tap } of lines) {
    const url = "/taps/" + tap.id + "/story";
    for (const path of [url, "/api/public" + url]) {
      const response = await admin.request("GET", path);
      assert.equal(response.status, 200);
      assert.match(response.body, /Full/u);
      assert.doesNotMatch(
        response.body,
        /private sample|stillGreen|recipeStop|tastedAt|wordsAnswer|Estimated from the recipe/u,
      );
    }
  }
  const repo = new TastingRepository(db);
  assert.match(
    await admin.post(saved.split("?")[0] + "/delete", {
      revision: repo.latest(beverage.id)!.updatedAt,
    }),
    /deleted/u,
  );
  assert.match(
    (await admin.request("GET", "/taps/" + lines[1]!.tap.id + "/story")).body,
    /Estimated from the recipe/u,
  );
});
void test("a deleted beverage renders the Admin 404, while cider only offers three bars", async (ctx) => {
  const db = openDatabase(":memory:");
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Cider",
    beverageType: "cider",
  });
  const admin = await adminApp(ctx, db);
  const root = "/admin/beverages/" + beverage.id;
  const html = await admin.get(root + "/taste");
  assert.equal((html.match(/class="taste-axis"/gu) ?? []).length, 3);
  const f = fields(html);
  await admin.post(root + "/tastings", { ...f, body: "1" });
  db.prepare("DELETE FROM beverages WHERE id=?").run(beverage.id);
  const missing = await admin.submit(root + "/tastings", { ...f, body: "1" });
  assert.equal(missing.status, 404);
  assert.match(missing.body, /Page not found/u);
});

void test("disabled Tap context preserves its Filled Keg and notices use enabled Taps", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const beverages = createBeverageService(db);
  const kegs = createKegService(db);
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const { beverage } = beverages.createCustomBeverage({ name: "Two lines", ibu: 40 });
  const lines = [2, 3].map((n) => {
    const keg = kegs.createKeg({ kegNumber: n, capacityMl: 19000, currentTareG: 4100 });
    const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
    const tap = taps.createTap({ tapNumber: n, enabled: n === 3 });
    taps.assignFill(tap.id, { fillId: fill.id });
    return { tap, fill };
  });
  const root = "/admin/beverages/" + beverage.id;
  const opening = fields(await admin.get(root + "/taste?tap=2"));
  assert.equal(opening.fill, lines[0]!.fill.id);
  assert.equal(fields(await admin.get(root + "/taste?tap=4")).fill, "");
  const saved = await admin.post(root + "/tastings", opening);
  assert.equal(new TastingRepository(db).latest(beverage.id)?.fillId, lines[0]!.fill.id);
  assert.match(await admin.get(saved), /Guests see it on the Story now/u);
  taps.updateTap(lines[1]!.tap.id, { enabled: false });
  assert.match(await admin.get(saved), /Guests will see it once this is on tap/u);
});

void test("empty cider flavor hides the Story section and shows the Admin empty state", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const beverages = createBeverageService(db);
  const { beverage } = beverages.createCustomBeverage({
    name: "Plain cider",
    beverageType: "cider",
  });
  const keg = createKegService(db).createKeg({
    kegNumber: 4,
    capacityMl: 19000,
    currentTareG: 4100,
  });
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 4 });
  taps.assignFill(tap.id, { fillId: fill.id });
  const storyPath = "/taps/" + tap.id + "/story";
  const flavor = "/admin/beverages/" + beverage.id + "/flavor";
  assert.doesNotMatch(
    (await admin.request("GET", storyPath)).body,
    /aria-labelledby="story-sensory"/u,
  );
  const json = JSON.parse((await admin.request("GET", "/api/public" + storyPath)).body) as {
    flavorProfile: unknown;
  };
  assert.deepEqual(json.flavorProfile, { estimated: false, axes: [], words: [], processTags: [] });
  assert.match(await admin.get(flavor), /Nothing to show yet\./u);
  const base = "/admin/beverages/" + beverage.id;
  const saved = await admin.post(base + "/tastings", {
    ...fields(await admin.get(base + "/taste")),
    none: "1",
  });
  const html = await admin.get(saved);
  assert.match(html, /Tasting saved\./u);
  assert.match(html, /Nothing to show yet\./u);
  assert.doesNotMatch(html, /Guests (see|will see|can't see) it/u);
});
