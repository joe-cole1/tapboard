/// <reference lib="dom" />

import { expect, test as base } from "@playwright/test";
import type { PublicDashboardView } from "../../src/features/dashboard/types.ts";
import type { AdminSession } from "../../src/shared/web/admin.ts";
import { colours } from "./helpers.ts";
import { signInByForm } from "./helpers.ts";

interface TapVisibility {
  readonly tapIds: readonly string[];
  readonly setEnabled: (tapId: string, enabled: boolean) => Promise<void>;
}

const test = base.extend<{ tapVisibility: TapVisibility }>({
  tapVisibility: async ({ browser }, use) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const admin = await context.newPage();
    try {
      await signInByForm(admin);
      const session = (await (
        await admin.request.get("/api/admin/session")
      ).json()) as AdminSession;
      const response = await admin.request.get("/api/public/dashboard");
      expect(response.ok()).toBe(true);
      const dashboard = (await response.json()) as PublicDashboardView;
      const tapIds = dashboard.taps.map((tap) => tap.id);
      expect(tapIds.length).toBeGreaterThan(0);
      const changed = new Set<string>();
      const update = async (tapId: string, enabled: boolean): Promise<void> => {
        const updated = await admin.request.patch(`/api/admin/taps/${tapId}`, {
          headers: {
            origin: new URL(admin.url()).origin,
            "x-csrf-token": session.csrfToken,
            "x-tapboard-workspace": session.workspace,
          },
          data: { enabled },
        });
        expect(updated.status()).toBe(200);
      };
      const failures: unknown[] = [];
      try {
        await use({
          tapIds,
          setEnabled: async (tapId, enabled) => {
            // Every captured public tap was enabled before this test. Record it
            // before the request so a partial failure still gets restored.
            changed.add(tapId);
            await update(tapId, enabled);
          },
        });
      } finally {
        for (const tapId of changed) {
          try {
            await update(tapId, true);
          } catch (error) {
            failures.push(error);
          }
        }
      }
      if (failures.length > 0)
        throw new AggregateError(failures, "Could not restore fixture taps.");
    } finally {
      await context.close();
    }
  },
});

test("mobile Settings reaches PIN, System and simulation controls from an empty dashboard", async ({
  browser,
  tapVisibility,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await page.goto("/");
    const settings = page
      .locator(".public-header")
      .getByRole("link", { name: "Settings", exact: true });
    const emptyState = page.locator("[data-dashboard-empty]");
    await expect(settings).toBeVisible();
    await expect(settings).toBeInViewport();
    await expect(settings).toHaveAttribute("href", "/admin/system");
    await expect(page.locator("[data-tap-grid] > [data-tap-id]")).toHaveCount(
      tapVisibility.tapIds.length,
    );
    await expect(emptyState).toBeHidden();

    for (const tapId of tapVisibility.tapIds) await tapVisibility.setEnabled(tapId, false);
    await page.reload();
    await expect(page.locator("[data-tap-grid] > [data-tap-id]")).toHaveCount(0);
    await expect(emptyState).toBeVisible();
    await expect(
      emptyState.getByRole("heading", { name: "No Taps to display", exact: true }),
    ).toBeVisible();
    await expect(emptyState).toContainText("Admin");
    // Both Settings links are the shared secondary button (#181).
    const openSettings = emptyState.getByRole("link", { name: "Open Simulation", exact: true });
    const openSettingsLook = await colours(openSettings, ["--surface-raised"]);
    expect(openSettingsLook.background).toBe(openSettingsLook["--surface-raised"]);
    expect(openSettingsLook).toEqual(await colours(settings, ["--surface-raised"]));
    // Integrations are Admin's business; guests only learn when the display itself is offline.
    await expect(page.locator(".public-header")).not.toContainText("Disconnected");
    await expect(settings).toBeVisible();
    await expect(settings).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    await settings.click();
    // Settings opens System, so signing in leads there.
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fsystem$/u);
    await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
    await expect(page).toHaveURL(/\/admin\/system$/u);
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Admin sections" })
      .getByRole("link", { name: "Sandbox", exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/simulator$/u);
    await expect(page.getByRole("switch", { name: "Enable simulation" })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Enable simulation" })).toBeEnabled();

    await page.goto("/");
    await settings.click();
    await expect(page).toHaveURL(/\/admin\/system$/u);
  } finally {
    await context.close();
  }
});

test("live empty guidance follows the last tap disappearing and first tap returning", async ({
  page,
  tapVisibility,
}) => {
  const connected = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/public/events" && response.status() === 200,
  );
  await page.goto("/");
  await connected;
  const cards = page.locator("[data-tap-grid] > [data-tap-id]");
  const emptyState = page.locator("[data-dashboard-empty]");
  const settings = page
    .locator(".public-header")
    .getByRole("link", { name: "Settings", exact: true });
  await expect(cards).toHaveCount(tapVisibility.tapIds.length);
  await expect(emptyState).toBeHidden();
  const [lastTap, ...others] = tapVisibility.tapIds;
  expect(lastTap).toBeDefined();
  for (const tapId of others) await tapVisibility.setEnabled(tapId, false);
  await expect(cards).toHaveCount(1);
  await expect(emptyState).toBeHidden();

  await tapVisibility.setEnabled(lastTap!, false);
  await expect(cards).toHaveCount(0);
  await expect(emptyState).toBeVisible();
  await expect(settings).toBeVisible();

  await tapVisibility.setEnabled(lastTap!, true);
  await expect(cards).toHaveCount(1);
  await expect(emptyState).toBeHidden();
  await expect(cards.first()).toBeVisible();
  await expect(settings).toBeVisible();
  await expect(settings).toHaveAttribute("href", "/admin/system");
});

test("reconnect reveals empty guidance after tap removals missed by the public display", async ({
  page,
  tapVisibility,
}) => {
  await page.route("**/api/public/events*", (route) => route.abort());
  await page.goto("/");
  const cards = page.locator("[data-tap-grid] > [data-tap-id]");
  const emptyState = page.locator("[data-dashboard-empty]");
  await expect(cards).toHaveCount(tapVisibility.tapIds.length);
  await expect(emptyState).toBeHidden();
  for (const tapId of tapVisibility.tapIds) await tapVisibility.setEnabled(tapId, false);
  await expect(cards).toHaveCount(tapVisibility.tapIds.length);

  const refreshed = page.waitForResponse((response) => {
    const path = new URL(response.url()).pathname;
    return (
      path === `/api/public/dashboard/taps/${tapVisibility.tapIds[0]}` && response.status() === 404
    );
  });
  await page.unroute("**/api/public/events*");
  await refreshed;
  await expect(cards).toHaveCount(0);
  await expect(emptyState).toBeVisible();
  await expect(
    page.locator(".public-header").getByRole("link", { name: "Settings", exact: true }),
  ).toBeVisible();
});
