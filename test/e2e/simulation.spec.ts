/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import type { SimulationStatus } from "../../src/features/simulation/ui-types.ts";
import type { PublicDashboardView } from "../../src/features/dashboard/types.ts";
import { publicBootstrap } from "../fixtures/public-bootstrap.ts";
import { enterSimulation, resetSimulation, signIn, waitForAdminView } from "./helpers.ts";

test("simulation workspace: actual live pour, pause, persistent exit/reentry, reset and mobile layout", async ({
  page,
  context,
}) => {
  test.setTimeout(65_000);
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(/\/admin(?:\?|$)/u);
  await page.evaluate(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: "warm_pub" } }),
    );
    localStorage.setItem(
      "tapboard.v2.simulation.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: "cyberpunk" } }),
    );
  });
  await page.goto("/admin/simulator");
  const toggle = page.getByRole("switch", { name: "Enable simulation" });
  if ((await toggle.getAttribute("aria-checked")) === "true") {
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  }
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page).toHaveURL(/\/admin\/simulator/u);
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6);
  const sensor = page.locator("[data-simulation-sensor]").first();
  await expect(sensor.locator("[data-sensor-status]")).toHaveText("Ready", {
    timeout: 10_000,
  });
  const noise = sensor.getByRole("switch", { name: "Noise for tap 1" });
  await expect(noise).toHaveAttribute("aria-checked", "false");
  await noise.click();
  await expect(noise).toHaveAttribute("aria-checked", "true");
  await noise.click();
  await expect(noise).toHaveAttribute("aria-checked", "false");
  const initial = (await (
    await context.request.get("/api/admin/simulation")
  ).json()) as SimulationStatus;
  const first = initial.sensors[0]!;
  const display = await context.newPage();
  await display.goto("/");
  await expect(display.locator(".workspace-banner")).toContainText("Simulation");
  await expect(display.locator("html")).toHaveAttribute("data-theme", "cyberpunk");
  // The latest reading may still be one from before Noise was turned off.
  await expect
    .poll(async () => {
      const view = (await (
        await context.request.get("/api/public/dashboard")
      ).json()) as PublicDashboardView;
      const tap = view.taps.find((candidate) => candidate.id === first.tapId)!;
      return Math.abs(tap.remainingVolumeMl! - first.remainingMl);
    })
    .toBeLessThan(0.3);
  const before = (await (
    await context.request.get("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  expect(before.taps.map((tap) => tap.beverageName)).toEqual([
    "Oktoberfest",
    "Saison",
    "Porter",
    // A Mystery Tap.
    null,
    "Bourbon Barrel Stout",
    "Grandpa Ferdinand's Bourbon Barrel-Aged Russian Imperial Stout",
  ]);
  // The Spiced Lager is a mystery before it is assigned, so guests never see its name.
  expect(before.onDeck.items.map((fill) => fill.name)).toEqual(["Hefeweizen", "Mystery beer"]);
  // The hidden batch is missing, and the mystery one has no name.
  expect(
    before.onDeck.brewing.map(({ label, items }) => [label, items.map(({ name }) => name)]),
  ).toEqual([
    ["Conditioning", ["Sample Vienna Lager"]],
    ["Cold crashing", ["Sample Porch Ale"]],
    ["Fermenting", ["Mystery beer", "Sample Pear Cider"]],
  ]);
  const barrelStory = before.taps[4]!.storyPath;
  if (!barrelStory) throw new Error("Missing history sample Story.");
  const story = await context.newPage();
  await story.goto(barrelStory);
  await expect(story.locator(".flavor-result").first()).toBeVisible();
  await expect(story.getByText("Bourbon barrel-aged", { exact: true })).toBeVisible();
  await story.close();
  await sensor.getByRole("button", { name: "Pour 12 fl oz from Tap 1", exact: true }).click();
  await expect(sensor.locator("[data-sensor-status]")).toHaveText("Pouring");
  await expect
    .poll(
      async () => {
        const state = (await (
          await context.request.get("/api/admin/simulation")
        ).json()) as SimulationStatus;
        return state.sensors[0]!.remainingMl;
      },
      { timeout: 12_000 },
    )
    .toBeCloseTo(first.remainingMl - 12 * 29.5735295625, 2);
  await expect(sensor.locator("[data-sensor-status]")).toHaveText("Ready", {
    timeout: 20_000,
  });
  const after = (await (
    await context.request.get("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  const beforeVolume = before.taps.find((tap) => tap.id === first.tapId)!.remainingVolumeMl!;
  const afterVolume = after.taps.find((tap) => tap.id === first.tapId)!.remainingVolumeMl!;
  expect(beforeVolume - afterVolume).toBeCloseTo(12 * 29.5735295625, 0);
  await display.bringToFront();
  await expect
    .poll(async () =>
      Number(
        await display
          .locator(`[data-tap-id="${first.tapId}"]`)
          .getAttribute("data-remaining-volume-ml"),
      ),
    )
    .toBeCloseTo(first.remainingMl - 12 * 29.5735295625, 0);
  await page.bringToFront();
  // Sample inventory uses the ordinary Keg Room workflow.
  await page.goto("/admin/keg-room");
  await expect(page.getByRole("heading", { name: "Keg Room", exact: true })).toBeVisible();
  await page.goto("/admin/simulator");
  // The Online switch saves without a reload and shows the server's state.
  const onlineSwitch = page
    .locator("[data-simulation-sensor]")
    .first()
    .getByRole("switch", { name: /^Online for Tap/u });
  await expect(onlineSwitch).toHaveAttribute("aria-checked", "true");
  await page.evaluate(() => window.scrollTo(0, 200));
  await onlineSwitch.scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => window.scrollY);
  await onlineSwitch.click();
  await expect(onlineSwitch).toHaveAttribute("aria-checked", "false");
  expect(new URL(page.url()).search).toBe("");
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await page.screenshot({
    path: test.info().outputPath("simulator-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeHidden();
  await page.screenshot({
    path: test.info().outputPath("simulator-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page).toHaveURL(/\/admin\/simulator/u);
  await display.bringToFront();
  await expect(display.locator(".workspace-banner")).toHaveCount(0, { timeout: 8000 });
  await expect(display.locator("html")).toHaveAttribute("data-theme", "warm_pub");
  await page.bringToFront();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(0);
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6, { timeout: 20_000 });
  await expect(page).toHaveURL(/\/admin\/simulator/u);
  const resumed = (await (
    await context.request.get("/api/admin/simulation")
  ).json()) as SimulationStatus;
  expect(resumed.sensors[0]!.tapId).toBe(first.tapId);
  expect(resumed.sensors[0]!.online).toBe(false);
  expect(resumed.sensors[0]!.remainingMl).toBeCloseTo(first.remainingMl - 12 * 29.5735295625, 2);
  await page
    .getByRole("switch", { name: "I want to replace my simulation and its history." })
    .check();
  await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
  await expect(page.getByText("Simulation reset.")).toBeVisible();
  const reset = (await (
    await context.request.get("/api/admin/simulation")
  ).json()) as SimulationStatus;
  expect(reset.sensors[0]!.tapId).not.toBe(first.tapId);
  expect(reset.sensors[0]!.online).toBe(true);
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  // The sensors go as soon as the change starts, and the next test needs it to be over.
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(0);
  await display.close();
});

test("Reset simulation never locks Admin while it replaces the session", async ({ page }) => {
  // Record the page's streams, so the test can drop one as the reset does.
  await page.addInitScript(() => {
    const sources: EventSource[] = [];
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        sources.push(this);
      }
    };
    (window as unknown as { recordedSources: EventSource[] }).recordedSources = sources;
  });
  await signIn(page);
  await enterSimulation(page);
  try {
    // Until the reset's answer brings the new session, the old one is refused everywhere.
    let isReplacing = false;
    const refused = new Set<string>();
    for (const path of ["**/api/admin/session", "**/api/admin/simulation"])
      await page.route(path, async (route) => {
        if (!isReplacing || route.request().method() !== "GET") return route.fallback();
        refused.add(new URL(route.request().url()).pathname);
        await route.fulfill({
          status: 401,
          json: { error: { code: "auth.unauthorized", message: "Sign in to continue." } },
        });
      });
    await page.route("**/simulation/actions/reset", async (route) => {
      isReplacing = true;
      await page.evaluate(() =>
        (window as unknown as { recordedSources: EventSource[] }).recordedSources
          .at(-1)!
          .dispatchEvent(new Event("error")),
      );
      await expect.poll(() => refused.size).toBe(2);
      // The page hears the refusals before the answer.
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const response = await route.fetch();
      isReplacing = false;
      await route.fulfill({ response });
    });
    await page
      .getByRole("switch", { name: "I want to replace my simulation and its history." })
      .check();
    await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
    await expect(page.getByText("Simulation reset.")).toBeVisible();
    await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6);
    // A session that really ended still locks the page.
    isReplacing = true;
    const locked = page.getByRole("dialog", { name: "Admin session locked" });
    await expect(locked).toBeVisible();
    // So does one that had ended before the reset.
    isReplacing = false;
    await page.reload();
    await page.route("**/simulation/actions/reset", (route) =>
      route.fulfill({
        status: 401,
        json: { error: { code: "auth.unauthorized", message: "Sign in to continue." } },
      }),
    );
    await page
      .getByRole("switch", { name: "I want to replace my simulation and its history." })
      .check();
    await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
    await expect(locked).toBeVisible();
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.reload();
    await resetSimulation(page);
  }
});

async function simulationEnabled(page: Page): Promise<boolean> {
  const response = await page.request.get("/api/admin/simulation");
  return response.ok() && ((await response.json()) as SimulationStatus).enabled;
}

for (const javaScriptEnabled of [true, false]) {
  test(`public simulation ${javaScriptEnabled ? "layout fits desktop and tablet" : "shows its shell prompt without JavaScript"}`, async ({
    page,
    browser,
  }) => {
    await page.goto("/admin/login");
    await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
    await expect(page).toHaveURL(/\/admin(?:\?|$)/u);
    await page.goto("/admin/simulator");
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6, { timeout: 20_000 });
    const displayContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      javaScriptEnabled,
    });
    try {
      const display = await displayContext.newPage();
      if (!javaScriptEnabled) {
        const response = await display.goto("/");
        const shell = publicBootstrap((await response?.text()) ?? "");
        expect(shell.workspace).toBe("simulation");
        expect(shell.data.page === "dashboard" && shell.data.dashboard.taps).toHaveLength(6);
        await expect(display.getByText("Enable JavaScript to use Tapboard.")).toBeVisible();
        return;
      }
      for (const viewport of [
        { width: 800, height: 900 },
        { width: 1280, height: 720 },
        { width: 1911, height: 910 },
        { width: 1920, height: 1080 },
        { width: 3840, height: 2160 },
      ]) {
        await display.setViewportSize(viewport);
        await display.goto("/");
        await expect(display.locator(".workspace-banner")).toContainText("Simulation");
        await expect(display.locator(".tap-grid > .tap-card")).toHaveCount(6);
        const layout = await display.evaluate(() => {
          const bounds = (selector: string) => {
            const rect = document.querySelector(selector)!.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
          };
          return {
            banner: bounds(".workspace-banner"),
            header: bounds(".public-header"),
            main: bounds("main[data-dashboard]"),
            grid: bounds(".tap-grid"),
            onDeck: bounds(".on-deck"),
            cards: [...document.querySelectorAll(".tap-grid > .tap-card")].map((card) => {
              const rect = card.getBoundingClientRect();
              return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
            }),
            scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
            scrollHeight: Math.max(
              document.documentElement.scrollHeight,
              document.body.scrollHeight,
            ),
          };
        });
        const label = `${viewport.width}x${viewport.height}`;
        expect(layout.banner.top, label).toBeGreaterThanOrEqual(0);
        expect(layout.banner.bottom, label).toBeLessThanOrEqual(layout.header.top + 1);
        expect(layout.header.bottom, label).toBeLessThanOrEqual(layout.main.top + 1);
        expect(layout.header.bottom, label).toBeLessThanOrEqual(layout.grid.top + 1);
        expect(layout.onDeck.top, label).toBeGreaterThanOrEqual(0);
        expect(layout.onDeck.bottom, label).toBeLessThanOrEqual(viewport.height + 1);
        expect(layout.onDeck.left, label).toBeGreaterThanOrEqual(0);
        expect(layout.onDeck.right, label).toBeLessThanOrEqual(viewport.width + 1);
        for (const card of layout.cards) {
          expect(card.top, label).toBeGreaterThanOrEqual(layout.header.bottom - 1);
          expect(card.bottom, label).toBeLessThanOrEqual(layout.onDeck.top + 1);
          expect(card.left, label).toBeGreaterThanOrEqual(0);
          expect(card.right, label).toBeLessThanOrEqual(viewport.width + 1);
        }
        expect(layout.scrollWidth, label).toBeLessThanOrEqual(viewport.width);
        expect(layout.scrollHeight, label).toBeLessThanOrEqual(viewport.height);
        if (javaScriptEnabled && viewport.width === 1911) {
          await display.screenshot({
            path: test.info().outputPath("simulation-dashboard-fixed.png"),
            animations: "disabled",
          });
        }
      }
      await display.setViewportSize({ width: 390, height: 844 });
      await display.goto("/");
      await expect(display.locator(".workspace-banner")).toContainText("Simulation");
      const mobile = await display.evaluate(() => {
        const measure = (selector: string) => {
          const box = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
          return {
            height: box.height,
            left: box.left,
            right: box.right,
            centerY: box.top + box.height / 2,
          };
        };
        return {
          banner: measure(".workspace-banner"),
          bannerLabel: measure(".workspace-banner strong"),
          bannerLink: measure(".workspace-banner a"),
          header: measure(".public-header"),
          brand: measure(".public-brand"),
          settings: measure('.public-header a[href="/admin/system"]'),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        };
      });
      expect(mobile.banner.height).toBeLessThanOrEqual(44);
      expect(Math.abs(mobile.bannerLabel.centerY - mobile.bannerLink.centerY)).toBeLessThanOrEqual(
        4,
      );
      expect(mobile.bannerLabel.right).toBeLessThanOrEqual(mobile.bannerLink.left);
      expect(mobile.header.height).toBeLessThanOrEqual(60);
      expect(Math.abs(mobile.brand.centerY - mobile.settings.centerY)).toBeLessThanOrEqual(4);
      expect(mobile.brand.right).toBeLessThanOrEqual(mobile.settings.left);
      expect(mobile.scrollWidth).toBeLessThanOrEqual(mobile.innerWidth);
    } finally {
      await displayContext.close();
      await page.goto("/admin/simulator");
      const toggle = page.getByRole("switch", { name: "Enable simulation" });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
    }
  });
}

test("Calibration has its own Simulation results and fits a phone", async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 844 });
  const toggle = page.getByRole("switch", { name: "Enable simulation" });
  const report = async (): Promise<string> => {
    await page.goto("/admin/beverages/calibration");
    await waitForAdminView(page);
    return (await page.getByRole("main").textContent())!;
  };
  expect(await simulationEnabled(page)).toBe(false);
  const liveReport = await report();
  await page.goto("/admin/simulator");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  try {
    await page.goto("/admin/beverages");
    await page.getByRole("link", { name: "Calibration", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Calibration", exact: true })).toBeVisible();
    const blind = page.getByRole("table", {
      name: "Blind answers compared with current and stored estimates",
    });
    await expect(blind.getByRole("row", { name: /Bitterness/u })).toContainText("1 beer");
    await expect(blind.getByRole("row", { name: /Bitterness/u })).toContainText("9 more needed");
    await expect(
      page.getByRole("table", { name: "Counts for answers given with the recipe showing" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  } finally {
    await page.goto("/admin/simulator");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  }
  expect(await report()).toBe(liveReport);
});

test("a connection with a long line under its name stays a low row on a tablet", async ({
  page,
}) => {
  await signIn(page);
  await enterSimulation(page);
  try {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto("/admin/connections");
    const rows = page.locator("tbody").getByRole("row");
    await expect(rows.filter({ hasText: "second choice, waiting" })).toBeVisible();
    const heights = await rows.evaluateAll((all) =>
      all.map((row) => row.getBoundingClientRect().height),
    );
    expect(Math.max(...heights)).toBeLessThan(100);
  } finally {
    await resetSimulation(page);
  }
});
