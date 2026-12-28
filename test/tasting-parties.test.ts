import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService, fillDeletionConfirmationLabel } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { HISTORY_BEERS } from "../src/features/simulation/history-beers.ts";
import { createTapService } from "../src/features/taps/service.ts";
import {
  readAnswer,
  medianChoices,
  resultWords,
  tally,
  ANSWER_LIMIT,
} from "../src/features/tasting-parties/answers.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { randomPartyToken, TastingPartyService } from "../src/features/tasting-parties/service.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { PublicStoryView } from "../src/features/story/types.ts";
import { adminApp } from "./fixtures/admin-app.ts";

const host = "/admin/tasting-parties";
const origin = "http://127.0.0.1:3000";

async function fixture(context: TestContext, type: "beer" | "cider" = "beer") {
  const db = openDatabase(":memory:");
  const admin = await adminApp(context, db);
  const beverages = createBeverageService(db);
  const sample = HISTORY_BEERS[0];
  const { beverage } = beverages.createCustomBeverage({
    ...sample.profile,
    beverageType: type,
    name: "Fixture Oktoberfest",
    style: "Private-test Märzen",
    abv: 8.7,
    ibu: 83,
  });
  if (type === "beer")
    beverages.attachOfflineRecipeSnapshot(beverage.id, {
      sourceKey: beverage.id,
      recipeJson: sample.snapshotJson,
    });
  const keg = createKegService(db).createKeg({
    kegNumber: 1,
    capacityMl: 19000,
    currentTareG: 4100,
  });
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 1 });
  taps.assignFill(tap.id, { fillId: fill.id });
  const repository = new PartyRepository(db);
  const tastingRepo = new TastingRepository(db);

  const startFields = (predictions = "0", identity = "1") => ({
    id: randomUUID(),
    beverage: beverage.id,
    fill: fill.id,
    predictions,
    identity,
  });

  async function start(predictions = "0", identity = "1") {
    const fields = startFields(predictions, identity);
    const result = await admin.post(host, fields);
    assert.match(result, /notice=Tasting%20party%20started/u);
    const party = repository.get(fields.id)!;
    return { id: party.id, path: host + "/" + party.id, guest: "/party/" + party.code };
  }

  async function guestPost(
    path: string,
    form: Record<string, string>,
    token?: string,
    suppliedOrigin = origin,
    answerId = randomUUID(),
  ) {
    return admin.request("POST", path, {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: suppliedOrigin,
        ...(token ? { cookie: "tapboard_party=" + token } : {}),
      },
      body: new URLSearchParams({ id: answerId, ...form }).toString(),
    });
  }

  return {
    admin,
    db,
    beverages,
    beverage,
    fill,
    fills,
    tap,
    taps,
    repository,
    tastingRepo,
    start,
    startFields,
    guestPost,
  };
}

void test("party answers skip untouched bars, validate the shared vocabulary and keep zero", () => {
  assert.deepEqual(readAnswer({ body: "clear", roast: "0", word_citrus: "1" }), {
    stops: { roast: 0 },
    words: ["citrus"],
  });
  assert.deepEqual(readAnswer({ none: "1" }), { stops: {}, words: [] });
  for (const bad of [
    {},
    { body: "clear" },
    { body: "5" },
    { note: "please store me" },
    { none: "1", word_pine: "1" },
    { word_pine: "1", word_citrus: "1", word_roast: "1", word_bready: "1" },
    { word_unknown: "1" },
    { shown_body: "1" },
  ])
    assert.throws(() => readAnswer(bad), /invalid value/u);
  const totals = tally([
    readAnswer({ finish: "0", word_citrus: "1" }),
    readAnswer({ finish: "0", word_pine: "1" }),
    readAnswer({ finish: "3", word_pine: "1" }),
    readAnswer({ finish: "4", word_bready: "1" }),
    readAnswer({ none: "1" }),
  ]);
  assert.deepEqual(medianChoices(totals.bars.finish), [0, 3]);
  assert.deepEqual(medianChoices([0, 3, 0, 0, 2]), [1]);
  assert.deepEqual(medianChoices(totals.bars.body), []);
  assert.deepEqual(totals.words, [
    { word: "pine", count: 2 },
    { word: "bready", count: 1 },
    { word: "citrus", count: 1 },
  ]);
  assert.equal(totals.none, 1);
});

void test("guest HTML independently gates identity and predictions, with no Admin or party JSON exposure", async (context) => {
  const { admin, beverage, tap, start, guestPost, repository } = await fixture(context);
  const flavor = await admin.get("/admin/beverages/" + beverage.id + "/flavor");
  assert.match(flavor, /Start tasting party/u);
  for (const predictions of ["0", "1"]) {
    for (const identity of ["0", "1"]) {
      const party = await start(predictions, identity);
      const first = await admin.request("GET", party.guest, {
        headers: { accept: "application/json" },
      });
      assert.equal(first.status, 200);
      assert.equal(first.headers["x-robots-tag"], "noindex, nofollow");
      assert.equal(first.headers["cache-control"], "no-store");
      assert.equal(first.headers["referrer-policy"], "same-origin");
      const cookie = first.headers["set-cookie"]!;
      assert.ok(cookie.includes("Path=" + party.guest + "; HttpOnly"));
      const token = cookie.split(";")[0]!.split("=")[1]!;
      const forbidden = /BJCP|Private-test Märzen|Fixture Oktoberfest|8\.7% ABV|83 IBU/u;
      if (identity === "0") assert.doesNotMatch(first.body, forbidden);
      else {
        assert.match(first.body, /Fixture Oktoberfest/u);
        if (predictions === "1")
          assert.match(first.body, /Private-test Märzen · 8\.7% ABV · 83 IBU/u);
        else assert.doesNotMatch(first.body, /Private-test Märzen|8\.7% ABV|83 IBU/u);
      }
      const marker = /Marks an engine prediction|\(recipe\)/u;
      if (predictions === "0") assert.doesNotMatch(first.body, marker);
      else assert.match(first.body, marker);
      assert.doesNotMatch(first.body, /_csrf|BJCP|data-party-status/u);
      assert.ok(!first.body.includes(beverage.id));
      assert.ok(!first.body.includes(tap.id));
      assert.ok(!first.body.includes(token));
      assert.equal(
        (await guestPost(party.guest, { note: "do not echo", body: "2" }, token)).status,
        303,
      );
      assert.equal(repository.count(party.id), 0);
      const rejected = await guestPost(
        party.guest,
        { body: "2" },
        token,
        "http://elsewhere.invalid",
      );
      assert.match(rejected.location!, /feedback=origin/u);
      assert.equal(repository.count(party.id), 0);
      const tooBig = await guestPost(party.guest, { body: "x".repeat(2300) }, token);
      assert.match(tooBig.location!, /feedback=invalid/u);
      const wrong = await admin.request("GET", party.guest + "?feedback=Fixture%20Oktoberfest");
      if (identity === "0") assert.doesNotMatch(wrong.body, forbidden);
      assert.equal((await admin.request("GET", "/api" + party.path + "/status")).status, 401);
      const publicJson = await admin.request("GET", "/api/public/taps/" + tap.id + "/story");
      assert.ok(!publicJson.body.includes(party.guest));
      assert.ok(!publicJson.body.includes(party.id));
      await admin.post(party.path + "/end", {});
    }
  }
  const unknown = await admin.request("GET", "/party/" + randomPartyToken());
  assert.equal(unknown.status, 404);
  assert.match(unknown.body, /Party link not found/u);
});

void test("duplicate browser submissions edit one response; closure holds the median decision and saves one blind tasting", async (context) => {
  const { admin, beverage, tap, repository, tastingRepo, start, guestPost } =
    await fixture(context);
  const party = await start();
  const token = randomPartyToken();
  const storyPath = "/api/public/taps/" + tap.id + "/story";
  const before = (await admin.request("GET", storyPath)).body;
  const answerId = randomUUID();
  const submitted = await Promise.all([
    guestPost(party.guest, { finish: "0", word_toasty: "1" }, token, origin, answerId),
    guestPost(party.guest, { finish: "0", word_toasty: "1" }, token, origin, answerId),
  ]);
  assert.deepEqual(
    submitted.map(({ location }) => location),
    [party.guest, party.guest],
  );
  assert.equal(repository.count(party.id), 1);
  assert.match(
    (await guestPost(party.guest, { finish: "4" }, randomPartyToken(), origin, answerId)).location!,
    /feedback=answer_id/u,
  );
  const cookie = { cookie: "tapboard_party=" + token };
  const saved = await admin.request("GET", party.guest, { headers: cookie });
  assert.match(saved.body, /Answer saved/u);
  assert.match(saved.body, /Edit my answer/u);
  const edit = await admin.request("GET", party.guest + "?edit=1", { headers: cookie });
  assert.match(edit.body, /name="finish" value="0" checked/u);
  await guestPost(party.guest, { finish: "0", word_bready: "1" }, token);
  for (const stop of ["0", "3", "4"]) {
    await guestPost(party.guest, { finish: stop, word_bready: "1" }, randomPartyToken());
  }
  assert.equal(repository.count(party.id), 4);
  assert.equal((await admin.request("GET", storyPath)).body, before);
  const status = await admin.api("GET", "/api" + party.path + "/status");
  assert.deepEqual(JSON.parse(status.body), { open: true, count: 4 });
  await admin.post(party.path + "/end", {});
  await guestPost(party.guest, { finish: "1" }, token);
  await guestPost(party.guest, { finish: "1" }, randomPartyToken());
  assert.equal(repository.count(party.id), 4);
  const closed = await admin.request("GET", party.guest, { headers: cookie });
  assert.match(closed.body, /This tasting party has ended/u);
  assert.doesNotMatch(closed.body, /Edit my answer|4 answers/u);
  assert.equal((await admin.request("GET", storyPath)).body, before);
  assert.match(await admin.get(party.path), /Pick one of the two middle answers/u);
  assert.match(await admin.post(party.path + "/approve", { finish: "2" }), /error=/u);
  assert.equal(repository.count(party.id), 4);
  assert.equal(tastingRepo.count(), 0);
  await Promise.all([
    admin.post(party.path + "/approve", { finish: "3" }),
    admin.post(party.path + "/approve", { finish: "3" }),
  ]);
  const savedTasting = tastingRepo.latest(beverage.id)!;
  assert.equal(tastingRepo.count(), 1);
  assert.equal(savedTasting.axes.finish?.stop, 3);
  assert.equal(savedTasting.axes.finish?.answer, "blind");
  assert.deepEqual(savedTasting.words, ["bready"]);
  assert.equal(tastingRepo.calibrationHistory().get(beverage.id)?.length, 1);
  assert.equal(repository.count(party.id), 0);
  assert.deepEqual(repository.get(party.id)?.totals?.bars.finish, [2, 0, 0, 1, 1]);
  assert.equal((await admin.request("GET", party.guest, { headers: cookie })).body, closed.body);
  const after = JSON.parse((await admin.request("GET", storyPath)).body) as PublicStoryView;
  assert.equal(after.flavorProfile?.axes.find(({ key }) => key === "finish")?.stop, 3);
});

void test("Mystery allows only settings that respect its reveal rules, including when Mystery changes during voting", async (context) => {
  const { admin, beverage, tap, repository, tastingRepo, start, startFields, guestPost } =
    await fixture(context);
  const mystery = "/admin/taps/" + tap.id + "/mystery";
  const updateMystery = (enabled: boolean, revealSensory = false) =>
    admin.post(mystery, { enabled: String(enabled), revealSensory: String(revealSensory) });

  await updateMystery(true);
  assert.match(
    await admin.get(host + "?beverage=" + beverage.id),
    /Mystery hides the flavor profile/u,
  );
  assert.match(await admin.post(host, startFields("0", "1")), /Mystery%20requires/u);
  assert.match(await admin.post(host, startFields("1", "0")), /Mystery%20must%20reveal/u);
  const blind = await start("0", "0");
  assert.equal(repository.get(blind.id)?.endedAt, null);
  assert.doesNotMatch(
    (await admin.request("GET", blind.guest)).body,
    /Fixture Oktoberfest|engine prediction/u,
  );
  await admin.post(blind.path + "/end", {});
  await updateMystery(true, true);
  const revealed = await start("1", "0");
  for (let index = 0; index < 3; index++)
    await guestPost(revealed.guest, { body: "1" }, randomPartyToken());
  assert.match((await admin.request("GET", revealed.guest)).body, /Marks an engine prediction/u);
  await updateMystery(false);
  await updateMystery(true, true);
  assert.equal(repository.get(revealed.id)?.endedAt, null);
  await updateMystery(true);
  assert.equal(repository.get(revealed.id)?.endReason, "mystery");
  assert.match((await admin.request("GET", revealed.guest)).body, /has ended/u);
  await admin.post(revealed.path + "/approve", {});
  assert.equal(tastingRepo.latest(beverage.id)?.axes.body?.answer, "tapped");

  await updateMystery(false);
  assert.match(
    await admin.get(host + "?beverage=" + beverage.id),
    /leaves it visible on the tap display and Story/u,
  );
  const stays = await start("0", "0");
  await updateMystery(true);
  assert.equal(repository.get(stays.id)?.endedAt, null);
  await admin.post(stays.path + "/end", {});
  await updateMystery(false);
  const showsName = await start("0", "1");
  await updateMystery(true, true);
  assert.equal(repository.get(showsName.id)?.endReason, "mystery");
});

void test("a party follows the same Fill to another tap and closes only when it leaves service", async (context) => {
  const { admin, fill, tap, taps, repository, start, startFields, guestPost } =
    await fixture(context);
  const party = await start();
  assert.match(await admin.post(host, startFields()), /already%20has/u);
  const next = taps.createTap({ tapNumber: 2 });
  await admin.post("/admin/taps/" + tap.id + "/move", { targetTapId: next.id });
  assert.equal(taps.getTap(next.id).activeAssignment?.fillId, fill.id);
  assert.equal(repository.get(party.id)?.endedAt, null);
  assert.match((await admin.request("GET", party.guest)).body, /Submit answer/u);
  await guestPost(party.guest, { roast: "1" }, randomPartyToken());
  await admin.post("/admin/taps/" + next.id + "/unassign", {});
  assert.equal(repository.get(party.id)?.endReason, "unavailable");
  assert.equal(repository.count(party.id), 1);
  taps.assignFill(next.id, { fillId: fill.id });
  assert.match((await admin.request("GET", party.guest)).body, /has ended/u);
});

void test("a full party accepts a returning browser’s edit without adding a row", async (context) => {
  const { start, repository, guestPost } = await fixture(context);
  const party = await start();
  const first = randomPartyToken();
  await guestPost(party.guest, { body: "0" }, first);
  for (let index = 1; index < ANSWER_LIMIT; index++) {
    await guestPost(party.guest, { body: "0" }, randomPartyToken());
  }
  assert.equal(repository.count(party.id), ANSWER_LIMIT);
  const overflow = await guestPost(party.guest, { body: "3" }, randomPartyToken());
  assert.match(overflow.location!, /feedback=full/u);
  const edit = await guestPost(party.guest, { body: "4" }, first);
  assert.equal(edit.location, party.guest);
  assert.equal(repository.count(party.id), ANSWER_LIMIT);
  assert.deepEqual(tally(repository.answers(party.id)).bars.body, [ANSWER_LIMIT - 1, 0, 0, 0, 1]);
});

void test("a blocked cookie returns the typed choices and the original answer ID", async (context) => {
  const { admin, start, repository, guestPost } = await fixture(context);
  const party = await start("1", "0");
  const page = await admin.request("GET", party.guest);
  const id = /name="id" value="([^"]+)"/u.exec(page.body)?.[1];
  assert.ok(id);
  assert.ok(page.headers["set-cookie"]);
  const blocked = await guestPost(
    party.guest,
    { body: "2", word_bready: "1" },
    undefined,
    origin,
    id as ReturnType<typeof randomUUID>,
  );
  assert.equal(blocked.status, 409);
  assert.match(blocked.body, /Cookies are blocked/u);
  assert.ok(blocked.body.includes(id));
  assert.match(blocked.body, /name="body" value="2" checked/u);
  assert.match(blocked.body, /name="word_bready" value="1" checked/u);
  assert.equal(repository.count(party.id), 0);
});

void test("a non-beer party has three bars, no prediction setting, and rejects other axes", async (context) => {
  const { admin, beverage, start, startFields, repository, guestPost } = await fixture(
    context,
    "cider",
  );
  const setup = await admin.get(host + "?beverage=" + beverage.id);
  assert.doesNotMatch(setup, /name="predictions"/u);
  assert.match(await admin.post(host, startFields("1")), /available%20for%20beer/u);
  const party = await start();
  const page = await admin.request("GET", party.guest);
  assert.equal([...page.body.matchAll(/<fieldset class="taste-axis">/gu)].length, 3);
  assert.doesNotMatch(page.body, /name="roast"|engine prediction/u);
  await guestPost(party.guest, { roast: "1" }, randomPartyToken());
  assert.equal(repository.count(party.id), 0);
  await guestPost(party.guest, { tartness: "3" }, randomPartyToken());
  assert.equal(repository.count(party.id), 1);
});

void test("24-hour closure and 30-day answer expiry are applied when a party is read", async (context) => {
  const { db, beverage, fill, repository } = await fixture(context);
  const startedAt = Date.parse("2026-01-01T18:00:00.000Z");
  let now = startedAt;
  const parties = new TastingPartyService(db, repository, {
    readDrink: () => ({ beer: true, flavor: null }),
    latestTasting: () => undefined,
    writeTasting: () => assert.fail("No tasting should be written"),
    publishTasting: () => assert.fail("No tasting should be published"),
    now: () => new Date(now),
  });
  const input = {
    id: randomUUID(),
    fillId: fill.id,
    beverageId: beverage.id,
    showBeer: false,
    showPredictions: false,
  };
  const id = parties.start(input);
  const code = repository.get(id)!.code;
  const DAY = 86_400_000;
  assert.throws(() => parties.start({ ...input, id: randomUUID() }), /already has/u);
  now += DAY - 1;
  assert.equal(
    parties.submit(code, randomPartyToken(), randomUUID(), readAnswer({ roast: "1" })),
    "saved",
  );
  now++;
  assert.equal(parties.guest(code, undefined).state, "ended");
  assert.equal(repository.get(id)?.endedAt, "2026-01-02T18:00:00.000Z");
  assert.equal(repository.get(id)?.endReason, "timeout");
  assert.equal(
    parties.submit(code, randomPartyToken(), randomUUID(), readAnswer({ roast: "1" })),
    "unavailable",
  );
  assert.notEqual(parties.start({ ...input, id: randomUUID() }), id);
  now += 30 * DAY - 1;
  parties.admin(id);
  assert.equal(repository.count(id), 1);
  now++;
  assert.equal(parties.admin(id).party.decision, "expired");
  assert.equal(repository.count(id), 0);
  assert.equal(repository.get(id)?.totals?.responses, 1);
});

void test("minimums skip sparse bars and single words; None of these wins only with more picks", () => {
  const answer = (form: Record<string, string>) => readAnswer(form);
  const none = answer({ none: "1" });
  const word = answer({ word_bready: "1" });
  assert.deepEqual(resultWords(tally([none, word, word, answer({ word_pine: "1" })])), {
    none: false,
    words: [{ word: "bready", count: 2 }],
  });
  assert.deepEqual(resultWords(tally([none, none, word, word])), {
    none: false,
    words: [{ word: "bready", count: 2 }],
  });
  assert.deepEqual(resultWords(tally([none, none, none, word, word])), { none: true, words: [] });
});

void test("approval uses the end time, warns about newer tastings, skips sparse bars and excludes green results from Calibration", async (context) => {
  const { admin, db, beverage, fill, repository, tastingRepo, start, guestPost } =
    await fixture(context);
  const party = await start();
  for (const choices of [
    { body: "1", roast: "2", word_bready: "1" },
    { body: "1" },
    { body: "2" },
  ]) {
    await guestPost(party.guest, choices, randomPartyToken());
  }
  await admin.post(party.path + "/end", {});
  // Keep the dates distinct even in a fast in-process HTTP fixture.
  const endedAt = new Date(Date.now() - 60_000).toISOString();
  const newerAt = new Date().toISOString();
  const newerId = randomUUID();
  db.prepare("UPDATE tasting_parties SET ended_at = ? WHERE id = ?").run(endedAt, party.id);
  tastingRepo.write({
    id: newerId,
    beverageId: beverage.id,
    fillId: fill.id,
    tastedAt: newerAt,
    updatedAt: newerAt,
    axes: { body: { stop: 4, answer: "blind", recipeStop: 2 } },
    words: [],
    wordsAnswer: null,
    stillGreen: false,
    note: null,
  });
  const review = await admin.get(party.path);
  assert.match(review, /Guests will keep seeing that tasting/u);
  assert.match(review, /A bar needs at least three answers/u);
  assert.match(await admin.post(party.path + "/approve", { green: "1" }), /newer%20tasting/u);
  await admin.post(party.path + "/approve", { green: "1", newer: newerId });
  const tasting = tastingRepo.get(repository.get(party.id)!.tastingId!)!;
  assert.equal(tasting.tastedAt, endedAt);
  assert.equal(tasting.stillGreen, true);
  assert.equal(tasting.axes.roast, undefined);
  assert.equal(tasting.wordsAnswer, null);
  assert.equal(tastingRepo.latest(beverage.id)?.id, newerId);
  assert.equal(tastingRepo.calibrationHistory().get(beverage.id)?.length, 1);
});

void test("reject requires confirmation and deletion warnings count retained or removed parties", async (context) => {
  const { admin, beverage, beverages, fill, fills, repository, tastingRepo, start, guestPost } =
    await fixture(context);
  const party = await start();
  await guestPost(party.guest, { body: "2" }, randomPartyToken());
  await admin.post("/admin/fills/" + fill.id + "/kick", { confirmKick: "true" });
  assert.match(await admin.get(party.path), /At least three answers/u);
  assert.match(await admin.post(party.path + "/approve", {}), /error=/u);
  assert.match(await admin.post(party.path + "/reject", {}), /error=/u);
  assert.equal(repository.count(party.id), 1);
  assert.match(
    await admin.get("/admin/keg-room/fills/" + fill.id),
    /closed links and answers with the beverage \(1 tasting party\)/u,
  );
  fills.deleteFill(fill.id, {
    confirmation: fillDeletionConfirmationLabel(fills.getFill(fill.id)),
  });
  assert.equal(repository.get(party.id)?.fillId, null);
  assert.equal(repository.count(party.id), 1);
  await admin.post(party.path + "/reject", { confirm: "1" });
  assert.equal(repository.count(party.id), 0);
  assert.equal(repository.get(party.id)?.totals?.responses, 1);
  assert.equal(tastingRepo.count(), 0);
  assert.match(
    await admin.get("/admin/beverages/" + beverage.id + "/delete"),
    /deletes 1 tasting party and their answers/u,
  );
  beverages.deleteBeverage(beverage.id, { confirmationName: "Fixture Oktoberfest" });
  assert.equal(repository.get(party.id), undefined);
  assert.equal((await admin.request("GET", party.guest)).status, 404);
});

void test("guest validation errors keep posted bar and word choices with the original answer ID", async (context) => {
  const { admin, start, repository, guestPost } = await fixture(context);
  const party = await start("0", "1");
  const token = randomPartyToken();
  const id = randomUUID();
  const invalidWords = await guestPost(
    party.guest,
    {
      body: "3",
      word_bready: "1",
      word_citrus: "1",
      word_pine: "1",
      word_roast: "1",
    },
    token,
    origin,
    id,
  );
  assert.equal(invalidWords.status, 400);
  assert.match(invalidWords.body, /Choose up to three flavor words/u);
  assert.ok(invalidWords.body.includes(id));
  assert.match(invalidWords.body, /name="body" value="3" checked/u);
  assert.match(invalidWords.body, /name="word_bready" value="1" checked/u);
  assert.match(invalidWords.body, /name="word_roast" value="1" checked/u);
  assert.equal(repository.count(party.id), 0);

  const empty = await guestPost(party.guest, {}, token, origin, id);
  assert.equal(empty.status, 400);
  assert.match(empty.body, /Answer at least one bar or choose a flavor word\./u);
  assert.ok(empty.body.includes(id));
  assert.equal(repository.count(party.id), 0);
});
