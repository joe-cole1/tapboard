import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { session, sheet } from "./fixtures/judging-session.ts";
import { publicBootstrap } from "./fixtures/public-bootstrap.ts";

const PRIVATE = /judge-\d@example|BJCP-\d|Real Name/u;

function printed(html: string) {
  const { data } = publicBootstrap(html);
  assert.ok(data.page === "print");
  return data.print;
}

void test("a host prints accepted scoresheets, with an email or BJCP ID only when asked", async (context) => {
  const { admin, page, judge, done, view } = await session(context, { hostOptOut: "true" });
  for (const number of [1, 2, 3]) await judge(number, String(10 + number));
  await done({ act: "close" });
  const sheets = (await view()).judging!.review!.sheets;
  const [first, second, third] = [1, 2, 3].map(
    (number) => sheets.find(({ judge }) => judge === `Judge ${number}`)!.id,
  );
  await done({ act: "exclude", evaluation: third!, reason: "A test", confirm: "true" });
  for (const evaluation of [first!, second!]) await done({ act: "approve_sheet", evaluation });

  const html = await admin.get(`${page}/print`);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/u);
  assert.match(html, /<title>BJCP Scoresheet · Tapboard<\/title>/u);
  assert.match(html, /<body class="judging-print"/u);
  assert.doesNotMatch(html, PRIVATE);
  const batch = printed(html);
  assert.equal(batch.name, "Secret Stout");
  // The batch leaves an excluded scoresheet out, also of its summary.
  assert.deepEqual(batch.sheets.map(({ judge }) => judge.displayName).sort(), [
    "Judge 1",
    "Judge 2",
  ]);
  const { result } = batch.summary!;
  assert.deepEqual([result!.count, result!.minimum, result!.maximum], [2, 35, 36]);
  assert.equal("scores" in result!, false);

  const one = printed(await admin.get(`${page}/print?sheet=${third!}&bjcpId=1`));
  assert.deepEqual(one.options, {
    sheet: third,
    revision: null,
    email: false,
    bjcpId: true,
  });
  assert.equal(one.summary, null);
  assert.deepEqual(
    one.sheets.map(({ judge, total, revision }) => [judge, total, revision]),
    [[{ displayName: "Judge 3", status: "", credentials: [], email: "", bjcpId: "BJCP-3" }, 37, 1]],
  );
  const mail = printed(await admin.get(`${page}/print?sheet=${first!}&revision=1&email=1`));
  assert.deepEqual(
    [mail.sheets[0]!.judge.email, mail.sheets[0]!.judge.bjcpId],
    ["judge-1@example.test", ""],
  );
  const missing = await admin.api("GET", `${page}/print?sheet=${first!}&revision=2`);
  assert.equal(missing.status, 404);
});

void test("a guest prints only their own scoresheet, without the name of a hidden drink", async (context) => {
  const { admin, code, guest, send, judge } = await session(context, { hostOptOut: "true" });
  const cookie = await guest();
  const saved = await send(cookie, "scoring", {
    submissionId: randomUUID(),
    expectedRevision: "0",
    ...sheet(1, "16"),
    realName: "Real Name",
    otherCredentials: "Cicerone",
  });
  await judge(2);
  const own = [saved.headers["set-cookie"] ?? []].flat()[0]!.split(";")[0]!;
  const reply = await admin.request("GET", `/party/${code}/print`, { headers: { cookie: own } });
  assert.equal(reply.status, 200);
  assert.equal(reply.headers["x-robots-tag"], "noindex, nofollow");
  assert.equal(reply.headers["cache-control"], "no-store");
  assert.doesNotMatch(reply.body, PRIVATE);
  assert.doesNotMatch(reply.body, /Secret Stout|Judge 2/u);
  const { name, sheets, summary } = printed(reply.body);
  assert.deepEqual([name, summary, sheets.length], [null, null, 1]);
  assert.deepEqual(sheets[0]!.judge.credentials, ["Cicerone"]);

  // Without a participant, or with one of another party, it is a page that says so.
  for (const other of ["", `tapboard_party_session=${"A".repeat(43)}`]) {
    const refused = await admin.request("GET", `/party/${code}/print`, {
      headers: other ? { cookie: other } : {},
    });
    assert.equal(refused.status, 404);
    assert.match(refused.headers["content-type"] as string, /^text\/html/u);
    assert.equal(refused.headers["x-robots-tag"], "noindex, nofollow");
    const { data } = publicBootstrap(refused.body);
    assert.deepEqual(data, {
      page: "judging",
      party: { error: "This evaluation is unavailable." },
    });
  }
});

void test("a failure on a guest's page is in the log, and the guest reads nothing of it", async (context) => {
  const { admin, database, code, guest, send } = await session(context);
  const cookie = await guest();
  database.prepare("ALTER TABLE tasting_parties RENAME TO tasting_parties_gone").run();
  const failures = [
    await admin.request("GET", `/party/${code}/print`, { headers: { cookie } }),
    await send(cookie, "casual", { id: randomUUID(), body: "2" }),
    await admin.request("POST", `/party/${code}`, {
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
      body: JSON.stringify({ id: randomUUID(), body: "2" }),
    }),
  ];
  for (const { status, body } of failures) {
    assert.equal(status, 500);
    assert.doesNotMatch(body, /tasting_parties|SQLITE/u);
  }
  assert.deepEqual(
    admin.logs
      .map((line) => JSON.parse(line) as { context?: { operation?: string } })
      .map(({ context }) => context?.operation)
      .filter((operation) => operation?.startsWith("tasting_party.")),
    ["tasting_party.print", "tasting_party.guest", "tasting_party.guest"],
  );
});
