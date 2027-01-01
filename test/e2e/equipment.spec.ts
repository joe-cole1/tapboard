/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { mapField, addEquipment, addWebhook, belongsTo, signIn } from "./helpers.ts";

// A sensor that belongs to no Tap, and a Tap's job with a second choice, as the operator sets
// them up. Both tests take away what they added: other files share this taproom.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const width of [768, 1024])
  test(`a CO₂ tank warns when it is nearly empty at ${width}px`, async ({ page }, info) => {
    await signIn(page);
    await page.setViewportSize({ width, height: 900 });
    const tank = await addEquipment(page, `CO₂ tank ${width}`, "CO₂ tank");
    await expect(page.getByText("No connection gives it readings yet.")).toBeVisible();
    const scale = await addWebhook(page, `Tank scale ${width}`);
    await scale.send({ weight: 8 });
    await belongsTo(page, scale.path, tank.name, "Weight with keg, kg");
    expect(await scale.send({ weight: 8 })).toBe(200);

    await page.goto(tank.path);
    await expect(page.getByRole("row", { name: /^Weight 17\.64 lb/u })).toBeVisible();
    await page.getByLabel("Low limit (lb)").fill("2");
    await page.getByLabel("Wait (minutes)").fill("0");
    await page.getByRole("button", { name: "Save weight limits" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(page.getByText("No warnings yet.")).toBeVisible();
    await scale.send({ weight: 0.4 });

    await page.goto("/admin/overview");
    await expect(page.getByRole("link", { name: tank.name })).toBeVisible();
    await expectNoSidewaysScroll(page);
    await page.goto("/admin/equipment");
    await expect(page.getByRole("row", { name: new RegExp(tank.name, "u") })).toContainText(
      "Needs attention",
    );
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath("equipment.png"), fullPage: true });
    await page.goto(tank.path);
    await expect(page.getByRole("button", { name: "Mark as seen" })).toBeVisible();
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath("tank.png"), fullPage: true });

    // It can't be removed while its scale is mapped to it, and its warning ends with the mapping.
    await expect(page.getByText(`gives ${tank.name} readings`)).toBeVisible();
    await page.goto(`${scale.path}/mapping`);
    await page.screenshot({ path: info.outputPath("mapping.png"), fullPage: true });
    await page.getByLabel("What it is").first().selectOption("");
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    await page.goto(tank.path);
    await page.locator("summary", { hasText: "Remove Equipment" }).click();
    await page.getByRole("button", { name: "Remove Equipment" }).click();
    await expect(page.getByText("Equipment removed.")).toBeVisible();
  });

for (const [width, tapNumber] of [
  [768, 66],
  [1024, 67],
] as const)
  test(`a Tap's scale gets a second choice at ${width}px`, async ({ page }, info) => {
    await signIn(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/admin/taps/new");
    await page.getByLabel("Tap number").fill(String(tapNumber));
    await page.getByRole("button", { name: "Add Tap" }).click();
    const openTap = async (tab: string) => {
      await page.goto("/admin/taps");
      await page.getByRole("link", { name: `Open Tap ${tapNumber}`, exact: true }).click();
      await page.getByRole("link", { name: tab, exact: true }).click();
    };
    const connect = async (name: string) => {
      const scale = await addWebhook(page, name);
      await scale.send({ weight: 12.4 });
      await page.goto(`${scale.path}/mapping`);
      await mapField(page, "weight");
      const row = page.getByRole("group", { name: "Field 1", exact: true });
      await row.getByLabel("What it is").selectOption({ label: "Weight with keg, kg" });
      await row.getByLabel("Belongs to").selectOption(`tap:${tapNumber}`);
      await page.getByRole("button", { name: "Save mapping" }).click();
      return scale;
    };
    const first = `First ${width}`;
    const backup = `Backup ${width}`;
    await connect(first);
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    const second = await connect(backup);
    await expect(
      page.getByText(`Tap ${tapNumber} gets its level from ${first} now.`),
    ).toBeVisible();
    // The box is wide enough for a Tap's name.
    const box = await page.getByLabel("Belongs to").first().boundingBox();
    expect(box!.width).toBeGreaterThan(120);
    await page.screenshot({ path: info.outputPath("taken.png"), fullPage: true });
    await expectNoSidewaysScroll(page);
    await page.getByLabel("Add this as second choice").check();
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    expect(await second.send({ weight: 12.4 })).toBe(200);

    await openTap("Sensors");
    const job = page.getByRole("group", { name: "Scale (keg level" });
    await expect(job.getByLabel("First choice").locator("option:checked")).toHaveText(first);
    await expect(job.getByLabel("Second choice").locator("option:checked")).toHaveText(backup);
    await expect(job.getByText(new RegExp(`Using ${first}`, "u"))).toBeVisible();
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath("sensors.png"), fullPage: true });
    // Taking the choice away saves by itself, as the other choices do.
    await job.getByLabel("Second choice").selectOption({ label: "None" });
    await page.getByRole("heading", { level: 1 }).click();
    await expect(page.locator("[data-autosave-status]").first()).toHaveText("Sources saved.");
    await page.reload();
    await expect(job.getByLabel("Second choice").locator("option:checked")).toHaveText("None");
    await expect(job.getByText(new RegExp(`Using ${first}`, "u"))).toBeHidden();

    // Other files count the Taps on the display.
    await openTap("Identity");
    await page.locator("summary", { hasText: "Retire Tap" }).click();
    await page.getByRole("button", { name: "Retire Tap" }).click();
    await expect(page.getByText(/retired tap/iu).first()).toBeVisible();
  });
