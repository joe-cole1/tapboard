import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { combineWithCasual } from "./fixtures/combined-party.ts";
import {
  eventsViewPath,
  judgeSheet,
  judgingSession,
  moderation,
  partyPage,
  partyPresentation,
} from "./fixtures/events-views.ts";

const ORIGIN = "http://127.0.0.1:3000";
const SECRET = /judge-\d@example\.test|BJCP-\d/u;

function sheet(judge: number, flavor: string): Record<string, string> {
  return {
    displayName: `Judge ${judge}`,
    email: `judge-${judge}@example.test`,
    bjcpId: `BJCP-${judge}`,
    "score.aroma": "9",
    "score.appearance": "3",
    "score.flavor": flavor,
    "score.mouthfeel": "4",
    "score.overall": "8",
    "observation.overall": "Balanced finish.",
  };
}

/** A judging session with an Admin who reads it as JSON, and guests who judge it. */
async function session(context: TestContext, options: Record<string, string> = {}) {
  const database = openDatabase(":memory:");
  const { beverage } = createBeverageService(database).createCustomBeverage({
    name: "Secret Stout",
    beverageType: "beer",
  });
  const admin = await adminApp(context, database);
  const act = async (
    path: string,
    body: Record<string, string>,
    key: string = randomUUID(),
  ): Promise<{ status: number; body: string }> =>
    admin.api("POST", `/api/admin/tasting-parties${path}`, body, { "idempotency-key": key });
  const started = await act("/actions/start", {
    id: randomUUID(),
    beverage: beverage.id,
    fill: "",
    structured: "1",
    format: "beer",
    styleId: "20B",
    entryNumber: "042",
    serving: "Draft",
    ...options,
  });
  assert.equal(started.status, 200, started.body);
  const { path: page } = JSON.parse(started.body) as { path: string };
  assert.match(page, /\/judging$/u);
  const party = page.replace(/\/judging$/u, "");
  const id = party.split("/").at(-1)!;
  const { code } = new PartyRepository(database).get(id)!;
  const guest = async () => {
    const opened = await admin.request("GET", `/party/${code}`);
    const cookies = [opened.headers["set-cookie"]].flat() as string[];
    return cookies.map((item) => item.split(";")[0]).join("; ");
  };
  const post = async (cookie: string, path: string, fields: Record<string, string>) =>
    admin.request("POST", `/party/${code}/${path}`, {
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  const judge = async (number: number, flavor = "16") => {
    const sent = await post(await guest(), "scoring", {
      submissionId: randomUUID(),
      expectedRevision: "0",
      ...sheet(number, flavor),
    });
    assert.equal(sent.status, 200, sent.body.slice(0, 300));
  };
  const view = (query = "") => judgingSession(admin, party, query);
  /** Decides on the session as the host sees it now. */
  const control = async (
    fields: Record<string, string>,
    { version, key }: { version?: number; key?: string } = {},
  ) =>
    act(
      `/${id}/judging/actions/control`,
      { expectedVersion: String(version ?? (await view()).status.version), ...fields },
      key,
    );
  const done = async (fields: Record<string, string>) => {
    const reply = await control(fields);
    assert.equal(reply.status, 200, reply.body);
  };
  return { database, admin, act, id, party, page, code, guest, post, judge, view, control, done };
}

const error = (reply: { body: string }) =>
  (JSON.parse(reply.body) as { error: Record<string, unknown> & { message: string } }).error;

void test("a host reviews no, one, two and three approved scoresheets, and a retried publish publishes once", async (context) => {
  const { admin, party, judge, view, control, done, page } = await session(context, {
    hostOptOut: "true",
  });
  const empty = await view();
  assert.equal(empty.judging?.badge.label, "Scoring open");
  assert.deepEqual([empty.judging?.host, empty.judging?.review?.sheets], [null, []]);
  assert.equal(empty.partyHref, null);
  assert.ok(empty.guest?.link);
  // The party page of a session without a casual vote leads here.
  assert.deepEqual(JSON.parse(await admin.get(eventsViewPath(party)!)), { moved: page });

  await judge(1, "20");
  await judge(2, "16");
  await judge(3, "11");
  // Someone else's change since the page was read is refused with what the page shows of it.
  const stale = await control({ act: "close" }, { version: empty.status.version! });
  assert.equal(stale.status, 409);
  assert.deepEqual(error(stale).current, { open: false, count: 0 });
  await done({ act: "close" });
  const closed = await view();
  const { sheets, result, staged } = closed.judging!.review!;
  assert.deepEqual(
    sheets.map(({ judge, total, provenance, badge }) => [judge, total, provenance, badge?.label]),
    [
      ["Judge 1", 44, "Blind", "Pending review"],
      ["Judge 2", 40, "Blind", "Pending review"],
      ["Judge 3", 35, "Blind", "Pending review"],
    ],
  );
  assert.deepEqual([result?.count, result?.median, staged, closed.guest], [3, 40, null, null]);
  const publish = { act: "publish_results", confirm: "true" };
  assert.equal((await control(publish)).status, 409, "nothing is approved yet");

  // One and two approved scoresheets publish personal sheets only.
  const [one, two, three] = sheets.map(({ id }) => ({ evaluation: id }));
  await done({ act: "approve_sheet", ...one! });
  assert.equal((await view()).judging?.review?.staged?.count, 1);
  assert.equal((await control({ act: "consensus", consensus: "42" })).status, 409);
  await done({ act: "approve_sheet", ...two! });
  assert.equal((await control({ act: "consensus", consensus: "30" })).status, 409);
  await done({ act: "consensus", consensus: "42" });
  assert.equal((await control({ act: "publish_results" })).status, 409, "it needs a confirmation");
  const { status } = await view();
  const key = randomUUID();
  const published = await control(publish, { version: status.version!, key });
  assert.equal(published.status, 200, published.body);
  // The answer got lost, so the page sends the same decision again.
  assert.deepEqual(await control(publish, { version: status.version!, key }), published);
  const first = (await view()).judging!.review!;
  assert.deepEqual([first.publication?.version, first.publication?.count], [1, 2]);
  assert.deepEqual([first.canReject, first.story.offer], [false, null]);
  assert.equal((await partyPresentation(admin, party)).result, null);

  // Three approved scoresheets add the group's result and a score for the Story.
  await done({ act: "approve_sheet", ...three! });
  await done(publish);
  const third = (await view()).judging!.review!;
  assert.deepEqual([third.publication?.version, third.publication?.count], [2, 3]);
  assert.equal(third.publication?.wideSpread, 9);
  assert.match(third.story.offer ?? "", /^BJCP Scoring · 40 \/ 50 · Excellent · 3 judges$/u);
  const shown = await partyPresentation(admin, party);
  assert.deepEqual([shown.title, shown.result?.headline], ["Secret Stout", 40]);
  await done({ act: "publish", confirm: "true" });
  assert.equal((await view()).judging?.review?.story.state, "published");
});

void test("excluding and restoring a scoresheet ask first only once results are published", async (context) => {
  const { admin, party, page, judge, view, control, done } = await session(context, {
    hostOptOut: "true",
  });
  for (const number of [1, 2, 3]) await judge(number);
  const evaluation = (await view()).judging!.review!.sheets[2]!.id;

  // Before the publication, one press takes it back without a new version of the session.
  const before = await moderation(admin, party, "exclude", evaluation);
  assert.deepEqual(before.effects.map(({ label, current, after }) => [label, current, after])[0], [
    "Accepted judges",
    "3",
    "2",
  ]);
  assert.deepEqual([before.judge, before.notes], ["Judge 3", []]);
  assert.equal(
    (await control({ act: "exclude", evaluation, confirm: "true" })).status,
    409,
    "it needs a private reason",
  );
  await done({ act: "exclude", evaluation, confirm: "true", reason: "Corked glass" });
  const excluded = await view();
  assert.equal(excluded.judging?.review?.sheets[2]?.isExcluded, true);
  assert.ok(excluded.activity.some(({ text }) => text.endsWith("Corked glass")));
  // A page that still asks about it leads back to the session.
  assert.deepEqual(await moderation(admin, party, "exclude", evaluation), { moved: page });
  await done({ act: "restore", evaluation });
  assert.equal((await view()).status.version, excluded.status.version);

  await done({ act: "close" });
  for (const { id } of (await view()).judging!.review!.sheets)
    await done({ act: "approve_sheet", evaluation: id });
  await done({ act: "publish_results", confirm: "true" });
  await done({ act: "publish", confirm: "true" });
  const preview = await moderation(admin, party, "exclude", evaluation);
  assert.deepEqual(
    preview.notes.map(({ text }) => text),
    [
      "The published results will offer personal sheets only.",
      "The public Story score will be removed.",
    ],
  );
  // The session changed since the preview: the host reads the new preview before deciding.
  await done({
    act: "revoke",
    confirm: "true",
    participant: (await view()).participants[0]!.id,
  });
  const exclude = { act: "exclude", evaluation, confirm: "true", reason: "Second thoughts" };
  const stale = await control(exclude, { version: preview.version });
  assert.equal(stale.status, 409);
  assert.equal(error(stale).revision, preview.version + 1);
  await done(exclude);
  assert.equal((await view()).judging?.review?.story.state, "hidden");
  assert.equal((await control({ act: "restore", evaluation })).status, 409, "it now asks first");
  const back = await moderation(admin, party, "restore", evaluation);
  assert.ok(back.notes.some(({ text }) => text === "The public Story score will return."));
  await done({ act: "restore", evaluation, confirm: "true" });
  const review = (await view()).judging!.review!;
  assert.deepEqual([review.publication?.version, review.story.state], [3, "published"]);
});

void test("a judging host sees no score, note or 409 about other judges before their own scoresheet", async (context) => {
  const { admin, act, id, party, judge, view, control, done } = await session(context);
  await judge(1, "20");
  await judge(2, "16");
  const guarded = await view();
  assert.equal(guarded.judging?.review, null);
  assert.deepEqual(guarded.activity, []);
  assert.equal(guarded.participants.length, 2);
  const evaluation = randomUUID();
  const refused = await control({ act: "approve_sheet", evaluation });
  assert.equal(refused.status, 409);
  for (const path of [
    `${party}/judging/sheet/${evaluation}`,
    `${party}/judging/exclude/${evaluation}`,
  ])
    assert.equal((await admin.api("GET", eventsViewPath(path)!)).status, 404);
  const score = (fields: Record<string, string>, key: string = randomUUID()) =>
    act(`/${id}/judging/actions/score`, fields, key);
  const own = { submissionId: randomUUID(), expectedRevision: "0", ...sheet(3, "11") };
  const tooHigh = await score({ ...own, "score.aroma": "13" });
  assert.equal(tooHigh.status, 400);
  const texts = [JSON.stringify(guarded), refused.body, tooHigh.body];
  for (const text of texts)
    assert.doesNotMatch(text, /Judge [12]|"total"|"median"|Balanced finish/u);

  // The sheet is not sent along unless the page asks for it.
  assert.equal(guarded.judging?.host?.editor, null);
  assert.equal((await view("?host=1")).judging?.host?.editor?.revision, 0);
  const long = {
    ...own,
    "observation.aroma": "A".repeat(4000),
    "observation.flavor": "ü".repeat(4000),
  };
  const key = randomUUID();
  const saved = await score(long, key);
  assert.equal(saved.status, 200, saved.body);
  assert.deepEqual(await score(long, key), saved);
  const open = await view();
  assert.deepEqual(
    open.judging?.review?.sheets.map(({ judge, provenance }) => [judge, provenance]),
    [
      ["Judge 1", "Blind"],
      ["Judge 2", "Blind"],
      ["Judge 3", "Host · Non-blind"],
    ],
  );
  // The other host's page still starts from an empty sheet.
  const other = await score({ ...own, submissionId: randomUUID(), "score.flavor": "5" });
  assert.equal(other.status, 409);
  assert.equal(error(other).revision, 1);
  assert.deepEqual((error(other).current as { total: number }).total, 35);

  const mine = open.judging.review.sheets[2]!.id;
  await done({ act: "close" });
  const late = await score({ ...own, submissionId: randomUUID(), expectedRevision: "1" });
  assert.equal(late.status, 409);
  assert.match(error(late).message, /Scoring has closed/u);
  const read = await judgeSheet(admin, party, mine);
  assert.deepEqual([read.judge, read.readout.total, read.history.length], ["Judge 3", 35, 1]);
  // Only a print that asks for them has an email address or BJCP ID.
  const pages = JSON.stringify([open, await view("?host=1"), read]);
  for (const text of [pages, other.body, late.body, saved.body]) assert.doesNotMatch(text, SECRET);
  assert.match(await admin.get(`${party}/judging/print?email=1`), SECRET);
  // A page from before the update still posts its forms.
  assert.match(
    await admin.post(`${party}/judging/control`, {
      act: "approve_sheet",
      evaluation: mine,
      expectedVersion: String((await view()).status.version),
    }),
    /\/judging\?notice=Scoresheet%20approved\.$/u,
  );
});

void test("a host who looks at the scores first is on record, and can still judge", async (context) => {
  const { act, id, judge, view, done } = await session(context);
  await judge(1);
  await done({ act: "override", confirm: "true" });
  const shown = await view();
  assert.equal(shown.judging?.review?.sheets.length, 1);
  assert.ok(shown.activity.some(({ text }) => /viewed the scores/u.test(text)));
  const own = { submissionId: randomUUID(), expectedRevision: "0", ...sheet(2, "11") };
  assert.equal((await act(`/${id}/judging/actions/score`, own)).status, 200);
  assert.match((await view()).judging!.review!.sheets[1]!.provenance, /Viewed scores before/u);
});

void test("a blind party with one section open keeps the entry number and holds the Story back", async (context) => {
  const { database, admin, act, id, party, code, guest, post, judge, view, control, done } =
    await session(context, { hostOptOut: "true" });
  combineWithCasual(database, id);
  for (const number of [1, 2, 3]) await judge(number);
  await done({ act: "close" });
  for (const { id } of (await view()).judging!.review!.sheets)
    await done({ act: "approve_sheet", evaluation: id });
  await done({ act: "publish_results", confirm: "true" });

  const open = await view();
  assert.equal(open.partyHref, party);
  assert.ok(open.guest, "guests can still join the casual vote");
  assert.equal(open.judging?.review?.story.offer, null);
  const early = await control({ act: "publish", confirm: "true" });
  assert.equal(early.status, 409);
  assert.doesNotMatch(early.body, /Secret Stout/u);
  const hidden = await partyPresentation(admin, party);
  assert.equal(hidden.title, "Entry 042");
  assert.doesNotMatch(JSON.stringify(hidden), /Secret Stout/u);
  assert.doesNotMatch((await admin.request("GET", `/party/${code}`)).body, /Secret Stout/u);

  assert.equal((await post(await guest(), "casual", { id: randomUUID(), body: "2" })).status, 200);
  assert.equal((await act(`/${id}/actions/end`, { section: "casual" })).status, 200);
  assert.equal((await partyPresentation(admin, party)).title, "Secret Stout");
  assert.ok((await view()).judging?.review?.story.offer);
  assert.equal((await partyPage(admin, party)).related?.label, "BJCP judging");
});
