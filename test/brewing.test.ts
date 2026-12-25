import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { BrewfatherSyncCoordinator } from "../src/features/beverages/brewfather/sync.ts";
import { BrewingService } from "../src/features/beverages/brewing-service.ts";
import { sanitizeBatchSummary } from "../src/features/beverages/brewfather/sanitizer.ts";
import { listBeverageLinks, upsertCandidate } from "../src/features/beverages/repository.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";

const DAY = 86_400_000;
const START = Date.parse("2026-03-10T17:00:00.000Z");
const ALL = { conditioning: true, cold_crashing: true, fermenting: true };

interface FakeBatch {
  _id: string;
  name: string;
  status: string;
  [field: string]: unknown;
}

const fakeBatch = (id: string, status: string, more: object = {}): FakeBatch => ({
  _id: id,
  name: "Batch",
  status,
  fermentationStartDate: START - 2 * DAY,
  recipe: {
    _id: `recipe-${id}`,
    name: `Beer ${id}`,
    style: { name: `Style ${id}` },
    fermentation: {
      steps: [
        { type: "Primary", stepTemp: 20, stepTime: 6, actualTime: START - 2 * DAY },
        { type: "Primary", stepTemp: 2, stepTime: 3, actualTime: START + 4 * DAY },
      ],
    },
  },
  ...more,
});

/** Tapboard with a made-up Brewfather in this process: never the real one. */
function setup(context: TestContext, batches: FakeBatch[] = []) {
  context.mock.timers.enable({ apis: ["Date"], now: START });
  const database = openDatabase(":memory:");
  const source = new Map(batches.map((batch) => [batch._id, batch]));
  let online = true;
  const requests: string[] = [];
  const fetchFn = ((input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(url.pathname);
    if (!online) return Promise.reject(new TypeError("offline"));
    const id = /^\/v2\/batches\/(.+)$/u.exec(url.pathname)?.[1];
    if (id !== undefined) {
      const batch = source.get(id);
      return Promise.resolve(
        batch ? new Response(JSON.stringify(batch)) : new Response("", { status: 404 }),
      );
    }
    const status = url.searchParams.get("status");
    return Promise.resolve(
      new Response(JSON.stringify([...source.values()].filter((item) => item.status === status))),
    );
  }) as typeof fetch;
  const beverages = createBeverageService(database, {
    secretsService: createSecretsService(database, {
      rootKey: Buffer.alloc(32, 3).toString("base64url"),
    }),
    syncCoordinator: new BrewfatherSyncCoordinator({ fetchFn }),
  });
  context.after(() => {
    beverages.dispose();
    database.close();
  });
  const taps = createTapService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const kegs = createKegService(database);
  const brewing = new BrewingService(database, {
    beverageService: beverages,
    timeZone: () => "America/Chicago",
  });
  let kegNumber = 0;
  const h = {
    database,
    beverages,
    taps,
    fills,
    brewing,
    source,
    requests,
    setOnline: (value: boolean) => (online = value),
    later: (days: number) => context.mock.timers.setTime(Date.now() + days * DAY),
    add(ids: readonly string[], mystery: readonly string[] = []) {
      for (const id of ids)
        upsertCandidate(database, {
          ...sanitizeBatchSummary(source.get(id)!)!,
          accountId: "default",
          sourceBatchId: id,
          syncedAt: new Date().toISOString(),
        });
      return beverages
        .linkBrewfatherCandidates(
          ids.map((sourceBatchId) => ({ sourceBatchId, mystery: mystery.includes(sourceBatchId) })),
        )
        .map(({ beverage }) => beverage.id);
    },
    custom: (name: string) => beverages.createCustomBeverage({ name }).beverage.id,
    fill(beverageId: string, fillDate?: string) {
      const keg = kegs.createKeg({ kegNumber: ++kegNumber, capacityMl: 19_000 });
      return fills.createFill({
        beverageId,
        kegId: keg.id,
        ...(fillDate === undefined ? {} : { fillDate }),
      }).id;
    },
    /** Names with their days, by group, as guests see them. */
    line: (shown = ALL) =>
      Object.fromEntries(
        brewing
          .listPublic(shown)
          .map(({ label, items }) => [
            label,
            items.map(({ name, days }) => (days === null ? name : `${name}, ${days}`)),
          ]),
      ),
    save(beverageId: string, change: Partial<Parameters<BrewingService["save"]>[2]>) {
      const { choices, revision } = brewing.get(beverageId);
      return brewing.save(beverageId, revision, { ...choices, ...change });
    },
  };
  beverages.setBrewfatherAccount({ userId: "fake-user", apiKey: "fake-key" });
  return h;
}

void test("a sync brings the stage and days, which go on while Brewfather is down", async (context) => {
  const h = setup(context, [
    fakeBatch("lager", "Fermenting"),
    fakeBatch("stout", "Conditioning", {
      notes: [
        {
          type: "statusChanged",
          status: "Conditioning",
          timestamp: START - 9 * DAY,
          note: "Private words",
        },
      ],
    }),
    fakeBatch("plain", "Conditioning", { notes: [], bottlingDate: null }),
  ]);
  h.add(["lager", "stout", "plain"]);
  // Before the first sync the stage is known, and the dates aren't.
  const undated = h.line();
  assert.deepEqual([...undated.Conditioning!].sort(), ["Beer plain", "Beer stout"]);
  assert.deepEqual(undated.Fermenting, ["Beer lager"]);
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), {
    Conditioning: ["Beer stout, 9 days", "Beer plain, since today"],
    Fermenting: ["Beer lager, 4 days left"],
  });
  assert.doesNotMatch(
    JSON.stringify(h.database.prepare("SELECT * FROM beverage_brewing").all()),
    /Private words/u,
  );

  h.setOnline(false);
  h.later(5);
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), {
    Conditioning: ["Beer stout, 14 days", "Beer plain, 5 days"],
    "Cold crashing": ["Beer lager, 2 days left"],
  });

  // The same status read again keeps the day Tapboard saw it first.
  h.setOnline(true);
  h.later(1);
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line().Conditioning, ["Beer stout, 15 days", "Beer plain, 6 days"]);
});

void test("changed steps and a status outside the chosen list arrive with the next sync", async (context) => {
  const h = setup(context, [fakeBatch("lager", "Fermenting")]);
  h.beverages.setBrewfatherDiscoveryStatuses(["Fermenting"]);
  h.add(["lager"]);
  await h.beverages.syncBrewfather();
  const recipe = h.source.get("lager")!.recipe as { fermentation: { steps: unknown[] } };
  recipe.fermentation.steps = [
    { type: "Primary", stepTemp: 20, stepTime: 12, actualTime: START - 2 * DAY },
  ];
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), { Fermenting: ["Beer lager, 10 days left"] });

  // Conditioning isn't in the list request, so only the batch itself tells.
  h.source.get("lager")!.status = "Conditioning";
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), { Conditioning: ["Beer lager, since today"] });
  h.source.get("lager")!.status = "Completed";
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), {});
  assert.deepEqual(
    h.brewing.getOverview().readyToKeg.map(({ name }) => name),
    ["Beer lager"],
  );
});

void test("a batch deleted on Brewfather leaves the line, and its beverage stays", async (context) => {
  const h = setup(context, [fakeBatch("lager", "Fermenting"), fakeBatch("ale", "Fermenting")]);
  const [lager] = h.add(["lager", "ale"]);
  await h.beverages.syncBrewfather();
  h.source.delete("lager");
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), { Fermenting: ["Beer ale, 4 days left"] });
  assert.deepEqual(
    h.brewing
      .getOverview()
      .brewing.map(({ name, absence }) => [name, absence])
      .sort((left, right) => String(left).localeCompare(String(right))),
    [
      ["Beer ale", null],
      ["Beer lager", "deleted"],
    ],
  );
  assert.equal(h.beverages.getBeverage(lager!).effectivePresentation.name, "Beer lager");
  // A failed request later says nothing about the batch, so it stays off the line.
  h.setOnline(false);
  await h.beverages.syncBrewfather();
  assert.deepEqual(h.line(), { Fermenting: ["Beer ale, 4 days left"] });
});

void test("batches being brewed are read every hour within the request limit", async (context) => {
  const h = setup(
    context,
    Array.from({ length: 40 }, (_, index) =>
      fakeBatch(`b${index}`, index < 5 ? "Fermenting" : "Completed"),
    ),
  );
  h.add([...h.source.keys()]);
  await h.beverages.syncBrewfather();
  for (let hour = 0; hour < 3; hour += 1) {
    h.later(1 / 24);
    h.requests.length = 0;
    await h.beverages.syncBrewfather();
    for (let index = 0; index < 5; index += 1)
      assert.ok(h.requests.includes(`/v2/batches/b${index}`), `b${index} in hour ${hour}`);
    assert.ok(h.requests.length <= 28, `${h.requests.length} requests`);
  }
});

void test("several batches are added together or not at all", (context) => {
  const h = setup(context, [fakeBatch("a", "Fermenting"), fakeBatch("b", "Conditioning")]);
  assert.throws(() => h.beverages.linkBrewfatherCandidates([]), /at least one/u);
  h.add(["b"]);
  assert.throws(() => h.add(["a", "b"]), /already linked/u);
  assert.deepEqual(
    listBeverageLinks(h.database).map((link) => link.sourceBatchId),
    ["b"],
  );
});

void test("a mystery batch is never named, and its kegs start as mysteries", (context) => {
  const h = setup(context, [fakeBatch("secret", "Fermenting"), fakeBatch("open", "Conditioning")]);
  const [secret, open] = h.add(["secret", "open"], ["secret"]);
  assert.deepEqual(h.brewing.listPublic(ALL)[1], {
    label: "Fermenting",
    items: [{ name: "Mystery beer", style: null, days: null }],
  });
  const early = h.fill(secret!);
  h.fills.markOnDeck(early);
  assert.deepEqual(h.fills.getPublicOnDeck()[0], {
    fillId: early,
    order: 1,
    name: "Mystery beer",
    style: null,
  });
  // Turned off, kegs that are filled keep their own setting and new ones are named.
  h.save(secret!, { mystery: false });
  assert.equal(h.fills.getPublicOnDeck()[0]!.name, "Mystery beer");
  const later = h.fill(secret!);
  h.fills.markOnDeck(later);
  assert.equal(h.fills.getPublicOnDeck()[1]!.name, "Beer secret");

  // A keg made a mystery before it is On Deck is not given away by its batch either.
  const waiting = h.fill(open!);
  h.taps.setFillMystery(waiting, { mystery: true });
  assert.deepEqual(h.line(), { Conditioning: ["Mystery beer"] });
});

void test("a batch leaves the line for On Deck or a Tap, and comes back when taken off", (context) => {
  const h = setup(context, [fakeBatch("a", "Conditioning")]);
  const [beverage] = h.add(["a"]);
  const shown = () => h.line().Conditioning !== undefined;
  const fill = h.fill(beverage!);
  assert.ok(shown(), "a filled keg that isn't offered yet");
  h.fills.markOnDeck(fill);
  assert.ok(!shown(), "On Deck");
  h.fills.removeFromOnDeck(fill);
  assert.ok(shown(), "taken off On Deck");
  const tap = h.taps.createTap({ tapNumber: 1 });
  h.taps.assignFill(tap.id, { fillId: fill });
  assert.ok(!shown(), "on a Tap");
  h.taps.unassign(tap.id);
  assert.ok(!shown(), "guests drank from it");
});

void test("a stage set by hand counts days, and an older keg doesn't end it", async (context) => {
  const h = setup(context);
  const beer = h.custom("House Ale");
  const old = h.fill(beer, "2026-02-01");
  h.fills.markOnDeck(old);
  h.save(beer, { stage: "fermenting", since: "2026-03-07" });
  assert.deepEqual(h.line(), { Fermenting: ["House Ale, 3 days"] });
  h.save(beer, { stage: "cold_crashing", since: null });
  assert.deepEqual(h.line(), { "Cold crashing": ["House Ale, since today"] });
  await h.fills.kickFill(old);
  assert.deepEqual(h.line(), { "Cold crashing": ["House Ale, since today"] });
  h.fills.markOnDeck(h.fill(beer));
  assert.deepEqual(h.line(), {});
  h.save(beer, { stage: null });
  assert.equal(h.brewing.get(beer).status, null);

  for (const [since, message] of [
    ["2026-03-11", /future/u],
    ["2026-02-30", /date/u],
  ] as const)
    assert.throws(() => h.save(beer, { stage: "fermenting", since }), message);
});

void test("an outdated page can't undo Hide or Mystery", (context) => {
  const h = setup(context, [fakeBatch("a", "Fermenting")]);
  const [beverage] = h.add(["a"]);
  const { revision, choices } = h.brewing.get(beverage!);
  h.save(beverage!, { hidden: true });
  assert.deepEqual(h.line(), {});
  assert.throws(
    () => h.brewing.save(beverage!, revision, { ...choices, mystery: true }),
    /another window/u,
  );
  assert.equal(h.brewing.get(beverage!).choices.hidden, true);
  // A linked batch has no stage by hand.
  h.save(beverage!, { stage: "conditioning", since: "2026-03-01" });
  assert.equal(h.brewing.get(beverage!).status, "Fermenting");
});

void test("unlinking forgets the stage and keeps Hide and Mystery", async (context) => {
  const h = setup(context, [fakeBatch("a", "Fermenting")]);
  const [beverage] = h.add(["a"], ["a"]);
  await h.beverages.syncBrewfather();
  h.beverages.unlinkBeverage(beverage!);
  assert.deepEqual(h.line(), {});
  assert.deepEqual(h.brewing.get(beverage!).choices, {
    hidden: false,
    mystery: true,
    stage: null,
    since: null,
  });
});

void test("a group shows only while it is switched on", (context) => {
  const h = setup(context, [fakeBatch("a", "Fermenting"), fakeBatch("b", "Conditioning")]);
  h.add(["a", "b"]);
  assert.deepEqual(Object.keys(h.line({ ...ALL, fermenting: false })), ["Conditioning"]);
  assert.deepEqual(h.line({ conditioning: false, cold_crashing: true, fermenting: false }), {});
});
