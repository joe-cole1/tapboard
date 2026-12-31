import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { TapWarService } from "../src/features/tap-wars/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { mysteryTaps, tapWars } from "./fixtures/events-views.ts";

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
