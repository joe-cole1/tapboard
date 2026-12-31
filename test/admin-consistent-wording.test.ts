// #183: one date format, one label per stored value, one filter form and one Brewfather word.
import assert from "node:assert/strict";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import {
  ADMIN_THEME_COLORS,
  DISPLAY_PALETTES,
  displayThemeColors,
} from "../src/features/display/palette.ts";
import { beverageTypeLabel } from "../src/features/web/admin/beverage-presentation.ts";
import { filterForm, timestampLabel } from "../src/features/web/admin/presentation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { AdminOverview } from "../src/shared/web/admin.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { activityPage, sessionsPage, systemPage } from "./fixtures/hardware-views.ts";
import { kegList, kegRoom } from "./fixtures/keg-room-views.ts";
import { beverageList, newBeverage } from "./fixtures/beverage-views.ts";
import { tapList } from "./fixtures/tap-views.ts";
import { withoutTags } from "./fixtures/without-tags.ts";

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;

/** The text a reader sees: markup and attribute values (such as `datetime`) removed. */
function visibleText(html: string): string {
  const withoutScripts = html.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/giu, " ");
  return withoutTags(withoutScripts, " ").replace(/\s+/gu, " ");
}

void test("Overview, the Connections list and a connection's page use the same status word", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const beverages = () => createBeverageService(database);
  assert.doesNotMatch(await admin.get("/admin/connections"), />Brewfather<\/a>/u, "not set up");
  for (const [label, overview, configure] of [
    ["Needs attention", 1, () => beverages().setBrewfatherAccount({ userId: "brewer" })],
    ["Off", 0, () => beverages().setBrewfatherSyncEnabled(false)],
  ] as const) {
    configure();
    const list = await admin.get("/admin/connections");
    const page = await admin.get("/admin/connections/default");
    const home = JSON.parse(await admin.get("/api/admin/overview")) as AdminOverview;
    assert.equal(/<td><span[^>]*class="badge[^"]*">([^<]+)</u.exec(list)?.[1], label);
    assert.match(page, new RegExp(`data-autosave-text="statusLabel"[^>]*>${label}</span>`, "u"));
    assert.equal(
      home.connections.find(({ label }) => label === "Needs attention")?.value,
      overview,
    );
  }
});

void test("Admin dates come with the words to show, never as raw ISO alone", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const times = (await sessionsPage(admin)).sessions.flatMap((session) => session.times);
  const entries = (await activityPage(admin)).items;
  const { lastCleanup } = await systemPage(admin);
  assert.ok(times.length > 0 && entries.length > 0);
  for (const { datetime, label } of [
    ...times,
    ...entries.map((item) => ({ datetime: item.occurredAt, label: item.occurredAtLabel })),
    ...(lastCleanup === null ? [] : [lastCleanup]),
  ]) {
    assert.match(datetime, ISO_TIMESTAMP);
    assert.match(label, /^[A-Z][a-z]{2} \d{1,2}, \d{4}, /u);
  }
  assert.doesNotMatch(visibleText(await admin.get("/admin/overview")), ISO_TIMESTAMP);
  assert.equal(timestampLabel("2026-11-26T04:18:00.000Z", "UTC"), "Nov 26, 2026, 4:18 AM UTC");
});

void test("stored beverage types read as words in selects and text", async (context) => {
  assert.equal(beverageTypeLabel("kombucha"), "Kombucha");
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  assert.deepEqual(
    (await newBeverage(admin)).beverageTypes.find(({ value }) => value === "kombucha"),
    { value: "kombucha", label: "Kombucha" },
  );
});

void test("a filter form offers Clear only while filtered and marks the current choice", () => {
  const options = [
    { value: "all", label: "All" },
    { value: "retired", label: "Retired" },
  ];
  const build = (q: string, state: string) =>
    filterForm({
      action: "/admin/taps",
      label: "Filter Taps",
      search: { value: q, placeholder: "Tap" },
      selects: [{ name: "state", label: "Show", value: state, defaultValue: "all", options }],
    });
  assert.equal(build("", "all").clearHref, null);
  assert.equal(build("ipa", "all").clearHref, "/admin/taps");
  assert.equal(build("", "retired").clearHref, "/admin/taps");
  assert.deepEqual(
    build("", "retired").selects[0]!.options.map((option) => option.selected),
    [false, true],
  );
});

void test("every list filter renders one Apply button and the same form", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  for (const path of ["/admin/connections"]) {
    const html = await admin.get(path);
    const forms = html.match(/<form class="form filter-form"[\s\S]*?<\/form>/gu) ?? [];
    assert.equal(forms.length, 1, path);
    const form = forms.join("");
    assert.match(form, /method="get"/u, path);
    assert.match(form, /role="search" aria-label="[^"]+"/u, path);
    assert.deepEqual(form.match(/<button[^>]*>[^<]*<\/button>/gu), [
      '<button class="button button--secondary button--small" type="submit">Apply</button>',
    ]);
  }
  // The Preact pages build their form from the same filter; admin-tap-pages.spec.ts reads it.
  const beverages = (await beverageList(admin)).filter;
  assert.deepEqual([beverages.action, beverages.clearHref], ["/admin/beverages", null]);
  assert.equal((await beverageList(admin, "?q=ipa")).filter.clearHref, "/admin/beverages");
  assert.equal((await tapList(admin)).filter.clearHref, null);
  assert.equal((await activityPage(admin)).filter.clearHref, null);
  assert.equal((await activityPage(admin, "?category=admin")).filter.clearHref, "/admin/logs");
  assert.equal((await kegRoom(admin)).filter.clearHref, null);
  assert.equal((await kegList(admin)).filter.clearHref, null);
  assert.equal((await kegList(admin, "?status=inactive")).filter.clearHref, "/admin/keg-room/kegs");
  assert.equal((await kegRoom(admin, "?state=on_tap")).filter.clearHref, "/admin/keg-room");
  const retired = (await tapList(admin, "?state=retired")).filter;
  assert.equal(retired.clearHref, "/admin/taps");
  assert.deepEqual(
    retired.selects[0]!.options.filter(({ selected }) => selected).map(({ value }) => value),
    ["retired"],
  );
});

void test("theme-color follows each layout's real background", () => {
  assert.deepEqual(ADMIN_THEME_COLORS, [
    { color: DISPLAY_PALETTES.admin_light!.background, media: "(prefers-color-scheme: light)" },
    { color: DISPLAY_PALETTES.admin_dark!.background, media: "(prefers-color-scheme: dark)" },
  ]);
  assert.deepEqual(displayThemeColors("warm_pub"), [
    { color: DISPLAY_PALETTES.warm_pub!.background, media: null },
  ]);
  assert.deepEqual(
    displayThemeColors("auto").map((item) => item.color),
    [DISPLAY_PALETTES.light_minimal!.background, DISPLAY_PALETTES.modern_dark!.background],
  );
});

void test("Admin and public pages carry the favicon and theme-color, and the icon is served", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  for (const path of ["/admin/overview", "/"]) {
    const html = await admin.get(path);
    assert.match(
      html,
      /<link rel="icon" href="\/assets\/svg\/favicon.svg" type="image\/svg\+xml" \/>/u,
    );
    assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}"/u);
  }
  const icon = await admin.get("/assets/svg/favicon.svg");
  assert.match(icon, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/u);
});
