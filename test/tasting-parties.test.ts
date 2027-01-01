import { publicBootstrap } from "./fixtures/public-bootstrap.ts";
import type { TastingAxis } from "../src/shared/story/flavor/recipe-flavor.ts";
import { predictRecipeFlavor, vocabulary } from "../src/features/story/flavor/server-catalog.ts";
import { readBrewingInputs } from "../src/features/beverages/brewing-inputs.ts";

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
} from "../src/shared/tasting-parties/answers.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { randomPartyToken, TastingPartyService } from "../src/features/tasting-parties/service.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { PartyPresentationView } from "../src/shared/web/admin-parties.ts";
import type { GuestRefusal, GuestReply } from "../src/shared/web/party.ts";
import type { PublicStoryView } from "../src/shared/story/types.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { filledKeg } from "./fixtures/keg-room-views.ts";
import { beverageTab } from "./fixtures/beverage-views.ts";
import { partyPage, partyPresentation, partyStart } from "./fixtures/events-views.ts";

/** What the room sees of one bar of an approved party. */
function resultBar({ comparison }: PartyPresentationView, label: string) {
  const bar = comparison?.bars.find((item) => item.label === label);
  return bar?.result?.stops.map((stop) => bar.stops[stop]);
}

const host = "/admin/tasting-parties";
const START = "/api/admin/tasting-parties/actions/start";
const origin = "http://127.0.0.1:3000";

async function fixture(
  context: TestContext,
  type: "beer" | "cider" = "beer",
  style = "Private-test Märzen",
) {
  const db = openDatabase(":memory:");
  const admin = await adminApp(context, db);
  const beverages = createBeverageService(db);
  const sample = HISTORY_BEERS[0];
  const { beverage } = beverages.createCustomBeverage({
    ...sample.profile,
    beverageType: type,
    name: "Fixture Oktoberfest",
    style,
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

  const startFields = (predictions = "0", identity = "1", group = "0", bjcp = "0") => ({
    id: randomUUID(),
    beverage: beverage.id,
    fill: fill.id,
    predictions,
    identity,
    group,
    bjcp,
  });

  // These tests exercise the signed-receipt protocol used by parties created before schema 7.
  // New parties and their HTTP setup path are covered by the judging and guest-session suites.
  const legacyService = new TastingPartyService(db, repository, {
    readDrink: () => {
      const beer = type === "beer";
      const inputs = beer ? readBrewingInputs(JSON.parse(sample.snapshotJson)) : undefined;
      return { beer, flavor: inputs ? predictRecipeFlavor(inputs) : null, style };
    },
    latestTasting: (id) => tastingRepo.latest(id, true),
    writeTasting: (tasting) => tastingRepo.write(tasting),
    publishTasting: () => undefined,
  });
  function start(predictions = "0", identity = "1", group = "0", bjcp = "0", offTap = false) {
    const fields = startFields(predictions, identity, group, bjcp);
    const id = legacyService.start({
      id: fields.id,
      beverageId: beverage.id,
      fillId: offTap ? null : fill.id,
      showPredictions: predictions === "1",
      showBeer: identity === "1",
      showGroupImmediately: group === "1",
      showStyle: bjcp === "1",
    });
    const party = repository.get(id)!;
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
        "content-type": "application/json",
        origin: suppliedOrigin,
        ...(token ? { cookie: "tapboard_party=" + token } : {}),
      },
      body: JSON.stringify({ id: answerId, ...form }),
    });
  }

  /** A form of a page from before the update. PR 5 removes these. */
  async function guestForm(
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
    guestForm,
  };
}

function withReceipt(token: string, response: { headers: Record<string, string> }) {
  const receipt = response.headers["set-cookie"]?.split(";")[0];
  assert.match(receipt ?? "", /^tapboard_party_receipt=/u);
  return { cookie: `tapboard_party=${token}; ${receipt}` };
}

function casualPage(html: string) {
  const { data } = publicBootstrap(html);
  assert.equal(data.page, "party");
  return data.party;
}

function groupBar(html: string, key: TastingAxis) {
  return casualPage(html).comparison?.group?.bars[key];
}

void test("party answers skip untouched bars, validate the shared vocabulary and keep zero", () => {
  assert.deepEqual(readAnswer(vocabulary, { body: "clear", roast: "0", word_citrus: "1" }), {
    stops: { roast: 0 },
    words: ["citrus"],
  });
  assert.deepEqual(readAnswer(vocabulary, { none: "1" }), { stops: {}, words: [] });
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
    assert.throws(() => readAnswer(vocabulary, bad), /invalid value/u);
  const totals = tally([
    readAnswer(vocabulary, { finish: "0", word_citrus: "1" }),
    readAnswer(vocabulary, { finish: "0", word_pine: "1" }),
    readAnswer(vocabulary, { finish: "3", word_pine: "1" }),
    readAnswer(vocabulary, { finish: "4", word_bready: "1" }),
    readAnswer(vocabulary, { none: "1" }),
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
  const { admin, beverage, tap, start, guestForm, repository } = await fixture(context);
  assert.equal((await beverageTab(admin, beverage.id, "flavor")).beer, true);
  for (const predictions of ["0", "1"]) {
    for (const identity of ["0", "1"]) {
      const party = start(predictions, identity);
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
      const page = casualPage(first.body);
      const forbidden = /Private-test Märzen|Fixture Oktoberfest|8\.7% ABV|83 IBU/u;
      if (identity === "0") assert.doesNotMatch(first.body, forbidden);
      else {
        assert.equal(page.title, "Fixture Oktoberfest");
        if (predictions === "1")
          assert.deepEqual(page.form?.facts, ["Private-test Märzen", "8.7% ABV", "83 IBU"]);
        else assert.doesNotMatch(first.body, /Private-test Märzen|8\.7% ABV|83 IBU/u);
      }
      assert.equal(page.predictions, predictions === "1");
      assert.equal(
        page.form?.bars.some((bar) => bar.shown !== undefined),
        predictions === "1",
      );
      assert.equal(page.style, undefined);
      assert.doesNotMatch(first.body, /_csrf|data-party-status|\/style\/2021\//u);
      assert.ok(!first.body.includes(beverage.id));
      assert.ok(!first.body.includes(tap.id));
      assert.ok(!first.body.includes(token));
      assert.equal(
        (await guestForm(party.guest, { note: "do not echo", body: "2" }, token)).status,
        303,
      );
      assert.equal(repository.count(party.id), 0);
      const rejected = await guestForm(
        party.guest,
        { body: "2" },
        token,
        "http://elsewhere.invalid",
      );
      assert.match(rejected.location!, /feedback=origin/u);
      assert.equal(repository.count(party.id), 0);
      const tooBig = await guestForm(party.guest, { body: "x".repeat(2300) }, token);
      assert.match(tooBig.location!, /feedback=invalid/u);
      const wrong = await admin.request("GET", party.guest + "?feedback=Fixture%20Oktoberfest");
      if (identity === "0") assert.doesNotMatch(wrong.body, forbidden);
      for (const read of ["/status", "/view", "/presentation/view"])
        assert.equal((await admin.request("GET", "/api" + party.path + read)).status, 401);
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
  const party = start();
  const token = randomPartyToken();
  const storyPath = "/api/public/taps/" + tap.id + "/story";
  const before = (await admin.request("GET", storyPath)).body;
  const answerId = randomUUID();
  const submitted = await Promise.all([
    guestPost(party.guest, { finish: "0", word_toasty: "1" }, token, origin, answerId),
    guestPost(party.guest, { finish: "0", word_toasty: "1" }, token, origin, answerId),
  ]);
  assert.deepEqual(
    submitted.map(({ status }) => status),
    [200, 200],
  );
  assert.equal(repository.count(party.id), 1);
  assert.match(
    (await guestPost(party.guest, { finish: "4" }, randomPartyToken(), origin, answerId)).body,
    /Open the party link again to start an answer in this browser/u,
  );
  const cookie = { cookie: "tapboard_party=" + token };
  const saved = await admin.request("GET", party.guest, { headers: cookie });
  const savedPage = casualPage(saved.body);
  assert.equal(savedPage.title, "Answer saved");
  assert.equal(savedPage.editHref, party.guest + "?edit=1");
  assert.equal(savedPage.comparison?.bars[0]?.choice, 0);
  assert.equal(savedPage.comparison?.bars[0]?.stops[0], "Bone dry");
  assert.deepEqual(savedPage.comparison?.words, ["toasty"]);
  const edit = await admin.request("GET", party.guest + "?edit=1", { headers: cookie });
  assert.equal(casualPage(edit.body).form?.bars.find(({ key }) => key === "finish")?.selected, 0);
  const updated = await guestPost(party.guest, { finish: "0", word_bready: "1" }, token);
  for (const stop of ["0", "3", "4"]) {
    await guestPost(party.guest, { finish: stop, word_bready: "1" }, randomPartyToken());
  }
  assert.equal(repository.count(party.id), 4);
  assert.equal((await admin.request("GET", storyPath)).body, before);
  const status = await admin.api("GET", "/api" + party.path + "/status");
  assert.deepEqual(JSON.parse(status.body), { open: true, count: 4, version: null });
  await admin.post(party.path + "/end", {});
  await guestPost(party.guest, { finish: "1" }, token);
  await guestPost(party.guest, { finish: "1" }, randomPartyToken());
  assert.equal(repository.count(party.id), 4);
  const closed = await admin.request("GET", party.guest, { headers: cookie });
  const closedPage = casualPage(closed.body);
  assert.equal(closedPage.phase, "review");
  assert.equal(closedPage.editHref, null);
  assert.equal(closedPage.comparison?.group, null);
  assert.equal((await admin.request("GET", storyPath)).body, before);
  const { review } = await partyPage(admin, party.path);
  assert.ok(review?.canApprove);
  assert.ok(review.bars.some(({ choices }) => choices.length === 2));
  assert.match(
    (await admin.refused(party.path + "/approve", { finish: "2" })).message,
    /middle values/u,
  );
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
  assert.match(
    (await admin.request("GET", party.guest, { headers: cookie })).body,
    /This tasting party has ended/u,
  );
  const comparison = await admin.request("GET", party.guest, {
    headers: withReceipt(token, updated),
  });
  assert.equal(casualPage(comparison.body).phase, "approved");
  assert.deepEqual(groupBar(comparison.body, "finish"), {
    count: 4,
    stops: [3],
    spread: [2, 0, 0, 1, 1],
  });
  const after = JSON.parse((await admin.request("GET", storyPath)).body) as PublicStoryView;
  assert.equal(after.flavorProfile?.axes.find(({ key }) => key === "finish")?.stop, 3);
});

void test("an off-tap party accepts votes and saves its approved tasting to the beverage", async (context) => {
  const { admin, beverage, fill, tap, repository, tastingRepo, start, startFields, guestPost } =
    await fixture(context);
  await admin.post("/admin/taps/" + tap.id + "/unassign", {});
  const { servings } = await partyStart(admin, beverage.id);
  assert.deepEqual(servings, [
    { fillId: "", label: "Off tap", openHref: null, isMystery: false, hidesFlavor: false },
  ]);
  const legacy = start("0", "1", "0", "0", true);
  const form = { ...startFields(), fill: "" };
  const { path, guest } = legacy;
  await admin.refused(START, form);
  assert.match((await admin.request("GET", guest)).body, /Fixture Oktoberfest/u);
  for (let votes = 0; votes < 3; votes += 1) {
    await guestPost(guest, { body: "3" }, randomPartyToken());
  }
  assert.equal(repository.count(legacy.id), 3);
  await admin.post(path + "/end", {});
  await admin.post(path + "/approve", {});
  const tasting = tastingRepo.latest(beverage.id, true)!;
  assert.equal(tasting.fillId, null);
  assert.equal(tasting.axes.body?.stop, 3);

  await admin.post("/admin/taps/" + tap.id + "/assign", { fillId: fill.id });
  const view = await admin.request("GET", "/api/public/taps/" + tap.id + "/story");
  const { flavorProfile } = JSON.parse(view.body) as PublicStoryView;
  assert.equal(flavorProfile?.axes.find(({ key }) => key === "body")?.stop, 3);
});

void test("Mystery allows only settings that respect its reveal rules, including when Mystery changes during voting", async (context) => {
  const { admin, beverage, fill, tap, repository, tastingRepo, start, startFields, guestPost } =
    await fixture(context);
  const mystery = "/admin/taps/" + tap.id + "/mystery";
  const updateMystery = (enabled: boolean, revealSensory = false) =>
    admin.post(mystery, { enabled: String(enabled), revealSensory: String(revealSensory) });

  await updateMystery(true);
  const serving = async () => (await partyStart(admin, beverage.id)).servings[0]!;
  assert.deepEqual(await serving(), {
    fillId: fill.id,
    label: "Tap 1",
    openHref: null,
    isMystery: true,
    hidesFlavor: true,
  });
  assert.match((await admin.refused(START, startFields("0", "1"))).message, /Mystery requires/u);
  assert.match((await admin.refused(START, startFields("1", "0"))).message, /Mystery must reveal/u);
  const blind = start("0", "0");
  assert.equal(repository.get(blind.id)?.endedAt, null);
  assert.doesNotMatch(
    (await admin.request("GET", blind.guest)).body,
    /Fixture Oktoberfest|engine prediction/u,
  );
  await admin.post(blind.path + "/end", {});
  await updateMystery(true, true);
  const revealed = start("1", "0");
  for (let index = 0; index < 3; index++)
    await guestPost(revealed.guest, { body: "1" }, randomPartyToken());
  assert.equal(casualPage((await admin.request("GET", revealed.guest)).body).predictions, true);
  await updateMystery(false);
  await updateMystery(true, true);
  assert.equal(repository.get(revealed.id)?.endedAt, null);
  await updateMystery(true);
  assert.equal(repository.get(revealed.id)?.endReason, "mystery");
  assert.match((await admin.request("GET", revealed.guest)).body, /has ended/u);
  await admin.post(revealed.path + "/approve", {});
  assert.equal(tastingRepo.latest(beverage.id)?.axes.body?.answer, "tapped");

  await updateMystery(false);
  assert.equal((await serving()).isMystery, false);
  const stays = start("0", "0");
  await updateMystery(true);
  assert.equal(repository.get(stays.id)?.endedAt, null);
  await admin.post(stays.path + "/end", {});
  await updateMystery(false);
  const showsName = start("0", "1");
  await updateMystery(true, true);
  assert.equal(repository.get(showsName.id)?.endReason, "mystery");
});

void test("a party follows the same Fill to another tap and closes only when it leaves service", async (context) => {
  const { admin, fill, tap, taps, repository, start, startFields, guestPost } =
    await fixture(context);
  const party = start();
  assert.match((await admin.refused(START, startFields())).message, /already has/u);
  const next = taps.createTap({ tapNumber: 2 });
  await admin.post("/admin/taps/" + tap.id + "/move", { targetTapId: next.id });
  assert.equal(taps.getTap(next.id).activeAssignment?.fillId, fill.id);
  assert.equal(repository.get(party.id)?.endedAt, null);
  assert.equal(casualPage((await admin.request("GET", party.guest)).body).form?.answered, false);
  await guestPost(party.guest, { roast: "1" }, randomPartyToken());
  await admin.post("/admin/taps/" + next.id + "/unassign", {});
  assert.equal(repository.get(party.id)?.endReason, "unavailable");
  assert.equal(repository.count(party.id), 1);
  taps.assignFill(next.id, { fillId: fill.id });
  assert.match((await admin.request("GET", party.guest)).body, /has ended/u);
});

void test("a full party accepts a returning browser’s edit without adding a row", async (context) => {
  const { start, repository, guestPost } = await fixture(context);
  const party = start();
  const first = randomPartyToken();
  await guestPost(party.guest, { body: "0" }, first);
  for (let index = 1; index < ANSWER_LIMIT; index++) {
    await guestPost(party.guest, { body: "0" }, randomPartyToken());
  }
  assert.equal(repository.count(party.id), ANSWER_LIMIT);
  const overflow = await guestPost(party.guest, { body: "3" }, randomPartyToken());
  assert.match(overflow.body, /reached its answer limit/u);
  const edit = await guestPost(party.guest, { body: "4" }, first);
  assert.equal(edit.status, 200);
  assert.equal(repository.count(party.id), ANSWER_LIMIT);
  assert.deepEqual(tally(repository.answers(party.id)).bars.body, [ANSWER_LIMIT - 1, 0, 0, 0, 1]);
});

void test("a blocked cookie returns the typed choices and the original answer ID", async (context) => {
  const { admin, start, repository, guestForm } = await fixture(context);
  const party = start("1", "0");
  const page = await admin.request("GET", party.guest);
  const id = casualPage(page.body).form?.answerId;
  assert.ok(id);
  assert.ok(page.headers["set-cookie"]);
  const blocked = await guestForm(
    party.guest,
    { body: "2", word_bready: "1" },
    undefined,
    origin,
    id as ReturnType<typeof randomUUID>,
  );
  assert.equal(blocked.status, 409);
  assert.match(blocked.body, /Cookies are blocked/u);
  const draft = casualPage(blocked.body).form;
  assert.equal(draft?.answerId, id);
  assert.equal(draft?.bars.find(({ key }) => key === "body")?.selected, 2);
  assert.deepEqual(draft?.picks, ["bready"]);
  assert.equal(repository.count(party.id), 0);
});

void test("a party from before schema 7 takes its answers as JSON", async (context) => {
  const { admin, start, repository } = await fixture(context);
  const party = start();
  const send = async (fields: Record<string, string>, cookie?: string, from = origin) => {
    const sent = await admin.request("POST", party.guest, {
      headers: { "content-type": "application/json", origin: from, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(fields),
    });
    return { ...sent, json: JSON.parse(sent.body) as GuestReply & Partial<GuestRefusal> };
  };
  const answer = { id: randomUUID(), body: "3", word_bready: "1" };
  assert.equal((await send(answer, undefined, "https://other.invalid")).status, 403);
  const blocked = await send(answer);
  assert.equal(blocked.status, 409);
  assert.match(blocked.json.error!.message, /Cookies are blocked/u);
  assert.match(blocked.headers["set-cookie"] ?? "", /^tapboard_party=/u);

  const token = randomPartyToken();
  const cookie = "tapboard_party=" + token;
  const empty = await send({ id: answer.id }, cookie);
  assert.equal(empty.status, 400);
  assert.match(empty.json.error!.message, /Answer at least one bar/u);
  const words = { word_citrus: "1", word_pine: "1", word_roast: "1", word_bready: "1" };
  const many = await send({ ...answer, ...words }, cookie);
  assert.equal(many.status, 400);
  assert.match(many.json.error!.message, /Choose up to three flavor words/u);
  const noted = await send({ ...answer, note: "do not echo" }, cookie);
  assert.equal(noted.status, 400);
  assert.doesNotMatch(noted.body, /do not echo/u);
  assert.equal((await send({ ...answer, body: "x".repeat(2300) }, cookie)).status, 413);
  assert.equal(repository.count(party.id), 0);

  for (const saved of [await send(answer, cookie), await send(answer, cookie)]) {
    assert.equal(saved.status, 200, saved.body);
    assert.match(saved.headers["set-cookie"] ?? "", /^tapboard_party_receipt=/u);
    assert.ok("page" in saved.json && saved.json.page === "party");
    assert.equal(saved.json.party.title, "Answer saved");
    assert.deepEqual(saved.json.party.comparison?.words, ["bready"]);
  }
  assert.equal(repository.count(party.id), 1, "the same answer twice is one answer");

  await admin.post(party.path + "/end", {});
  const late = await send({ ...answer, body: "0" }, cookie);
  assert.equal(late.status, 409);
  assert.match(late.json.error!.message, /closed voting/u);
  assert.equal(late.json.error!.current?.page, "party");
});

void test("a non-beer party has three bars, no prediction setting, and rejects other axes", async (context) => {
  const { admin, beverage, start, startFields, repository, guestPost } = await fixture(
    context,
    "cider",
  );
  const setup = await partyStart(admin, beverage.id);
  assert.equal(setup.isBeer, false);
  assert.equal(setup.hasStyle, false);
  assert.match((await admin.refused(START, startFields("1"))).message, /available for beer/u);
  const party = start();
  const page = await admin.request("GET", party.guest);
  const guest = casualPage(page.body);
  assert.equal(guest.form?.bars.length, 3);
  assert.equal(
    guest.form?.bars.some(({ key }) => key === "roast"),
    false,
  );
  assert.equal(guest.predictions, false);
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
    parties.submit(code, randomPartyToken(), randomUUID(), readAnswer(vocabulary, { roast: "1" }))
      .state,
    "saved",
  );
  now++;
  assert.equal(parties.guest(code, undefined).state, "ended");
  assert.equal(repository.get(id)?.endedAt, "2026-01-02T18:00:00.000Z");
  assert.equal(repository.get(id)?.endReason, "timeout");
  assert.equal(
    parties.submit(code, randomPartyToken(), randomUUID(), readAnswer(vocabulary, { roast: "1" }))
      .state,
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
  const answer = (form: Record<string, string>) => readAnswer(vocabulary, form);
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
  const party = start();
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
    isPublic: true,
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
  const { review } = await partyPage(admin, party.path);
  assert.equal(review?.newerTasting, newerId);
  assert.deepEqual(
    review.bars.find(({ key }) => key === "roast"),
    {
      key: "roast",
      label: "Roast",
      total: 1,
      counts: [{ label: "Moderate", count: 1 }],
      choices: [],
    },
  );
  assert.match(
    (await admin.refused(party.path + "/approve", { green: "1" })).message,
    /newer tasting/u,
  );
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
  const party = start();
  await guestPost(party.guest, { body: "2" }, randomPartyToken());
  await admin.post("/admin/fills/" + fill.id + "/kick", { confirmKick: "true" });
  assert.match(
    (await partyPage(admin, party.path)).review?.problem ?? "",
    /At least three answers/u,
  );
  assert.match((await admin.refused(party.path + "/approve", {})).message, /too few/u);
  await admin.refused(party.path + "/reject", {});
  assert.equal(repository.count(party.id), 1);
  assert.match(
    (await filledKeg(admin, fill.id)).deletion.impact ?? "",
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
    (await beverageTab(admin, beverage.id, "delete")).impact,
    /deletes 1 tasting party and their answers/u,
  );
  beverages.deleteBeverage(beverage.id, { confirmationName: "Fixture Oktoberfest" });
  assert.equal(repository.get(party.id), undefined);
  assert.equal((await admin.request("GET", party.guest)).status, 404);
});

void test("guest validation errors keep posted bar and word choices with the original answer ID", async (context) => {
  const { start, repository, guestForm } = await fixture(context);
  const party = start("0", "1");
  const token = randomPartyToken();
  const id = randomUUID();
  const invalidWords = await guestForm(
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
  const draft = casualPage(invalidWords.body).form;
  assert.equal(draft?.answerId, id);
  assert.equal(draft?.bars.find(({ key }) => key === "body")?.selected, 3);
  assert.ok(draft?.picks.includes("bready"));
  assert.ok(draft.picks.includes("roast"));
  assert.equal(repository.count(party.id), 0);

  const empty = await guestForm(party.guest, {}, token, origin, id);
  assert.equal(empty.status, 400);
  assert.match(empty.body, /Answer at least one bar or choose a flavor word\./u);
  assert.equal(casualPage(empty.body).form?.answerId, id);
  assert.equal(repository.count(party.id), 0);
});

void test("live group results follow a saved vote, freeze on close, and reveal after approval to the same browser", async (context) => {
  const { admin, db, repository, start, guestPost } = await fixture(context);
  const party = start("0", "1", "1");
  const presentation = party.path + "/presentation";
  const token = randomPartyToken();
  const first = await guestPost(party.guest, { finish: "0", word_bready: "1" }, token);
  const headers = withReceipt(token, first);
  const firstPage = casualPage((await admin.request("GET", party.guest, { headers })).body);
  assert.equal(firstPage.immediate, true);
  assert.equal(firstPage.comparison?.group, null);
  assert.equal((await admin.request("GET", presentation)).status, 303);
  const shown = () => partyPresentation(admin, party.path);
  const { join, facts } = await shown();
  assert.equal(join?.link, origin + party.guest);
  assert.match(join.qr, /^data:image\/gif;base64,/u);
  assert.deepEqual(facts, ["1 answer received"]);
  for (const finish of ["0", "3", "4"]) {
    await guestPost(party.guest, { finish, word_bready: "1" }, randomPartyToken());
  }
  const provisional = (await admin.request("GET", party.guest, { headers })).body;
  assert.equal(casualPage(provisional).phase, "voting");
  assert.deepEqual(groupBar(provisional, "finish"), { count: 4, stops: [0, 3] });
  const polled = await admin.request("GET", party.guest + "?view=results", {
    headers: { ...headers, accept: "application/json" },
  });
  assert.equal(polled.status, 200);
  assert.deepEqual(JSON.parse(polled.body), casualPage(provisional));
  assert.equal((await shown()).comparison, null);
  assert.equal(casualPage((await admin.request("GET", party.guest)).body).comparison, undefined);
  assert.equal(
    casualPage((await admin.request("GET", party.guest + "?edit=1", { headers })).body).comparison,
    undefined,
  );

  await admin.post(party.path + "/end", {});
  const frozen = (await admin.request("GET", party.guest, { headers })).body;
  assert.deepEqual(groupBar(frozen, "finish"), { count: 4, stops: [0, 3] });
  assert.equal(casualPage(frozen).editHref, null);
  assert.match((await shown()).message ?? "", /host is reviewing the result/u);
  await admin.post(party.path + "/approve", { finish: "3" });
  assert.equal(repository.count(party.id), 0);
  const final = (await admin.request("GET", party.guest, { headers })).body;
  assert.deepEqual(groupBar(final, "finish"), { count: 4, stops: [3], spread: [2, 0, 0, 1, 1] });
  assert.deepEqual(casualPage(final).comparison?.group?.words, ["bready"]);
  const result = await shown();
  assert.deepEqual(resultBar(result, "Finish"), ["Off-dry"]);
  assert.ok(result.comparison?.bars.every(({ choice }) => choice === undefined));
  assert.equal(result.join, null);
  const badCookies = [
    headers.cookie.replace(/.$/u, (last) => (last === "A" ? "B" : "A")),
    headers.cookie.replace(token, randomPartyToken()),
    "tapboard_party=" + token,
  ];
  for (const cookie of badCookies) {
    const page = await admin.request("GET", party.guest, { headers: { cookie } });
    assert.match(page.body, /This tasting party has ended/u);
    assert.equal(casualPage(page.body).comparison, undefined);
  }

  const { tastingId } = repository.get(party.id)!;
  db.prepare("UPDATE beverage_tasting_axes SET stop = 4 WHERE tasting_id = ?").run(tastingId);
  assert.deepEqual(
    groupBar((await admin.request("GET", party.guest, { headers })).body, "finish")?.stops,
    [3],
  );
  db.prepare("UPDATE tasting_parties SET decided_at = ? WHERE id = ?").run(
    new Date(Date.now() - 30 * 86_400_000 - 1).toISOString(),
    party.id,
  );
  assert.match(
    (await admin.request("GET", party.guest, { headers })).body,
    /This tasting party has ended/u,
  );
});

void test("Mystery can close a live comparison and keeps both guest and presentation charts private", async (context) => {
  const { admin, tap, repository, start, startFields, guestPost } = await fixture(context);
  const mystery = "/admin/taps/" + tap.id + "/mystery";
  await admin.post(mystery, { enabled: "true" });
  assert.match(
    (await admin.refused(START, startFields("0", "0", "1"))).message,
    /show group results immediately/u,
  );
  await admin.post(mystery, { enabled: "true", revealSensory: "true" });
  const party = start("0", "0", "1");
  const token = randomPartyToken();
  const first = await guestPost(party.guest, { body: "1" }, token);
  const headers = withReceipt(token, first);
  for (let index = 0; index < 2; index++)
    await guestPost(party.guest, { body: "1" }, randomPartyToken());
  assert.deepEqual(groupBar((await admin.request("GET", party.guest, { headers })).body, "body"), {
    count: 3,
    stops: [1],
  });

  await admin.post(mystery, { enabled: "true", revealSensory: "false" });
  assert.equal(repository.get(party.id)?.endReason, "mystery");
  const closed = (await admin.request("GET", party.guest, { headers })).body;
  assert.equal(groupBar(closed, "body"), undefined);
  assert.doesNotMatch(closed, /Private-test Märzen|Fixture Oktoberfest/u);
  await admin.post(party.path + "/approve", {});
  const hidden = await admin.request("GET", party.guest, { headers });
  assert.equal(groupBar(hidden.body, "body"), undefined);
  assert.doesNotMatch(hidden.body, /Fixture Oktoberfest/u);
  assert.equal(hidden.headers["set-cookie"], undefined);
  const shown = await partyPresentation(admin, party.path);
  assert.equal(shown.comparison, null);
  assert.doesNotMatch(JSON.stringify(shown), /Fixture Oktoberfest/u);
  await admin.post(mystery, { enabled: "true", revealSensory: "true" });
  const approved = (await admin.request("GET", party.guest, { headers })).body;
  assert.equal(casualPage(approved).phase, "approved");
  assert.doesNotMatch(approved, /Fixture Oktoberfest/u);
});

void test("deleting a Fill preserves approved comparisons and the Fill’s Mystery restriction", async (context) => {
  for (const hideFlavor of [false, true]) {
    await context.test(
      hideFlavor ? "Mystery hides Flavor at deletion" : "ordinary Fill deletion",
      async (caseContext) => {
        const { admin, tap, fill, fills, repository, start, guestPost } =
          await fixture(caseContext);
        const party = start();
        const token = randomPartyToken();
        const first = await guestPost(party.guest, { body: "1" }, token);
        const headers = withReceipt(token, first);
        for (let index = 0; index < 2; index++)
          await guestPost(party.guest, { body: "1" }, randomPartyToken());
        await admin.post(party.path + "/end", {});
        assert.match(await admin.post(party.path + "/approve", {}), /Tasting%20approved/u);

        assert.deepEqual(
          groupBar((await admin.request("GET", party.guest, { headers })).body, "body")?.stops,
          [1],
        );
        assert.deepEqual(resultBar(await partyPresentation(admin, party.path), "Body"), ["Light"]);
        if (hideFlavor) {
          await admin.post("/admin/taps/" + tap.id + "/mystery", { enabled: "true" });
          assert.equal(
            groupBar((await admin.request("GET", party.guest, { headers })).body, "body"),
            undefined,
          );
        }
        await admin.post("/admin/fills/" + fill.id + "/kick", { confirmKick: "true" });
        fills.deleteFill(fill.id, {
          confirmation: fillDeletionConfirmationLabel(fills.getFill(fill.id)),
        });
        assert.equal(repository.get(party.id)?.fillId, null);
        const saved = (await admin.request("GET", party.guest, { headers })).body;
        const room = await partyPresentation(admin, party.path);
        if (hideFlavor) {
          assert.equal(groupBar(saved, "body"), undefined);
          assert.equal(room.comparison, null);
        } else {
          assert.deepEqual(groupBar(saved, "body")?.stops, [1]);
          assert.equal(
            casualPage(saved).comparison?.bars.find(({ label }) => label === "Body")?.choice,
            1,
          );
          assert.deepEqual(resultBar(room, "Body"), ["Light"]);
        }
        assert.doesNotMatch(saved, /Fixture Oktoberfest|Private-test Märzen/u);
        assert.doesNotMatch(JSON.stringify(room), /Fixture Oktoberfest|Private-test Märzen/u);
        assert.equal(groupBar((await admin.request("GET", party.guest)).body, "body"), undefined);
      },
    );
  }
});

void test("BJCP bands use only a matching public style and need explicit opt-in", async (context) => {
  const { admin, start, startFields, guestPost } = await fixture(context, "beer", "Märzen");
  for (const [predictions, identity] of [
    ["0", "1"],
    ["1", "0"],
  ] as const) {
    assert.match(
      (await admin.refused(START, startFields(predictions, identity, "0", "1"))).message,
      /requires engine predictions/u,
    );
  }
  const plain = start("1");
  assert.equal(
    casualPage((await admin.request("GET", plain.guest)).body).form?.bars.some((bar) => bar.style),
    false,
  );
  await admin.post(plain.path + "/end", {});
  const guided = start("1", "1", "0", "1");
  const page = casualPage((await admin.request("GET", guided.guest)).body);
  assert.ok(page.form?.bars.some((bar) => bar.style));
  assert.match(page.style?.source ?? "", /bjcp\.org\/style\/2021\/6\/6A\/marzen\//u);
  const token = randomPartyToken();
  const first = await guestPost(guided.guest, { body: "1" }, token);
  const headers = withReceipt(token, first);
  assert.ok(
    casualPage((await admin.request("GET", guided.guest, { headers })).body).comparison?.bars.some(
      (bar) => bar.style,
    ),
  );

  await admin.post(guided.path + "/end", {});
  await admin.post(guided.path + "/reject", { confirm: "1" });
  assert.match(
    (await admin.request("GET", guided.guest, { headers })).body,
    /This tasting party has ended/u,
  );
  assert.doesNotMatch(
    (await admin.request("GET", guided.guest, { headers })).body,
    /taste-range__segment|\/marzen\//u,
  );
});
