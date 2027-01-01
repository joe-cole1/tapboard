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
import type { TasteFormView } from "../src/shared/web/admin-beverages.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  beverageTab,
  calibration,
  savedTasting,
  tasteFields,
  tasteForm,
  tasteSetup,
} from "./fixtures/beverage-views.ts";
import { systemPage } from "./fixtures/hardware-views.ts";

type Admin = Awaited<ReturnType<typeof adminApp>>;

const fields = async (admin: Admin, path: string) => tasteFields(await tasteForm(admin, path));

/** A form, and the page it leads to without its message. */
async function send(admin: Admin, path: string, values: Record<string, string>) {
  const target = new URL(await admin.post(path, values), "http://example.test");
  assert.equal(target.searchParams.get("error"), null);
  target.searchParams.delete("notice");
  return target.pathname + target.search;
}

/** Saves the System page's Tasting defaults as it shows them now. */
const tastingDefaults = async (admin: Admin, values: Record<string, string>) =>
  admin.post("/admin/system/tasting", {
    updatedAt: (await systemPage(admin)).tasting.revision,
    ...values,
  });

/** What the page's own save answers when it is refused. */
async function refused(admin: Admin, root: string, values: Record<string, string>, id?: string) {
  const { status, body } = await admin.api(
    "POST",
    `/api${root}/${id === undefined ? "actions/tastings" : `tastings/${id}/actions/save`}`,
    values,
  );
  const { error } = JSON.parse(body) as {
    error: { message: string; fields?: Record<string, string>; revision?: unknown };
  };
  return { status, ...error };
}

function normalizedTasting(view: TasteFormView, name: string) {
  return JSON.stringify(view)
    .replaceAll(name, "Beer name")
    .replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "fixture-id");
}

async function calibrationBar(admin: Admin, label: string) {
  const bar = (await calibration(admin)).bars.find((item) => item.label === label);
  assert.ok(bar);
  return bar;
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

void test("both-off tasting data is identical for beers with different recipe estimates", async (ctx) => {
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
    forms.push(normalizedTasting(await tasteForm(admin, root + "/taste?start=1"), name));
    assert.equal(
      (await fields(admin, root + "/taste?start=1&recipe=1")).shown_roast,
      index === 0 ? "0" : "3",
    );
  }
  assert.equal(forms[0], forms[1]);
  assert.doesNotMatch(forms[0]!, /shown_/u);
});

void test("style-only tasting data excludes shown fields and any comparison with the beer's IBU", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const forms = [];
  for (const ibu of [27, 70]) {
    const { beverage } = beverages.createCustomBeverage({
      name: "Style fixture",
      style: "American Porter",
      abv: 5,
      srm: 30,
      ibu,
    });
    const root = "/admin/beverages/" + beverage.id;
    const styleOnly = await tasteForm(admin, root + "/taste?start=1&style=1");
    forms.push(normalizedTasting(styleOnly, "Style fixture"));
    assert.equal(styleOnly.style?.summary, "Strength and color are usual for the style.");
    const both = await tasteForm(admin, root + "/taste?start=1&style=1&recipe=1");
    assert.match(
      both.style?.summary ?? "",
      ibu === 27
        ? /Strength, bitterness and color are all usual for the style\./u
        : /More bitter than usual/u,
    );
  }
  assert.equal(forms[0], forms[1]);
  assert.doesNotMatch(forms[0]!, /shown_/u);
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
    const initial = await fields(admin, root + "/taste?start=1&style=" + Number(style));
    const invalid = await refused(admin, root, {
      ...initial,
      shown_bitterness: "3",
      none: "1",
      word_pine: "1",
    });
    assert.equal(invalid.status, 400);
    assert.match(invalid.fields?.words ?? "", /not both/u);
    assert.doesNotMatch(JSON.stringify(invalid), /shown_/u);
    beverages.updateCustomBeverage(beverage.id, beverage.updatedAt, { ibu: 5 });
    assert.equal(
      await send(admin, post, {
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
  const bar = await calibrationBar(admin, "Bitterness");
  assert.equal(bar.styleOnly, 1);
  assert.deepEqual([bar.allWhenTasted.n, bar.allWhenTasted.exact], [2, 2]);
  assert.deepEqual([bar.whenTasted.n, bar.whenTasted.exact], [1, 1]);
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
      const f = await fields(admin, root + "/taste" + query);
      const { fields: errors } = await refused(admin, root, { ...f, note: "Only a note" });
      assert.deepEqual(errors, {
        answers:
          beverageType === "beer" && f.hidden === "1"
            ? "Nothing to save yet. Answer at least one, or start over with engine predictions on."
            : "Nothing to save yet. Answer at least one.",
      });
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
  const initial = await fields(first, root + "/taste?start=1&recipe=1");
  assert.equal(initial.shown_bitterness, "3");
  await tastingDefaults(first, { style: "true" });
  const existingLogin = await first.stopForRestart();
  const reopened = openDatabase(path);
  const second = await adminApp(ctx, reopened, { existingLogin });
  const owner = createBeverageService(reopened);
  owner.updateCustomBeverage(beverage.id, beverage.updatedAt, { ibu: 5 });
  const post = root + "/tastings";
  const saved = await send(second, post, initial);
  assert.equal(saved, post + "/" + initial.id);
  assert.equal(await send(second, post, initial), saved);
  assert.match((await savedTasting(second, saved)).notice ?? "", /Guests will see it once this/u);
  const repo = new TastingRepository(reopened);
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: false, showStyle: true });
  assert.deepEqual(repo.latest(beverage.id)?.axes.bitterness, {
    stop: 3,
    recipeStop: 3,
    answer: "left",
  });
  const beforeDate = repo.latest(beverage.id)!.tastedAt;
  const edit = await fields(second, root + "/taste?tasting=" + initial.id);
  assert.equal(edit.initial_bitterness, "3");
  await second.post(saved + "/save", { ...edit, bitterness: "3", note: "green sample" });
  const latest = repo.latest(beverage.id)!;
  assert.equal(latest.note, "green sample");
  assert.equal(latest.axes.bitterness?.recipeStop, 3);
  assert.equal(latest.tastedAt, beforeDate);
  const { history } = await beverageTab(second, beverage.id, "flavor");
  assert.deepEqual(
    history.map(({ id, updatedAt }) => ({ id, updatedAt })),
    [{ id: latest.id, updatedAt: latest.updatedAt }],
  );
  for (const notice of ["deleted", "already"])
    assert.match(
      await second.post(saved + "/delete", { revision: latest.updatedAt }),
      new RegExp(notice),
    );
  await second.stopForRestart();
  rmSync(dir, { recursive: true, force: true });
});
void test("Admin tasting names the field of each refused answer and stores nothing", async (ctx) => {
  const db = openDatabase(":memory:");
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Hazy",
    beverageType: "beer",
  });
  const root = "/admin/beverages/" + beverage.id;
  const admin = await adminApp(ctx, db);
  const f = await fields(admin, root + "/taste?start=1");
  const note = "é".repeat(1000);
  const post = root + "/tastings";
  // Every word and a full UTF-8 note still fit in one save, so the refusal is about the words.
  const full = {
    ...f,
    ...Object.fromEntries(vocabulary.map((w) => ["word_" + w, "1"])),
    body: "0",
    green: "1",
    note,
  };
  assert.equal(vocabulary.length, 148);
  const errors = async (values: Record<string, string>) => {
    const { status, fields: refusal } = await refused(admin, root, values);
    assert.equal(status, 400);
    return refusal ?? {};
  };
  assert.match((await errors(full)).words ?? "", /three at most/u);
  assert.match((await errors({ ...f, note, green: "1" })).answers ?? "", /Nothing to save yet/u);
  assert.match((await errors({ ...f, word_pine: "1", none: "1" })).words ?? "", /not both/u);
  assert.match(
    (await errors({ ...f, body: "0", note: "é".repeat(1001) })).note ?? "",
    /2,000 bytes/u,
  );
  await errors({ ...f, body: "5" });
  // An older page's form post goes to Flavor with the same message.
  assert.match(await admin.postForm(post, full), /\/flavor\?error=.*three/u);
  assert.match(await admin.postForm(post, { ...f, body: "5" }), /error=/u);
  assert.match(await admin.postForm(post, { ...f, body: "1", _csrf: "bad" }), /error=/u);
  assert.equal(new TastingRepository(db).count(), 0);
});

import { createTapService } from "../src/features/taps/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";

void test("an intervening tasting refuses stale prefill evidence and asks for no newer revision", async (ctx) => {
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
  const stale = await fields(admin, root + "/taste?start=1&recipe=1");
  assert.equal(stale.initial_body, "3");
  const blind = await fields(admin, root + "/taste?start=1");
  const saved = await send(admin, post, { ...blind, body: "3", green: "1" });
  // Without a revision in the answer, the page keeps the draft instead of reading a new record.
  const conflict = await refused(admin, root, { ...stale, body: "3", note: "Private draft" });
  assert.deepEqual([conflict.status, conflict.revision], [409, undefined]);
  assert.equal(repo.count(), 1);
  assert.equal(repo.latest(beverage.id)?.axes.body?.answer, "blind");

  const edit = await fields(admin, root + "/taste?tasting=" + blind.id);
  await admin.post(saved + "/save", { ...edit, body: "3", note: "Saved first" });
  const staleEdit = await refused(
    admin,
    root,
    { ...edit, body: "4", note: "Second draft" },
    blind.id,
  );
  assert.deepEqual([staleEdit.status, staleEdit.revision], [409, undefined]);
  assert.equal(repo.latest(beverage.id)?.note, "Saved first");

  // A page that still shows the tasting as it was can't delete it, and learns to read it again.
  const remove = (revision: string) =>
    admin.api("POST", `/api${root}/tastings/${blind.id}/actions/delete`, { revision });
  const now = repo.latest(beverage.id)!.updatedAt;
  const refusal = await remove(edit.revision!);
  assert.equal(refusal.status, 409, refusal.body);
  assert.equal((JSON.parse(refusal.body) as { error: { revision: string } }).error.revision, now);
  assert.equal(repo.count(), 1);
  assert.equal((await remove(now)).status, 200);
  assert.equal(repo.count(), 0);
});

void test("an edit carries the style its page can show, and saves it only when it is on", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  const { beverage } = createBeverageService(db).createCustomBeverage({
    name: "Porter",
    style: "American Porter",
  });
  const root = "/admin/beverages/" + beverage.id;
  const first = await fields(admin, root + "/taste?start=1");
  await admin.post(root + "/tastings", { ...first, body: "1" });
  const edit = await tasteForm(admin, root + "/taste?tasting=" + first.id + "&style=0");
  assert.equal(edit.showStyle, false);
  assert.equal(edit.style?.code, "20A");
  assert.equal(edit.style.name, "American Porter");
  assert.equal(edit.bars.find(({ key }) => key === "body")?.selected, 1);
  assert.equal(tasteFields(edit).style, "");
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
    const form = await tasteForm(admin, root + "/taste?start=1" + query);
    assert.deepEqual(
      form.bars.map(({ label }) => label),
      ["Bitterness", "Body", "Finish", "Hop aroma", "Roast", "Tartness"],
    );
    assert.equal(form.fields.more, undefined);
  }
  const untouched = await fields(admin, root + "/taste?start=1&recipe=1");
  const post = root + "/tastings";
  assert.equal(await send(admin, post, untouched), post + "/" + untouched.id);
  assert.deepEqual(repo.latest(beer.id)?.axes.roast, { answer: "left", stop: 0, recipeStop: 0 });
  assert.deepEqual(repo.latest(beer.id)?.axes.hopAroma, { answer: "left", stop: 1, recipeStop: 1 });
  assert.equal(repo.latest(beer.id)?.axes.tartness, undefined);
  const second = offlineBeer(beverages, 6, "Tapped fixture");
  const secondRoot = "/admin/beverages/" + second.id;
  await admin.post(secondRoot + "/tastings", {
    ...(await fields(admin, secondRoot + "/taste?start=1&recipe=1")),
    roast: "1",
  });
  assert.deepEqual(repo.latest(second.id)?.axes.roast, {
    answer: "tapped",
    stop: 1,
    recipeStop: 0,
  });
  const roast = await calibrationBar(admin, "Roast");
  assert.deepEqual(
    [roast.allWhenTasted.n, roast.allWhenTasted.exact, roast.allWhenTasted.oneOff],
    [2, 1, 1],
  );
  assert.equal(roast.visible.tappedHigher, 1);
  const hops = await calibrationBar(admin, "Hop aroma");
  assert.deepEqual([hops.allWhenTasted.n, hops.allWhenTasted.exact], [2, 2]);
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
  const edit = await fields(admin, root + "/taste?tasting=" + id);
  assert.equal(edit.shown_roast, "0");
  assert.equal(edit.initial_roast, undefined);
  await admin.post(root + "/tastings/" + id + "/save", { ...edit, note: "Only changed the note" });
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
    const open = await fields(admin, root + "/taste?start=1&recipe=1");
    assert.equal(open["shown_" + axis], String(stop));
    db.prepare(
      "UPDATE beverage_source_recipe_snapshots SET recipe_json = ? WHERE beverage_id = ?",
    ).run(HISTORY_BEERS[newRecipe].snapshotJson, beer.id);
    const reopened = await fields(admin, root + "/taste?start=1&recipe=1");
    assert.notEqual(reopened["shown_" + axis], String(stop));
    const invalid = await refused(admin, root, { ...open, none: "1", word_pine: "1" });
    assert.equal(invalid.status, 400);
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
  const untasted = await beverageTab(admin, beverage.id, "flavor");
  assert.deepEqual([untasted.beer, untasted.history], [true, []]);
  const form = await fields(admin, root + "/taste?start=1&public=1");
  assert.equal(form.fill, "");
  const saved = await send(admin, post, { ...form, body: "1", word_pine: "1" });
  assert.match((await savedTasting(admin, saved)).notice ?? "", /Guests will see it once this/u);

  const story = storyOnTap(db, beverages, beverage.id);
  const before = await admin.request("GET", "/api/public" + story);
  const { flavorProfile } = JSON.parse(before.body) as PublicStoryView;
  assert.deepEqual(flavorProfile?.words, ["pine"]);
  assert.equal(flavorProfile?.axes.find(({ key }) => key === "body")?.stop, 1);

  const privateForm = await fields(admin, root + "/taste?start=1&public=0");
  assert.equal(privateForm.public, "0");
  const privateSaved = await send(admin, post, { ...privateForm, body: "4", word_coffee: "1" });
  assert.match((await savedTasting(admin, privateSaved)).notice ?? "", /as a private tasting/u);
  assert.deepEqual((await beverageTab(admin, beverage.id, "flavor")).profile?.words, ["coffee"]);
  assert.equal((await admin.request("GET", "/api/public" + story)).body, before.body);

  const nextPublic = await fields(admin, root + "/taste?start=1&recipe=1&public=1");
  assert.equal(nextPublic.prefillId, form.id);
  assert.equal(nextPublic.initial_body, "1");
  assert.equal(nextPublic.initial, "pine");
  await admin.post(post, { ...nextPublic, body: "1", word_pine: "1" });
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
  const privateForm = await fields(admin, root + "/taste?start=1&public=0");
  await admin.post(post, { ...privateForm, body: "4" });

  const publicForm = await fields(admin, root + "/taste?start=1&public=1");
  assert.equal(publicForm.prefillId, "");
  assert.equal(publicForm.prefillRevision, "");
  assert.equal(publicForm.initial_body, undefined);
  const saved = await send(admin, post, { ...publicForm, body: "2" });
  assert.match((await savedTasting(admin, saved)).notice ?? "", /Guests will see it once this/u);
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
  const form = await fields(admin, root + "/taste?tap=1&start=1&recipe=1");
  const saved = await send(admin, root + "/tastings", form);
  assert.deepEqual((await savedTasting(admin, saved)).profile?.processTags, [
    "Bourbon barrel-aged",
  ]);
  taps.updateAssignmentMystery(tapId, {
    ...taps.getAssignmentMystery(tapId),
    enabled: true,
    revealSensory: true,
  });
  const preview = await savedTasting(admin, saved);
  assert.equal(preview.previewTitle, "What guests see on Tap 1");
  assert.doesNotMatch(JSON.stringify(preview), /Bourbon barrel-aged/u);
  assert.doesNotMatch((await admin.request("GET", story)).body, /Bourbon barrel-aged/u);
});

void test("guests see Hop aroma from Moderate up, estimated or tasted", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const beverages = createBeverageService(db);
  const beer = offlineBeer(beverages, 3, "Hoppy fixture");
  const story = storyOnTap(db, beverages, beer.id);
  const root = "/admin/beverages/" + beer.id;
  const form = await fields(admin, root + "/taste?start=1&recipe=1");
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
        ...(await fields(admin, root + "/taste?start=1&recipe=1")),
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
  await tastingDefaults(admin, { recipe: "true", style: "true" });
  for (const [id, expectedStyle] of [
    [beverage.id, false],
    [unmatched.id, true],
  ] as const) {
    const root = "/admin/beverages/" + id;
    const setup = await tasteSetup(admin, root + "/taste?tap=7&recipe=0&style=0");
    // The page sends its switches along, and the style one only where there is a style to show.
    const redirect = await admin.post(root + "/tasting-style", {
      updatedAt: setup.updatedAt,
      returnTo: "taste",
      tap: String(setup.tap),
      showRecipe: setup.showRecipe ? "1" : "0",
      ...(setup.matched ? { showStyle: setup.showStyle ? "1" : "0" } : {}),
      public: "1",
      style: "21C",
    });
    const query = new URL(redirect, "http://example.test").searchParams;
    assert.equal(query.get("recipe"), "0");
    assert.equal(query.get("tap"), "7");
    assert.equal(query.get("style"), expectedStyle ? null : "0");
    assert.equal(query.has("_csrf"), false);
    const after = await tasteSetup(admin, redirect);
    assert.equal(after.showRecipe, false);
    assert.equal(after.showStyle, expectedStyle);
    assert.equal(after.matched?.code, "21C");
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
  const f = await fields(admin, root + "/taste?tap=1&start=1");
  assert.equal(f.fill, lines[0]!.fill.id);
  assert.equal((await fields(admin, root + "/taste?start=1")).fill, "");
  const saved = await send(admin, post, {
    ...f,
    green: "1",
    note: "private sample",
    body: "4",
    none: "1",
  });
  assert.equal((await savedTasting(admin, saved)).notice, "Guests see it on the Story now.");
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
  const form = await tasteForm(admin, root + "/taste?start=1");
  assert.equal(form.bars.length, 3);
  const f = tasteFields(form);
  await admin.post(root + "/tastings", { ...f, body: "1" });
  db.prepare("DELETE FROM beverages WHERE id=?").run(beverage.id);
  // An older page's form post leads to the beverage's page, which says that it is gone.
  const missing = await admin.api(
    "GET",
    await admin.postForm(root + "/tastings", { ...f, body: "1" }),
  );
  assert.equal(missing.status, 404);
  assert.match(missing.body, /Page not found/u);
  assert.equal((await refused(admin, root, { ...f, body: "1" })).status, 404);
  for (const tab of ["", "/flavor", "/taste"])
    assert.equal((await admin.api("GET", `/api${root}/view${tab}`)).status, 404, tab);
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
  const opening = await fields(admin, root + "/taste?tap=2&start=1&recipe=1");
  assert.equal(opening.fill, lines[0]!.fill.id);
  assert.equal((await fields(admin, root + "/taste?tap=4&start=1&recipe=1")).fill, "");
  const saved = await send(admin, root + "/tastings", opening);
  assert.equal(new TastingRepository(db).latest(beverage.id)?.fillId, lines[0]!.fill.id);
  assert.equal((await savedTasting(admin, saved)).notice, "Guests see it on the Story now.");
  taps.updateTap(lines[1]!.tap.id, { enabled: false });
  assert.match((await savedTasting(admin, saved)).notice ?? "", /Guests will see it once this/u);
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
  assert.doesNotMatch(
    (await admin.request("GET", storyPath)).body,
    /aria-labelledby="story-sensory"/u,
  );
  const json = JSON.parse((await admin.request("GET", "/api/public" + storyPath)).body) as {
    flavorProfile: unknown;
  };
  assert.deepEqual(json.flavorProfile, { estimated: false, axes: [], words: [], processTags: [] });
  assert.equal((await beverageTab(admin, beverage.id, "flavor")).profile, null);
  const base = "/admin/beverages/" + beverage.id;
  const saved = await send(admin, base + "/tastings", {
    ...(await fields(admin, base + "/taste?start=1")),
    none: "1",
  });
  const { notice, profile } = await savedTasting(admin, saved);
  assert.deepEqual([notice, profile], [null, null]);
});

void test("tasting switches apply independently and only a submitted answer changes Calibration", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  const beverages = createBeverageService(db);
  const details = { style: "American Porter", ibu: 27, fg: 1.014, abv: 5, srm: 45 };
  const { beverage } = beverages.createCustomBeverage({ ...details, name: "Engine example" });
  const root = "/admin/beverages/" + beverage.id;
  for (const showRecipe of [false, true]) {
    for (const showStyle of [false, true]) {
      await tastingDefaults(admin, {
        ...(showRecipe ? { recipe: "true" } : {}),
        ...(showStyle ? { style: "true" } : {}),
      });
      assert.deepEqual(repo.guidanceDefaults(), { showRecipe, showStyle });
      const setup = await tasteSetup(admin, root + "/taste");
      assert.equal(setup.step, "setup");
      assert.deepEqual([setup.showRecipe, setup.showStyle], [showRecipe, showStyle]);
      assert.doesNotMatch(JSON.stringify(setup), /"bars"|Darker than usual/u);
    }
  }
  const engine = await tasteForm(admin, root + "/taste?start=1&recipe=1");
  assert.ok(engine.bars.some((bar) => bar.reason !== null));
  assert.equal(engine.style, null);
  assert.doesNotMatch(JSON.stringify(engine), /Darker than usual|20A|usual for the style/u);
  assert.equal((await calibration(admin)).hasEligibleAnswers, false);
  await admin.post(root + "/tastings", tasteFields(engine));
  assert.equal(repo.latest(beverage.id)?.axes.bitterness?.answer, "left");
  const first = await calibrationBar(admin, "Bitterness");
  assert.deepEqual([first.allToday.n, first.allToday.exact], [1, 1]);

  const { beverage: other } = beverages.createCustomBeverage({ ...details, name: "Style example" });
  const otherRoot = "/admin/beverages/" + other.id;
  const styleOnly = await tasteForm(admin, otherRoot + "/taste?start=1&style=1");
  assert.match(styleOnly.style?.summary ?? "", /Darker than usual for the style \(22–40 SRM\)/u);
  assert.deepEqual([styleOnly.style?.name, styleOnly.style?.code], ["American Porter", "20A"]);
  assert.ok(styleOnly.bars.every((bar) => bar.reason === null && bar.shown === null));
  assert.deepEqual([styleOnly.style?.words, styleOnly.facts.ibu], [[], null]);
  const both = await tasteForm(admin, otherRoot + "/taste?start=1&style=1&recipe=1");
  assert.ok(both.bars.some((bar) => bar.reason !== null));
  assert.ok(both.style?.words.length);
  assert.equal(both.facts.ibu, 27);
  const neither = await tasteForm(admin, otherRoot + "/taste?start=1");
  assert.doesNotMatch(JSON.stringify(neither), /Darker than usual|Porter|20A|"ibu":27/u);
  assert.ok(neither.bars.every((bar) => bar.reason === null && bar.shown === null));
  const saved = await send(admin, otherRoot + "/tastings", {
    ...tasteFields(styleOnly),
    bitterness: "4",
  });
  assert.equal(repo.latest(other.id)?.axes.bitterness?.styleGuided, true);
  const compared = await calibrationBar(admin, "Bitterness");
  assert.deepEqual([compared.allToday.n, compared.allToday.exact, compared.styleOnly], [2, 1, 1]);
  assert.equal(compared.today.n, 0);
  await admin.post(saved + "/save", {
    ...(await fields(admin, otherRoot + "/taste?tasting=" + repo.latest(other.id)!.id)),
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
  const unset = async () => {
    for (const { styleChoice } of [
      await beverageTab(admin, beverage.id, "info"),
      await tasteSetup(admin, root + "/taste"),
    ])
      assert.deepEqual([styleChoice?.selected, styleChoice?.automatic], [null, null]);
  };
  const updatedAt = () => beverages.getBeverage(beverage.id).beverage.updatedAt;
  await unset();
  const selected = await admin.post(root + "/tasting-style", {
    updatedAt: updatedAt(),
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
  const guided = await tasteForm(admin, root + "/taste?tap=1&start=1&recipe=1&style=1");
  assert.deepEqual([guided.style?.name, guided.style?.code], ["Hazy IPA", "21C"]);
  assert.ok(guided.style?.words.includes("tropical fruit"));
  await admin.post(root + "/tastings", { ...tasteFields(guided), "word_tropical fruit": "1" });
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
  await admin.post(root + "/tasting-style", {
    updatedAt: updatedAt(),
    style: "",
    returnTo: "info",
  });
  await unset();
});

void test("System tasting defaults save live and persist across reloads", async (ctx) => {
  const db = openDatabase(":memory:");
  const admin = await adminApp(ctx, db);
  const repo = new TastingRepository(db);
  await tastingDefaults(admin, {
    recipe: "false",
    style: "true",
  });
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: false, showStyle: true });
  await tastingDefaults(admin, {
    recipe: "true",
    style: "false",
  });
  assert.deepEqual(repo.guidanceDefaults(), { showRecipe: true, showStyle: false });
});
