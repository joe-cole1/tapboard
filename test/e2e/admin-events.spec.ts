import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

test("Tastings and BJCP Judging start separately and keep separate histories", async ({ page }) => {
  await signIn(page);
  const main = page.getByRole("main");
  const rail = page.getByRole("navigation", { name: "Admin sections" });

  await page.goto("/admin/tastings");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Tastings");
  const start = main.getByRole("form", { name: "Start" });
  await expect(start.getByRole("button")).toHaveText(["Start party", "Taste it yourself"]);
  // Nothing starts before a beverage is chosen.
  await start.getByRole("button", { name: "Start party" }).click();
  await expect(page).toHaveURL(/\/admin\/tastings$/u);
  const option = start.locator("option").filter({ hasText: "E2E Pale Ale" }).first();
  const beverage = (await option.getAttribute("value"))!;
  await start.getByLabel("Beverage").selectOption(beverage);
  await start.getByRole("button", { name: "Taste it yourself" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/beverages/${beverage}/taste$`, "u"));

  await page.goto("/admin/tastings");
  await main.getByRole("link", { name: "History" }).click();
  const find = main.getByRole("search", { name: "Find a tasting party" });
  await find.getByLabel("From").fill("2001-01-01");
  await find.getByLabel("Through").fill("2001-01-02");
  await find.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/from=2001-01-01&through=2001-01-02/u);
  await expect(find.getByLabel("From")).toHaveValue("2001-01-01");
  await expect(main.getByText("None match these filters.")).toBeVisible();
  await find.getByRole("link", { name: "Clear" }).click();
  await expect(page).toHaveURL(/\/admin\/tastings\/history$/u);

  await rail.getByRole("link", { name: "BJCP Judging", exact: true }).click();
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("BJCP Judging");
  await start.getByLabel("Beverage").selectOption(beverage);
  await start.getByRole("button", { name: "Start judging party" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/tasting-parties\\?beverage=${beverage}&structured=1$`, "u"),
  );

  // Addresses from when judging was part of Tastings.
  await page.goto("/admin/tastings/history?type=solo&status=approved");
  await expect(page).toHaveURL(/\/admin\/judging\/history\?type=solo&status=approved$/u);
  await expect(
    main.getByRole("search", { name: "Find BJCP judging" }).getByLabel("Judged by"),
  ).toHaveValue("solo");
});
