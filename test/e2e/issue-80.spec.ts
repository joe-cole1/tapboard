/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";
import type { AdminSession } from "../../src/shared/web/admin.ts";
import { saveLive, secondDevice, signIn, waitForAdminView } from "./helpers.ts";

/** The value of each named field of a page, once it shows them. */
async function readFields(page: Page, fields: readonly string[]): Promise<Record<string, string>> {
  await waitForAdminView(page);
  const values: Record<string, string> = {};
  for (const field of fields)
    values[field] = await page.locator(`main input[name="${field}"]`).inputValue();
  return values;
}

test("System and the Activity log save, filter, sign browsers out, and keep secrets and their width", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const other = await secondDevice(browser);
  const calculation = page.locator('form[action$="/system/actions/calculation"]');
  const retention = page.locator('form[action$="/logs/actions/retention"]');
  const serving = calculation.getByLabel("Default serving size (fl oz)");
  const activity = retention.getByLabel("Activity log (days)");
  const save = async (path: string, field: typeof serving, value: string, label: string) => {
    await page.goto(path);
    await field.fill(value);
    await saveLive(path === "/admin/system" ? calculation : retention, label);
  };
  await page.goto("/admin/system");
  await expect(page.getByRole("heading", { name: "System", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Stored records", exact: true })).toBeVisible();
  const defaults = await readFields(page, ["fallbackFg", "servingSizeMl"]);
  await page.goto("/admin/logs/retention");
  const kept = await readFields(page, [
    "activityDays",
    "rawSeconds",
    "receiptSeconds",
    "reconnectSeconds",
    "outboxDays",
  ]);
  try {
    // Only the changed field changes, so shared fixtures keep their gravity.
    const size = defaults.servingSizeMl === "10" ? "16" : "10";
    await save("/admin/system", serving, size, "Save default values");
    await page.reload();
    expect(await readFields(page, ["fallbackFg", "servingSizeMl"])).toEqual({
      ...defaults,
      servingSizeMl: size,
    });
    const days = String(Number(kept.activityDays) + (Number(kept.activityDays) < 3650 ? 1 : -1));
    await save("/admin/logs/retention", activity, days, "Save");
    await page.reload();
    expect(await readFields(page, Object.keys(kept))).toEqual({ ...kept, activityDays: days });

    await page.goto("/admin/logs");
    await page.getByLabel("Show").selectOption("admin");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/\/admin\/logs\?category=admin$/u);
    const rows = page.getByRole("table", { name: "Activity log entries" }).locator("tbody tr");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeLessThanOrEqual(50);
    for (const row of await rows.all())
      await expect(row.getByRole("cell").last()).toHaveText("Admin");

    const cookies = [...(await page.context().cookies()), ...(await other.context().cookies())];
    const mine = (await (await page.request.get("/api/admin/session")).json()) as AdminSession;
    const secrets = cookies
      .map(({ value }) => value)
      // The page holds its own request token, as every page of the console does.
      .filter((value) => value !== mine.csrfToken);
    expect(secrets.length).toBeGreaterThanOrEqual(3);
    for (const path of [
      "/admin/system",
      "/admin/logs/retention",
      "/admin/logs/sessions",
      "/admin/logs?category=admin",
    ]) {
      const answers: string[] = [];
      const reads: Promise<void>[] = [];
      page.on("response", (response) => {
        if (/\/api\/admin\/(?:system|logs)\//u.test(response.url()))
          reads.push(response.text().then((text) => void answers.push(text)));
      });
      await page.goto(path);
      await waitForAdminView(page);
      await Promise.all(reads);
      page.removeAllListeners("response");
      expect(answers.length, path).toBeGreaterThan(0);
      const shown = [await page.content(), ...answers].join("\n");
      for (const privateValue of [
        "PRIVATE_MAINTENANCE_NOTE",
        "PRIVATE_DISABLED_NOTE",
        "PRIVATE_RETIRED_NOTE",
        "PRIVATE_BREWFATHER_USER",
        "PRIVATE_BREWFATHER_API_KEY",
        "LIVE_MYSTERY_SECRET_77",
        "ISSUE_79_PRIVATE_HA_TOKEN",
        "ISSUE_79_PRIVATE_HEADER_SECRET",
        "https://issue-79-private.invalid/webhook-secret",
        ...secrets,
      ])
        expect(shown, path).not.toContain(privateValue);
      expect(shown).not.toMatch(/session_digest|csrf_digest|details_json/u);
      for (const width of [390, 800, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          `${path} at ${width}px`,
        ).toBe(true);
      }
    }

    // Signing a browser out waits behind a disclosure.
    const theirs = (await (await other.request.get("/api/admin/logs/views/sessions")).json()) as {
      sessions: { id: string; isCurrent: boolean }[];
    };
    const otherId = theirs.sessions.find(({ isCurrent }) => isCurrent)!.id;
    await page.goto("/admin/logs/sessions");
    const card = page.getByRole("article").filter({ has: page.locator(`#session-${otherId}`) });
    await expect(card.getByRole("button", { name: "Sign out", exact: true })).toBeHidden();
    await card.locator("summary", { hasText: "Sign out that browser" }).click();
    await card.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByText("Session signed out.")).toBeVisible();
    await expect(card).toHaveCount(0);
    await other.goto("/admin/logs/sessions");
    await expect(other).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Flogs%2Fsessions$/u);
  } finally {
    await save("/admin/system", serving, defaults.servingSizeMl!, "Save default values");
    await save("/admin/logs/retention", activity, kept.activityDays!, "Save");
    await other.context().close();
  }
  await page.goto("/admin/logs/sessions");
  const current = page.getByRole("article").filter({
    has: page.getByRole("heading", { name: "This session", exact: true }),
  });
  await current.locator("summary", { hasText: "Sign out this browser" }).click();
  await current.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/login/u);
  await page.goto("/admin/system");
  await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fsystem$/u);
});
