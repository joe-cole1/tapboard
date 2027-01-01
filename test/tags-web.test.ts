import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createKegService } from "../src/features/kegs/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { noonOn } from "../src/shared/time-zone.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { keg, kegList, newFilledKeg, newKeg } from "./fixtures/keg-room-views.ts";
import { tapSwap, tapTab } from "./fixtures/tap-views.ts";

/** Tap 1 pours Porter, Tap 2 is free, Tap 3 is off; Stout waits On Deck and Cider beside it. */
async function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const all = <T>(sql: string) => database.prepare<[], T>(sql).all();
  const one = <T>(sql: string) => all<T>(sql)[0]!;
  for (const tapNumber of ["1", "2", "3"])
    await admin.post("/admin/taps/create", {
      tapNumber,
      enabled: tapNumber === "3" ? "false" : "true",
      units: "us",
    });
  const kegs = createKegService(database);
  const keg: Record<number, string> = {};
  const fill: Record<string, string> = {};
  for (const [index, name] of ["Porter", "Stout", "Cider"].entries()) {
    keg[index + 1] = kegs.createKeg({
      kegNumber: index + 1,
      capacityMl: 18_927,
      currentTareG: 4_309,
    }).id;
    await admin.post("/admin/beverages/create", { name, beverageType: "beer" });
    const beverageId = one<{ id: string }>("SELECT id FROM beverages ORDER BY rowid DESC").id;
    await admin.post("/admin/fills/create", { beverageId, kegId: keg[index + 1]! });
    fill[name] = one<{ id: string }>("SELECT id FROM fills ORDER BY rowid DESC").id;
  }
  const tapId = (number: number) =>
    one<{ id: string }>(`SELECT id FROM taps WHERE tap_number = ${number}`).id;
  await admin.post(`/admin/taps/${tapId(1)}/assign`, { fillId: fill.Porter! });
  await admin.post(`/admin/fills/${fill.Stout}/on-deck`, {});
  const guest = async (path: string) => admin.request("GET", path);
  return {
    admin,
    database,
    all,
    one,
    keg,
    fill,
    tapId,
    guest,
    onTap: (number: number) =>
      all<{ fill_id: string }>(
        `SELECT fill_id FROM tap_assignment_lifecycles WHERE ended_at IS NULL AND tap_id = '${tapId(number)}'`,
      )[0]?.fill_id,
    ended: (name: string) =>
      one<{ ended_at: string | null }>(`SELECT ended_at FROM fills WHERE id = '${fill[name]}'`)
        .ended_at !== null,
    lines: () =>
      all<{ tap: number; type: string; at: string }>(
        `SELECT t.tap_number AS tap, m.maintenance_type AS type, m.performed_at AS at
         FROM tap_line_maintenance_records m JOIN taps t ON t.id = m.tap_id ORDER BY m.rowid`,
      ),
    swap: (tap: number, values: Record<string, string>) =>
      admin.post(`/api/admin/taps/${tapId(tap)}/swap`, values),
    swapRefused: async (tap: number, values: Record<string, string>) =>
      (await admin.refused(`/api/admin/taps/${tapId(tap)}/swap`, values)).message,
  };
}

void test("a Tap's tag shows guests the Story, and nothing about a Tap they can't see", async (context) => {
  const f = await taproom(context);
  const story = `/taps/${f.tapId(1)}/story?tag=1`;
  const tagged = await f.guest("/t/1");
  assert.equal(tagged.status, 302);
  assert.equal(tagged.location, story);
  assert.doesNotMatch((await f.guest(story.replace("?tag=1", ""))).body, /admin\/login/u);
  // Empty, off, unknown and nonsense look the same.
  for (const path of ["/t/2", "/t/3", "/t/99", "/t/abc", "/t/0", "/t/1e0"]) {
    const response = await f.guest(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.location, "/", path);
  }
});

void test("a keg's tag answers a guest the same for every number", async (context) => {
  const f = await taproom(context);
  const answers = await Promise.all(
    [1, 3, 99].map(async (number) => {
      const { status, body, location } = await f.guest(`/k/${number}`);
      return { status, body, location: location!.replace(String(number), "N") };
    }),
  );
  assert.deepEqual(answers[0], { status: 303, body: "", location: "/admin/login?next=%2Fk%2FN" });
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
});

void test("opening tags changes nothing, and shows what makes sense now", async (context) => {
  const f = await taproom(context);
  const count = () =>
    f.one<{ n: number }>("SELECT (SELECT count(*) FROM activity_log) AS n").n + f.lines().length;
  const before = count();
  const [tap, free, retired, keg, onTap, unknown] = [
    await f.admin.get("/api/admin/tags/tap/1"),
    await f.admin.get("/api/admin/tags/tap/2"),
    await f.admin.get("/api/admin/tags/tap/99"),
    await f.admin.get("/api/admin/tags/keg/2"),
    await f.admin.get("/api/admin/tags/keg/1"),
    await f.admin.get("/api/admin/tags/keg/77"),
  ];
  await f.admin.get("/api/admin/tags/tap/1");
  await f.admin.get(`/admin/taps/${f.tapId(1)}/swap`);
  assert.equal(count(), before);
  assert.match(tap, /Porter \(Keg 1\)[\s\S]*This line cleaned[\s\S]*Swap the keg/u);
  assert.match(free, /Put a keg on[\s\S]*This line cleaned/u);
  assert.match(retired, /No such Tap/u);
  assert.match(keg, /Put it on Tap 2[\s\S]*Put it on Tap 1/u);
  assert.match(onTap, /on Tap 1/u);
  assert.match(unknown, /"href":"\/admin\/keg-room\/kegs\/new\?number=77"/u);
  assert.equal((await newKeg(f.admin, "?number=77")).kegNumber, "77");
});

void test("a swap kicks, logs the cleaning and puts the next keg on in one step", async (context) => {
  const f = await taproom(context);
  // The one On Deck is chosen, and listed before the others.
  assert.deepEqual(
    (await tapSwap(f.admin, f.tapId(1))).waiting.map(({ label, chosen }) => [label, chosen]),
    [
      ["Stout (Keg 2)", true],
      ["Cider (Keg 3)", false],
    ],
  );
  const values = {
    current: f.fill.Porter!,
    next: f.fill.Stout!,
    lineCleaned: "true",
    mystery: "true",
  };
  assert.match(await f.swapRefused(1, values), /Confirm/u);
  assert.equal(f.ended("Porter"), false);

  const done = await f.swap(1, { ...values, confirmKick: "true" });
  assert.match(done, /^\/t\/1\?notice=/u);
  assert.equal(f.ended("Porter"), true);
  assert.equal(f.onTap(1), f.fill.Stout);
  assert.deepEqual(
    f.lines().map(({ tap, type }) => [tap, type]),
    [[1, "line_cleaned"]],
  );
  const { assignment } = (await tapTab(f.admin, f.tapId(1), "card")).tap;
  assert.equal(assignment.mystery?.enabled, true);

  // Pressed twice: the second one names a keg that is gone.
  const again = await f.swapRefused(1, { ...values, confirmKick: "true", next: "none" });
  assert.match(again, /Nothing changed/u);
  assert.equal(f.onTap(1), f.fill.Stout);
  assert.equal(f.lines().length, 1);
});

void test("a swap that can't finish changes nothing at all", async (context) => {
  const f = await taproom(context);
  await f.swap(2, { current: "", next: f.fill.Cider! });
  assert.equal(f.onTap(2), f.fill.Cider);
  const failed = await f.swapRefused(1, {
    current: f.fill.Porter!,
    confirmKick: "true",
    lineCleaned: "true",
    next: f.fill.Cider!,
  });
  assert.match(failed, /already assigned/u);
  assert.equal(f.ended("Porter"), false);
  assert.equal(f.onTap(1), f.fill.Porter);
  assert.equal(f.onTap(2), f.fill.Cider);
  assert.deepEqual(f.lines(), []);
});

void test("a swap can leave the Tap empty, and an empty Tap needs a keg", async (context) => {
  const f = await taproom(context);
  assert.match(await f.swapRefused(2, { current: "", next: "none" }), /Choose/u);
  await f.swap(1, { current: f.fill.Porter!, confirmKick: "true", next: "none" });
  assert.equal(f.ended("Porter"), true);
  assert.equal(f.onTap(1), undefined);
});

void test("cleaning buttons count a second press once and can log every line", async (context) => {
  const f = await taproom(context);
  const press = async (lines: string) =>
    (await f.admin.act(`/api/admin/taps/${f.tapId(1)}/line-cleaned`, { lines })).body.notice ?? "";
  assert.match(await press("this"), /Line logged/u);
  assert.match(await press("this"), /Already logged/u);
  assert.match(await press("all"), /All lines/u);
  assert.deepEqual(
    f
      .lines()
      .map(({ tap }) => tap)
      .sort((left, right) => left - right),
    [1, 2, 3],
  );
});

void test("a kicked keg says it isn't clean until that is logged, and can be filled anyway", async (context) => {
  const f = await taproom(context);
  const uncleaned = async () => (await keg(f.admin, f.keg[1]!)).uncleaned;
  assert.equal(await uncleaned(), null);
  await f.swap(1, { current: f.fill.Porter!, confirmKick: "true", next: "none" });
  assert.equal(await uncleaned(), "Porter");
  assert.equal(
    (await kegList(f.admin)).kegs.find(({ id }) => id === f.keg[1])?.uncleaned,
    "Porter",
  );
  assert.match(await f.admin.get("/api/admin/tags/keg/1"), /Keg cleaned/u);
  const chosen = await newFilledKeg(f.admin, `?keg=${f.keg[1]}`);
  assert.equal(chosen.chosenKegId, f.keg[1]);
  assert.ok(chosen.kegs.some(({ id }) => id === f.keg[1]));
  // Any spelling of the word in the free-text form counts; other work doesn't.
  await f.admin.post(`/admin/kegs/${f.keg[1]}/maintenance`, { maintenanceType: "New lid" });
  assert.equal(await uncleaned(), "Porter");
  const today = new Date().toISOString().slice(0, 10);
  await f.admin.post(`/admin/kegs/${f.keg[1]}/maintenance`, {
    maintenanceType: "cleaned",
    performedOn: today,
  });
  assert.equal(await uncleaned(), null);
});

void test("a button pressed after the sign-in ended says so, and leads back to the tag", async (context) => {
  const f = await taproom(context);
  const pressed = await f.admin.request("POST", `/admin/taps/${f.tapId(1)}/line-cleaned`, {
    body: "lines=this",
  });
  const location = new URL(pressed.location ?? "", "http://x");
  assert.equal(location.pathname, "/admin/login");
  assert.equal(location.searchParams.get("next"), "/t/1");
  assert.notEqual(location.searchParams.get("error"), null);
  assert.deepEqual(f.lines(), []);
});

void test("a button for a keg or Tap that is gone answers with a page", async (context) => {
  const f = await taproom(context);
  const gone = "00000000-0000-4000-8000-000000000000";
  const keg = await f.admin.postForm(`/admin/kegs/${gone}/cleaned`, {});
  assert.match(keg, /^\/admin\/keg-room\/kegs\?error=/u);
  const tap = await f.admin.postForm(`/admin/taps/${gone}/line-cleaned`, { lines: "this" });
  assert.match(tap, /^\/admin\/taps\?error=/u);
  // The page's own buttons stay where they are and say why.
  for (const [path, values] of [
    [`/api/admin/kegs/${gone}/cleaned`, {}],
    [`/api/admin/taps/${gone}/line-cleaned`, { lines: "this" }],
  ] as const)
    assert.equal((await f.admin.refused(path, values)).status, 404, path);
});

void test("a keg kicked right after a cleaning can be logged as cleaned again", async (context) => {
  const f = await taproom(context);
  const press = async () =>
    (await f.admin.act(`/api/admin/kegs/${f.keg[1]}/cleaned`, {})).body.notice ?? "";
  assert.match(await press(), /logged as cleaned/u);
  await f.swap(1, { current: f.fill.Porter!, confirmKick: "true", next: "none" });
  assert.match(await press(), /logged as cleaned/u);
  assert.match(await press(), /Already logged/u);
  assert.doesNotMatch(await f.admin.get("/api/admin/tags/keg/1"), /Not cleaned since/u);
});

void test("a cleaning is logged for the day it was done, never for tomorrow", async (context) => {
  const f = await taproom(context);
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const maintenance = `/admin/taps/${f.tapId(1)}/maintenance`;
  const cleaned = { maintenanceType: "line_cleaned" };
  for (const performedOn of [day(2), "2026-02-30", "yesterday"])
    assert.match(
      (await f.admin.refused(maintenance, { ...cleaned, performedOn })).fields?.performedOn ?? "",
      /day/u,
      performedOn,
    );
  assert.deepEqual(f.lines(), []);
  await f.admin.post(maintenance, { ...cleaned, performedOn: day(-2), allLines: "true" });
  assert.equal(f.lines().length, 3);
  assert.ok(f.lines().every(({ at }) => at === `${day(-2)}T12:00:00.000Z`));
});

void test("noon is noon in the household's zone, also when the clocks change", () => {
  const noon = (day: string, zone: string) => noonOn(day, zone)?.toISOString();
  assert.equal(noon("2026-07-01", "America/New_York"), "2026-07-01T16:00:00.000Z");
  assert.equal(noon("2026-01-01", "America/New_York"), "2026-01-01T17:00:00.000Z");
  assert.equal(noon("2026-03-08", "America/New_York"), "2026-03-08T16:00:00.000Z");
  assert.equal(noon("2026-11-01", "America/New_York"), "2026-11-01T17:00:00.000Z");
  assert.equal(noon("2026-06-01", "Pacific/Kiritimati"), "2026-05-31T22:00:00.000Z");
  assert.equal(noon("2026-06-01", "Asia/Kolkata"), "2026-06-01T06:30:00.000Z");
  assert.equal(noon("2026-02-29", "UTC"), undefined);
});

void test("a tag's page is refused when the other workspace is on, and so shows nothing of it", async (context) => {
  const f = await taproom(context);
  for (const path of ["/api/admin/tags/tap/1", "/api/admin/tags/keg/1"]) {
    const read = (workspace: string) =>
      f.admin.api("GET", path, undefined, { "x-tapboard-workspace": workspace });
    assert.equal((await read("live")).status, 200, path);
    const other = await read("simulation");
    assert.equal(other.status, 409, path);
    assert.doesNotMatch(other.body, /Porter/u);
  }
});
