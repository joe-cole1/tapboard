/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import type { EquipmentView } from "../../src/shared/web/admin-equipment.ts";
import {
  waitForAdminView,
  addAddress,
  addBroker,
  addEquipment,
  addHomeAssistant,
  addMaintenanceKey,
  addReadKey,
  addReceiver,
  addWebhook,
  belongsTo,
  signIn,
} from "./helpers.ts";

// Admin pages share one look: section headings have one size, table words stay whole, and what
// belongs together sits together.

const TABLE_PAGES = [
  "/admin/overview",
  "/admin/taps",
  "/admin/equipment",
  "/admin/beverages",
  "/admin/keg-room",
  "/admin/keg-room?state=ended",
  "/admin/keg-room/kegs",
  "/admin/logs",
  "/admin/connections",
];

const HEADING_PAGES = [
  ...TABLE_PAGES,
  "/admin/taps/new",
  "/admin/equipment/new",
  "/admin/beverages/new",
  "/admin/beverages/from-file",
  "/admin/keg-room/kegs/new",
  "/admin/keg-room/fills/new",
  "/admin/tap-wars",
  "/admin/mystery-taps",
  "/admin/connections/default",
  "/admin/connections/new",
  "/admin/connections/new/webhook",
  "/admin/connections/new/json-webhook",
  "/admin/connections/new/json-polling",
  "/admin/connections/new/mqtt",
  "/admin/connections/new/read-key",
  "/admin/connections/new/maintenance-key",
  "/t/1",
  "/k/1",
  "/admin/display",
  "/admin/display/shared",
  "/admin/system",
  "/admin/logs/sessions",
  "/admin/logs/retention",
  "/admin/simulator",
];

/** The page and mapping of each kind of connection that has one, with something to show. */
async function mappedPages(page: Page): Promise<readonly string[]> {
  const { path, send } = await addWebhook(page, `Webhook ${Date.now()}`);
  await send({ sensors: { keg1: { temperature: 4.1 } }, door: "closed" });
  const equipment = await addEquipment(page, `Keezer ${Date.now()}`);
  await belongsTo(page, path, equipment.name, "Temperature, °C");
  await send({ sensors: { keg1: { temperature: 4.1 } }, door: "closed" });
  await addAddress(page, `Address ${Date.now()}`, "http://device.example/status");
  await expect(page.getByRole("heading", { level: 1, name: "Edit mapping" })).toBeVisible();
  const mapping = new URL(page.url()).pathname;
  const homeAssistant = await addHomeAssistant(page, `Home Assistant ${Date.now()}`);
  const webhook = await addReceiver(page, `Receiver ${Date.now()}`);
  const broker = await addBroker(page, `Broker ${Date.now()}`);
  const readKey = await addReadKey(page, `Read key ${Date.now()}`);
  return [
    equipment.path,
    path,
    `${path}/mapping`,
    mapping.replace(/\/mapping$/u, ""),
    mapping,
    homeAssistant,
    `${homeAssistant}/mapping`,
    `${homeAssistant}/filter`,
    `${homeAssistant}/live-state`,
    webhook,
    `${webhook}/format`,
    broker,
    `${broker}/mapping`,
    `${broker}/filter`,
    `${broker}/live-state`,
    readKey.path,
    await addMaintenanceKey(page, `Maintenance key ${Date.now()}`),
  ];
}

/** Ordinary words that a table cell draws over two lines, and name cells under 8rem. */
function brokenCells(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    for (const cell of document.querySelectorAll("main table tbody :is(th, td)")) {
      if (!cell.checkVisibility()) continue;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.parentElement!.checkVisibility() || node.parentElement!.closest(".sr-only"))
          continue;
        // A line may end after a hyphen or a slash; an id or a very long name may break anywhere.
        for (const match of node.textContent!.matchAll(/(?<![^\s/-])[^\s/-]{2,20}(?![^\s/-])/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
          if (lines.size > 1) problems.push(`"${match[0]}" is drawn over ${lines.size} lines`);
        }
      }
      if (cell.matches('th[scope="row"]') && cell.getBoundingClientRect().width < 127)
        problems.push(`name column is ${Math.round(cell.getBoundingClientRect().width)}px wide`);
    }
    return problems;
  });
}

for (const width of [768, 1024, 1280]) {
  test(`Admin tables keep their words whole at ${width}px`, async ({ page }) => {
    await signIn(page);
    await page.setViewportSize({ width, height: 900 });
    for (const path of [...TABLE_PAGES, ...(await mappedPages(page))]) {
      await page.goto(path);
      await waitForAdminView(page);
      if (path === "/admin/overview")
        await expect(page.getByRole("heading", { name: "On tap" })).toBeVisible();
      // The fixture has no ended Filled Keg, unless another spec ended one.
      if (TABLE_PAGES.includes(path) && !path.endsWith("state=ended"))
        await expect(page.locator("main table tbody tr").first(), path).toBeVisible();
      expect.soft(await brokenCells(page), `${path} at ${width}px`).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect.soft(overflow, `${path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
    }
  });
}

test("Equipment's warnings keep their words whole beside the menu", async ({ page }) => {
  await signIn(page);
  const { path } = await addEquipment(page, `Warned keezer ${Date.now()}`);
  const time = { datetime: "2026-12-28T22:45:00.000Z", label: "Dec 28, 2026, 10:45 PM" };
  const warnings: EquipmentView["warnings"] = [
    {
      id: "1",
      label: "Temperature too high",
      value: "50.5 °F",
      started: time,
      ended: time,
      isSeen: false,
    },
    {
      id: "2",
      label: "Temperature too low",
      value: "28.1 °F",
      started: time,
      ended: null,
      isSeen: true,
    },
    {
      id: "3",
      label: "Temperature readings stopped",
      value: null,
      started: time,
      ended: null,
      isSeen: false,
    },
  ];
  await page.route(`**/api${path}/view`, async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as EquipmentView;
    await route.fulfill({ response, json: { ...view, warnings } });
  });
  for (const width of [768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    await expect(page.getByRole("table", { name: "Warnings, newest first" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark as seen" })).toBeVisible();
    expect.soft(await brokenCells(page), `at ${width}px`).toEqual([]);
  }
});

test("every Admin section heading has the same size", async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const sizes = new Map<string, string[]>();
  for (const path of [...HEADING_PAGES, ...(await mappedPages(page))]) {
    await page.goto(path);
    await waitForAdminView(page);
    if (path === "/admin/overview")
      await expect(page.getByRole("heading", { name: "On tap" })).toBeVisible();
    const headings = await page.locator("main h2:not(.sr-only)").evaluateAll((nodes) =>
      nodes
        // A public card previewed in Admin, or a dialog, keeps its own look.
        .filter((node) => node.checkVisibility() && !node.closest(".tap-card, dialog, .preview"))
        .map((node) => [getComputedStyle(node).fontSize, node.textContent.trim()] as const),
    );
    for (const [size, text] of headings)
      sizes.set(size, [...(sizes.get(size) ?? []), `${path}: ${text}`]);
  }
  expect([...sizes.keys()], JSON.stringify([...sizes], null, 1)).toHaveLength(1);
});

test("System's status badge sits beside its button", async ({ page }) => {
  await signIn(page);
  for (const width of [1280, 1024, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/admin/system");
    const row = page.locator(".header-row").filter({ has: page.locator("#system-status") });
    const badge = (await row.locator(".badge").boundingBox())!;
    const button = (await row.locator(".button").boundingBox())!;
    const middle = (box: { y: number; height: number }): number => box.y + box.height / 2;
    expect(Math.abs(middle(badge) - middle(button)), `at ${width}px`).toBeLessThan(6);
    expect(button.x, `at ${width}px`).toBeGreaterThan(badge.x + badge.width);
  }
});

test("the sign-in card ends under its button", async ({ page }) => {
  for (const height of [700, 1000, 1400]) {
    await page.setViewportSize({ width: 1280, height });
    await page.goto("/admin/login");
    const card = (await page.locator("main").boundingBox())!;
    const button = (await page.getByRole("button", { name: "Sign in" }).boundingBox())!;
    const below = card.y + card.height - (button.y + button.height);
    expect(below, `space under the button at ${height}px`).toBeLessThan(48);
  }
});

test("the sign-in page's header runs across the top, with the card under it", async ({ page }) => {
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/admin/login");
    const card = (await page.locator("main").boundingBox())!;
    const header = (await page.getByRole("banner").boundingBox())!;
    expect(header.width, `at ${width}px`).toBeGreaterThanOrEqual(width - 1);
    expect(header.height, `at ${width}px`).toBeLessThan(160);
    expect(card.y, `at ${width}px`).toBeGreaterThanOrEqual(header.y + header.height);
    // The card sits in the middle.
    expect(Math.abs(card.x + card.width / 2 - width / 2), `at ${width}px`).toBeLessThan(2);
  }
});
