import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createBeverageService } from "../src/features/beverages/service.ts";
import {
  CATALOGS,
  HISTORICAL_STYLES,
  STYLE_ALIASES,
  suggestedStyle,
} from "../src/shared/judging/catalog.ts";
import { readEntry } from "../src/shared/judging/entry.ts";
import { revealEligible } from "../src/features/judging/lifecycle.ts";
import { PartyJudgingService } from "../src/features/judging/party-service.ts";
import { JudgingRepository } from "../src/features/judging/repository.ts";
import {
  SCORESHEETS,
  classification,
  judgingStatistics,
  readJudge,
  readSheet,
} from "../src/shared/judging/scoring.ts";
import { JudgingService } from "../src/features/judging/service.ts";
import type { JudgingSnapshot, Revision } from "../src/shared/judging/types.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { randomPartyToken, TastingPartyService } from "../src/features/tasting-parties/service.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import { combineWithCasual } from "./fixtures/combined-party.ts";
import {
  openDatabase,
  snapshotDatabase,
  verifyDatabaseFile,
} from "../src/infrastructure/database/connection.ts";
import { MIGRATIONS } from "../src/infrastructure/database/migrations.ts";

function fixture(
  t: TestContext,
  options: {
    blind?: boolean;
    host?: boolean;
    days?: number;
    casualOnly?: boolean;
    /** A session as it starts now. The default is a party from before, with both sections. */
    judgedOnly?: boolean;
  } = {},
) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const beverages = createBeverageService(db);
  const { beverage } = beverages.createCustomBeverage({
    name: "Secret American IPA",
    beverageType: "beer",
    style: "American IPA",
  });
  const parties = new PartyRepository(db);
  const tastings = new TastingRepository(db);
  let now = Date.parse("2026-12-05T12:00:00.000Z");
  const clock = () => new Date(now);
  const casual = new TastingPartyService(db, parties, {
    now: clock,
    readDrink: () => ({ beer: true, flavor: null }),
    latestTasting: (id) => tastings.latest(id, true),
    writeTasting: (value) => tastings.write(value),
    publishTasting: () => undefined,
  });
  const judging = new PartyJudgingService(db, casual, clock);
  const id = randomUUID();
  const snapshot: JudgingSnapshot = {
    name: "Secret American IPA",
    evaluatedAt: clock().toISOString(),
    fillId: null,
    kegNumber: null,
    tapNumber: null,
    daysSinceBrew: null,
    daysSinceFill: null,
    daysSinceTap: null,
    entry: options.casualOnly
      ? null
      : readEntry({ format: "beer", styleId: "21A", serving: "Draft", entryNumber: "005" }),
    blind: options.blind ?? true,
    mystery: false,
  };
  const days = options.days ?? null;
  if (options.casualOnly)
    judging.startTasting(id, [{ beverageId: beverage.id, fillId: null, snapshot }], TASTING, days);
  else
    judging.start(
      { id, beverageId: beverage.id, fillId: null, showBeer: true, showPredictions: false },
      snapshot,
      options.host ?? false,
      days,
    );
  if (!options.judgedOnly && !options.casualOnly) combineWithCasual(db, id);
  const code = parties.get(id)!.linkCode;
  return {
    db,
    beverage,
    beverages,
    parties,
    tastings,
    casual,
    judging,
    id,
    code,
    snapshot,
    clock,
    advance: (ms: number) => {
      now += ms;
    },
    update: (command: Parameters<PartyJudgingService["control"]>[2]) =>
      judging.control(id, judging.host(id).session.version, command),
  };
}

const DAY = 86_400_000;
const TASTING = {
  showBeer: true,
  showGroupImmediately: false,
  showStyle: false,
  showPredictions: false,
  isPublic: true,
};

function sheetFields(displayName = "Judge", flavor = 16) {
  return {
    displayName,
    "score.aroma": "9",
    "score.appearance": "3",
    "score.flavor": String(flavor),
    "score.mouthfeel": "4",
    "score.overall": "8",
    "observation.overall": "Keep the same malt balance.",
    "descriptor.Citrus": "Medium",
  };
}
function submit(f: ReturnType<typeof fixture>, name: string, flavor = 16) {
  const submissionId = randomUUID();
  return f.judging.submitSheet(
    { code: f.code },
    { browser: randomPartyToken(), submissionId },
    { submissionId, expectedRevision: 0, fields: sheetFields(name, flavor) },
  );
}

void test("versioned BJCP catalogs and definitions cover the published styles and declaration schemas", () => {
  assert.deepEqual(
    Object.values(CATALOGS).map(({ edition, categories, styles }) => [
      edition,
      categories.length,
      styles.length,
    ]),
    [
      ["beer-2021", 35, 130],
      ["mead-2026", 4, 17],
      ["cider-2025-v2", 4, 16],
    ],
  );
  for (const format of ["beer", "mead", "cider"] as const) {
    const { categories, styles } = CATALOGS[format];
    const ids = new Set(styles.map(({ id }) => id));
    assert.equal(ids.size, styles.length);
    for (const style of styles) {
      assert.ok(
        categories.some(({ code }) => code === style.parent),
        style.id,
      );
      assert.equal(
        new Set(style.declarations.map(({ key }) => key)).size,
        style.declarations.length,
        style.id,
      );
      for (const field of style.declarations)
        if (field.options) assert.equal(field.options.length, new Set(field.options).size);
    }
    const aliases = { ...STYLE_ALIASES[format], ...HISTORICAL_STYLES[format] };
    for (const [key, id] of Object.entries(aliases)) {
      assert.ok(ids.has(id), key);
      assert.equal(suggestedStyle(format, key)?.id, id, key);
    }
    const sheet = SCORESHEETS[format];
    assert.equal(
      Array.from(sheet.categories, ({ max }): number => max).reduce((sum, max) => sum + max, 0),
      50,
    );
    for (const list of [sheet.descriptors, sheet.faults, sheet.scales])
      assert.equal(new Set(list).size, list.length);
  }
  assert.equal(CATALOGS.beer.styles.find(({ id }) => id === "X5")?.kind, "local");
  assert.equal(
    CATALOGS.beer.styles.find(({ id }) => id === "27/kellerbier")?.declarations[0]?.key,
    "base",
  );
  assert.equal(suggestedStyle("beer", "Burton Ale"), undefined);
  assert.equal(suggestedStyle("beer", "Custom ale"), undefined);
  assert.ok(
    CATALOGS.cider.styles
      .find(({ id }) => id === "C4C")
      ?.declarations.some(({ key }) => key === "fg"),
  );
});

void test("scoring treats zero as explicit, enforces whole points and rounds accepted totals half-up", () => {
  const fields = sheetFields();
  assert.equal(readSheet("beer", "Draft", { ...fields, "score.aroma": "0" }).scores.aroma, 0);
  for (const bad of ["", "-1", "1.5", "13", " 7", "01"]) {
    assert.throws(() => readSheet("beer", "Draft", { ...fields, "score.aroma": bad }), {
      category: "validation",
    });
  }
  assert.throws(() => readSheet("beer", "Draft", { ...fields, "observation.overall": "  " }), {
    category: "validation",
  });
  const sheet = readSheet("beer", "Draft", fields);
  const scores = (scores: number[]) => scores.map((total) => ({ total, sheet }));
  for (const edge of [14, 21, 30, 38, 45]) {
    assert.equal(judgingStatistics(scores([edge - 1, edge]), null)?.headline, edge);
    assert.equal(
      judgingStatistics(scores([edge - 1, edge - 1, edge]), null)?.classification,
      classification(edge - 1),
    );
    assert.equal(
      judgingStatistics(scores([edge - 1, edge, edge]), null)?.classification,
      classification(edge),
    );
  }
  assert.equal(judgingStatistics(scores([37, 37, 38, 38]), null)?.average, 37.5);
  assert.equal(judgingStatistics(scores([37, 38, 38]), null)?.average.toFixed(2), "37.67");
  assert.equal(judgingStatistics(scores([31, 39]), 36)?.discuss, true);
  assert.equal(judgingStatistics(scores([31, 38]), 36)?.discuss, false);
});

void test("solo and non-blind saves append immutable revisions and suppress duplicate saves", (t) => {
  const f = fixture(t, { blind: false });
  const solo = new JudgingService(f.db, f.clock);
  const id = randomUUID();
  const initial = { submissionId: randomUUID(), expectedRevision: 0, fields: sheetFields() };
  solo.saveSolo(id, f.beverage.id, f.snapshot, initial);
  solo.saveSolo(id, f.beverage.id, f.snapshot, initial);
  const edit = {
    submissionId: randomUUID(),
    expectedRevision: 1,
    fields: sheetFields("Judge", 18),
  };
  solo.saveSolo(id, f.beverage.id, null, edit);
  solo.saveSolo(id, f.beverage.id, null, edit);
  assert.deepEqual(
    solo.solo(id).history.map(({ revision, total }) => [revision, total]),
    [
      [2, 42],
      [1, 40],
    ],
  );
  assert.throws(
    () => f.db.prepare("UPDATE judging_evaluation_revisions SET total=12").run(),
    /immutable/u,
  );
  const guest = submit(f, "Guest");
  f.judging.submitSheet(
    { code: f.code },
    { credential: guest.sessionToken, submissionId: edit.submissionId },
    edit,
  );
  f.judging.submitSheet(
    { code: f.code },
    { credential: guest.sessionToken, submissionId: edit.submissionId },
    edit,
  );
  assert.equal(f.judging.host(f.id).rows[0]?.revision.revision, 2);
});

void test("lost first response is replayable only by the submitting browser and never takes another slot", (t) => {
  const f = fixture(t);
  const browser = randomPartyToken(),
    submissionId = randomUUID();
  const input = { submissionId, expectedRevision: 0, fields: sheetFields() };
  for (let i = 0; i < 10; i++) assert.equal(f.judging.guest(f.code, undefined).participant, null);
  const dropped = f.judging.submitSheet({ code: f.code }, { browser, submissionId }, input);
  assert.ok(dropped.sessionToken && dropped.recovery);
  assert.throws(
    () =>
      f.judging.submitSheet({ code: f.code }, { browser: randomPartyToken(), submissionId }, input),
    /cannot be replayed/u,
  );
  assert.throws(
    () =>
      f.judging.submitSheet(
        { code: f.code },
        { browser, submissionId },
        { ...input, fields: sheetFields("Different") },
      ),
    /cannot be replayed/u,
  );
  const replay = f.judging.submitSheet({ code: f.code }, { browser, submissionId }, input);
  assert.ok(replay.recovery);
  assert.equal(dropped.sessionToken, replay.sessionToken);
  assert.notEqual(dropped.recovery, replay.recovery);
  const duplicate = f.judging.submitSheet({ code: f.code }, { browser, submissionId }, input);
  assert.equal(duplicate.recovery, replay.recovery);

  assert.throws(() => f.judging.redeem(dropped.recovery!), /unavailable/u);
  assert.equal(f.judging.host(f.id).participants.length, 1);
  assert.equal(f.judging.host(f.id).rows[0]?.revision.revision, 1);
  const recovered = f.judging.redeem(replay.recovery);
  assert.notEqual(recovered.token, replay.sessionToken);
  assert.equal(f.judging.guest(f.code, replay.sessionToken).participant, null);
  assert.equal(f.judging.guest(f.code, recovered.token).participant?.receipt, 1);
  assert.throws(
    () => f.judging.submitSheet({ code: f.code }, { browser, submissionId }, input),
    /cannot be replayed/u,
  );
  const again = f.judging.redeem(replay.recovery);
  assert.equal(f.judging.guest(f.code, again.token).participant?.receipt, 1);
  assert.equal(f.judging.guest(f.code, recovered.token).participant, null);
  const stored = JSON.stringify(
    f.db.prepare("SELECT * FROM tasting_participant_credentials").all(),
  );
  assert.ok(
    !stored.includes(replay.recovery) && !stored.includes(browser) && !stored.includes(again.token),
  );
});

void test("lost-response grace expires and revocation cannot be replayed", (t) => {
  const f = fixture(t);
  const browser = randomPartyToken(),
    submissionId = randomUUID();
  const input = { submissionId, expectedRevision: 0, fields: { body: "2" } };
  const save = () => f.judging.submitCasual(f.code, { browser, submissionId }, input.fields);
  const first = save();
  f.advance(300_000);
  assert.throws(save, /cannot be replayed/u);
  f.update({ act: "revoke", participant: first.participant.id, confirm: true });
  assert.throws(save, /cannot be replayed/u);
  assert.throws(() => f.judging.redeem(first.recovery!), /unavailable/u);
  assert.equal(f.judging.host(f.id).participants.length, 1);
});

void test("casual cleanup keeps revoked contributions through decision then erases the individual answer", (t) => {
  const f = fixture(t, { casualOnly: true, days: 1 });
  const people = [0, 1, 2].map(() =>
    f.judging.submitCasual(
      f.code,
      { browser: randomPartyToken(), submissionId: randomUUID() },
      { body: "2" },
    ),
  );
  f.update({ act: "revoke", participant: people[0]!.participant.id, confirm: true });
  assert.equal(f.parties.count(f.id), 3);
  assert.equal(f.judging.guest(f.code, people[0]!.sessionToken).answer, undefined);
  f.judging.closeAll(f.id);
  f.judging.saveTasting(
    f.id,
    new Map([[f.id, { isLeftOut: false, ties: {}, stillGreen: false, newer: undefined }]]),
    f.judging.status(f.id).version!,
  );
  assert.equal(f.parties.get(f.id)?.totals?.responses, 3);
  assert.equal(f.parties.count(f.id), 2);
  assert.equal(f.judging.guest(f.code, people[1]!.sessionToken).group?.bars.body?.count, 3);
  f.advance(86_400_000);
  assert.equal(f.judging.guest(f.code, people[1]!.sessionToken).answer, undefined);
  assert.equal(f.parties.count(f.id), 0);
  assert.equal(f.parties.get(f.id)?.totals?.responses, 3);
});

void test("host override retains judging eligibility and records provenance privately", (t) => {
  const f = fixture(t, { host: true });
  submit(f, "First", 0);
  submit(f, "Second", 20);
  assert.equal(f.judging.host(f.id).guarded, true);
  assert.deepEqual(f.judging.host(f.id).rows, []);
  assert.equal(f.judging.host(f.id).stats, null);
  assert.equal(f.casual.dashboard()[0]?.spread, null);
  f.update({ act: "override" });
  const hostId = randomUUID();
  f.judging.submitSheet(
    { hostParty: f.id },
    { host: true, submissionId: hostId },
    { submissionId: hostId, fields: sheetFields("Host"), expectedRevision: 0 },
  );
  const summary = f.judging.host(f.id);
  assert.equal(summary.host?.provenance, "host_override");
  assert.equal(summary.stats?.count, 3);
  assert.equal(summary.events.filter(({ kind }) => kind === "override").length, 1);
});

void test("independent judging publication freezes staging and Story moderation can restore a score", (t) => {
  const f = fixture(t);
  const a = submit(f, "One", 5),
    b = submit(f, "Two"),
    c = submit(f, "Three", 20);
  const people = [a, b, c];
  const ids = people.map(
    ({ sessionToken }) => f.judging.guest(f.code, sessionToken).evaluation!.id,
  );
  f.update({ act: "close" });
  f.update({ act: "approve_sheet", evaluation: ids[0]! });
  f.update({ act: "approve_sheet", evaluation: ids[1]! });
  assert.equal(f.judging.guest(f.code, a.sessionToken).identity, null);
  assert.equal(f.judging.guest(f.code, a.sessionToken).result, null);
  assert.equal(f.judging.guest(f.code, a.sessionToken).publicationVersion, null);
  assert.equal(f.casual.dashboard()[0]?.spread, null);
  f.update({ act: "publish_results", confirm: true });
  let guest = f.judging.guest(f.code, a.sessionToken);
  assert.equal(guest.publicationVersion, 1);
  assert.equal(guest.identity, null);
  assert.equal(guest.result, null);
  assert.ok(guest.casualOpen);
  f.update({ act: "approve_sheet", evaluation: ids[2]! });
  assert.equal(f.judging.guest(f.code, a.sessionToken).result, null);
  f.update({ act: "publish_results", confirm: true });
  guest = f.judging.guest(f.code, a.sessionToken);
  assert.equal(guest.publicationVersion, 2);
  assert.equal(guest.result?.count, 3);
  assert.equal(guest.identity, null);
  assert.equal(f.judging.presentation(f.id).name, null);
  assert.throws(() => f.update({ act: "publish", confirm: true }), /not eligible/u);
  f.judging.closeCasual(f.id);
  assert.equal(f.judging.guest(f.code, a.sessionToken).identity, f.snapshot.name);
  assert.equal(f.judging.publication(f.beverage.id), null);
  f.update({ act: "publish", confirm: true });
  assert.equal(f.judging.publication(f.beverage.id)?.count, 3);
  const summary = f.judging.host(f.id);
  const evaluation = ids[0]!;
  const preview = f.judging.moderationPreview(f.id, evaluation, "exclude");
  assert.equal(preview.after?.count, 2);
  assert.equal(preview.storyAfter, false);
  assert.equal(f.judging.publication(f.beverage.id)?.count, 3);
  f.update({ act: "exclude", evaluation, confirm: true, reason: "Duplicate" });
  assert.equal(f.judging.publication(f.beverage.id), null);
  assert.equal(f.judging.guest(f.code, a.sessionToken).result, null);
  assert.throws(
    () =>
      f.judging.control(f.id, summary.session.version, {
        act: "restore",
        evaluation,
        confirm: true,
      }),
    /changed/u,
  );
  const restore = f.judging.moderationPreview(f.id, evaluation, "restore");
  assert.equal(restore.storyBefore, false);
  assert.equal(restore.storyAfter, true);
  assert.throws(() => f.update({ act: "restore", evaluation, confirm: false }), /confirm/iu);
  f.update({ act: "restore", evaluation, confirm: true });
  assert.equal(f.judging.publication(f.beverage.id)?.count, 3);
  assert.equal(f.judging.guest(f.code, a.sessionToken).publicationVersion, 4);
});

void test("Casual can publish while blind BJCP is open and pre-publication Restore is one tap", (t) => {
  const f = fixture(t, { days: 2 });
  const a = submit(f, "One"),
    b = submit(f, "Two"),
    c = submit(f, "Three");
  for (const player of [a, b, c])
    f.judging.submitCasual(
      f.code,
      { credential: player.sessionToken, submissionId: randomUUID() },
      { body: "2" },
    );
  f.judging.closeCasual(f.id);
  assert.equal(f.judging.host(f.id).session.scoring, "open");
  assert.throws(
    () =>
      f.judging.start(
        {
          id: randomUUID(),
          beverageId: f.beverage.id,
          fillId: null,
          showBeer: true,
          showPredictions: false,
        },
        f.snapshot,
        false,
        null,
      ),
    /already has BJCP judging open/u,
  );
  f.judging.decideCasual(
    f.id,
    "approved",
    {},
    false,
    undefined,
    f.judging.host(f.id).session.version,
  );
  const early = f.judging.guest(f.code, a.sessionToken);
  assert.equal(early.identity, null);
  assert.ok(early.group);
  assert.equal(f.tastings.latest(f.beverage.id, true), undefined);
  f.advance(60_000);
  const another = submit(f, "Four");
  assert.ok(another.sessionToken);
  f.update({ act: "close" });
  assert.ok(f.tastings.latest(f.beverage.id, true));
  assert.equal(f.judging.guest(f.code, a.sessionToken).identity, f.snapshot.name);
  const evaluation = early.evaluation!.id;
  f.update({ act: "approve_sheet", evaluation });
  f.update({ act: "exclude", evaluation, confirm: true, reason: "Review" });
  const before = f.judging.host(f.id).session.version;
  f.update({ act: "restore", evaluation, confirm: false });
  assert.equal(f.judging.host(f.id).session.version, before);
  const active = f.judging.guest(f.code, a.sessionToken).evaluation!;
  assert.equal(active.excludedAt, null);
  assert.equal(active.approved, 0);
});

void test("two-judge consent survives rounds and recovery but resets after restore or removal", (t) => {
  const f = fixture(t);
  const a = submit(f, "One", 6),
    b = submit(f, "Two");
  f.update({ act: "close" });
  const submitConsent = (credential: string, share: boolean) => {
    const view = f.judging.guest(f.code, credential);
    f.judging.discussionAction({ code: f.code, credential }, view.discussion!.roundId, {
      consent: share,
    });
  };
  const ak = a.sessionToken!,
    bk = b.sessionToken!;
  f.update({ act: "start_round" });
  submitConsent(ak, true);
  assert.equal(f.judging.guest(f.code, ak).discussion?.compared.length, 0);
  submitConsent(bk, true);
  assert.equal(f.judging.guest(f.code, ak).discussion?.compared.length, 2);
  const round = f.judging.guest(f.code, ak).discussion!.roundId;
  const response = {
    submissionId: randomUUID(),
    expectedRevision: 1,
    fields: sheetFields("One", 11),
  };
  f.judging.discussionAction({ code: f.code, credential: ak }, round, {
    save: response,
    unchanged: false,
  });
  f.judging.discussionAction({ code: f.code, credential: ak }, round, {
    save: response,
    unchanged: false,
  });
  assert.throws(
    () =>
      f.judging.discussionAction({ code: f.code, credential: ak }, round, {
        save: { ...response, submissionId: randomUUID() },
        unchanged: false,
      }),
    /already saved/u,
  );
  f.update({ act: "finish_round" });
  const newDevice = f.judging.redeem(a.recovery!).token;
  f.update({ act: "start_round" });
  assert.equal(f.judging.guest(f.code, newDevice).discussion?.compared.length, 2);
  submitConsent(newDevice, false);
  assert.equal(f.judging.guest(f.code, bk).discussion?.compared.length, 0);
  const row = f.judging
    .host(f.id)
    .rows.find(({ evaluation }) => evaluation.participantId === b.participant.id)!;
  f.update({ act: "exclude", evaluation: row.evaluation.id, confirm: true, reason: "Duplicate" });
  assert.equal(f.judging.host(f.id).lastRound?.endReason, "panel");
  assert.equal(f.judging.guest(f.code, newDevice).revision?.revision, 2);
  f.update({ act: "restore", evaluation: row.evaluation.id, confirm: true });
  f.update({ act: "start_round" });
  assert.equal(f.judging.guest(f.code, newDevice).discussion?.compared.length, 0);
});

void test("reveal requires closure of both voting sections and at least one explicit publication", (t) => {
  const f = fixture(t);
  const open = f.judging.host(f.id);
  f.judging.closeAll(f.id);
  const { party, session } = f.judging.host(f.id);
  for (const casual of [null, "approved", "rejected"] as const) {
    for (const published of [false, true]) {
      assert.equal(
        revealEligible({ ...party, decision: casual }, session, published),
        casual === "approved" || published,
      );
      assert.equal(revealEligible({ ...open.party, decision: casual }, session, published), false);
      assert.equal(revealEligible({ ...party, decision: casual }, open.session, published), false);
    }
  }
});

void test("a populated v6 backup upgrades with signed receipt rows and new tables intact", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-judging-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "legacy.sqlite"),
    backup = join(directory, "backup.sqlite");
  const old = openDatabase(path, { migrations: MIGRATIONS.slice(0, 6) });
  const { beverage } = createBeverageService(old).createCustomBeverage({
    name: "Legacy Beer",
    beverageType: "beer",
  });
  const id = randomUUID(),
    code = randomPartyToken(),
    receiptKey = randomPartyToken(),
    answerId = randomUUID();
  old
    .prepare(
      `INSERT INTO tasting_parties (id,code,beverage_id,beer,show_predictions,show_beer,predictions,started_at,receipt_signing_key,started_off_tap)
    VALUES (?,?,?,1,0,1,'{"stops":{},"words":[]}',?,?,1)`,
    )
    .run(id, code, beverage.id, "2026-12-05T12:00:00.000Z", receiptKey);
  old
    .prepare("INSERT INTO tasting_party_answers VALUES (?,?,?,?)")
    .run(id, answerId, "a".repeat(64), '{"stops":{"body":2},"words":null}');
  old.close();
  snapshotDatabase(path, backup);
  const db = openDatabase(backup);
  const repo = new PartyRepository(db);
  assert.equal(repo.get(id)?.participantVersion, 1);
  assert.equal(repo.receiptKey(id), receiptKey);
  assert.equal(repo.answer(id, "a".repeat(64))?.id, answerId);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM tasting_party_participants").get() &&
      repo.countForBeverage(beverage.id),
    1,
  );
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  db.close();
  verifyDatabaseFile(backup);
});

void test("schema 8 migrates a schema 7 Story publication and closes an old active round", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-published-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "judging.sqlite");
  const old = openDatabase(path, { migrations: MIGRATIONS.slice(0, 7) });
  const { beverage } = createBeverageService(old).createCustomBeverage({
    name: "Migrated beer",
    beverageType: "beer",
  });
  const date = "2026-12-04T00:00:00.000Z";
  const id = randomUUID(),
    round = randomUUID();
  const repo = new JudgingRepository(old);
  const casOptions = {
    now: () => new Date(date),
    readDrink: () => ({ beer: true, flavor: null }),
    latestTasting: () => undefined,
    writeTasting: () => undefined,
    publishTasting: () => undefined,
  };
  old
    .prepare(
      `INSERT INTO tasting_parties (id,code,beverage_id,beer,show_predictions,show_beer,predictions,
       started_at,ended_at,end_reason,started_off_tap,participant_version)
       VALUES (?,?,?,1,0,0,'{"stops":{},"words":[]}',?,?,'host',1,2)`,
    )
    .run(id, "A".repeat(43), beverage.id, date, date);
  const entry = readEntry({ format: "beer", styleId: "21A", serving: "Draft", entryNumber: "005" });
  repo.insertSession({
    partyId: id,
    snapshot: {
      name: "Migrated beer",
      evaluatedAt: date,
      fillId: null,
      kegNumber: null,
      tapNumber: null,
      daysSinceBrew: null,
      daysSinceFill: null,
      daysSinceTap: null,
      entry,
      blind: true,
      mystery: false,
    },
    blind: 1,
    hostJudging: 0,
    hostOverrideAt: null,
    scoring: "closed",
    scoringClosedAt: null,
    decision: "approved",
    retentionDays: null,
    revokedAt: null,
    consensus: null,
    version: 0,
  });
  const revisions: Revision[] = [];
  for (const receipt of [1, 2, 3]) {
    const participant = randomUUID(),
      evaluationId = randomUUID();
    old
      .prepare(
        `INSERT INTO tasting_party_participants
      (id,party_id,receipt,is_host,first_submission_id,first_submission_digest,created_at)
      VALUES (?,?,?,0,?,?,?)`,
      )
      .run(participant, id, receipt, randomUUID(), "0".repeat(64), date);
    const fields = sheetFields("Judge " + receipt);
    repo.insertEvaluation({
      id: evaluationId,
      beverageId: beverage.id,
      partyId: id,
      participantId: participant,
      createdAt: date,
      snapshot: null,
      judge: readJudge(fields),
      provenance: "blind",
      excludedAt: null,
      approved: 0,
      correctionOpen: 0,
    });
    const revision: Revision = {
      evaluationId,
      revision: 1,
      submissionId: randomUUID(),
      submissionDigest: "0".repeat(64),
      createdAt: date,
      kind: "initial",
      total: 40,
      sheet: readSheet("beer", "Draft", fields),
    };
    repo.appendRevision(revision);
    revisions.push(revision);
  }
  const result = judgingStatistics(revisions, null)!;
  old
    .prepare("UPDATE party_judging_sessions SET result=? WHERE party_id=?")
    .run(JSON.stringify(result), id);
  old
    .prepare(
      `INSERT INTO judging_story_publications (beverage_id,party_id,published_at,score,judge_count)
    VALUES (?,?,?,?,?)`,
    )
    .run(beverage.id, id, date, result.headline, result.count);
  repo.insertRound({
    id: round,
    partyId: id,
    number: 1,
    startedAt: date,
    endedAt: null,
    endReason: null,
  });
  old.close();

  const upgraded = openDatabase(path);
  t.after(() => upgraded.close());
  const judging = new PartyJudgingService(
    upgraded,
    new TastingPartyService(upgraded, new PartyRepository(upgraded), casOptions),
    casOptions.now,
  );
  const snapshot = new JudgingRepository(upgraded).publishedJudging(id)!;
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.members.length, 3);
  assert.deepEqual(snapshot.result, result);
  assert.deepEqual(judging.publication(beverage.id), {
    score: 40,
    count: 3,
    classification: "Excellent",
  });
  assert.equal(judging.host(id).round, undefined);
  assert.throws(
    () => upgraded.prepare("UPDATE judging_party_publications SET version=2").run(),
    /immutable/u,
  );
});

void test("shared-browser drafts cannot allocate two places and established participants can finish at capacity", (t) => {
  const f = fixture(t);
  const browser = randomPartyToken();
  const first = f.judging.submitCasual(
    f.code,
    { browser, submissionId: randomUUID() },
    { body: "2" },
  );
  assert.throws(
    () => f.judging.submitCasual(f.code, { browser, submissionId: randomUUID() }, { body: "3" }),
    /already submitted/u,
  );
  for (let index = 1; index < 100; index++) {
    f.judging.submitCasual(
      f.code,
      { browser: randomPartyToken(), submissionId: randomUUID() },
      { body: "2" },
    );
  }
  assert.throws(
    () =>
      f.judging.submitCasual(
        f.code,
        { browser: randomPartyToken(), submissionId: randomUUID() },
        { body: "2" },
      ),
    /100-participant/u,
  );
  const submissionId = randomUUID();
  f.judging.submitSheet(
    { code: f.code },
    { credential: first.sessionToken, submissionId },
    {
      submissionId,
      expectedRevision: 0,
      fields: sheetFields("Returning judge"),
    },
  );
  assert.equal(f.judging.host(f.id).participants.length, 100);
  assert.equal(f.judging.host(f.id).stats?.count, 1);
});

void test("a three-to-two transition removes anonymous comparisons until both remaining judges consent", (t) => {
  const f = fixture(t);
  const a = submit(f, "One"),
    b = submit(f, "Two"),
    c = submit(f, "Three");
  f.update({ act: "close" });
  f.update({ act: "start_round" });
  assert.equal(f.judging.guest(f.code, a.sessionToken).discussion?.compared.length, 3);
  const evaluation = f.judging
    .host(f.id)
    .rows.find(({ evaluation }) => evaluation.participantId === c.participant.id)!.evaluation.id;
  f.update({ act: "exclude", evaluation, confirm: true, reason: "Unsuitable evaluation" });
  assert.equal(f.judging.guest(f.code, a.sessionToken).discussion?.size, 2);
  assert.equal(f.judging.guest(f.code, a.sessionToken).discussion?.compared.length, 0);
  assert.equal(f.judging.guest(f.code, c.sessionToken).discussion, null);
  for (const p of [a, b]) {
    const guest = f.judging.guest(f.code, p.sessionToken);
    f.judging.discussionAction(
      { code: f.code, credential: p.sessionToken },
      guest.discussion!.roundId,
      { consent: true },
    );
  }
  assert.equal(f.judging.guest(f.code, a.sessionToken).discussion?.compared.length, 2);
  f.update({ act: "restore", evaluation, confirm: true });
  assert.equal(f.judging.guest(f.code, c.sessionToken).discussion, null);
  assert.equal(f.judging.guest(f.code, a.sessionToken).discussion?.compared.length, 0);
  f.update({ act: "finish_round" });
  f.update({ act: "start_round" });
  assert.equal(f.judging.guest(f.code, c.sessionToken).discussion?.compared.length, 3);
});

void test("the latest published result belongs to its party, and deleting its beverage cascades through revisions and credentials", (t) => {
  const f = fixture(t);
  const a = submit(f, "One"),
    b = submit(f, "Two"),
    c = submit(f, "Three");
  f.judging.closeAll(f.id);
  for (const { evaluation } of f.judging.host(f.id).rows)
    f.update({ act: "approve_sheet", evaluation: evaluation.id });
  f.update({ act: "publish_results", confirm: true });
  f.update({ act: "publish", confirm: true });
  const published = f.judging.publication(f.beverage.id);
  const newer = randomUUID();
  f.judging.start(
    { id: newer, beverageId: f.beverage.id, fillId: null, showBeer: false, showPredictions: false },
    f.snapshot,
    false,
    null,
  );
  assert.deepEqual(f.judging.publication(f.beverage.id), published);
  for (const participant of [a, b, c])
    assert.ok(f.judging.guest(f.code, participant.sessionToken).revision);
  f.db.prepare("DELETE FROM beverages WHERE id=?").run(f.beverage.id);
  assert.equal(f.judging.publication(f.beverage.id), null);
  for (const table of [
    "tasting_parties",
    "tasting_party_participants",
    "tasting_participant_credentials",
    "judging_evaluation_revisions",
    "judging_party_publications",
    "judging_story_publications",
  ]) {
    assert.equal(f.db.prepare<[], { n: number }>("SELECT count(*) AS n FROM " + table).get()?.n, 0);
  }
  assert.deepEqual(f.db.pragma("foreign_key_check"), []);
});

void test("a judge can withdraw consent between discussion rounds", (t) => {
  const f = fixture(t);
  const a = submit(f, "One"),
    b = submit(f, "Two");
  f.update({ act: "close" });
  f.update({ act: "start_round" });
  const round = f.judging.guest(f.code, a.sessionToken).discussion!.roundId;
  for (const p of [a, b]) {
    f.judging.discussionAction({ code: f.code, credential: p.sessionToken }, round, {
      consent: true,
    });
  }
  f.update({ act: "finish_round" });
  assert.equal(f.judging.guest(f.code, a.sessionToken).withdrawal, round);
  f.judging.discussionAction({ code: f.code, credential: a.sessionToken }, round, {
    consent: false,
  });
  f.update({ act: "start_round" });
  assert.equal(f.judging.guest(f.code, a.sessionToken).discussion?.compared.length, 0);
});

void test("a new session is only for judging, and runs beside a casual party on the same drink", (t) => {
  const f = fixture(t, { judgedOnly: true });
  const judge = submit(f, "One");
  const guest = f.judging.guest(f.code, judge.sessionToken);
  assert.equal(guest.hasCasual, false);
  assert.equal(guest.casualOpen, false);
  assert.equal(guest.scoring, "open");
  assert.throws(
    () =>
      f.judging.submitCasual(
        f.code,
        { credential: judge.sessionToken, submissionId: randomUUID() },
        { body: "2" },
      ),
    /The host has closed voting/u,
  );
  const start = () =>
    f.judging.start(
      {
        id: randomUUID(),
        beverageId: f.beverage.id,
        fillId: null,
        showBeer: true,
        showPredictions: false,
      },
      f.snapshot,
      false,
      null,
    );
  const taste = () =>
    f.judging.startTasting(
      randomUUID(),
      [
        {
          beverageId: f.beverage.id,
          fillId: null,
          snapshot: { ...f.snapshot, entry: null, blind: false },
        },
      ],
      TASTING,
      null,
    );
  assert.throws(start, /already has BJCP judging open/u);
  const casual = taste();
  assert.throws(taste, /Secret American IPA is already in an open tasting/u);
  const tasting = f.judging.guest(f.parties.get(casual)!.linkCode, undefined);
  assert.equal(tasting.hasCasual, true);
  assert.equal(tasting.scoring, "disabled");
  assert.equal(tasting.entry, null);

  // Closing one leaves the other as it is.
  f.judging.closeAll(casual);
  assert.equal(f.judging.host(f.id).session.scoring, "open");
  f.update({ act: "close" });
  start();
});

void test("a blind session shows the drink once scoring is closed and its results are published", (t) => {
  const f = fixture(t, { judgedOnly: true, days: 2 });
  const judges = [submit(f, "One"), submit(f, "Two"), submit(f, "Three")];
  const guest = () => f.judging.guest(f.code, judges[0]!.sessionToken);
  assert.equal(guest().identity, null);
  f.advance(DAY / 2);
  f.update({ act: "close" });
  assert.equal(guest().identity, null);
  for (const { evaluation } of f.judging.host(f.id).rows)
    f.update({ act: "approve_sheet", evaluation: evaluation.id });
  f.update({ act: "publish_results", confirm: true });
  assert.equal(guest().identity, "Secret American IPA");
  assert.equal(guest().result?.count, 3);
  // Guests keep access for the chosen days after scoring closed, not after it started.
  f.advance(2 * DAY - 1);
  assert.equal(guest().blocked, false);
  f.advance(1);
  assert.equal(guest().blocked, true);
});

void test("scoring that ran out is closed before a session is listed", (t) => {
  const f = fixture(t, { judgedOnly: true });
  submit(f, "One");
  const listed = () => f.judging.dashboard().find(({ id }) => id === f.id)!;
  assert.equal(listed().scoring, "open");
  f.advance(DAY);
  assert.equal(listed().scoring, "closed");
  assert.equal(listed().judgingDecision, "pending");
  assert.equal(f.judging.openSession(f.beverage.id, null), undefined);
});
