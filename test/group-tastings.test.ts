import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService, fillDeletionConfirmationLabel } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { HISTORY_BEERS } from "../src/features/simulation/history-beers.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { PublicStoryView } from "../src/shared/story/types.ts";
import type { GuestRefusal, GuestReply, TastingPage } from "../src/shared/web/party.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  judgingSession,
  tastingHost,
  tastingList,
  tastingScreen,
} from "./fixtures/events-views.ts";
import { publicBootstrap } from "./fixtures/public-bootstrap.ts";

const ORIGIN = "http://127.0.0.1:3000";
const START = "/api/admin/tasting-parties/actions/start";
const NAMES = ["Hidden Märzen", "Quiet Porter", "Orchard Cider", "Fourth Ale"] as const;

/** Four drinks on tap: two beers with a recipe and a style, a cider, and a beer with neither. */
async function taproom(context: TestContext) {
  const db = openDatabase(":memory:");
  const admin = await adminApp(context, db);
  const beverages = createBeverageService(db);
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const fills = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const kegs = createKegService(db);
  /** Puts a new keg of a beverage on a Tap of its own. */
  const pour = (beverageId: string, number: number) => {
    const keg = kegs.createKeg({ kegNumber: number, capacityMl: 19_000 });
    const fill = fills.createFill({ beverageId, kegId: keg.id });
    const tap = taps.createTap({ tapNumber: number });
    taps.assignFill(tap.id, { fillId: fill.id });
    return { fill, tap, key: `${beverageId}:${fill.id}` };
  };
  const drinks = NAMES.map((name, index) => {
    const sample = HISTORY_BEERS[index]!;
    const hasRecipe = index < 2;
    const { beverage } = beverages.createCustomBeverage({
      ...sample.profile,
      name,
      beverageType: index === 2 ? "cider" : "beer",
      style: ["Märzen", "American Porter", "New World Cider", "House ale"][index]!,
      abv: 6.1 + index,
    });
    if (hasRecipe)
      beverages.attachOfflineRecipeSnapshot(beverage.id, {
        sourceKey: beverage.id,
        recipeJson: sample.snapshotJson,
      });
    return { beverage, ...pour(beverage.id, index + 1) };
  });
  /** Starts a tasting with these drinks, by their place in NAMES. */
  const start = async (places: readonly number[], settings: Record<string, string> = {}) => {
    const id = randomUUID();
    const location = await admin.post(START, {
      id,
      beers: places.map((place) => drinks[place]!.key).join(","),
      identity: "1",
      group: "1",
      public: "1",
      ...settings,
    });
    const path = location.split("?")[0]!;
    const { guest } = await tastingHost(admin, path);
    return { id, path, link: new URL(guest!.link).pathname };
  };
  const mystery = (place: number, enabled: boolean, revealSensory = false) =>
    admin.post(`/admin/taps/${drinks[place]!.tap.id}/mystery`, {
      enabled: String(enabled),
      revealSensory: String(revealSensory),
    });
  return {
    db,
    admin,
    beverages,
    fills,
    pour,
    drinks,
    start,
    mystery,
    parties: new PartyRepository(db),
    tastings: new TastingRepository(db),
  };
}
type Admin = Awaited<ReturnType<typeof taproom>>["admin"];

/** A guest's phone, which keeps its cookies. */
function phone(admin: Admin, link: string, jar = new Map<string, string>()) {
  const keep = (headers: Record<string, unknown>) => {
    for (const cookie of [headers["set-cookie"] ?? []].flat() as string[]) {
      const [name, value] = cookie.split(";")[0]!.split("=") as [string, string];
      jar.set(name, value);
    }
  };
  const headers = () => ({ cookie: [...jar].map((pair) => pair.join("=")).join("; ") });
  const send = async (path: string, fields: Record<string, string>) => {
    const reply = await admin.request("POST", path, {
      headers: { ...headers(), origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(fields),
    });
    keep(reply.headers);
    return {
      status: reply.status,
      body: reply.body,
      json: JSON.parse(reply.body) as GuestReply & Partial<GuestRefusal>,
    };
  };
  const open = async (query = "") => {
    const reply = await admin.request("GET", link + query, { headers: headers() });
    keep(reply.headers);
    const { data } = publicBootstrap(reply.body);
    assert.ok(data.page === "tasting");
    return { page: data.party, body: reply.body };
  };
  return {
    jar,
    open,
    send: (action: string, fields: Record<string, string>) => send(`${link}/${action}`, fields),
    redeem: (recovery: string) => send("/party/recover", { recovery }),
    /** Sends the form of one beer, which is then what the phone shows. */
    async answer(
      beer: number,
      fields: Record<string, string>,
      id: string = randomUUID(),
    ): Promise<TastingPage> {
      const { json, status, body } = await send(`${link}/casual`, {
        id,
        beer: String(beer),
        ...fields,
      });
      assert.equal(status, 200, body);
      assert.ok("page" in json && json.page === "tasting");
      return json.party;
    },
  };
}

/** A guest who opens the link and answers each of these beers with the same step. */
async function visitor(admin: Admin, link: string, answers: Record<number, string>) {
  const guest = phone(admin, link);
  await guest.open();
  for (const [beer, body] of Object.entries(answers)) await guest.answer(Number(beer), { body });
  return guest;
}

void test("one link and one cookie open every beer, and a repeated submission answers once", async (context) => {
  const { admin, start, parties } = await taproom(context);
  const { path, link } = await start([0, 1, 2]);
  const code = link.split("/").at(-1)!;
  const guest = phone(admin, link);
  const { page } = await guest.open();
  assert.deepEqual(
    page.beers?.map(({ name, isAnswered }) => [name, isAnswered]),
    NAMES.slice(0, 3).map((name) => [name, false]),
  );
  assert.deepEqual([page.position, page.isKnown, page.comparison], [1, false, null]);
  // The first beer's draft keeps the key that `v3.0.0` gave it on the device.
  const draft = page.form?.draftKey ?? "";
  assert.match(draft, new RegExp(`^party:${code}:[0-9a-f]{20}:casual$`, "u"));
  assert.equal((await guest.open("?beer=2")).page.form?.draftKey, `${draft}:2`);

  const before = new Map(guest.jar);
  const id = randomUUID();
  const saved = await guest.answer(2, { body: "3", word_bready: "1" }, id);
  assert.deepEqual([saved.position, saved.form, saved.isKnown], [2, null, true]);
  assert.equal(saved.clearDraft, `${draft}:2`);
  assert.equal(saved.moveDrafts?.from, draft.replace(/casual$/u, ""));
  // The reply was lost, so the phone sends the same again with the cookies it had.
  const retry = await phone(admin, link, before).answer(2, { body: "3", word_bready: "1" }, id);
  assert.equal(retry.comparison?.bars.find(({ label }) => label === "Body")?.choice, 3);

  await guest.answer(1, { body: "1" });
  await guest.answer(1, { body: "2" });
  const next = (await guest.open()).page;
  assert.deepEqual([next.position, next.form?.bars.length], [3, 3], "the beer that comes next");
  await visitor(admin, link, { 2: "1" });
  const host = await tastingHost(admin, path);
  assert.deepEqual([host.guests, host.beers.map(({ count }) => count)], [2, [1, 2, 0]]);
  const first = parties.byLink(code)[0]!;
  assert.deepEqual(parties.answers(first.id), [{ stops: { body: 2 }, words: null }]);

  const other = await guest.send("casual", { id: randomUUID(), beer: "4", body: "1" });
  assert.equal(other.status, 404);
  const axis = await guest.send("casual", { id: randomUUID(), beer: "3", roast: "1" });
  assert.equal(axis.status, 400, "a cider has no roast bar");
});

void test("a recovery link, New participant and revoking act on all beers of that guest", async (context) => {
  const { admin, start } = await taproom(context);
  const { path, link } = await start([0, 1, 2]);
  const guest = await visitor(admin, link, { 2: "1", 3: "2" });
  const issue = async () => {
    const { json } = await guest.send("recovery-link", { confirm: "1" });
    assert.ok("page" in json && json.page === "recovery");
    return json.party.recoveryLink!.split("#")[1]!;
  };
  const older = await issue();
  const newer = await issue();
  const tablet = phone(admin, link);
  assert.equal((await tablet.redeem(older)).status, 404, "only the newest link works");
  assert.equal((await tablet.redeem(newer)).status, 200);
  const answered = async (device: typeof guest) =>
    (await device.open()).page.beers?.map(({ isAnswered }) => isAnswered);
  assert.deepEqual(await answered(tablet), [false, true, true]);
  assert.equal((await guest.open()).page.blocked, true, "the answers moved to the other device");
  await tablet.answer(1, { body: "4" });
  assert.equal((await tastingHost(admin, path)).guests, 1);

  // Someone else uses the same device.
  await tablet.send("switch", { confirm: "1" });
  assert.deepEqual(await answered(tablet), [false, false, false]);
  await tablet.answer(2, { body: "0" });
  assert.equal((await tastingHost(admin, path)).guests, 2);

  const { participants, status } = await judgingSession(admin, path);
  assert.equal(participants.length, 2);
  const [second] = participants.slice(-1);
  await admin.post(`/api${path}/judging/actions/control`, {
    act: "revoke",
    participant: second!.id,
    confirm: "1",
    expectedVersion: String(status.version),
  });
  const { page, body } = await tablet.open("?beer=3");
  assert.deepEqual(page, { title: "Tasting", blocked: true });
  assert.doesNotMatch(body, /Quiet Porter|Orchard Cider/u);
  assert.equal(
    (await tablet.send("casual", { id: randomUUID(), beer: "3", body: "1" })).status,
    409,
  );
  const { beers } = await tastingHost(admin, path);
  assert.deepEqual(
    beers.map(({ count }) => count),
    [1, 2, 1],
    "the answers of a guest without access still count",
  );
});

void test("Mystery hides one beer everywhere while the others go on, also when it is switched on later", async (context) => {
  const { admin, start, mystery } = await taproom(context);
  const { path, link } = await start([0, 1], { predictions: "1", bjcp: "1" });
  const guest = await visitor(admin, link, { 1: "1", 2: "1" });
  const shown = (await guest.open("?beer=2")).page;
  assert.equal(shown.title, "Quiet Porter");
  assert.ok(shown.style && shown.comparison?.group);

  await mystery(1, true);
  const secret = /Quiet Porter|American Porter|20A|7\.1% ABV/u;
  const fresh = phone(admin, link);
  for (const { page } of [await guest.open("?beer=2"), await fresh.open("?beer=2")]) {
    assert.doesNotMatch(JSON.stringify(page), secret);
    assert.equal(page.title, "Beer 2");
    assert.deepEqual([page.facts, page.style, page.isLive], [null, null, false]);
    assert.deepEqual(
      page.beers?.map(({ name, glass, isOpen }) => [name, !!glass, isOpen]),
      [
        ["Hidden Märzen", true, true],
        [null, false, true],
      ],
    );
    for (const bar of [...(page.form?.bars ?? []), ...(page.comparison?.bars ?? [])])
      assert.equal(bar.style, undefined);
    assert.ok(!page.form?.bars.some((bar) => bar.shown !== undefined));
    assert.deepEqual(page.form?.tinted ?? [], []);
    assert.equal(page.comparison?.group ?? null, null);
  }
  const screen = await tastingScreen(admin, path, 2);
  assert.doesNotMatch(JSON.stringify(screen), secret);
  assert.equal(screen.comparison.group, null);
  const first = (await guest.open("?beer=1")).page;
  assert.ok(first.style && first.comparison?.group?.bars.body);

  // Its flavor can be told while its name stays hidden. A style would give it away.
  await mystery(1, true, true);
  const { page } = await guest.open("?beer=2");
  assert.doesNotMatch(JSON.stringify(page), secret);
  assert.deepEqual([page.style, page.comparison?.group?.bars.body?.count], [null, 1]);
  await mystery(1, false);
  assert.equal((await guest.open("?beer=2")).page.title, "Quiet Porter");
});

void test("a deleted keg leaves its beer as hidden as it was", async (context) => {
  const { admin, drinks, fills, start, mystery } = await taproom(context);
  const remove = (place: number) => {
    const { id } = drinks[place]!.fill;
    void fills.kickFill(id, { reason: "kicked" });
    const confirmation = fillDeletionConfirmationLabel(fills.getFill(id));
    fills.deleteFill(id, { confirmation });
  };
  // One is no Mystery any more, and the other became one during the tasting.
  await mystery(0, true, true);
  const { path, link } = await start([0, 1]);
  const guest = await visitor(admin, link, { 1: "1", 2: "1" });
  await mystery(0, false);
  await mystery(1, true, true);
  remove(0);
  remove(1);
  assert.equal((await guest.open("?beer=1")).page.title, "Hidden Märzen");
  const { page } = await guest.open("?beer=2");
  assert.equal(page.title, "Beer 2");
  assert.doesNotMatch(JSON.stringify(page), /Quiet Porter|American Porter/u);
  assert.equal((await tastingScreen(admin, path, 2)).title, "Beer 2");
});

void test("a phone gets the group's answers for a beer only after its own", async (context) => {
  const { admin, start } = await taproom(context);
  const { link, path } = await start([0, 1]);
  await visitor(admin, link, { 1: "4", 2: "4" });
  const guest = phone(admin, link);
  for (const beer of [1, 2]) {
    const { page, body } = await guest.open(`?beer=${beer}`);
    assert.equal(page.comparison, null);
    assert.doesNotMatch(body, /"average"|"group"/u);
  }
  const own = await guest.answer(1, { body: "1" });
  assert.deepEqual(own.comparison?.group?.bars.body, { stops: [1, 4], count: 2, average: 2.5 });
  assert.doesNotMatch((await guest.open("?beer=2")).body, /"average"|"group"/u);
  assert.doesNotMatch((await guest.open("?beer=1&edit=1")).body, /"average"|"group"/u);

  // Off, a saved answer shows alone, here and on the big screen.
  await admin.post(`${path}/settings`, { group: "0" });
  const { page } = await guest.open("?beer=1");
  assert.deepEqual([page.comparison?.group, page.isLive], [null, false]);
  assert.equal((await tastingScreen(admin, path, 1)).comparison.group, null);
});

void test("names and details stay hidden while the host hides them, in the page's data too", async (context) => {
  const { admin, start } = await taproom(context);
  const { link, path } = await start([0, 1], { identity: "0" });
  const { page, body } = await phone(admin, link).open();
  assert.equal(page.title, "Beer 1");
  assert.doesNotMatch(body, /Hidden Märzen|Quiet Porter|% ABV/u);
  assert.doesNotMatch(
    JSON.stringify(await tastingScreen(admin, path)),
    /Hidden Märzen|Quiet Porter|% ABV/u,
  );
  await admin.post(`${path}/settings`, { identity: "1" });
  assert.equal((await phone(admin, link).open()).page.title, "Hidden Märzen");
});

void test("hints or a range that were on once stay with the result after they are switched off", async (context) => {
  const { admin, start, drinks, tastings } = await taproom(context);
  const { beverage } = drinks[0]!;
  for (const [switched, answer, isStyleGuided] of [
    [null, "blind", undefined],
    ["predictions", "tapped", undefined],
    ["bjcp", "tapped", true],
  ] as const) {
    const { link, path } = await start([0]);
    if (switched) {
      await admin.post(`${path}/settings`, { [switched]: "1" });
      await admin.post(`${path}/settings`, { [switched]: "0" });
      const { settings } = await tastingHost(admin, path);
      assert.equal(settings[switched], false);
    }
    await visitor(admin, link, { 1: "1" });
    await admin.post(`${path}/end`, {});
    const { status } = await tastingHost(admin, path);
    await admin.post(`${path}/save`, { expectedVersion: String(status.version) });
    const row = tastings.latest(beverage.id)?.axes.body;
    assert.deepEqual([row?.answer, row?.styleGuided], [answer, isStyleGuided], String(switched));
  }
});

void test("the results of all beers are saved together or not at all", async (context) => {
  const { admin, start, drinks, tastings, parties } = await taproom(context);
  const { link, path } = await start([0, 1, 2, 3]);
  let guest: Awaited<ReturnType<typeof visitor>> | undefined;
  // The first two beers end in a tie. Nobody tastes the fourth.
  for (const [first, second, third] of [
    ["0", "1", "2"],
    ["3", "4", "2"],
  ] as const)
    guest = await visitor(admin, link, { 1: first, 2: second, 3: third });
  const save = (fields: Record<string, string>) => admin.refused(`${path}/save`, fields);
  assert.match((await save({ expectedVersion: "0" })).message, /End the tasting first/u);
  await admin.post(`${path}/end`, {});

  // The second beer was tasted again after this tasting ended.
  const newer = randomUUID();
  const later = new Date(Date.now() + 60_000).toISOString();
  tastings.write({
    id: newer,
    beverageId: drinks[1]!.beverage.id,
    fillId: null,
    tastedAt: later,
    updatedAt: later,
    isPublic: true,
    axes: { body: { stop: 0, answer: "blind", recipeStop: null } },
    words: [],
    wordsAnswer: null,
    stillGreen: false,
    note: null,
  });
  const { check, status } = await tastingHost(admin, path);
  const bodyOf = (place: number) => check!.beers[place]!.bars.find(({ key }) => key === "body")!;
  assert.deepEqual([bodyOf(0).steps, bodyOf(0).step], [[0, 1, 2, 3], 1]);
  assert.deepEqual([bodyOf(1).steps, bodyOf(1).step], [[1, 2, 3, 4], 2]);
  assert.equal(check?.beers[1]?.newerTasting, newer);
  const expectedVersion = String(status.version);
  assert.match((await save({ expectedVersion })).message, /newer tasting/u);
  assert.match((await save({ expectedVersion, "1.body": "4", "2.newer": newer })).message, /step/u);
  assert.match((await save({ expectedVersion, "3.left": "1" })).message, /newer tasting/u);
  await save({ expectedVersion, "5.left": "1" });
  assert.equal(tastings.count(), 1, "nothing was saved for any beer");
  assert.equal((await tastingHost(admin, path)).check?.canSave, true);

  const choices = {
    expectedVersion,
    "1.body": "3",
    "2.newer": newer,
    "2.green": "1",
    "3.left": "1",
  };
  await admin.post(`${path}/save`, choices);
  // Another host who still has the page open can't change it.
  assert.equal((await save({ ...choices, "1.body": "0" })).status, 409);
  const [first, second, third, fourth] = parties.byLink(link.split("/").at(-1)!);
  const saved = (party: typeof first) => tastings.get(party!.tastingId!);
  assert.equal(saved(first)?.axes.body?.stop, 3);
  assert.deepEqual(
    [saved(second)?.axes.body?.stop, saved(second)?.stillGreen],
    [2, true],
    "an untouched tie takes the step closest to the average",
  );
  assert.deepEqual([third?.decision, third?.tastingId], ["rejected", null]);
  assert.equal(fourth?.decision, null);
  const after = await tastingHost(admin, path);
  assert.equal(after.check?.canSave, false);
  // Nobody waits for the result of a beer that was left out.
  const dropped = (await guest!.open("?beer=3")).page;
  assert.deepEqual([dropped.phase, dropped.comparison?.group], ["dropped", null]);
  assert.match((await tastingScreen(admin, path, 3)).message ?? "", /No result was saved/u);
  assert.deepEqual(
    (await tastingList(admin, "/admin/tastings/history")).tastings.map(({ href }) => href),
    [path],
  );
});

void test("two kegs of one beverage are saved together, whichever ended first", async (context) => {
  const { admin, drinks, pour, start, tastings } = await taproom(context);
  const { beverage } = drinks[0]!;
  const second = { beverage, ...pour(beverage.id, 5) };
  drinks.push(second);
  const { link, path } = await start([0, 4]);
  await visitor(admin, link, { 1: "1", 2: "3" });
  await admin.post(`/admin/taps/${second.tap.id}/unassign`, {});
  await delay(5);
  await admin.post(`${path}/end`, {});
  const { status } = await tastingHost(admin, path);
  await admin.post(`${path}/save`, { expectedVersion: String(status.version) });
  assert.equal(tastings.count(), 2);
  assert.equal(tastings.latest(beverage.id, true)?.fillId, drinks[0]!.fill.id);
});

void test("a result that isn't public stays off the Story, and its guests still see it", async (context) => {
  const { admin, start, drinks } = await taproom(context);
  const story = async () => {
    const view = await admin.request("GET", `/api/public/taps/${drinks[0]!.tap.id}/story`);
    return (JSON.parse(view.body) as PublicStoryView).flavorProfile;
  };
  const before = await story();
  for (const isPublic of ["0", "1"]) {
    const { link, path } = await start([0], { public: isPublic });
    const guest = await visitor(admin, link, { 1: "0" });
    await admin.post(`${path}/end`, {});
    const { status } = await tastingHost(admin, path);
    await admin.post(`${path}/save`, { expectedVersion: String(status.version) });
    const { page } = await guest.open();
    assert.deepEqual([page.phase, page.comparison?.group?.bars.body?.stops], ["approved", [0]]);
    if (isPublic === "0") assert.deepEqual(await story(), before);
    else assert.equal((await story())?.axes.find(({ key }) => key === "body")?.stop, 0);
  }
});

void test("a tasting starts with all its beers or with none", async (context) => {
  const { admin, drinks, start, parties } = await taproom(context);
  await start([1]);
  const keys = (places: readonly number[]) => places.map((place) => drinks[place]!.key).join(",");
  const refused = (beers: string) => admin.refused(START, { id: randomUUID(), beers });
  assert.match(
    (await refused(keys([0, 1]))).message,
    /Quiet Porter is already in an open tasting/u,
  );
  assert.deepEqual(parties.list(drinks[0]!.beverage.id), []);
  assert.match((await refused("")).fields?.beers ?? "", /Choose at least one/u);
  const many = Array.from({ length: 13 }, () => randomUUID()).join(",");
  assert.match((await refused(many)).fields?.beers ?? "", /Choose at most 12/u);
  await refused(`${drinks[0]!.beverage.id}:${drinks[2]!.fill.id}`);
});

void test("a keg that leaves its tap closes only its own beer, and deleting a beer keeps the rest", async (context) => {
  const { admin, drinks, start, beverages } = await taproom(context);
  const { path, link } = await start([0, 1]);
  const guest = await visitor(admin, link, { 1: "1", 2: "2" });
  await admin.post(`/admin/taps/${drinks[0]!.tap.id}/unassign`, {});
  const { page } = await guest.open("?beer=2");
  assert.deepEqual(
    page.beers?.map(({ isOpen }) => isOpen),
    [false, true],
  );
  assert.equal((await guest.answer(2, { body: "3" })).position, 2);
  assert.equal(
    (await guest.send("casual", { id: randomUUID(), beer: "1", body: "3" })).status,
    409,
  );
  const host = await tastingHost(admin, path);
  assert.equal(host.status.open, true);
  assert.match(host.beers[0]?.note ?? "", /taken off tap/u);

  beverages.deleteBeverage(drinks[0]!.beverage.id, { confirmationName: NAMES[0] });
  const rest = (await guest.open()).page;
  assert.deepEqual(
    rest.beers?.map(({ position, name, isAnswered }) => [position, name, isAnswered]),
    [[2, "Quiet Porter", true]],
  );
  const [left] = (await tastingList(admin, "/admin/tastings")).tastings;
  assert.equal(left?.title, "Quiet Porter");
  await admin.post(`${left.href}/end`, {});
  assert.equal((await tastingHost(admin, left.href)).check?.beers.length, 1);
});
