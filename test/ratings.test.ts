import { publicBootstrap } from "./fixtures/public-bootstrap.ts";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService, fillDeletionConfirmationLabel } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { RatingsService } from "../src/features/ratings/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { adminViewPath } from "./fixtures/admin-views.ts";
import { filledKeg } from "./fixtures/keg-room-views.ts";
import { beverageTab } from "./fixtures/beverage-views.ts";

const ORIGIN = "http://127.0.0.1:3000";

/** A running application: Tap 1 with beer, Tap 2 a Mystery, 3 empty, 4 hidden and 5 retired. */
async function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const taps = createTapService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const { beverage } = beverages.createCustomBeverage({ name: "Pale Ale", beverageType: "beer" });
  const newFill = (kegNumber: number) =>
    fills.createFill({
      beverageId: beverage.id,
      kegId: kegs.createKeg({ kegNumber, capacityMl: 19_000 }).id,
    });
  const [tap, mysteryTap, empty, hidden, retired] = [1, 2, 3, 4, 5].map((tapNumber) =>
    taps.createTap({ tapNumber }),
  );
  const fill = newFill(1);
  taps.assignFill(tap!.id, { fillId: fill.id });
  const mystery = newFill(2);
  taps.assignFill(mysteryTap!.id, { fillId: mystery.id });
  taps.setFillMystery(mystery.id, { mystery: true });
  taps.assignFill(hidden!.id, { fillId: newFill(3).id });
  taps.updateTap(hidden!.id, { enabled: false });
  taps.retireTap(retired!.id);
  const ratings = new RatingsService({ database, tapService: taps });
  const admin = await adminApp(context, database);
  const rate = (
    tapId: string,
    body: string,
    headers: Record<string, string> = { accept: "application/json" },
  ) =>
    admin.request("POST", `/api/public/taps/${tapId}/ratings`, {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: ORIGIN,
        ...headers,
      },
      body,
    });
  return {
    database,
    admin,
    taps,
    fills,
    ratings,
    rate,
    beverage,
    fill,
    mystery,
    tap: tap!,
    mysteryTap: mysteryTap!,
    noKeg: [empty!, hidden!, retired!],
  };
}

const counts = (rows: ReturnType<RatingsService["forFill"]>) =>
  rows.map(({ count, blind }) => [count, blind]);

void test("each tap on a button counts once, and blind ones are counted apart", async (context) => {
  const { rate, ratings, taps, tap, mysteryTap, fill, mystery, beverage } = await taproom(context);
  for (const rating of ["love_it", "love_it", "not_for_me"]) {
    const response = await rate(tap.id, `rating=${rating}`);
    assert.equal(response.status, 200);
    assert.equal((JSON.parse(response.body) as { rated: boolean }).rated, true);
  }
  assert.deepEqual(counts(ratings.forFill(fill.id)), [
    [1, 0],
    [0, 0],
    [2, 0],
  ]);

  await rate(mysteryTap.id, "rating=good");
  taps.setFillMystery(mystery.id, { mystery: false });
  await rate(mysteryTap.id, "rating=good");
  assert.deepEqual(counts(ratings.forFill(mystery.id)), [
    [0, 0],
    [2, 1],
    [0, 0],
  ]);
  // Both kegs held the same beverage.
  assert.deepEqual(counts(ratings.forBeverage(beverage.id)), [
    [1, 0],
    [2, 1],
    [2, 0],
  ]);
});

void test("the legacy form submission still redirects to the rating acknowledgement", async (context) => {
  const { rate, tap } = await taproom(context);
  const response = await rate(tap.id, "rating=good", { accept: "text/html" });
  assert.equal(response.status, 303);
  assert.equal(response.location, `/taps/${tap.id}/story?rated=yes#story-rating`);
  const refused = await rate(tap.id, "rating=awful", { accept: "text/html" });
  assert.equal(refused.location, `/taps/${tap.id}/story?rated=no#story-rating`);
});

void test("another site, another value and a Tap without a public keg are refused", async (context) => {
  const { rate, ratings, tap, noKeg, beverage } = await taproom(context);
  const json = { accept: "application/json" };
  assert.equal(
    (await rate(tap.id, "rating=good", { ...json, origin: "https://elsewhere.example" })).status,
    400,
  );
  for (const body of [
    "",
    "rating=",
    "rating=GOOD",
    "vote=good",
    "rating=good&x=1",
    "rating=good&rating=good",
  ])
    assert.equal((await rate(tap.id, body)).status, 400, body);
  assert.equal((await rate(tap.id, `rating=good${" ".repeat(400)}`)).status, 413);
  const answers = new Set<string>();
  for (const id of [...noKeg.map((item) => item.id), crypto.randomUUID(), "not-an-id"]) {
    const { status, body } = await rate(id, "rating=good");
    assert.equal(status, 404, id);
    answers.add(body);
  }
  // Nobody can tell a hidden Tap from one that doesn't exist.
  assert.equal(answers.size, 1);
  assert.ok(ratings.forBeverage(beverage.id).every(({ count }) => count === 0));
});

void test("guests see the likes, never the dislikes, and a mystery starts at zero", async (context) => {
  const { rate, admin, taps, tap, fill } = await taproom(context);
  const likes = async () => {
    const page = publicBootstrap((await admin.request("GET", `/taps/${tap.id}/story`)).body).data;
    assert.equal(page.page, "story");
    return page.story?.likes;
  };
  const press = async (rating: string) =>
    (JSON.parse((await rate(tap.id, `rating=${rating}`)).body) as { likes: string }).likes;
  assert.equal(await press("not_for_me"), "");
  assert.equal(await likes(), 0);
  assert.equal(await press("good"), "1 like");
  assert.equal(await press("love_it"), "2 likes");
  assert.equal(await press("not_for_me"), "2 likes");
  assert.equal(await likes(), 2);

  // The number seen beside the name must not tell which beer the mystery is.
  taps.setFillMystery(fill.id, { mystery: true });
  assert.equal(await likes(), 0);
  assert.equal(await press("good"), "1 like");
  taps.setFillMystery(fill.id, { mystery: false });
  assert.equal(await likes(), 3);
});

void test("only Story projects likes and dislikes never appear publicly", async (context) => {
  const { rate, admin, tap } = await taproom(context);
  const paths = ["/", "/api/public/dashboard", `/api/public/dashboard/taps/${tap.id}`];
  const read = async () =>
    Promise.all(
      paths.map(async (path) =>
        (await admin.request("GET", path)).body
          // Every page has its own SVG ids and place in the live updates.
          .replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/gu, "id")
          .replaceAll(/data-live-position="[^"]*"/gu, ""),
      ),
    );
  const before = await read();
  const story = async () => (await admin.request("GET", `/taps/${tap.id}/story`)).body;
  for (let index = 0; index < 3; index += 1) await rate(tap.id, "rating=love_it");
  assert.deepEqual(await read(), before);
  for (let index = 0; index < 41; index += 1) await rate(tap.id, "rating=not_for_me");
  const page = publicBootstrap(await story()).data;
  assert.equal(page.page, "story");
  assert.equal(page.story?.likes, 3);
  const api = (await admin.request("GET", `/api/public/taps/${tap.id}/story`)).body;
  assert.deepEqual(JSON.parse(api), page.story);
  assert.doesNotMatch(api, /not_for_me|dislike|guestRatings|history/u);
});

void test("the operator sees and clears the ratings of a keg", async (context) => {
  const { rate, admin, ratings, tap, mysteryTap, fill, mystery, beverage } = await taproom(context);
  // admin-keg-room.spec.ts reads the table and "No ratings yet" on the page.
  const shown = async () => (await filledKeg(admin, fill.id)).ratings;
  assert.equal(await shown(), null);
  await rate(tap.id, "rating=love_it");
  await rate(tap.id, "rating=love_it");
  await rate(mysteryTap.id, "rating=good");
  assert.deepEqual(await shown(), {
    hasBlind: false,
    rows: [
      { label: "Not for me", named: 0, blind: 0 },
      { label: "Good", named: 0, blind: 0 },
      { label: "Love it", named: 2, blind: 0 },
    ],
  });
  const usage = await beverageTab(admin, beverage.id, "usage");
  assert.deepEqual(usage.ratings, {
    hasBlind: true,
    rows: [
      { label: "Not for me", named: 0, blind: 0 },
      { label: "Good", named: 0, blind: 1 },
      { label: "Love it", named: 2, blind: 0 },
    ],
  });

  const clear = `/admin/fills/${fill.id}/ratings/clear`;
  const signedOut = await admin.request("POST", clear, {
    headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN },
    body: "",
  });
  assert.equal(signedOut.status, 303);
  assert.equal(ratings.forFill(fill.id)[2]!.count, 2);
  await admin.post(`/api/admin/fills/${fill.id}/actions/clear-ratings`, {});
  assert.equal(await shown(), null);
  assert.equal(ratings.forFill(mystery.id)[1]!.count, 1);
  assert.match(
    await admin.get(adminViewPath("/admin/logs")!),
    /Pale Ale \(Keg 1\) guest ratings cleared/u,
  );
});

void test("deleting a Filled Keg names its ratings and deletes them", async (context) => {
  const { rate, admin, fills, database, tap, fill, mystery, mysteryTap } = await taproom(context);
  await rate(tap.id, "rating=good");
  await rate(tap.id, "rating=love_it");
  await rate(mysteryTap.id, "rating=love_it");
  await fills.kickFill(fill.id, {});
  assert.match(
    (await filledKeg(admin, fill.id)).deletion.impact ?? "",
    /This also deletes 2 guest ratings\./u,
  );
  fills.deleteFill(fill.id, {
    confirmation: fillDeletionConfirmationLabel(fills.getFill(fill.id)),
  });
  assert.deepEqual(
    database.prepare<[], { fill_id: string }>("SELECT fill_id FROM fill_ratings").all(),
    [{ fill_id: mystery.id }],
  );
});
