import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../src/features/display/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { PartyJudgingService } from "../src/features/judging/party-service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { PartyRepository } from "../src/features/tasting-parties/repository.ts";
import { randomPartyToken, TastingPartyService } from "../src/features/tasting-parties/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { insertCompletedPourIdempotently } from "../src/features/telemetry/repositories/detector.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { readEntry } from "../src/shared/judging/entry.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { publicBootstrap } from "./fixtures/public-bootstrap.ts";

void test("public shell, JSON and stream share the guest privacy boundary even with an Admin cookie", async (context) => {
  const db = openDatabase(":memory:");
  const beverages = createBeverageService(db);
  const beer = beverages.createCustomBeverage({
    name: "HIDDEN_BEER_NAME",
    beverageType: "beer",
    style: "HIDDEN_BEER_STYLE",
    description: "HIDDEN_BEER_DESCRIPTION",
  }).beverage;
  const taps = createTapService(db, { extensionPort: new DetectorService(db) });
  const tap = taps.createTap({ tapNumber: 1, name: "HIDDEN_TAP_NAME", enabled: true });
  const keg = createKegService(db).createKeg({ kegNumber: 1, capacityMl: 19_000 });
  const fill = createFillService(db, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  }).createFill({ beverageId: beer.id, kegId: keg.id });
  taps.assignFill(tap.id, { fillId: fill.id });
  const assignment = taps.getTap(tap.id).activeAssignment!;
  db.prepare(
    `INSERT INTO beverage_source_recipe_snapshots
    (id, beverage_id, account_id, source_batch_id, state, version, recipe_json, recipe_fingerprint, created_at)
    VALUES (?, ?, ?, ?, 'detached', 1, ?, ?, ?)`,
  ).run(
    randomUUID(),
    beer.id,
    "PRIVATE_PROVIDER_ACCOUNT",
    "PRIVATE_PROVIDER_BATCH",
    JSON.stringify({
      author: "PRIVATE_PROVIDER_PAYLOAD",
      fermentables: [{ name: "Safe Malt", amount: 4 }],
    }),
    "a".repeat(64),
    new Date().toISOString(),
  );
  const poured = "2026-01-03T04:05:06.000Z";
  const epoch = db
    .prepare<[string], { id: string }>("SELECT id FROM telemetry_epochs WHERE fill_id = ?")
    .get(fill.id)!;
  insertCompletedPourIdempotently(db, {
    id: randomUUID(),
    effectKey: "privacy-fixture",
    fillId: fill.id,
    tapId: tap.id,
    assignmentId: assignment.id,
    epochId: epoch.id,
    detectorSessionId: "fixture",
    canonicalVolumeMl: 288,
    startedAt: poured,
    completedAt: poured,
    createdAt: poured,
  });
  const display = createDisplaySettingsService(db);
  const { revision, updatedAt: _updatedAt, ...settings } = display.getSettings();
  display.updateSettings({ ...settings, expectedRevision: revision, timeZone: "Pacific/Chatham" });

  const parties = new PartyRepository(db);
  const casual = new TastingPartyService(db, parties, {
    readDrink: () => ({ beer: true, flavor: null }),
    latestTasting: () => undefined,
    writeTasting: () => assert.fail("No casual result should be published"),
    publishTasting: () => assert.fail("No casual result should be published"),
  });
  const judging = new PartyJudgingService(db, casual);
  const id = randomUUID();
  judging.start(
    { id, beverageId: beer.id, fillId: fill.id, showBeer: false, showPredictions: false },
    {
      name: "HIDDEN_BEER_NAME",
      evaluatedAt: new Date().toISOString(),
      fillId: fill.id,
      kegNumber: null,
      tapNumber: null,
      daysSinceBrew: null,
      daysSinceFill: null,
      daysSinceTap: null,
      blind: true,
      mystery: false,
      entry: readEntry({ format: "beer", styleId: "18B", serving: "Draft", entryNumber: "048" }),
    },
    false,
    null,
  );
  const code = parties.get(id)!.code;
  const participants = ["PRIVATE_JUDGE_NAME", "PRIVATE_JUDGE_TWO", "PRIVATE_JUDGE_THREE"].map(
    (displayName) => {
      const submissionId = randomUUID();
      return judging.submitSheet(
        { code },
        { browser: randomPartyToken(), submissionId },
        {
          submissionId,
          expectedRevision: 0,
          fields: {
            displayName,
            email: "private-judge@example.test",
            "observation.overall": "PRIVATE_UNPUBLISHED_COMMENT",
            "score.aroma": "8",
            "score.appearance": "3",
            "score.flavor": "18",
            "score.mouthfeel": "4",
            "score.overall": "7",
          },
        },
      );
    },
  );
  judging.control(id, judging.host(id).session.version, { act: "close" });
  for (const participant of participants) {
    const evaluation = judging.guest(code, participant.sessionToken).evaluation;
    assert.ok(evaluation);
    judging.control(id, judging.host(id).session.version, {
      act: "approve_sheet",
      evaluation: evaluation.id,
    });
  }
  const saved = participants[0]!;

  const admin = await adminApp(context, db, {
    secretKey: Buffer.alloc(32, 1).toString("base64url"),
  });
  const before = publicBootstrap(await admin.get("/"));
  const original = await admin.get(`/taps/${tap.id}/story`);
  assert.match(original, /Safe Malt/u);
  assert.doesNotMatch(original, /PRIVATE_PROVIDER|"history"|2026-01-03T04:05:06/u);
  await admin.post("/admin/connections/new/home-assistant", {
    label: "Private connector",
    baseUrl: "http://127.0.0.1:1",
    token: "FIXTURE_CONNECTOR_SECRET",
  });
  assert.match(await admin.post(`/admin/taps/${tap.id}/mystery`, { enabled: "true" }), /notice=/u);
  const privateFields =
    /HIDDEN_BEER|HIDDEN_TAP_NAME|Pacific\/Chatham|"timeZone"|"history"|2026-01-03T04:05:06|PRIVATE_JUDGE_|private-judge@|PRIVATE_UNPUBLISHED_COMMENT|FIXTURE_CONNECTOR_SECRET|PRIVATE_PROVIDER|"recipeJson"|"payloadJson"/u;
  for (const path of [
    "/",
    `/taps/${tap.id}/story`,
    `/party/${code}`,
    "/api/public/dashboard",
    "/api/public/dashboard/display",
    `/api/public/taps/${tap.id}/story`,
  ]) {
    const guest = await admin.request("GET", path);
    assert.equal(guest.status, 200, path);
    assert.equal(guest.headers["cache-control"], "no-store", path);
    assert.doesNotMatch(guest.body, privateFields, path);
    const signedIn = await admin.get(path);
    assert.doesNotMatch(signedIn, privateFields, path);
    if (path.startsWith("/party/")) {
      const guestPage = publicBootstrap(guest.body).data;
      const adminPage = publicBootstrap(signedIn).data;
      assert.equal(guestPage.page, "judging");
      assert.equal(adminPage.page, "judging");
      if (guestPage.page === "judging" && adminPage.page === "judging") {
        assert.deepEqual(guestPage.party.entry, adminPage.party.entry);
        for (const { party } of [guestPage, adminPage]) {
          assert.equal(party.result, null);
          assert.equal(party.publicationVersion, null);
          assert.equal(party.receipt, null);
        }
      }
    } else {
      assert.equal(signedIn, guest.body, path);
    }
  }
  const storyPath = `/taps/${tap.id}/story`;
  const story = publicBootstrap(await admin.get(storyPath)).data;
  assert.equal(story.page, "story");
  if (story.page !== "story") assert.fail("Expected a Story bootstrap");
  const json: unknown = JSON.parse((await admin.request("GET", "/api/public" + storyPath)).body);
  assert.deepEqual(story.story, json);
  assert.equal(story.story?.title, "Mystery Tap");
  assert.equal(story.story.likes, 0);
  assert.ok(Object.hasOwn(story.story, "sensory"));
  const first = await admin.request("GET", "/api/public/events?since=" + before.livePosition);
  assert.match(first.body, /event: hello\ndata: \{"buildId":"[^"]+","workspace":"live"\}/u);
  assert.match(first.body, /event: tap\.updated\ndata: \{"tapId":/u);
  assert.doesNotMatch(first.body, privateFields);
  assert.equal(await admin.get("/api/public/events?since=" + before.livePosition), first.body);
  const credential = { cookie: "tapboard_party_session=" + saved.sessionToken };
  const returning = await admin.request("GET", "/party/" + code, { headers: credential });
  assert.match(
    returning.body,
    /PRIVATE_UNPUBLISHED_COMMENT/u,
    "only the participant can read their own sheet",
  );
  assert.doesNotMatch(returning.body, /private-judge@example|HIDDEN_BEER|"average"|"headline"/u);
});
