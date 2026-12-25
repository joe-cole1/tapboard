import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { readActivities } from "../src/features/activity/operations.ts";
import { BrewfatherSyncCoordinator } from "../src/features/beverages/brewfather/sync.ts";
import { sanitizeBatchSummary } from "../src/features/beverages/brewfather/sanitizer.ts";
import {
  listBeverageLinks,
  saveRecipeSnapshot,
  upsertCandidate,
} from "../src/features/beverages/repository.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";

/** Many linked batches against Tapboard's own limit of 100 Brewfather requests an hour. */
const START = Date.parse("2026-12-01T00:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const batchId = (index: number) => `batch-${String(index).padStart(3, "0")}`;

interface FakeBatch {
  _id: string;
  name: string;
  status: string;
  measuredOg: number;
  measuredFg: number;
  recipe: { _id: string; name: string; fg: number };
}

/** An in-process Brewfather: never the real one. */
function fakeBrewfather(count: number, clock: { advance(ms: number): void }) {
  const batches = new Map<string, FakeBatch>();
  for (let index = 0; index < count; index += 1) {
    batches.set(batchId(index), {
      _id: batchId(index),
      name: `Batch ${index}`,
      status: "Completed",
      measuredOg: 1.05,
      measuredFg: 1.01,
      recipe: { _id: `recipe-${index}`, name: `Beer ${index}`, fg: 1.01 },
    });
  }
  const fake = {
    batches,
    /** Batch IDs read in full, in order. */
    reads: [] as string[],
    requests: 0,
    patched: [] as string[],
    /** Return a response to replace the normal one. */
    intercept: undefined as ((id: string | undefined) => Response | undefined) | undefined,
    reset() {
      fake.reads = [];
      fake.requests = 0;
    },
    fetchFn: ((input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input : input.url,
      );
      fake.requests += 1;
      clock.advance(50);
      const id = /^\/v2\/batches\/(.+)$/u.exec(url.pathname)?.[1];
      const replaced = fake.intercept?.(id);
      if (replaced) return Promise.resolve(replaced);
      if (id !== undefined) {
        if (init?.method === "PATCH") {
          fake.patched.push(id);
          return Promise.resolve(new Response("Updated"));
        }
        fake.reads.push(id);
        const batch = batches.get(id);
        return Promise.resolve(
          batch ? new Response(JSON.stringify(batch)) : new Response("", { status: 404 }),
        );
      }
      const matching = [...batches.values()].filter(
        (batch) => batch.status === url.searchParams.get("status"),
      );
      const after = url.searchParams.get("start_after");
      const from = after === null ? 0 : matching.findIndex((batch) => batch._id === after) + 1;
      return Promise.resolve(new Response(JSON.stringify(matching.slice(from, from + 50))));
    }) as typeof fetch,
  };
  return fake;
}

function setup(
  context: TestContext,
  linkCount: number,
  options: { readonly synced?: boolean } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-brewfather-limit-"));
  const path = join(directory, "tapboard.sqlite3");
  context.mock.timers.enable({ apis: ["Date"], now: START });
  const clock = {
    advance: (ms: number) => context.mock.timers.setTime(Date.now() + ms),
    set: (ms: number) => context.mock.timers.setTime(Math.max(Date.now(), ms)),
  };
  const fake = fakeBrewfather(linkCount, clock);
  const rootKey = Buffer.alloc(32, 3).toString("base64url");
  const start = () => {
    const database = openDatabase(path);
    const beverages = createBeverageService(database, {
      secretsService: createSecretsService(database, { rootKey }),
      syncCoordinator: new BrewfatherSyncCoordinator({ fetchFn: fake.fetchFn }),
    });
    return { database, beverages };
  };
  let running = start();
  context.after(() => {
    running.beverages.dispose();
    running.database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { database, beverages } = running;
  beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "fake-key" });
  database.withTransaction(() => {
    for (const batch of fake.batches.values()) {
      const summary = sanitizeBatchSummary(batch);
      assert.ok(summary);
      upsertCandidate(database, {
        ...summary,
        accountId: "default",
        sourceBatchId: batch._id,
        syncedAt: new Date().toISOString(),
      });
      beverages.linkBrewfatherCandidate({ sourceBatchId: batch._id });
    }
  });
  const h = {
    fake,
    clock,
    get database() {
      return running.database;
    },
    get beverages() {
      return running.beverages;
    },
    /** Stops and starts Tapboard: only the database survives. */
    restart() {
      running.beverages.dispose();
      running.database.close();
      running = start();
    },
    async sync() {
      fake.reset();
      const [result] = await running.beverages.syncBrewfather();
      assert.ok(result);
      return result;
    },
    links: () => listBeverageLinks(running.database),
    link(index: number) {
      const link = h.links().find((item) => item.sourceBatchId === batchId(index));
      assert.ok(link);
      return link;
    },
    states() {
      const counts: Record<string, number> = {};
      for (const link of h.links()) counts[link.syncState] = (counts[link.syncState] ?? 0) + 1;
      return counts;
    },
    /** Puts a linked beverage in a keg: On Deck, or on a Tap. */
    fillKeg(index: number, tapNumber?: number) {
      const taps = createTapService(running.database);
      const fills = createFillService(running.database, {
        beverageService: running.beverages,
        assignmentPort: taps.asFillAssignmentPort(),
      });
      const keg = createKegService(running.database).createKeg({
        kegNumber: index + 1,
        capacityMl: 19_000,
        currentTareG: 4_000,
      });
      const fill = fills.createFill({ beverageId: h.link(index).beverageId, kegId: keg.id });
      if (tapNumber !== undefined) {
        const tap = taps.createTap({ tapNumber });
        taps.assignFill(tap.id, { fillId: fill.id });
      }
    },
  };
  if (options.synced) {
    const now = new Date().toISOString();
    database
      .prepare("UPDATE brewfather_beverage_links SET sync_state = 'synced', last_synced_at = ?")
      .run(now);
    // Current recipe snapshots, so nothing is due for its first full read.
    for (const link of h.links()) {
      saveRecipeSnapshot(database, {
        beverageId: link.beverageId,
        accountId: "default",
        sourceBatchId: link.sourceBatchId,
        sourceRecipeId: null,
        state: "linked_current",
        recipeJson: '{"snapshotSchemaVersion":2}',
        recipeFingerprint: "0".repeat(64),
        createdAt: now,
      });
    }
  }
  return h;
}

function assertNoFailure(
  result: Awaited<ReturnType<ReturnType<typeof setup>["sync"]>>,
  label: string,
) {
  assert.equal(result.linkedErrors, 0, label);
  assert.equal(result.error, undefined, label);
  assert.deepEqual(result.failures, [], label);
}

void test("150 newly linked batches are all read over a few hourly syncs, without an error", async (context) => {
  const h = setup(context, 150);
  const read = new Set<string>();
  for (let hour = 0; hour < 4; hour += 1) {
    h.clock.set(START + hour * HOUR);
    const result = await h.sync();
    assertNoFailure(result, `hour ${hour}`);
    assert.ok(h.fake.requests <= 95, `hour ${hour}: ${h.fake.requests} requests`);
    h.fake.reads.forEach((id) => read.add(id));
    assert.equal(h.states().error, undefined);
    assert.equal(h.beverages.getBrewfatherStatus().connectionState, "healthy");
    assert.equal(h.beverages.getBrewfatherStatus().hasFailedLinks, false);
  }
  assert.equal(read.size, 150);
  assert.deepEqual(h.states(), { synced: 150 });
});

void test("a settled 150-link account reads beers in kegs every hour and every other batch in turn", async (context) => {
  const h = setup(context, 150, { synced: true });
  h.fillKeg(149, 1);
  h.fillKeg(148);
  const reads = new Map<string, number>();
  const hours = 9;
  for (let hour = 1; hour <= hours; hour += 1) {
    h.clock.set(START + hour * HOUR);
    const result = await h.sync();
    assertNoFailure(result, `hour ${hour}`);
    assert.equal(result.linkedWaiting, 0);
    assert.ok(h.fake.requests <= 35, `hour ${hour}: ${h.fake.requests} requests`);
    assert.deepEqual(h.fake.reads.slice(0, 2).sort(), [batchId(148), batchId(149)]);
    for (const id of h.fake.reads) reads.set(id, (reads.get(id) ?? 0) + 1);
  }
  assert.equal(reads.size, 150, "every link was refreshed");
  assert.equal(reads.get(batchId(149)), hours);
  assert.ok(
    [...reads.values()].filter((count) => count > 2).length === 2,
    "only kegs repeat often",
  );
});

void test("a batch that changed on Brewfather is read in the next sync", async (context) => {
  const h = setup(context, 150, { synced: true });
  h.clock.set(START + HOUR);
  await h.sync();
  const untouched = h.links().findLast((link) => !h.fake.reads.includes(link.sourceBatchId));
  assert.ok(untouched);
  const batch = h.fake.batches.get(untouched.sourceBatchId)!;
  batch.recipe.name = "Renamed beer";
  batch.measuredFg = 1.02;

  h.clock.set(START + 2 * HOUR);
  await h.sync();
  assert.equal(h.fake.reads[0], untouched.sourceBatchId);
  assert.equal(
    h.beverages.getBeverage(untouched.beverageId)?.effectivePresentation.name,
    "Renamed beer",
  );

  // Once read, it takes its turn like any other.
  h.clock.set(START + 3 * HOUR);
  await h.sync();
  assert.ok(!h.fake.reads.includes(untouched.sourceBatchId));
});

void test("a change found just before the limit is still read after a restart", async (context) => {
  const h = setup(context, 150, { synced: true });
  h.clock.set(START + HOUR);
  const changed = h
    .links()
    .slice(100)
    .map((link) => link.sourceBatchId);
  for (const id of changed) h.fake.batches.get(id)!.measuredFg = 1.02;
  // The process stops while the first changed batch is being read.
  let stopped = false;
  h.fake.intercept = (id) => {
    if (id !== undefined && !stopped) {
      stopped = true;
      h.beverages.dispose();
    }
    return undefined;
  };
  await assert.rejects(h.sync());
  h.fake.intercept = undefined;
  assert.equal(h.states().pending, 50);

  h.restart();
  assert.equal(h.states().pending, 50);
  const result = await h.sync();
  assertNoFailure(result, "after the restart");
  assert.deepEqual(new Set(h.fake.reads.slice(0, 50)), new Set(changed));
  assert.deepEqual(h.states(), { synced: 150 });
});

void test("a restart continues with the batches that waited longest", async (context) => {
  const h = setup(context, 150, { synced: true });
  const read = new Set<string>();
  for (let run = 1; run <= 8; run += 1) {
    h.clock.set(START + run * HOUR);
    h.restart();
    assertNoFailure(await h.sync(), `run ${run}`);
    h.fake.reads.forEach((id) => read.add(id));
  }
  assert.equal(read.size, 150);
});

void test("manual refreshes with 150 links stop partway at the limit without an error", async (context) => {
  const h = setup(context, 150, { synced: true });
  h.fillKeg(0, 1);
  for (let index = 1; index < 8; index += 1) h.fillKeg(index);
  h.clock.set(START + HOUR);
  assert.equal((await h.sync()).linkedSynced, 28, "the hourly sync: eight kegs and twenty others");
  h.clock.set(START + HOUR + 5 * MINUTE);
  const second = await h.sync();
  assertNoFailure(second, "first manual refresh");
  assert.equal(second.linkedSynced, 28);
  assert.equal(second.requestLimitReached, undefined);

  h.clock.set(START + HOUR + 10 * MINUTE);
  const third = await h.sync();
  assertNoFailure(third, "second manual refresh");
  assert.equal(third.requestLimitReached, true);
  assert.equal(third.connectionVerified, true);
  const kegs = Array.from({ length: 8 }, (_, index) => batchId(index));
  assert.deepEqual(h.fake.reads.slice(0, 8).sort(), kegs, "beers in kegs still go first");
  assert.equal(third.linkedSynced, h.fake.reads.length);
  assert.ok(third.linkedSynced > 8 && third.linkedSynced < 28);
  assert.equal(third.linkedWaiting, 0, "only routine reads were left");
  assert.deepEqual(h.states(), { synced: 150 });
  assert.equal(h.beverages.getBrewfatherStatus().connectionState, "healthy");

  // The next one starts with the batches this one did not reach.
  const reached = new Set(h.fake.reads);
  h.clock.set(START + 3 * HOUR);
  assertNoFailure(await h.sync(), "next hourly sync");
  assert.equal(h.fake.reads.slice(8).filter((id) => reached.has(id)).length, 0);
});

void test("new links beyond one sync wait quietly, and Admin counts them", async (context) => {
  const h = setup(context, 150);
  h.clock.set(START + MINUTE);
  const first = await h.sync();
  assertNoFailure(first, "hourly");
  assert.equal(first.linkedSynced, 80);
  assert.equal(first.linkedWaiting, 70);

  // Two more refreshes: one uses the last few requests, the next can send nothing at all, which
  // says nothing new about the connection.
  for (const label of ["last few requests", "none left"]) {
    const result = await h.sync();
    assertNoFailure(result, label);
    assert.equal(result.requestLimitReached, true, label);
    assert.equal(result.linkedWaiting, 67, label);
  }
  assert.equal(h.fake.requests, 0);
  const status = h.beverages.getBrewfatherStatus();
  assert.equal(status.connectionState, "healthy");
  assert.equal(status.hasFailedLinks, false);
  assert.deepEqual(status.links, {
    refreshed: 83,
    waiting: 67,
    failed: 0,
    oldestRefreshAt: new Date(START + MINUTE).toISOString(),
  });
  const entry = readActivities(h.database).find((item) => item.details?.change === "synced");
  assert.equal(entry?.details?.linked_waiting, 67);
  assert.equal(entry?.details?.request_limit_reached, true);

  h.clock.set(START + 2 * HOUR);
  assertNoFailure(await h.sync(), "next hour");
  assert.deepEqual(h.states(), { synced: 150 });
});

void test("batches that always fail cannot keep the others from being refreshed", async (context) => {
  const h = setup(context, 150, { synced: true });
  const broken = new Set(
    h
      .links()
      .slice(0, 90)
      .map((link) => link.sourceBatchId),
  );
  h.fake.intercept = (id) => (id !== undefined && broken.has(id) ? new Response("[]") : undefined);
  h.database
    .prepare(
      "UPDATE brewfather_beverage_links SET sync_state = 'error' WHERE sync_state = 'synced' AND source_batch_id < ?",
    )
    .run(batchId(90));
  const read = new Set<string>();
  for (let hour = 1; hour <= 12; hour += 1) {
    h.clock.set(START + hour * HOUR);
    await h.sync();
    h.fake.reads.forEach((id) => read.add(id));
  }
  assert.equal(read.size, 60, "every healthy batch was read");
  assert.equal(h.states().error, 90, "and the broken ones still show as errors");
});

void test("finishing a keg can still complete its batch after syncs used their share", async (context) => {
  const h = setup(context, 150);
  h.clock.set(START + MINUTE);
  await h.sync();
  assert.equal((await h.sync()).requestLimitReached, true);
  const completed = await h.beverages.completeBrewfatherBatch(h.link(3).beverageId);
  // The fake batch is already Completed, so the check itself had to get through.
  assert.equal(completed.outcome, "already_terminal");
  h.fake.batches.get(batchId(4))!.status = "Conditioning";
  assert.equal(
    (await h.beverages.completeBrewfatherBatch(h.link(4).beverageId)).outcome,
    "completed",
  );
  assert.deepEqual(h.fake.patched, [batchId(4)]);
});

void test("a real server error still marks its batch, and only its batch, as failed", async (context) => {
  const h = setup(context, 5);
  h.fake.intercept = (id) =>
    id === batchId(2) ? new Response("private body", { status: 400 }) : undefined;
  const result = await h.sync();
  assert.equal(result.linkedErrors, 1);
  assert.equal(result.linkedSynced, 4);
  assert.equal(result.failures?.[0]?.providerStatus, 400);
  assert.equal(h.link(2).syncState, "error");
  assert.match(h.link(2).lastErrorMessage ?? "", /HTTP 400/u);
  const status = h.beverages.getBrewfatherStatus();
  assert.equal(status.connectionState, "partial");
  assert.equal(status.hasFailedLinks, true);
  assert.equal(status.links.failed, 1);
});

void test("Brewfather's own rate limit is an error that stops the sync without blaming the batches", async (context) => {
  const h = setup(context, 20);
  h.fake.intercept = (id) =>
    id !== undefined && h.fake.reads.length === 3
      ? new Response("", { status: 429, headers: { "retry-after": "600" } })
      : undefined;
  const result = await h.sync();
  assert.equal(result.linkedSynced, 3);
  assert.equal(result.linkedErrors, 0);
  assert.equal(result.linkedWaiting, 17);
  assert.equal(result.requestLimitReached, undefined);
  assert.match(result.error ?? "", /rate limited requests.*HTTP 429/u);
  assert.equal(result.failures?.[0]?.providerStatus, 429);
  assert.deepEqual(h.states(), { synced: 3, pending: 17 });
  assert.equal(h.beverages.getBrewfatherStatus().connectionState, "partial");

  h.fake.intercept = undefined;
  h.clock.advance(11 * MINUTE);
  assertNoFailure(await h.sync(), "after the wait");
  assert.equal(h.beverages.getBrewfatherStatus().connectionState, "healthy");
});

void test("a rejected key stops the sync at once and shows as disconnected", async (context) => {
  const h = setup(context, 20);
  h.fake.intercept = (id) =>
    id !== undefined && h.fake.reads.length === 3 ? new Response("", { status: 401 }) : undefined;
  const result = await h.sync();
  assert.equal(result.authenticationFailed, true);
  assert.equal(result.linkedErrors, 1);
  assert.equal(h.fake.reads.length, 3);
  assert.deepEqual(h.states(), { synced: 3, error: 1, pending: 16 });
});

void test("a batch Brewfather refuses does not stop the others from being refreshed", async (context) => {
  const h = setup(context, 150, { synced: true });
  h.fillKeg(0);
  h.fake.intercept = (id) => (id === batchId(0) ? new Response("", { status: 403 }) : undefined);
  const result = await h.sync();
  assert.equal(result.linkedErrors, 1);
  assert.equal(result.linkedSynced, 20);
  assert.equal(result.failures?.[0]?.providerStatus, 403);
});

void test("changing the account during a link read stops every further request", async (context) => {
  const h = setup(context, 20);
  h.fake.intercept = (id) => {
    if (id !== undefined && h.fake.reads.length === 2)
      h.beverages.setBrewfatherAccount({ userId: "other-user", apiKey: "other-key" });
    return undefined;
  };
  const result = await h.sync();
  assert.equal(result.linkedSynced, 2);
  assert.equal(h.fake.reads.length, 3, "only the request already under way");
  assert.deepEqual(h.states(), { synced: 2, pending: 18 });
});

void test("a batch without a recipe takes its turn like any other", async (context) => {
  const h = setup(context, 60);
  for (const batch of h.fake.batches.values()) delete (batch as { recipe?: unknown }).recipe;
  await h.sync();
  assert.deepEqual(h.states(), { synced: 60 });
  h.clock.set(START + 2 * HOUR);
  await h.sync();
  assert.equal(h.fake.reads.length, 20);
});

void test("an account changed during discovery stores nothing from the old account", async (context) => {
  const h = setup(context, 3, { synced: true });
  for (const batch of h.fake.batches.values()) batch.measuredFg = 1.02;
  h.fake.intercept = () => {
    h.fake.intercept = undefined;
    h.beverages.setBrewfatherAccount({ userId: "other-user", apiKey: "other-key" });
    return undefined;
  };
  const before = h.beverages.listCandidates();
  const result = await h.sync();
  assert.equal(result.linkedSynced, 0);
  assert.deepEqual(h.fake.reads, []);
  assert.deepEqual(h.states(), { synced: 3 });
  assert.deepEqual(h.beverages.listCandidates(), before);
});
