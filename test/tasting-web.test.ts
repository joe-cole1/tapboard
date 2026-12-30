import { publicBootstrap } from "./fixtures/public-bootstrap.ts";
import { vocabulary } from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";

import { HISTORY_BEERS } from "../src/features/simulation/history-beers.ts";
import type { PublicStoryView } from "../src/shared/story/types.ts";
import { adminApp } from "./fixtures/admin-app.ts";

function fields(html: string) {
  return Object.fromEntries(
    [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/gu)]
      .filter((m) => m[1] !== "_csrf")
      .map((m) => [m[1]!, m[2]!]),
  );
}

function normalizedTastingHtml(html: string, name: string) {
  return html
    .replaceAll(name, "Beer name")
    .replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "fixture-id")
    .replaceAll(/(name="_csrf" value=")[^"]+/gu, "$1csrf-token");
}

function calibrationRow(html: string, group: string, label: string) {
  const section = html.split('id="calibration-' + group + '"')[1]?.split("</section>")[0];
  const row = section
    ?.match(/<tr>[\s\S]*?<\/tr>/gu)
    ?.find((r) => r.includes('<th scope="row">' + label));
  assert.ok(row);
  return row;
}

function offlineBeer(
  beverages: ReturnType<typeof createBeverageService>,
  index: number,
  name: string,
) {
  const fixture = HISTORY_BEERS[index]!;
  const { beverage } = beverages.createCustomBeverage({ ...fixture.profile, name });
  beverages.attachOfflineRecipeSnapshot(beverage.id, {
    sourceKey: beverage.id,
    recipeJson: fixture.snapshotJson,
  });
  return beverage;
}

void test("both-off raw tasting HTML is identical for beers with different recipe estimates", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const forms = [];
  for (const [index, name] of [
    [0, "Pale fixture"],
    [2, "Dark fixture"],
  ] as const) {
    const beer = offlineBeer(beverages, index, name);
    const root = "/admin/beverages/" + beer.id;
    const html = await admin.get(root + "/taste?start=1");
    forms.push(normalizedTastingHtml(html, name));
    assert.equal(
      fields(await admin.get(root + "/taste?start=1&recipe=1")).shown_roast,
      index === 0 ? "0" : "3",
    );
  }
  assert.equal(forms[0], forms[1]);
  assert.doesNotMatch(forms[0]!, /name="shown_/u);
});

void test("style-only raw tasting HTML excludes shown fields and any comparison with the beer's IBU, also after an error", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const forms = [];
  const redrawn = [];
  for (const ibu of [27, 70]) {
    const { beverage } = beverages.createCustomBeverage({
      name: "Style fixture",
      style: "American Porter",
      abv: 5,
      srm: 30,
      ibu,
    });
    const root = "/admin/beverages/" + beverage.id;
    const html = await admin.get(root + "/taste?start=1&style=1");
    forms.push(normalizedTastingHtml(html, "Style fixture"));
    const refused = await admin.submit(root + "/tastings", {
      ...fields(html),
      none: "1",
      word_pine: "1",
    });
    assert.match(refused.body, /not both/u);
    redrawn.push(normalizedTastingHtml(refused.body, "Style fixture"));
    const both = await admin.get(root + "/taste?start=1&style=1&recipe=1");
    assert.match(
      both,
      ibu === 27
        ? /Strength, bitterness and color are all usual for the style\./u
        : /More bitter than usual/u,
    );
  }
  assert.equal(forms[0], forms[1]);
  assert.equal(redrawn[0], redrawn[1]);
  for (const html of [forms[0]!, redrawn[0]!]) {
    assert.doesNotMatch(html, /name="shown_/u);
    assert.match(html, /Strength and color are usual for the style\./u);
  }
});

void test("blind and style-only saves use current estimates and ignore posted stops, including on error", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const repo = new TastingRepository(db);
  for (const style of [false, true]) {
    const { beverage } = beverages.createCustomBeverage({
      name: style ? "Style fixture" : "Blind fixture",
      style: "American Porter",
      ibu: 40,
    });
    const root = "/admin/beverages/" + beverage.id;
    const post = root + "/tastings";
    const initial = fields(await admin.get(root + "/taste?start=1&style=" + Number(style)));
    const invalid = await admin.submit(post, {
      ...initial,
      shown_bitterness: "3",
      none: "1",
      word_pine: "1",
    });
    assert.match(invalid.body, /not both/u);
    assert.doesNotMatch(invalid.body, /name="shown_/u);
    beverages.updateCustomBeverage(beverage.id, beverage.updatedAt, { ibu: 5 });
    assert.equal(
      await admin.post(post, {
        ...initial,
        shown_bitterness: style ? "invalid" : "3",
        bitterness: "0",
      }),
      post + "/" + initial.id,
    );
    assert.deepEqual(repo.latest(beverage.id)?.axes, {
      bitterness: style
        ? { stop: 0, recipeStop: 0, answer: "tapped", styleGuided: true }
        : { stop: 0, recipeStop: 0, answer: "blind" },
    });
  }
  const report = await admin.get("/admin/beverages/calibration");
  const all = calibrationRow(report, "all", "Bitterness");
  assert.match(all, /1 with style guidance only/u);
  assert.match(all, /data-label="When tasted">\s*<strong>2 beers<\/strong>[\s\S]*2 exact/u);
  assert.match(
    calibrationRow(report, "blind", "Bitterness"),
    /data-label="When tasted">\s*<strong>1 beer<\/strong>[\s\S]*1 exact/u,
  );
});

void test("an empty save offers engine predictions only for beer with predictions off", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  for (const beverageType of ["beer", "cider"] as const) {
    const { beverage } = beverages.createCustomBeverage({
      name: beverageType,
      beverageType,
      style: "American Porter",
    });
    const root = "/admin/beverages/" + beverage.id;
    for (const query of beverageType === "beer"
      ? ["?start=1", "?start=1&style=1", "?start=1&recipe=1"]
      : ["?start=1"]) {
      const f = fields(await admin.get(root + "/taste" + query));
      const response = await admin.submit(root + "/tastings", { ...f, note: "Only a note" });
      const expected =
        beverageType === "beer" && f.hidden === "1"
          ? /Nothing to save yet\. Answer at least one, or start over with engine predictions on\.<\/p>/u
          : /Nothing to save yet\. Answer at least one\.<\/p>/u;
      assert.match(response.body, expected);
    }
  }
});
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
  const initial = fields(await first.get(root + "/taste?start=1&recipe=1"));
  assert.equal(initial.shown_bitterness, "3");
  await first.post("/admin/system/tasting", { style: "1" });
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
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: false, showStyle: true });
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
  const f = fields(await admin.get(root + "/taste?start=1"));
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
  assert.match(response.body, /aria-describedby="taste-word-hint taste-word-error"/u);
  assert.equal([...response.body.matchAll(/name="word_[^"]+" value="1" checked/gu)].length, 148);
  assert.ok(response.body.includes(note));
  assert.match(response.body, /name="body" value="0" checked/u);
  assert.match(response.body, /name="green" value="1" checked/u);
  assert.match((await admin.submit(post, { ...f, note, green: "1" })).body, /Nothing to save yet/u);
  assert.match((await admin.submit(post, { ...f, word_pine: "1", none: "1" })).body, /not both/u);
  const longNote = await admin.submit(post, { ...f, body: "0", note: "é".repeat(1001) });
  assert.match(longNote.body, /aria-invalid="true" aria-describedby="taste-note-error"/u);
  assert.ok(longNote.body.includes("é".repeat(1001)));
  assert.match(await admin.post(post, { ...f, body: "5" }), /error=/u);
  assert.match(await admin.post(post, { ...f, body: "1", _csrf: "bad" }), /error=/u);
  assert.equal(new TastingRepository(db).count(), 0);
});

import { createTapService } from "../src/features/taps/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";

void test("an intervening tasting refuses stale prefill evidence and returns the draft", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Legacy beer",
    fg: 1.014,
    sensoryOverrides: { body: 7.5 },
  });
  const root = "/admin/beverages/" + beverage.id;
  const post = root + "/tastings";
  const stale = fields(await admin.get(root + "/taste?start=1&recipe=1"));
  assert.equal(stale.initial_body, "3");
  const blind = fields(await admin.get(root + "/taste?start=1"));
  const saved = await admin.post(post, { ...blind, body: "3", green: "1" });
  const refused = await admin.submit(post, { ...stale, body: "3", note: "Private draft" });
  assert.equal(refused.status, 409);
  assert.match(refused.body, /Private draft/u);
  assert.equal(repo.count(), 1);
  assert.equal(repo.latest(beverage.id)?.axes.body?.answer, "blind");

  const edit = fields(await admin.get(root + "/taste?tasting=" + blind.id));
  await admin.post(saved, { ...edit, body: "3", note: "Saved first" });
  const staleEdit = await admin.submit(saved, { ...edit, body: "4", note: "Second draft" });
  assert.equal(staleEdit.status, 409);
  assert.match(staleEdit.body, /Second draft/u);
  assert.match(staleEdit.body, /<dt>Body<\/dt><dd>Full<\/dd>/u);
  assert.equal(repo.latest(beverage.id)?.note, "Saved first");
});

void test("changing edit guidance keeps draft answers and leaves the tasting untouched", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Porter",
    style: "American Porter",
  });
  const root = "/admin/beverages/" + beverage.id;
  const first = fields(await admin.get(root + "/taste?start=1"));
  const saved = await admin.post(root + "/tastings", { ...first, body: "1" });
  const edit = fields(await admin.get(root + "/taste?tasting=" + first.id));
  const draft = await admin.submit(saved, {
    ...edit,
    body: "4",
    note: "Working note",
    editStyle: "1",
  });
  assert.equal(draft.status, 200);
  assert.match(draft.body, /American Porter \(BJCP 20A\)/u);
  assert.match(draft.body, /name="body" value="4" checked/u);
  assert.match(draft.body, /Working note/u);
  assert.equal(fields(draft.body).revision, edit.revision);
  assert.equal(repo.latest(beverage.id)?.axes.body?.stop, 1);
});

void test("the six visible beer bars record low predictions and tally taps in Calibration", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const repo = new TastingRepository(db);
  const beer = offlineBeer(beverages, 6, "Untouched fixture");
  const root = "/admin/beverages/" + beer.id;
  for (const query of ["", "&recipe=1", "&style=1", "&recipe=1&style=1"]) {
    const html = await admin.get(root + "/taste?start=1" + query);
    assert.deepEqual(
      [...html.matchAll(/class="taste-axis">\s*<legend[^>]*>([^<]+)<\/legend>/gu)].map((m) => m[1]),
      ["Bitterness", "Body", "Finish", "Hop aroma", "Roast", "Tartness"],
    );
    assert.doesNotMatch(html, /More bars|name="more"/u);
  }
  const untouched = fields(await admin.get(root + "/taste?start=1&recipe=1"));
  const post = root + "/tastings";
  assert.equal(await admin.post(post, untouched), post + "/" + untouched.id);
  assert.deepEqual(repo.latest(beer.id)?.axes.roast, { answer: "left", stop: 0, recipeStop: 0 });
  assert.deepEqual(repo.latest(beer.id)?.axes.hopAroma, { answer: "left", stop: 1, recipeStop: 1 });
  assert.equal(repo.latest(beer.id)?.axes.tartness, undefined);
  const second = offlineBeer(beverages, 6, "Tapped fixture");
  const secondRoot = "/admin/beverages/" + second.id;
  await admin.post(secondRoot + "/tastings", {
    ...fields(await admin.get(secondRoot + "/taste?start=1&recipe=1")),
    roast: "1",
  });
  assert.deepEqual(repo.latest(second.id)?.axes.roast, {
    answer: "tapped",
    stop: 1,
    recipeStop: 0,
  });
  const report = await admin.get("/admin/beverages/calibration");
  assert.doesNotMatch(report, /More bars misses/u);
  assert.match(
    calibrationRow(report, "all", "Roast"),
    /data-label="When tasted">\s*<strong>2 beers<\/strong>[\s\S]*1 exact\s*· 1 one off/u,
  );
  assert.match(
    calibrationRow(report, "all", "Hop aroma"),
    /data-label="When tasted">\s*<strong>2 beers<\/strong>[\s\S]*2 exact/u,
  );
  assert.match(calibrationRow(report, "visible", "Roast"), /data-label="Tapped higher">1<\/td>/u);
});

void test("editing only a previous tasting's note preserves its skipped bars", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beer = offlineBeer(createBeverageService(db), 6, "Earlier fixture");
  const root = "/admin/beverages/" + beer.id;
  const repo = new TastingRepository(db);
  const id = randomUUID();
  const date = "2026-01-01T00:00:00.000Z";
  const axes = { body: { answer: "left", stop: 2, recipeStop: 2 } } as const;
  repo.write({
    isPublic: true,
    id,
    beverageId: beer.id,
    fillId: null,
    tastedAt: date,
    updatedAt: date,
    note: null,
    stillGreen: false,
    words: [],
    wordsAnswer: null,
    axes,
  });
  const edit = fields(await admin.get(root + "/taste?tasting=" + id));
  assert.equal(edit.shown_roast, "0");
  assert.equal(edit.initial_roast, undefined);
  await admin.post(root + "/tastings/" + id, { ...edit, note: "Only changed the note" });
  const latest = repo.latest(beer.id);
  assert.equal(latest?.note, "Only changed the note");
  assert.equal(latest?.tastedAt, date);
  assert.deepEqual(latest?.axes, axes);
});

void test("None and Subtle predictions save as shown when the recipe changes under an open form", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const repo = new TastingRepository(db);
  for (const [axis, stop, newRecipe] of [
    ["roast", 0, 2],
    ["hopAroma", 1, 3],
  ] as const) {
    const beer = offlineBeer(beverages, 6, "Changed " + axis);
    const root = "/admin/beverages/" + beer.id;
    const open = fields(await admin.get(root + "/taste?start=1&recipe=1"));
    assert.equal(open["shown_" + axis], String(stop));
    db.prepare(
      "UPDATE beverage_source_recipe_snapshots SET recipe_json = ? WHERE beverage_id = ?",
    ).run(HISTORY_BEERS[newRecipe].snapshotJson, beer.id);
    const reopened = fields(await admin.get(root + "/taste?start=1&recipe=1"));
    assert.notEqual(reopened["shown_" + axis], String(stop));
    const redrawn = await admin.submit(root + "/tastings", {
      ...open,
      none: "1",
      word_pine: "1",
    });
    assert.match(redrawn.body, /The recipe changed\. This form keeps the original estimate\./u);
    assert.equal(fields(redrawn.body)["shown_" + axis], String(stop));
    await admin.post(root + "/tastings", open);
    assert.deepEqual(repo.latest(beer.id)?.axes[axis], { answer: "left", stop, recipeStop: stop });
  }
});

/** Puts the beverage on Tap 1 and returns the path of its Story. */
function storyOnTap(
  db: ReturnType<typeof openDatabase>,
  beverages: ReturnType<typeof createBeverageService>,
  beverageId: string,
) {
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const keg = createKegService(db).createKeg({
    kegNumber: 1,
    capacityMl: 19000,
    currentTareG: 4100,
  });
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const fill = fills.createFill({ beverageId, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 1 });
  taps.assignFill(tap.id, { fillId: fill.id });
  return "/taps/" + tap.id + "/story";
}

void test("an off-tap public tasting appears once tapped and private tastings stay in Admin", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const { beverage } = beverages.createCustomBeverage({ name: "Off-tap fixture", ibu: 40 });
  const root = "/admin/beverages/" + beverage.id;
  const post = root + "/tastings";
  assert.match(await admin.get(root + "/flavor"), /Taste this beer/u);
  const form = fields(await admin.get(root + "/taste?start=1&public=1"));
  assert.equal(form.fill, "");
  const saved = await admin.post(post, { ...form, body: "1", word_pine: "1" });
  assert.match(await admin.get(saved), /Guests will see it once this is on tap/u);

  const story = storyOnTap(db, beverages, beverage.id);
  const before = await admin.request("GET", "/api/public" + story);
  const { flavorProfile } = JSON.parse(before.body) as PublicStoryView;
  assert.deepEqual(flavorProfile?.words, ["pine"]);
  assert.equal(flavorProfile?.axes.find(({ key }) => key === "body")?.stop, 1);

  const privateForm = fields(await admin.get(root + "/taste?start=1&public=0"));
  const invalid = await admin.submit(post, { ...privateForm, none: "1", word_coffee: "1" });
  assert.equal(fields(invalid.body).public, "0");
  const privateSaved = await admin.post(post, { ...privateForm, body: "4", word_coffee: "1" });
  assert.match(await admin.get(privateSaved), /Saved to Admin as a private tasting/u);
  assert.match(await admin.get(root + "/flavor"), /Coffee/u);
  assert.equal((await admin.request("GET", "/api/public" + story)).body, before.body);

  const nextPublic = fields(await admin.get(root + "/taste?start=1&recipe=1&public=1"));
  assert.equal(nextPublic.prefillId, form.id);
  assert.equal(nextPublic.initial_body, "1");
  assert.equal(nextPublic.initial, "pine");
  const posted = await admin.submit(post, { ...nextPublic, body: "1", word_pine: "1" });
  assert.equal(posted.status, 303);
  assert.equal(new TastingRepository(db).latest(beverage.id)?.axes.body?.answer, "kept");
});

void test("a cider with only a private tasting can start and save its first public tasting", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Private cider",
    beverageType: "cider",
  });
  const root = "/admin/beverages/" + beverage.id;
  const post = root + "/tastings";
  const privateForm = fields(await admin.get(root + "/taste?start=1&public=0"));
  await admin.post(post, { ...privateForm, body: "4" });

  const publicForm = fields(await admin.get(root + "/taste?start=1&public=1"));
  assert.equal(publicForm.prefillId, "");
  assert.equal(publicForm.prefillRevision, "");
  assert.equal(publicForm.initial_body, undefined);
  const saved = await admin.post(post, { ...publicForm, body: "2" });
  assert.match(await admin.get(saved), /Guests will see it once this is on tap/u);
  assert.equal(new TastingRepository(db).latest(beverage.id, true)?.axes.body?.stop, 2);
});

void test("the saved preview follows the selected Tap’s public flavor projection", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const beer = offlineBeer(beverages, 4, "Preview fixture");
  const story = storyOnTap(db, beverages, beer.id);
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const tapId = taps.listTaps()[0]!.id;
  const root = "/admin/beverages/" + beer.id;
  const form = fields(await admin.get(root + "/taste?tap=1&start=1&recipe=1"));
  const saved = await admin.post(root + "/tastings", form);
  assert.match(await admin.get(saved), /Bourbon barrel-aged/u);
  taps.updateAssignmentMystery(tapId, {
    ...taps.getAssignmentMystery(tapId),
    enabled: true,
    revealSensory: true,
  });
  const preview = await admin.get(saved);
  assert.match(preview, /What guests see on Tap 1/u);
  assert.doesNotMatch(preview, /Bourbon barrel-aged/u);
  assert.doesNotMatch((await admin.request("GET", story)).body, /Bourbon barrel-aged/u);
});

void test("guests see Hop aroma from Moderate up, estimated or tasted", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const beer = offlineBeer(beverages, 3, "Hoppy fixture");
  const story = storyOnTap(db, beverages, beer.id);
  const root = "/admin/beverages/" + beer.id;
  const form = fields(await admin.get(root + "/taste?start=1&recipe=1"));
  const estimate = Number(form.shown_hopAroma);
  assert.ok(estimate >= 2);
  for (const stop of [estimate, 2]) {
    const html = await admin.request("GET", story);
    assert.match(html.body, /Hop aroma/u);
    const response = await admin.request("GET", "/api/public" + story);
    const { flavorProfile } = JSON.parse(response.body) as PublicStoryView;
    assert.equal(flavorProfile?.axes.find(({ key }) => key === "hopAroma")?.stop, stop);
    if (stop === estimate) await admin.post(root + "/tastings", { ...form, hopAroma: "2" });
  }
});

void test("guests never see Subtle hop aroma on Story while legacy JSON retains the stop", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const beer = offlineBeer(beverages, 6, "Guest fixture");
  const story = storyOnTap(db, beverages, beer.id);
  const root = "/admin/beverages/" + beer.id;
  const repo = new TastingRepository(db);
  for (const tasted of [false, true]) {
    if (tasted) {
      await admin.post(root + "/tastings", {
        ...fields(await admin.get(root + "/taste?start=1&recipe=1")),
        hopAroma: "1",
        tartness: "0",
      });
      assert.equal(repo.latest(beer.id)?.axes.hopAroma?.stop, 1);
    }
    const html = await admin.request("GET", story);
    assert.equal(html.status, 200);
    assert.doesNotMatch(html.body, /Hop aroma|>Subtle<|>Roast<|>Tartness</u);
    const response = await admin.request("GET", "/api/public" + story);
    assert.equal(response.status, 200);
    const { flavorProfile, sensory } = JSON.parse(response.body) as PublicStoryView;
    assert.ok(flavorProfile?.axes.length);
    assert.ok(
      flavorProfile.axes.every(({ key }) => !["hopAroma", "roast", "tartness"].includes(key)),
    );
    assert.equal(sensory?.hops.value, 1.25);
    assert.equal(sensory?.hops.source, tasted ? "manual" : "recipe_prediction");
    assert.equal(sensory?.roast.value, 0);
  }
});

void test("the setup style picker preserves loaded modes and a newly matched beer uses the style default", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const { beverage } = beverages.createCustomBeverage({
    name: "Matched fixture",
    style: "American Porter",
  });
  const { beverage: unmatched } = beverages.createCustomBeverage({
    name: "Unmatched fixture",
    style: "House ale",
  });
  await admin.post("/admin/system/tasting", { recipe: "1", style: "1" });
  for (const [id, expectedStyle] of [
    [beverage.id, false],
    [unmatched.id, true],
  ] as const) {
    const root = "/admin/beverages/" + id;
    const setup = await admin.get(root + "/taste?tap=7&recipe=0&style=0");
    assert.doesNotMatch(setup.match(/<form method="get"[\s\S]*?<\/form>/u)![0], /_csrf/u);
    const picker = setup.match(/<form class="form"[^>]*\/tasting-style"[\s\S]*?<\/form>/u)![0];
    const redirect = await admin.post(root + "/tasting-style", { ...fields(picker), style: "21C" });
    const query = new URL(redirect, "http://example.test").searchParams;
    assert.equal(query.get("recipe"), "0");
    assert.equal(query.get("tap"), "7");
    assert.equal(query.get("style"), expectedStyle ? null : "0");
    assert.equal(query.has("_csrf"), false);
    const after = await admin.get(redirect);
    assert.doesNotMatch(after, /name="recipe" value="1"\s+checked/u);
    assert.equal(/name="style" value="1"\s+checked/u.test(after), expectedStyle);
  }
});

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
  const f = fields(await admin.get(root + "/taste?tap=1&start=1"));
  assert.equal(f.fill, lines[0]!.fill.id);
  assert.equal(fields(await admin.get(root + "/taste?start=1")).fill, "");
  const saved = await admin.post(post, {
    ...f,
    green: "1",
    note: "private sample",
    body: "4",
    none: "1",
  });
  assert.match(await admin.get(saved), /Guests see it on the Story now/u);
  assert.match(await admin.get("/api/admin/tags/tap/1"), /Taste it again/u);
  assert.match(await admin.get("/api/admin/tags/tap/2"), /Not tasted yet/u);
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
  const { data } = publicBootstrap(
    (await admin.request("GET", "/taps/" + lines[1]!.tap.id + "/story")).body,
  );
  assert.equal(data.page, "story");
  assert.equal(data.story?.flavorProfile?.estimated, true);
});
void test("a deleted beverage renders the Admin 404, while cider only offers three bars", async (ctx) => {
  const db = openDatabase(":memory:");
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Cider",
    beverageType: "cider",
  });
  const admin = await adminApp(ctx, db);
  const root = "/admin/beverages/" + beverage.id;
  const html = await admin.get(root + "/taste?start=1");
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
  const opening = fields(await admin.get(root + "/taste?tap=2&start=1&recipe=1"));
  assert.equal(opening.fill, lines[0]!.fill.id);
  assert.equal(fields(await admin.get(root + "/taste?tap=4&start=1&recipe=1")).fill, "");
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
    ...fields(await admin.get(base + "/taste?start=1")),
    none: "1",
  });
  const html = await admin.get(saved);
  assert.match(html, /Tasting saved\./u);
  assert.match(html, /Nothing to show yet\./u);
  assert.doesNotMatch(html, /Guests (see|will see|can't see) it/u);
});

void test("tasting switches apply independently and only a submitted answer changes Calibration", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  const beverages = createBeverageService(db);
  const details = { style: "American Porter", ibu: 27, fg: 1.014, abv: 5, srm: 45 };
  const { beverage } = beverages.createCustomBeverage({ ...details, name: "Engine example" });
  const root = "/admin/beverages/" + beverage.id;
  const report = "/admin/beverages/calibration";
  for (const showRecipe of [false, true]) {
    for (const showStyle of [false, true]) {
      await admin.post("/admin/system/tasting", {
        ...(showRecipe ? { recipe: "1" } : {}),
        ...(showStyle ? { style: "1" } : {}),
      });
      assert.deepEqual(repo.guidanceDefaults(), { showRecipe, showStyle });
      const setup = await admin.get(root + "/taste");
      assert.equal(/name="recipe" value="1"\s+checked/u.test(setup), showRecipe);
      assert.equal(/name="style" value="1"\s+checked/u.test(setup), showStyle);
      assert.doesNotMatch(setup, /class="taste-axis"|Darker than usual/u);
    }
  }
  const engine = await admin.get(root + "/taste?start=1&recipe=1");
  assert.match(engine, /Why the recipe/u);
  assert.doesNotMatch(engine, /Darker than usual|BJCP 20A|usual for the style/u);
  assert.match(await admin.get(report), /No calibration answers yet/u);
  await admin.post(root + "/tastings", fields(engine));
  assert.equal(repo.latest(beverage.id)?.axes.bitterness?.answer, "left");
  const submitted = await admin.get(report);
  assert.match(submitted, /All tasting modes[\s\S]*1 beer<\/strong>[\s\S]*1 exact/u);

  const { beverage: other } = beverages.createCustomBeverage({ ...details, name: "Style example" });
  const otherRoot = "/admin/beverages/" + other.id;
  const styleOnly = await admin.get(otherRoot + "/taste?start=1&style=1");
  assert.match(styleOnly, /Darker than usual for the style \(22–40 SRM\)/u);
  assert.match(styleOnly, /American Porter \(BJCP 20A\)/u);
  assert.doesNotMatch(styleOnly, /Why the recipe|taste-chip__style|27 IBU/u);
  const both = await admin.get(otherRoot + "/taste?start=1&style=1&recipe=1");
  assert.match(both, /Why the recipe/u);
  assert.match(both, /taste-chip__style/u);
  assert.match(both, /27 IBU/u);
  const neither = await admin.get(otherRoot + "/taste?start=1");
  assert.doesNotMatch(neither, /Darker than usual|BJCP 20A|Why the recipe|27 IBU/u);
  const saved = await admin.post(otherRoot + "/tastings", {
    ...fields(styleOnly),
    bitterness: "4",
  });
  assert.equal(repo.latest(other.id)?.axes.bitterness?.styleGuided, true);
  const compared = await admin.get(report);
  assert.match(compared, /All tasting modes[\s\S]*2 beers<\/strong>[\s\S]*1 exact/u);
  assert.match(compared, /1 with style guidance only/u);
  assert.doesNotMatch(
    compared.split('id="calibration-blind"')[1]!.split('id="calibration-visible"')[0]!,
    /1 beer<\/strong>/u,
  );
  await admin.post(saved, {
    ...fields(await admin.get(otherRoot + "/taste?tasting=" + repo.latest(other.id)!.id)),
    bitterness: "4",
    note: "Added later",
  });
  assert.equal(repo.latest(other.id)?.axes.bitterness?.styleGuided, true);
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: true, showStyle: true });
});

void test("a private BJCP choice survives opening from either page and reaches guests only as a picked word", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const { beverage } = beverages.createCustomBeverage({
    name: "Test beer",
    style: "House ale",
    ibu: 45,
  });
  const root = "/admin/beverages/" + beverage.id;
  assert.match(await admin.get(root), /Set BJCP tasting style/u);
  assert.match(await admin.get(root + "/taste"), /Set BJCP tasting style/u);
  const selected = await admin.post(root + "/tasting-style", {
    style: "21C",
    returnTo: "taste",
    tap: "1",
  });
  assert.match(selected, /\/taste\?tap=1/u);
  assert.equal(beverages.getBeverage(beverage.id).effectivePresentation.style, "House ale");
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const keg = createKegService(db).createKeg({
    kegNumber: 1,
    capacityMl: 19000,
    currentTareG: 4100,
  });
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 1 });
  taps.assignFill(tap.id, { fillId: fill.id });
  const publicPages = ["/taps/" + tap.id + "/story", "/api/public/taps/" + tap.id + "/story"];
  const privateText =
    /\b21C\b|Darker than usual|BJCP 2021|styleGuided|style_code|Ripe fruit from the hops/u;
  for (const path of publicPages) {
    const { body } = await admin.request("GET", path);
    assert.doesNotMatch(body, privateText);
    assert.doesNotMatch(body, /tropical fruit/iu);
  }
  const guided = await admin.get(root + "/taste?tap=1&start=1&recipe=1&style=1");
  assert.match(guided, /Hazy IPA \(BJCP 21C\)/u);
  assert.match(guided, /name="word_tropical fruit"/u);
  await admin.post(root + "/tastings", { ...fields(guided), "word_tropical fruit": "1" });
  for (const path of publicPages) {
    const { body } = await admin.request("GET", path);
    assert.doesNotMatch(body, privateText);
    assert.match(body, /tropical fruit/iu);
  }
  taps.setFillMystery(fill.id, { mystery: true });
  for (const path of publicPages) {
    const { body } = await admin.request("GET", path);
    assert.doesNotMatch(body, privateText);
    assert.doesNotMatch(body, /tropical fruit/iu);
  }
  await admin.post(root + "/tasting-style", { style: "", returnTo: "info" });
  assert.match(await admin.get(root + "/taste"), /Set BJCP tasting style/u);
});

void test("System tasting defaults save live through autosave and persist across reloads", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  const saved = await admin.autosave("/admin/system/tasting", {
    recipe: "false",
    style: "1",
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: false, showStyle: true });
  const restored = await admin.autosave("/admin/system/tasting", {
    recipe: "1",
    style: "false",
  });
  assert.equal(restored.status, 200);
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: true, showStyle: false });
});
