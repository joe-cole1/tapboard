import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../src/features/display/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { TapWarService } from "../src/features/tap-wars/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { combineWithCasual } from "./fixtures/combined-party.ts";
import {
  eventList,
  eventsViewPath,
  mysteryTaps,
  partyPage,
  partyPresentation,
  partyStart,
  soloSheet,
  soloStart,
  tapWars,
} from "./fixtures/events-views.ts";

function services() {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database);
  const taps = createTapService(database);
  let kegNumber = 0;
  const fill = (name: string) =>
    fills.createFill({
      beverageId: beverages.createCustomBeverage({ name }).beverage.id,
      kegId: kegs.createKeg({ kegNumber: ++kegNumber, capacityMl: 19_000 }).id,
    });
  const onTap = (tapNumber: number, name: string) => {
    const tap = taps.createTap({ tapNumber });
    const beer = fill(name);
    return { tap, beer, assignment: taps.assignFill(tap.id, { fillId: beer.id }).assignment };
  };
  return { database, fills, taps, fill, onTap };
}

void test("a retried Tap War action runs once, and a war that lost its keg can't resume", async (context) => {
  const { database, taps, onTap } = services();
  const amber = onTap(1, "Amber");
  const lager = onTap(2, "Lager");
  const admin = await adminApp(context, database);
  const wars = new TapWarService(database);
  const start = () =>
    admin.api(
      "POST",
      "/api/admin/tap-wars/actions/start",
      {
        competitor1AssignmentId: amber.assignment.id,
        competitor2AssignmentId: lager.assignment.id,
      },
      { "idempotency-key": key },
    );
  let key = randomUUID() as string;
  const started = await start();
  assert.equal(started.status, 200);
  assert.deepEqual(JSON.parse(started.body), {
    path: "/admin/tap-wars",
    notice: "Tap War started.",
  });
  // The reply was lost, so the page sends the same action again.
  assert.deepEqual(await start(), started);
  key = randomUUID();
  const second = await start();
  assert.equal(second.status, 409);
  assert.match(second.body, /Finish or resume the current Tap War first/u);

  const war = wars.getCurrentUnfinished()!;
  const action = (name: string, headers = {}) =>
    admin.api("POST", `/api/admin/tap-wars/${war.id}/actions/${name}`, {}, headers);
  assert.equal(
    (await action("stop", { "idempotency-key": "not-a-key" })).status,
    400,
    "every action needs a key",
  );
  taps.unassign(amber.tap.id);
  wars.reconcileEligibility();
  const paused = await tapWars(admin);
  assert.equal(paused.current?.status, "paused");
  assert.equal(paused.canResume, false);
  assert.equal(paused.mystery?.blockedTapNumber, 1);
  assert.equal(
    paused.current.competitors[0]?.unavailableReason,
    "It has a different Filled Keg now.",
  );
  assert.equal((await action("resume")).status, 409);
  assert.equal((await action("mystery")).status, 400);

  const stop = { "idempotency-key": randomUUID() };
  const stopped = await action("stop", stop);
  assert.equal(stopped.status, 200);
  assert.deepEqual(await action("stop", stop), stopped);
  assert.equal((await action("stop")).status, 409, "a new action sees that it already ended");
  const done = await tapWars(admin);
  assert.equal(done.current, null);
  assert.equal(done.published?.id, war.id);
  assert.equal(done.history.length, 1);
  assert.equal((await action("dismiss")).status, 200);
  assert.equal((await tapWars(admin)).published, null);
});

void test("Mystery Taps lists each keg guests can meet and saves at the Filled Keg", async (context) => {
  const { database, fills, taps, fill, onTap } = services();
  const waiting = fill("Waiting Wit");
  const next = fill("Next Neipa");
  fills.markOnDeck(next.id);
  const porter = onTap(4, "Tap Porter");
  const kicked = fill("Kicked Kolsch");
  await fills.kickFill(kicked.id, {});
  const admin = await adminApp(context, database);

  const before = await mysteryTaps(admin);
  assert.equal(before.mysteryCount, 0);
  assert.deepEqual(
    before.kegs.map(({ name, where, guestsSee }) => [name, where, guestsSee]),
    [
      ["Tap Porter — Keg 3", "Tap 4", "Tap Porter"],
      ["Next Neipa — Keg 2", "On Deck", "Next Neipa"],
      ["Waiting Wit — Keg 1", "Available", "Nothing yet"],
    ],
  );
  for (const id of [porter.beer.id, next.id, waiting.id]) {
    const { updatedAt } = fills.getFill(id);
    const saved = await admin.api("POST", `/api/admin/fills/${id}/actions/mystery`, {
      updatedAt,
      mystery: "true",
    });
    assert.equal(saved.status, 200, saved.body);
  }
  const after = await mysteryTaps(admin);
  assert.equal(after.mysteryCount, 3);
  assert.deepEqual(
    after.kegs.map(({ guestsSee, revealHref }) => [guestsSee, revealHref]),
    [
      ["Mystery Tap", `/admin/taps/${porter.tap.id}#mystery-heading`],
      ["Mystery beer", null],
      ["Nothing yet", null],
    ],
  );
  assert.equal(taps.getAssignmentMystery(porter.tap.id).enabled, true);
  const { updatedAt } = fills.getFill(waiting.id);
  fills.markOnDeck(waiting.id, { now: () => new Date(Date.now() + 60_000) });
  const stale = await admin.api("POST", `/api/admin/fills/${waiting.id}/actions/mystery`, {
    updatedAt,
    mystery: "false",
  });
  assert.equal(stale.status, 409);
});

void test("Tastings and BJCP Judging list their own parties, and an older party in both", async (context) => {
  const { database, onTap } = services();
  const porter = onTap(1, "List Porter");
  const lager = onTap(2, "List Lager");
  const display = createDisplaySettingsService(database);
  const { revision, updatedAt: _, ...settings } = display.getSettings();
  display.updateSettings({ ...settings, expectedRevision: revision, timeZone: "Pacific/Auckland" });
  const admin = await adminApp(context, database);
  const start = async (beer: typeof porter, fields: Record<string, string>) => {
    const location = await admin.post("/api/admin/tasting-parties/actions/start", {
      id: randomUUID(),
      beverage: beer.beer.beverageId,
      fill: beer.beer.id,
      ...fields,
    });
    return /tasting-parties\/([^/?]+)/u.exec(location)![1]!;
  };
  const judged = { structured: "1", format: "beer", styleId: "18B", serving: "Draft" };
  const tasting = await start(porter, { identity: "1" });
  // The same keg can be judged while guests taste it.
  const session = await start(porter, judged);
  const older = await start(lager, judged);
  combineWithCasual(database, older);

  const ids = async (path: string) => {
    const { parties, solo } = await eventList(admin, path);
    return [...(parties ?? []), ...(solo ?? [])].map(({ id }) => id).sort();
  };
  assert.deepEqual(await ids("/admin/tastings"), [tasting, older].sort());
  assert.deepEqual(await ids("/admin/judging"), [session, older].sort());
  assert.deepEqual(await ids("/admin/tastings/history"), []);
  const open = (await eventList(admin, "/admin/judging")).parties!.find(
    ({ id }) => id === session,
  )!;
  assert.deepEqual(
    [open.name, open.badge.label, open.result, open.href, open.presentationHref],
    [
      "List Porter",
      "Scoring open",
      null,
      `/admin/tasting-parties/${session}/judging`,
      `/admin/tasting-parties/${session}/presentation`,
    ],
  );

  for (const id of [tasting, session, older])
    await admin.post(`/admin/tasting-parties/${id}/end`, {});
  assert.deepEqual(await ids("/admin/tastings"), []);
  assert.deepEqual(await ids("/admin/judging"), []);
  // Without an answer, the older party was only ever judging.
  assert.deepEqual(await ids("/admin/tastings/history"), [tasting]);
  assert.deepEqual(await ids("/admin/judging/history"), [session, older].sort());

  // The filter uses the household's date: this start is already the next day in Auckland.
  database
    .prepare("UPDATE tasting_parties SET started_at = ? WHERE id = ?")
    .run("2026-06-10T20:00:00.000Z", session);
  const on = (date: string) => ids(`/admin/judging/history?from=${date}&through=${date}`);
  assert.deepEqual(await on("2026-06-10"), []);
  assert.deepEqual(await on("2026-06-11"), [session]);
  assert.deepEqual(await ids("/admin/judging/history?type=solo"), []);
  assert.deepEqual(await ids("/admin/judging/history?status=rejected"), []);
  assert.deepEqual(await ids(`/admin/judging/history?beverage=${lager.beer.beverageId}`), [older]);
  const { filter } = await eventList(admin, "/admin/judging/history?type=party&from=2026-06-11");
  assert.equal(filter?.clearHref, "/admin/judging/history");
  assert.deepEqual(
    filter?.dates.map(({ value }) => value),
    ["2026-06-11", ""],
  );

  // Addresses from before lead to what they opened.
  const beverage = porter.beer.beverageId;
  for (const [from, to] of [
    ["/admin/tastings/solo", "/admin/judging/solo"],
    [
      "/admin/tastings/history?type=solo&from=2026-06-11",
      "/admin/judging/history?type=solo&from=2026-06-11",
    ],
    [
      `/admin/tastings?beverage=${beverage}&start=party`,
      `/admin/tasting-parties?beverage=${beverage}`,
    ],
    ["/admin/tasting-parties", "/admin/tastings"],
    ["/admin/tasting-parties?structured=1", "/admin/judging"],
    [`/admin/tastings/solo?beverage=${beverage}&start=solo`, `/admin/beverages/${beverage}/taste`],
  ] as const)
    assert.deepEqual(JSON.parse(await admin.get(eventsViewPath(from)!)), { moved: to });
});

const sheetFields = (overall = "8"): Record<string, string> => ({
  displayName: "Solo Judge",
  email: "solo-judge@example.test",
  bjcpId: "SOLO42",
  "score.aroma": "9",
  "score.appearance": "3",
  "score.flavor": "16",
  "score.mouthfeel": "4",
  "score.overall": overall,
  "observation.overall": "Balanced finish.",
});

void test("a solo scoresheet records its keg at the first save, keeps revisions, and explains a stale save", async (context) => {
  const { database, onTap } = services();
  const porter = onTap(1, "Solo Porter").beer;
  const lager = onTap(2, "Solo Lager").beer;
  const admin = await adminApp(context, database);
  const beverage = porter.beverageId;

  const { fillId, setup, editor } = await soloStart(admin, `beverage=${beverage}&format=beer`);
  assert.equal(fillId, porter.id);
  assert.equal(setup.format, "beer");
  const chosen = await soloStart(admin, `beverage=${beverage}&format=mead&styleId=M1A`);
  assert.equal(chosen.setup.style?.id, "M1A");
  assert.equal(chosen.editor?.scoring.categories.length, 4);
  // An untyped drink suggests no style, so there is no sheet yet.
  assert.equal(editor, null);

  const id = randomUUID();
  const save = (fields: Record<string, string>, key = randomUUID() as string) =>
    admin.api("POST", `/api/admin/tastings/solo/${id}/actions/save`, fields, {
      "idempotency-key": key,
    });
  const first = {
    beverage,
    fill: porter.id,
    format: "beer",
    styleId: "18B",
    serving: "Draft",
    entryNumber: "7",
    submissionId: randomUUID() as string,
    expectedRevision: "0",
    ...sheetFields(),
  };
  const refused = async (fields: Record<string, string>) => (await save(fields)).status;
  assert.equal(await refused({ ...first, fill: lager.id }), 400);
  assert.equal(await refused({ ...first, "score.aroma": "13" }), 400);
  const tooMany = Object.fromEntries(Array.from({ length: 151 }, (_, index) => [`x${index}`, "1"]));
  assert.equal(await refused({ ...first, ...tooMany }), 400);
  assert.equal((await eventList(admin, "/admin/judging/solo")).solo?.length, 0);

  // The longest sheet is well over the usual limit of a JSON body.
  const long = {
    ...first,
    "observation.aroma": "A".repeat(4000),
    "observation.flavor": "ü".repeat(4000),
  };
  const second = {
    ...long,
    "observation.mouthfeel": "M".repeat(4000),
    "observation.appearance": "P".repeat(4000),
  };
  const key = randomUUID();
  const saved = await save(second, key);
  assert.equal(saved.status, 200, saved.body);
  assert.deepEqual(JSON.parse(saved.body), {
    path: `/admin/tastings/solo/${id}`,
    notice: "Evaluation saved.",
  });
  // The answer was lost: the page repeats the request, or the judge submits again after a reload.
  assert.deepEqual(await save(second, key), saved);
  assert.equal((await save(second)).status, 200);
  const view = await soloSheet(admin, id);
  assert.deepEqual(
    [view.history, view.editor.revision, view.editor.total, view.beverage.name],
    [[{ revision: 1, total: 40 }], 1, 40, "Solo Porter"],
  );
  assert.deepEqual(view.context.slice(1, 3), [
    ["Filled Keg", "Keg 1"],
    ["Tap", "Tap 1"],
  ]);
  assert.deepEqual(
    JSON.parse(
      await admin.get(
        eventsViewPath(`/admin/tastings/solo/start?beverage=${beverage}&evaluation=${id}`)!,
      ),
    ),
    { moved: `/admin/tastings/solo/${id}` },
  );

  const edit = { beverage, submissionId: randomUUID(), expectedRevision: "1", ...sheetFields("5") };
  assert.equal((await save(edit)).status, 200);
  // Another device still shows revision 1.
  const stale = await save({ ...edit, submissionId: randomUUID(), ...sheetFields("10") });
  assert.equal(stale.status, 409);
  const { error } = JSON.parse(stale.body) as {
    error: { revision: number; current: { total: number } };
  };
  assert.deepEqual([error.revision, error.current.total], [2, 37]);

  const older = await soloSheet(admin, id, "?revision=1");
  assert.deepEqual([older.older?.revision, older.older?.total, older.editor.total], [1, 40, 37]);
  // The page names the judge. What identifies them further is only on a print that asks for it.
  for (const text of [JSON.stringify([view, older]), stale.body]) {
    assert.doesNotMatch(text, /solo-judge@example\.test|SOLO42/u);
  }
  assert.match(
    await admin.get(`/admin/tastings/solo/${id}/print?email=1`),
    /solo-judge@example\.test/u,
  );
  // A page from before the update still posts its form.
  const posted = await admin.postForm(`/admin/tastings/solo/${id}`, {
    ...edit,
    submissionId: randomUUID(),
    expectedRevision: "2",
    ...sheetFields("1"),
  });
  assert.equal(posted, `/admin/tastings/solo/${id}?notice=Evaluation%20saved.`);
  assert.equal((await soloSheet(admin, id)).editor.total, 33);
});

void test("a solo scoresheet asks which Tap poured it, and outlives its Filled Keg", async (context) => {
  const { database, fills, taps, fill, onTap } = services();
  const first = onTap(1, "Twice Tapped");
  const beverage = first.beer.beverageId;
  const second = fills.createFill({
    beverageId: beverage,
    kegId: createKegService(database).createKeg({ kegNumber: 40, capacityMl: 19_000 }).id,
  });
  taps.assignFill(taps.createTap({ tapNumber: 4 }).id, { fillId: second.id });
  const other = fill("Another Beer");
  const admin = await adminApp(context, database);
  const query = `beverage=${beverage}&format=beer&styleId=18B`;
  const asked = await soloStart(admin, query);
  assert.equal(asked.fillId, "");
  assert.deepEqual(asked.kegs, [
    { fillId: first.beer.id, label: "Tap 1" },
    { fillId: second.id, label: "Tap 4" },
  ]);
  assert.equal((await soloStart(admin, `${query}&fill=${second.id}`)).fillId, second.id);

  const save = (fill: string) => {
    const id = randomUUID();
    const fields = {
      beverage,
      fill,
      format: "beer",
      styleId: "18B",
      serving: "Draft",
      submissionId: randomUUID() as string,
      expectedRevision: "0",
      ...sheetFields(),
    };
    return admin
      .api("POST", `/api/admin/tastings/solo/${id}/actions/save`, fields, {
        "idempotency-key": randomUUID(),
      })
      .then(async ({ status }) => ({
        status,
        view: status === 200 ? await soloSheet(admin, id) : null,
        submissionId: fields.submissionId,
      }));
  };
  const onFour = await save(second.id);
  assert.ok(onFour.view!.context.some(([label, value]) => label === "Tap" && value === "Tap 4"));
  // The page can tell a save whose answer was lost from one that never arrived.
  assert.deepEqual(onFour.view!.saves, [onFour.submissionId]);

  await fills.kickFill(second.id, {});
  fills.deleteFill(second.id, { confirmation: "Twice Tapped — Keg 40" });
  assert.equal((await soloStart(admin, `${query}&fill=${second.id}`)).fillId, "");
  const late = await save(second.id);
  assert.equal(late.status, 200);
  assert.ok(late.view!.context.every(([label]) => label !== "Tap" && label !== "Filled Keg"));
  assert.equal((await save(other.id)).status, 400);
});

void test("a party starts, closes and is approved once, however often it is asked", async (context) => {
  const { database, onTap } = services();
  const porter = onTap(1, "Party Porter");
  const admin = await adminApp(context, database);
  const beverage = porter.beer.beverageId;
  const act = (path: string, body: Record<string, string>, key: string = randomUUID()) =>
    admin.api("POST", `/api/admin/tasting-parties${path}`, body, { "idempotency-key": key });
  const twice = async (path: string, body: Record<string, string>) => {
    const key = randomUUID();
    const reply = await act(path, body, key);
    assert.deepEqual(await act(path, body, key), reply);
    assert.equal(reply.status, 200, reply.body);
    return JSON.parse(reply.body) as { path: string; notice: string };
  };

  // The switches of the Preact form send "true", or nothing.
  const fields = { beverage, fill: porter.beer.id, retention: "timed" };
  const refused = await act("/actions/start", {
    ...fields,
    id: randomUUID(),
    retentionDays: "0",
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body, /"fields":\{"retentionDays"/u);
  const started = await twice("/actions/start", {
    ...fields,
    id: randomUUID(),
    identity: "true",
    group: "true",
    retentionDays: "30",
  });
  const path = started.path;
  assert.equal(started.notice, "Tasting party started.");
  const party = await partyPage(admin, path);
  assert.deepEqual(party.settings, [
    "Engine predictions hidden",
    "Name shown",
    "Group comparison shown after submission",
  ]);
  assert.equal(party.review, null);
  assert.equal(party.badge.label, "Voting open");
  const setup = await partyStart(admin, beverage);
  assert.equal(setup.servings[0]?.openHref, path);
  assert.deepEqual(
    setup.parties.map(({ href }) => href),
    [path],
  );
  assert.equal((await partyStart(admin, `${beverage}&structured=1`)).servings[0]?.openHref, null);
  const second = await act("/actions/start", { ...fields, id: randomUUID(), retentionDays: "30" });
  assert.equal(second.status, 409);
  assert.match(second.body, /already has/u);

  const id = path.split("/").at(-1)!;
  const { code } = new PartyRepository(database).get(id)!;
  for (let index = 0; index < 3; index++) {
    const page = await admin.request("GET", `/party/${code}`);
    const cookies = [page.headers["set-cookie"]].flat() as string[];
    const cookie = cookies.map((item) => item.split(";")[0]).join("; ");
    const answer = JSON.stringify({ id: randomUUID(), body: "2" });
    const sent = await admin.request("POST", `/party/${code}/casual`, {
      headers: {
        cookie,
        origin: "http://127.0.0.1:3000",
        "content-type": "application/json",
      },
      body: answer,
    });
    assert.equal(sent.status, 200, sent.body.slice(0, 200));
  }
  await twice(`/${id}/actions/end`, {});
  const { review, status, guest } = await partyPage(admin, path);
  assert.equal(guest, null);
  assert.ok(review?.canApprove);
  // Someone else's decision is refused with what the page shows, and nothing about the guests.
  const stale = await act(`/${id}/actions/approve`, { expectedVersion: "0" });
  assert.equal(stale.status, 409);
  const conflict = (JSON.parse(stale.body) as { error: Record<string, unknown> }).error;
  assert.deepEqual(conflict.current, { open: false, count: 3 });
  assert.equal(conflict.revision, status.version);
  const expectedVersion = String(status.version);
  assert.equal((await act(`/${id}/actions/reject`, { expectedVersion })).status, 400);
  await twice(`/${id}/actions/approve`, { expectedVersion, green: "true" });
  const tastings = database.prepare("SELECT still_green AS green FROM beverage_tastings").all();
  assert.deepEqual(tastings, [{ green: 1 }]);
  const approved = await partyPage(admin, path);
  assert.equal(approved.badge.label, "Approved");
  assert.match(approved.review?.outcome?.href ?? "", /\/tastings\//u);
  assert.equal(approved.review?.canReject, false);

  // One that ends without an answer is still a tasting party, on its screen and for guests.
  const lager = onTap(2, "Lonely Lager").beer;
  const lonely = await twice("/actions/start", {
    beverage: lager.beverageId,
    fill: lager.id,
    retention: "timed",
    retentionDays: "30",
    id: randomUUID(),
  });
  const lonelyId = lonely.path.split("/").at(-1)!;
  await twice(`/${lonelyId}/actions/end`, {});
  const screen = await partyPresentation(admin, lonely.path);
  assert.equal(screen.backHref, lonely.path);
  assert.doesNotMatch(JSON.stringify(screen), /judging/iu);
  const guests = await admin.request(
    "GET",
    `/party/${new PartyRepository(database).get(lonelyId)!.code}`,
  );
  assert.match(guests.body, /"title":"Tasting party"/u);
});

void test("watching a party never extends the Admin session", async (context) => {
  const { database, onTap } = services();
  const porter = onTap(1, "Watched Porter");
  const admin = await adminApp(context, database);
  const started = await admin.post("/api/admin/tasting-parties/actions/start", {
    id: randomUUID(),
    beverage: porter.beer.beverageId,
    fill: porter.beer.id,
  });
  const path = started.split("?")[0]!;
  const sessions = () => database.prepare("SELECT * FROM admin_sessions").all();
  const before = sessions();
  assert.equal(before.length, 1);
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * 60_000 });
  for (const read of ["/status", "/view", "/judging/view", "/presentation/view"])
    assert.equal((await admin.api("GET", `/api${path}${read}`)).status, 200);
  assert.deepEqual(sessions(), before);
  // The page itself does, so the check above can tell.
  await admin.get(path);
  assert.notDeepEqual(sessions(), before);
});
