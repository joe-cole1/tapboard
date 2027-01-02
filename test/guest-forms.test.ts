import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { GuestReply } from "../src/shared/web/party.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { combineWithCasual } from "./fixtures/combined-party.ts";
import { session, sheet } from "./fixtures/judging-session.ts";

const PRIVATE = /Secret Stout|judge-\d@example|BJCP-\d/u;

/** What the browser sends next: the cookies it had, with those of the reply. */
function cookies(before: string, reply: { headers: Record<string, unknown> }): string {
  const jar = new Map(before.split("; ").map((item) => item.split("=") as [string, string]));
  for (const item of [reply.headers["set-cookie"] ?? []].flat() as string[]) {
    const [name, value] = item.split(";")[0]!.split("=") as [string, string];
    jar.set(name, value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

const draftKey = (reply: GuestReply) =>
  "page" in reply && reply.page === "judging" ? reply.party.scoreDraftKey : undefined;

void test("a guest's scoresheet, its correction and its recovery link go by JSON", async (context) => {
  const { send, guest, view, admin, code } = await session(context, { hostOptOut: "true" });
  const first = await guest();
  const fields = { submissionId: randomUUID(), expectedRevision: "0", ...sheet(1, "16") };
  const saved = await send(first, "scoring", fields);
  assert.equal(saved.status, 200, saved.body);
  assert.equal(saved.headers["cache-control"], "no-store");
  assert.equal(saved.headers["x-robots-tag"], "noindex, nofollow");
  assert.doesNotMatch(saved.body, PRIVATE);
  assert.ok("page" in saved.json && saved.json.page === "recovery");
  const { receipt, recoveryLink, clearDraft, moveDrafts, path } = saved.json.party;
  assert.deepEqual([receipt, path], ["001", `/party/${code}`]);
  assert.match(clearDraft ?? "", /^party:.+:0$/u);
  assert.match(moveDrafts?.to ?? "", /:1:$/u);

  // The answer got lost: the same sheet again is the same participant and the same save.
  const again = await send(first, "scoring", fields);
  assert.equal(again.status, 200);
  assert.ok("page" in again.json && again.json.page === "recovery");
  assert.equal(again.json.party.receipt, "001");
  assert.equal((await view()).participants.length, 1);
  assert.equal((await view()).judging?.review?.sheets.length, 1);

  const jar = cookies(first, saved);
  const link = await send(jar, "recovery-link", { confirm: "1" });
  assert.ok("page" in link.json && link.json.page === "recovery");
  assert.notEqual(link.json.party.recoveryLink, recoveryLink);
  const redeem = async (recovery: string) =>
    admin.request("POST", "/party/recover", {
      headers: { origin: "http://127.0.0.1:3000", "content-type": "application/json" },
      body: JSON.stringify({ recovery }),
    });
  const token = link.json.party.recoveryLink!.split("#")[1]!;
  const opened = await redeem(token);
  assert.deepEqual([opened.status, JSON.parse(opened.body)], [200, { redirect: path }]);
  const unknown = await redeem("A".repeat(43));
  assert.equal(unknown.status, 404);
  assert.match(unknown.body, /"party\.recovery_unavailable"/u);
  assert.doesNotMatch(opened.body + unknown.body, new RegExp(token, "u"));

  const left = await send(jar, "switch", { confirm: "1" });
  assert.deepEqual(left.json, { redirect: `${path}?switched=1` });
  const next = await admin.request("GET", path!, { headers: { cookie: cookies(jar, left) } });
  assert.doesNotMatch(next.body, /Balanced finish|Judge 1/u);
});

void test("a refused scoresheet says why and what the page shows now", async (context) => {
  const { send, guest, done } = await session(context, { hostOptOut: "true" });
  const cookie = await guest();
  const fields = { submissionId: randomUUID(), expectedRevision: "0", ...sheet(1, "16") };
  const wrong = await send(cookie, "scoring", { ...fields, "score.aroma": "13" });
  assert.equal(wrong.status, 400);
  assert.ok(wrong.json.error?.message);
  const now = wrong.json.error.current;
  assert.ok(now?.page === "judging" && now.party.showScoreForm);
  // What was typed is not sent back: the page still has it.
  assert.doesNotMatch(wrong.body, /Judge 1|Balanced finish|@example/u);

  // The field that was refused is named, with what is wrong with it.
  const refusal = async (changed: Record<string, string>) =>
    (await send(cookie, "scoring", { ...fields, ...changed })).json.error?.fields;
  assert.deepEqual(wrong.json.error.fields, {
    "score.aroma": "Choose a whole number from 0 to 12.",
  });
  assert.deepEqual(await refusal({ email: "judge@home" }), { email: "Enter an email address." });
  assert.deepEqual(await refusal({ displayName: "   " }), { displayName: "Complete this field." });
  assert.deepEqual(await refusal({ "observation.overall": " " }), {
    "observation.overall": "Complete this field.",
  });

  const foreign = await send(cookie, "scoring", { ...fields, extra: 4 as unknown as string });
  assert.equal(foreign.status, 400);

  await done({ act: "close" });
  const late = await send(cookie, "scoring", fields);
  assert.equal(late.status, 409);
  assert.match(late.json.error!.message, /Scoring has closed\. Your draft was kept\./u);
  assert.equal(late.json.error!.fields, undefined);
  const closed = late.json.error!.current;
  assert.ok(closed?.page === "judging");
  assert.deepEqual([closed.party.showScoreForm, closed.party.scoring], [false, "closed"]);
  assert.doesNotMatch(late.body, PRIVATE);
});

void test("a correction from an older page meets the newer revision instead of replacing it", async (context) => {
  const { send, guest } = await session(context, { hostOptOut: "true", blind: "0" });
  const first = await guest();
  const fields = { expectedRevision: "0", ...sheet(1, "16") };
  const saved = await send(first, "scoring", { ...fields, submissionId: randomUUID() });
  const jar = cookies(first, saved);
  const edit = { ...fields, expectedRevision: "1" };
  const changed = await send(jar, "scoring", {
    ...edit,
    submissionId: randomUUID(),
    "score.flavor": "12",
  });
  assert.equal(changed.status, 200, changed.body);
  assert.ok("page" in changed.json && changed.json.page === "judging");
  assert.match(changed.json.party.clearDraft ?? "", /:1:.+:1$/u);
  const stale = await send(jar, "scoring", { ...edit, submissionId: randomUUID() });
  assert.equal(stale.status, 409, stale.body);
  const now = stale.json.error!.current!;
  assert.match(draftKey(now) ?? "", /:2$/u);
  assert.equal(now.page === "judging" && now.party.editor?.revision, 2);
});

void test("other sites, other forms and too many requests are refused as JSON", async (context) => {
  const { admin, guest, send, code } = await session(context, { hostOptOut: "true" });
  const cookie = await guest();
  const other = await admin.request("POST", `/party/${code}/scoring`, {
    headers: { cookie, origin: "https://other.invalid", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(other.status, 403);
  assert.match(other.body, /^\{"error":\{"code":"party\.origin"/u);
  const long = await send(
    cookie,
    "casual",
    Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`field${index}`, "1"])),
  );
  assert.equal(long.status, 400);
  let last = long;
  for (let count = 0; count < 150 && last.status !== 429; count += 1)
    last = await send(cookie, "casual", {});
  assert.equal(last.status, 429);
  assert.equal(last.headers["retry-after"], "60");
  assert.equal(last.json.error?.retryAfterSeconds, 60);
});

void test("the tasting of a party with both sections is saved, clears its draft and ends with the vote", async (context) => {
  const { database, id, guest, send, act } = await session(context, { hostOptOut: "true" });
  combineWithCasual(database, id);
  const first = await guest();
  const vote = { id: randomUUID(), body: "2", word_bready: "1" };
  const saved = await send(first, "casual", vote);
  assert.equal(saved.status, 200, saved.body);
  assert.ok("page" in saved.json && saved.json.page === "recovery");
  assert.match(saved.json.party.clearDraft ?? "", /:casual$/u);
  const jar = cookies(first, saved);
  const changed = await send(jar, "casual", { ...vote, id: randomUUID(), body: "0" });
  assert.equal(changed.status, 200, changed.body);
  assert.ok("page" in changed.json && changed.json.page === "judging");
  const { party } = changed.json;
  assert.deepEqual(
    [
      party.section,
      party.editingCasual,
      party.comparison?.bars.find(({ label }) => label === "Body")?.choice,
    ],
    ["casual", false, 0],
  );
  assert.match(party.clearDraft ?? "", /:1:casual$/u);
  assert.equal(new PartyRepository(database).count(id), 1);

  const words = await send(jar, "casual", {
    id: randomUUID(),
    word_bready: "1",
    word_citrus: "1",
    word_pine: "1",
    word_roast: "1",
  });
  assert.equal(words.status, 400);
  const ended = await act(`/${id}/actions/end`, {});
  assert.equal(ended.status, 200, ended.body);
  const late = await send(jar, "casual", { ...vote, id: randomUUID() });
  assert.equal(late.status, 409);
  const now = late.json.error!.current;
  assert.ok(now?.page === "judging");
  assert.equal(now.party.casualOpen, false);
});
