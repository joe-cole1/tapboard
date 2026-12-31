/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";
import type { AdminOverview, AdminSession } from "../../src/shared/web/admin.ts";
import type { AdminTapView } from "../../src/features/taps/types.ts";
import { signIn } from "./helpers.ts";

async function overview(page: Page): Promise<AdminOverview> {
  const response = await page.request.get("/api/admin/overview");
  expect(response.ok()).toBe(true);
  return (await response.json()) as AdminOverview;
}

async function mutationHeaders(page: Page) {
  const session = (await (await page.request.get("/api/admin/session")).json()) as AdminSession;
  return {
    origin: new URL(page.url()).origin,
    "x-csrf-token": session.csrfToken,
    "x-tapboard-workspace": session.workspace,
  };
}

async function expectCounts(page: Page, view: AdminOverview, timeout = 8_000) {
  const taps = page.getByRole("table", { name: "On tap" });
  await expect(taps.getByRole("row")).toHaveCount(view.taps.length + 1, { timeout });
  for (const [region, counts] of [
    ["Keg Room", view.kegRoom],
    ["Connections", view.connections],
  ] as const) {
    for (const { label, value, href } of counts) {
      const link = page
        .getByRole("region", { name: region, exact: true })
        .getByRole("link", { name: `${label} ${value}`, exact: true });
      await expect(link).toHaveAttribute("href", href, { timeout });
      // Keg Room and Kegs open in the console. The other pages are still documents of their own.
      if (region === "Keg Room") await expect(link).not.toHaveAttribute("target");
      else await expect(link).toHaveAttribute("target", "_top");
    }
  }
  await expect(
    page
      .getByRole("region", { name: "Connections" })
      .getByText(view.connectivity.label, { exact: true }),
  ).toBeVisible({ timeout });
}

test("the default Live Home renders inventory, refreshes on SSE and retries a failed read", async ({
  page,
}) => {
  const streams: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/events") streams.push(request.url());
  });
  await signIn(page);
  await expect(page).toHaveTitle(/^Home ·/u);
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  await expectCounts(page, await overview(page));
  await expect.poll(() => streams.length).toBe(1);

  const { taps } = (await (await page.request.get("/api/admin/taps")).json()) as {
    taps: AdminTapView[];
  };
  const tap = taps.find(({ tapNumber }) => tapNumber === 1)!;
  const headers = await mutationHeaders(page);
  const update = async (name: string | null) => {
    const result = await page.request.patch(`/api/admin/taps/${tap.id}`, {
      headers,
      data: { name },
    });
    expect(result.ok()).toBe(true);
  };
  const api = "**/api/admin/overview";
  try {
    await page.route(api, (route) =>
      route.fulfill({
        status: 503,
        json: {
          error: {
            code: "overview.unavailable",
            message: "Home could not be loaded. Reference: fixture.",
          },
        },
      }),
    );
    await update("Home refresh fixture");
    await expect(page.getByRole("alert")).toContainText("Showing the last available information.");
    await expect(page.getByRole("alert")).toContainText("Reference: fixture.");
    await expect(page.getByRole("link", { name: "Tap 1 — Home refresh fixture" })).toHaveCount(0);
    await page.unroute(api);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Tap 1 — Home refresh fixture" }).first(),
    ).toBeVisible();
  } finally {
    await page.unroute(api);
    await update(tap.name);
  }
  expect(streams).toHaveLength(1);
});

test("Simulation Home uses its own inventory and links attention and connection filters", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const live = await overview(page);
  const rail = page.getByRole("navigation", { name: "Admin sections" });
  await rail.getByRole("link", { name: "Sandbox" }).click();
  try {
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    await expect(page.locator("[data-admin-workspace]")).toHaveText("Simulation", {
      timeout: 20_000,
    });
    await rail.getByRole("link", { name: "Home", exact: true }).click();
    // The Simulation connections come online one after another, so the counts can still change
    // between reading them and reading the page.
    await expect(async () => {
      const simulation = await overview(page);
      expect(simulation.kegRoom).not.toEqual(live.kegRoom);
      await expectCounts(page, simulation, 500);
    }).toPass({ timeout: 20_000 });
    await expect(page.getByRole("table", { name: "On tap" })).toContainText("Sample Quiet Tap");
    await expect(page.getByText(/Measured fixture beer/u)).toHaveCount(0);
    const attention = page.getByRole("region", { name: "Needs attention", exact: true });
    const quiet = attention.getByRole("link", { name: /Sample Quiet Tap/u });
    await expect(quiet).toHaveAttribute("href", /\/admin\/taps\/[^/]+\/sensors$/u);
    await quiet.click();
    await expect(page).toHaveURL(/\/admin\/taps\/[^/]+\/sensors$/u);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Sample Quiet Tap");
    for (const [name, status] of [
      ["Working", "working"],
      ["Needs attention", "attention"],
    ] as const) {
      await page.goto("/admin/overview");
      const tile = page
        .getByRole("region", { name: "Connections" })
        .getByRole("link", { name: new RegExp(`^${name} \\d+$`, "u") });
      await tile.click();
      await expect(page).toHaveURL(`/admin/connections?status=${status}`);
      await expect(page.locator('main select[name="status"]')).toHaveValue(status);
    }
  } finally {
    const headers = await mutationHeaders(page);
    if (headers["x-tapboard-workspace"] === "simulation") {
      const back = await page.request.post("/api/admin/workspace", {
        headers,
        data: { workspace: "live" },
      });
      expect(back.ok()).toBe(true);
    }
  }
  await page.goto("/admin");
  await expect(page.locator("[data-admin-workspace]")).toHaveText("Live");
  await expectCounts(page, live);
});

test("bookmarked Home returns after sign-in, and Admin 404 recovers through the rail", async ({
  page,
}) => {
  const path = "/admin/overview?view=all&view=two&q=a%20b";
  await page.goto(path);
  expect(new URL(page.url()).searchParams.get("next")).toBe(path);
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.goto("/admin?notice=Saved.&error=Check+the+setting.");
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Check the setting.");

  const missing = await page.goto("/admin/missing-home-test?view=1");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page).toHaveTitle(/^Page not found ·/u);
  await expect(page.getByRole("main")).toBeFocused();
  await page.getByRole("link", { name: "Back to Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("a Home read canceled during navigation cannot restore data after workspace switching", async ({
  page,
}) => {
  test.setTimeout(50_000);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const path = "/api/admin/overview";
  let pause = true;
  await page.route(`**${path}`, async (route) => {
    if (!pause) {
      await route.continue();
      return;
    }
    pause = false;
    const response = await route.fetch();
    held.resolve();
    await release.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  const rail = page.getByRole("navigation", { name: "Admin sections" });
  try {
    await signIn(page);
    await held.promise;
    const canceled = page.waitForEvent(
      "requestfailed",
      (request) => new URL(request.url()).pathname === path,
    );
    await rail.getByRole("link", { name: "Sandbox" }).click();
    await canceled;
    const enter = page.getByRole("switch", { name: "Enable simulation" });
    await enter.click();
    await expect(page.locator("[data-admin-workspace]")).toHaveText("Simulation", {
      timeout: 20_000,
    });
    await rail.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page.getByRole("table", { name: "On tap" })).toContainText("Sample Quiet Tap");
    release.resolve();
    await expect(page.getByRole("table", { name: "On tap" })).toContainText("Sample Quiet Tap");
    await expect(page.getByText(/Measured fixture beer/u)).toHaveCount(0);
    await rail.getByRole("link", { name: "Sandbox" }).click();
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    await expect(page.locator("[data-admin-workspace]")).toHaveText("Live");
  } finally {
    release.resolve();
    const headers = await mutationHeaders(page);
    if (headers["x-tapboard-workspace"] === "simulation") {
      await page.request.post("/api/admin/workspace", { headers, data: { workspace: "live" } });
    }
  }
});

test("an expired Home session removes Admin data until PIN re-entry", async ({ page }) => {
  await signIn(page);
  const privateBeer = page.getByText(/Measured fixture beer/u);
  await expect(privateBeer).toBeVisible();
  const headers = await mutationHeaders(page);
  const response = await page.request.post("/admin/logout", {
    form: { _csrf: headers["x-csrf-token"] },
    headers: { origin: headers.origin },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  const curtain = page.getByRole("dialog", { name: "Admin session locked" });
  await expect(curtain).toHaveCount(1);
  await expect(privateBeer).toHaveCount(0);
  const pin = curtain.getByLabel("Admin PIN");
  await expect(pin).toBeFocused();
  await pin.fill("1234");
  await expect(curtain).toHaveCount(0);
  await expect(privateBeer).toBeVisible();
});
