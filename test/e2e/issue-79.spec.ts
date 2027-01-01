/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { saveLive, signIn } from "./helpers.ts";

const ENDPOINT_SENTINEL = "https://issue-79-private.invalid/webhook-secret";
const TOKEN_SENTINEL = "ISSUE_79_PRIVATE_HA_TOKEN";
const HEADER_SENTINEL = "ISSUE_79_PRIVATE_HEADER_SECRET";

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
}

test("Issue 79 outbound Admin forms hide what is private, start with safe settings, and fit", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page);

  await page.goto("/admin/connections");
  await page.getByRole("link", { name: "Add connection" }).click();
  await page.getByRole("link", { name: "Home Assistant" }).click();
  await expect(page).toHaveURL(/\/admin\/connections\/new\/home-assistant$/u);
  await page.getByLabel("Name", { exact: true }).fill("Issue 79 disabled Home Assistant");
  await page.getByLabel("Address", { exact: true }).fill("http://home-assistant.lan:8123");
  await page.getByLabel("Access token").fill(TOKEN_SENTINEL);
  const subscriptions = page.locator('input[type="checkbox"][name^="subscription_"]');
  await expect(subscriptions).toHaveCount(7);
  for (let index = 0; index < 7; index += 1) await expect(subscriptions.nth(index)).toBeChecked();
  await expect(page.getByRole("switch", { name: /^Required/u })).not.toBeChecked();
  await page.getByRole("switch", { name: /^Turned on/u }).uncheck();
  await page.getByRole("button", { name: "Add Home Assistant" }).click();
  await expect(page).toHaveURL(/\/admin\/connections\/[0-9a-f-]{36}$/u);
  await expect(page.getByText("Connection added.")).toBeVisible();
  expect(await page.content()).not.toContain(TOKEN_SENTINEL);

  await page.goto("/admin/connections/new/webhook");
  await page.getByLabel("Name", { exact: true }).fill("Issue 79 disabled webhook");
  await page.getByLabel("Address", { exact: true }).fill(ENDPOINT_SENTINEL);
  // No empty header rows: each button opens one.
  await expect(page.locator('input[name="static_header_0_name"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Add header" }).click();
  await expect(page.locator('input[name="static_header_0_name"]')).toBeVisible();
  await expect(page.locator('input[name="static_header_1_name"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Add secret header" }).click();
  await page.locator('input[name="static_header_0_name"]').fill("X-Issue-79");
  await page.locator('input[name="static_header_0_value"]').fill("tapboard");
  await page.locator('input[name="secret_header_0_name"]').fill("X-Webhook-Secret");
  await page.locator('input[name="secret_header_0_value"]').fill(HEADER_SENTINEL);
  await expect(page.getByRole("switch", { name: /^Required/u })).not.toBeChecked();
  await page.getByRole("switch", { name: /^Turned on/u }).uncheck();
  await page.getByRole("button", { name: "Add Webhook" }).click();
  await expect(page).toHaveURL(/\/admin\/connections\/[0-9a-f-]{36}$/u);
  await expect(page.getByText("Connection added.")).toBeVisible();
  await page.goto("/admin/connections");
  await expect(page.getByRole("link", { name: "Issue 79 disabled webhook" })).toBeVisible();
  const listHtml = await page.content();
  expect(listHtml).not.toContain(ENDPOINT_SENTINEL);
  expect(listHtml).not.toContain(HEADER_SENTINEL);

  await page.getByRole("link", { name: "Issue 79 disabled webhook" }).click();
  await expect(page).toHaveURL(/\/admin\/connections\/[0-9a-f-]{36}$/u);
  await expect(page.locator('input[name="static_header_0_value"]')).toHaveValue("tapboard");
  const detailHtml = await page.content();
  expect(detailHtml).not.toContain(ENDPOINT_SENTINEL);
  expect(detailHtml).not.toContain(HEADER_SENTINEL);
  expect(detailHtml).not.toContain(TOKEN_SENTINEL);
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();

  const settings = page.locator('form[action$="/settings"]');
  await settings.getByLabel("Name", { exact: true }).fill("Issue 79 renamed webhook");
  await saveLive(settings, "Save settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Issue 79 renamed webhook");
  await page.getByRole("switch", { name: /^Required/u }).click();
  await expect(page.getByRole("switch", { name: /^Required/u })).toBeChecked();

  // Removing can't be undone, so its button waits behind a disclosure.
  await page.locator("summary", { hasText: "Remove connection" }).click();
  await page.getByRole("button", { name: "Remove connection" }).click();
  await expect(page).toHaveURL(/\/admin\/connections$/u);
  await expect(page.getByText("Connection removed.")).toBeVisible();
  await page.goto("/admin/connections?status=removed");
  await page.getByRole("link", { name: "Issue 79 renamed webhook" }).click();
  await expect(page.getByText("Removed.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Save|Change|Replace|Remove/u })).toHaveCount(0);

  for (const width of [390, 800, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await assertNoHorizontalOverflow(page);
  }
  await context.close();
});

test("Issue 79 outbound settings and switches save live without leaving the page", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/connections/new/webhook");
  await page.getByLabel("Name", { exact: true }).fill("Issue 79 live webhook");
  await page.getByLabel("Address", { exact: true }).fill(ENDPOINT_SENTINEL);
  await page.getByRole("button", { name: "Add Webhook" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Issue 79 live webhook" }),
  ).toBeVisible();
  // The message that came with the address is taken out of it.
  await expect(page).not.toHaveURL(/notice=/u);
  const detailUrl = page.url();
  await page.evaluate(() => {
    (window as unknown as { stayed: boolean }).stayed = true;
  });

  const settings = page.locator('form[action$="/settings"]');
  await expect(settings.getByRole("button", { name: "Save settings" })).toBeHidden();
  await settings.getByLabel("Name", { exact: true }).fill("Issue 79 live renamed");
  await saveLive(settings, "Save settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Issue 79 live renamed");
  await settings.getByRole("switch", { name: "Low keg level" }).uncheck();
  await expect(settings.locator("[data-autosave-status]")).toHaveAttribute(
    "data-autosave-state",
    "saved",
  );

  const enabled = page.getByRole("switch", { name: "Turned on", exact: true });
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  await expect(
    page.getByRole("region", { name: "Status" }).getByText("Off", { exact: true }),
  ).toBeVisible();
  await page.getByRole("switch", { name: /^Required/u }).click();
  await expect(page.getByRole("switch", { name: /^Required/u })).toBeChecked();
  expect(page.url()).toBe(detailUrl);
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);

  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Issue 79 live renamed");
  await expect(page.getByRole("switch", { name: "Low keg level" })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Turned on", exact: true })).not.toBeChecked();
  // Removing can't be undone, so its button waits behind a disclosure.
  await page.locator("summary", { hasText: "Remove connection" }).click();
  await page.getByRole("button", { name: "Remove connection" }).click();
  await expect(page).toHaveURL(/\/admin\/connections$/u);
  await expect(page.getByText("Connection removed.")).toBeVisible();
});
