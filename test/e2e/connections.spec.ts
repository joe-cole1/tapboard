/// <reference lib="dom" />

// Connections: one list, one page per connection, and a Test button whose result is a sentence.
import { expect, test } from "@playwright/test";

import { signIn } from "./helpers.ts";

for (const width of [768, 1024]) {
  test(`Connections fit and stay readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page);
    await page.goto("/admin/connections/new/webhook");
    await page.getByLabel("Name", { exact: true }).fill(`Kitchen light ${width}`);
    await page.getByLabel("Address", { exact: true }).fill("http://127.0.0.1:9/hook");
    await page.getByRole("button", { name: "Add Webhook" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Kitchen light ${width}`);
    const detail = new URL(page.url()).pathname;

    // Tapboard never calls its own server, so this test fails, and says why in words.
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByRole("alert").first()).toContainText("private network or this server");
    const history = page.getByRole("region", { name: "History" });
    // The new connection's first event can be tried meanwhile, and lands above the test.
    const result = history.getByRole("row").filter({ hasText: "Test failed:" });
    await expect(result).toHaveCount(1);
    await expect(result).toContainText("private network or this server");
    await expect(page.locator("main")).not.toContainText("webhook_dns_unsafe");
    const status = page.getByRole("region", { name: "Status" });
    await expect(status.getByText("Needs attention", { exact: true })).toBeVisible();

    // The switch changes the status word and its sentence in place.
    await status.getByRole("switch", { name: "Turned on" }).click();
    await expect(status.getByText("Off", { exact: true })).toBeVisible();
    await expect(status.getByRole("paragraph")).toHaveText("Turned off.");

    for (const path of ["/admin/connections", "/admin/connections/new", detail]) {
      await page.goto(path);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    }
    // A row is a name and a status with one line under each, so a dozen scales stay on a screen.
    await page.goto("/admin/connections");
    for (const row of await page.locator("main tbody tr").all())
      expect((await row.boundingBox())!.height).toBeLessThan(100);

    await page.goto(detail);
    await page.locator("summary", { hasText: "Remove connection" }).click();
    await page.getByRole("button", { name: "Remove connection" }).click();
    await expect(page).toHaveURL(/\/admin\/connections$/u);
    await expect(page.getByText("Connection removed.")).toBeVisible();
  });
}
