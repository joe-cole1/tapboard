/// <reference lib="dom" />

import { expect, test } from "@playwright/test";
import type { PublicHeaderView } from "../../src/features/dashboard/types.ts";
import type { AdminTapView } from "../../src/features/taps/types.ts";

test("integration status refreshes stay out of the public header while Admin and the JSON keep them", async ({
  browser,
  page,
}) => {
  const adminContext = await browser.newContext({ javaScriptEnabled: false });
  const admin = await adminContext.newPage();
  let restoreTap: (() => Promise<void>) | undefined;
  try {
    await admin.goto("/admin/login");
    await admin.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
    await admin.getByRole("button", { name: "Sign in" }).click();
    await expect(admin).toHaveURL(/\/admin\/overview$/u);
    const csrfToken = await admin.locator('input[name="_csrf"]').first().inputValue();
    const tapsResponse = await admin.request.get("/api/admin/taps");
    expect(tapsResponse.ok()).toBe(true);
    const { taps } = (await tapsResponse.json()) as { readonly taps: readonly AdminTapView[] };
    const tap = taps.find((candidate) => candidate.enabled && !candidate.isRetired);
    if (tap === undefined) throw new Error("Expected an enabled fixture tap.");
    const updateTapName = async (name: string | null): Promise<void> => {
      const response = await admin.request.patch(`/api/admin/taps/${tap.id}`, {
        headers: { origin: new URL(admin.url()).origin, "x-csrf-token": csrfToken },
        data: { name },
      });
      expect(response.status()).toBe(200);
    };
    const headerResponse = await page.request.get("/api/public/dashboard/header");
    expect(headerResponse.ok()).toBe(true);
    let nextHeader = (await headerResponse.json()) as PublicHeaderView;
    expect(["Connected", "Partial", "Disconnected"]).toContain(nextHeader.connectivityLabel);
    // Mock only the public projection. A normal fixture mutation below emits
    // the real SSE event and exercises the dashboard's targeted refresh path.
    await page.route("**/api/public/dashboard/header", (route) =>
      route.fulfill({ json: nextHeader }),
    );
    const connected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/public/events" && response.status() === 200,
    );
    await page.goto("/");
    await connected;
    const header = page.locator(".public-header");
    const settings = header.getByRole("link", { name: "Settings", exact: true });
    const states = [
      ["healthy", "Connected"],
      ["degraded", "Partial"],
      ["disconnected", "Disconnected"],
      ["healthy", "Connected"],
    ] as const;
    restoreTap = () => updateTapName(tap.name);
    for (const [index, [connectivity, connectivityLabel]] of states.entries()) {
      nextHeader = { ...nextHeader, connectivity, connectivityLabel };
      const refreshed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/public/dashboard/header" &&
          response.status() === 200,
      );
      const tapRefreshed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/public/dashboard/taps/${tap.id}` &&
          response.status() === 200,
      );
      await updateTapName(`Connectivity fixture ${index}`);
      await Promise.all([refreshed, tapRefreshed]);
      await expect(header).toHaveText(
        new RegExp(`^\\s*${nextHeader.tapboardName}\\s*Settings\\s*$`, "u"),
      );
      await expect(header.locator("[data-offline-status]")).toBeEmpty();
      await expect(settings).toBeVisible();
      await expect(settings).toHaveAttribute("href", "/admin/system");
    }
    await admin.goto("/admin/overview");
    await expect(
      admin.getByRole("region", { name: "Connectivity and integrations" }).locator(".status-line"),
    ).toHaveText(/Connected|Partial|Disconnected/u);
  } finally {
    try {
      await restoreTap?.();
    } finally {
      await adminContext.close();
    }
  }
});
