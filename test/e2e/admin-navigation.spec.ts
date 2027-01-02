/// <reference lib="dom" />

// #253 navigation: one menu button, the full breadcrumb, and link tabs.
import { expect, test, type Page } from "@playwright/test";

import { signIn, waitForAdminView } from "./helpers.ts";

/** The wide-screen breadcrumb as [label, href]; the current page has no href. */
async function trail(page: Page): Promise<(readonly [string, string | null])[]> {
  return page
    .locator(".admin-breadcrumbs__trail li")
    .evaluateAll((items) =>
      items.map(
        (item) =>
          [
            (item.textContent ?? "").trim(),
            item.querySelector("a")?.getAttribute("href") ?? null,
          ] as const,
      ),
    );
}

test("the sections always show on a wide screen, and wait behind one Menu button on a phone", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/connections");
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const sections = page.getByRole("navigation", { name: "Admin sections" });
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(sections).toBeVisible();
    await expect(menu).toBeHidden();
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(sections).toBeHidden();
  const box = (await menu.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(24);
  expect(box.height).toBeGreaterThanOrEqual(24);

  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  const header = (await page.getByRole("banner").boundingBox())!;
  expect((await sections.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  // The same button closes it, and focus stays on the button.
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  await expect(sections).toBeHidden();
  // So does choosing a page.
  await menu.click();
  await sections.getByRole("link", { name: "Activity log" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Activity log" })).toBeVisible();
  await expect(sections).toBeHidden();
});

test("every sub-page's breadcrumb links each ancestor, and phones link the parent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto("/admin/keg-room/kegs");
  const kegHref = await page
    .locator('main a[href^="/admin/keg-room/kegs/"]:not([href$="/new"])')
    .first()
    .getAttribute("href");
  await page.goto("/admin/connections");
  const sourceHref = await page
    .locator('main th a[href^="/admin/connections/"]')
    .first()
    .getAttribute("href");
  await page.goto("/admin/taps");
  const tapHref = await page
    .locator('main a[href^="/admin/taps/"]:not([href$="/new"])')
    .first()
    .getAttribute("href");

  const cases: readonly [string, readonly (readonly [string, string])[]][] = [
    ["/admin/taps", []],
    [tapHref!, [["Taps", "/admin/taps"]]],
    ["/admin/taps/new", [["Taps", "/admin/taps"]]],
    ["/admin/beverages/new", [["Beverages", "/admin/beverages"]]],
    ["/admin/keg-room/kegs", [["Hardware & Settings", "/admin/sections/hardware"]]],
    [
      kegHref!,
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Kegs", "/admin/keg-room/kegs"],
      ],
    ],
    [
      "/admin/keg-room/kegs/new",
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Kegs", "/admin/keg-room/kegs"],
      ],
    ],
    ["/admin/keg-room/fills/new", [["Keg Room", "/admin/keg-room"]]],
    ["/admin/connections", [["Hardware & Settings", "/admin/sections/hardware"]]],
    [
      "/admin/connections/default",
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Connections", "/admin/connections"],
      ],
    ],
    [
      sourceHref!,
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Connections", "/admin/connections"],
      ],
    ],
    [
      "/admin/connections/new/webhook",
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Connections", "/admin/connections"],
        ["Add connection", "/admin/connections/new"],
      ],
    ],
    ["/admin/display/shared", [["Display Studio", "/admin/display"]]],
    [
      "/admin/logs/sessions",
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Activity log", "/admin/logs"],
      ],
    ],
    ["/admin/system", [["Hardware & Settings", "/admin/sections/hardware"]]],
    [
      "/admin/equipment/new",
      [
        ["Hardware & Settings", "/admin/sections/hardware"],
        ["Equipment", "/admin/equipment"],
      ],
    ],
    ["/admin/simulator", []],
  ];
  for (const [path, ancestors] of cases) {
    await page.goto(path);
    await waitForAdminView(page);
    const crumbs = await trail(page);
    expect(crumbs[0], path).toEqual(["Admin", "/admin/overview"]);
    expect(crumbs.slice(1, -1), path).toEqual(ancestors);
    expect(crumbs.at(-1)![1], `${path} ends at the current page`).toBeNull();
    await expect(page.locator('.admin-breadcrumbs [aria-current="page"]')).toHaveCount(1);
  }
  for (const [path, ancestors] of cases.filter(([, ancestors]) => ancestors.length > 0)) {
    await page.goto(path);
    await page.setViewportSize({ width: 375, height: 812 });
    const back = page.locator(".admin-breadcrumbs__back");
    await expect(back, path).toBeVisible();
    await expect(back).toHaveAttribute("href", ancestors.at(-1)![1]);
    await expect(back).toHaveAccessibleName(`Back to ${ancestors.at(-1)![0]}`);
    await expect(page.locator(".admin-breadcrumbs__trail")).toBeHidden();
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  // The old ways back are gone.
  for (const path of ["/admin/taps/new", kegHref!, "/admin/keg-room/fills/new"]) {
    await page.goto(path);
    await expect(page.getByRole("link", { name: /^(?:← |Back to )/u })).toHaveCount(0);
  }
});

test("tabs are real links that mark the current page", async ({ page }) => {
  await signIn(page);
  for (const [start, section, tab, url] of [
    ["/admin/keg-room", "Keg Room", "History", /\/admin\/keg-room\?state=ended$/u],
    ["/admin/equipment", "Equipment", "Kegs", /\/admin\/keg-room\/kegs$/u],
    ["/admin/display", "Display Studio", "This display", /\/admin\/display\/this-display$/u],
    ["/admin/logs", "Activity log", "Retention", /\/admin\/logs\/retention$/u],
  ] as const) {
    await page.goto(start);
    const tabs = page.getByRole("navigation", { name: `${section} pages`, exact: true });
    await tabs.getByRole("link", { name: tab, exact: true }).click();
    await expect(page).toHaveURL(url);
    const current = tabs.locator('[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText(tab);
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the selected tab's bar keeps 3:1 contrast (${colorScheme})`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme });
    const page = await context.newPage();
    try {
      await signIn(page);
      await page.goto("/admin/logs");
      const ratio = await page.locator('.tabs__link[aria-current="page"]').evaluate((link) => {
        const rgb = (colour: string): number[] => (colour.match(/[\d.]+/gu) ?? []).map(Number);
        const luminance = ([r, g, b]: number[]): number => {
          const channel = (value: number): number => {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
        };
        let ground = rgb(getComputedStyle(document.body).backgroundColor);
        for (let node = link.parentElement; node; node = node.parentElement) {
          const colour = rgb(getComputedStyle(node).backgroundColor);
          if (colour.length < 4 || colour[3]! > 0) {
            ground = colour;
            break;
          }
        }
        const [light, dark] = [
          luminance(rgb(getComputedStyle(link).borderBottomColor)),
          luminance(ground),
        ].sort((x, y) => y - x);
        return (light! + 0.05) / (dark! + 0.05);
      });
      expect(ratio).toBeGreaterThanOrEqual(3);
    } finally {
      await context.close();
    }
  });
}

test("Log out ends the session", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/system");
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/login/u);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login$/u);
});
