/// <reference lib="dom" />

import { writeFileSync } from "node:fs";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { addWebhook, createTapFixture, mapField, retireTapFixture, signIn } from "./helpers.ts";

// A device's own JSON, from adding the connection to a mapped reading, as the operator does it.

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

const row = (page: Page, index: number) =>
  page.getByRole("group", { name: `Field ${index + 1}`, exact: true });

/** Nothing here changes a Tap other tests use: the job is taken only on a Tap added here. */
async function addTap(page: Page, number: number) {
  await page.goto("/admin/taps/new");
  await page.getByLabel("Tap number").fill(String(number));
  await page.getByRole("button", { name: "Add Tap" }).click();
  await expect(page.getByText("Tap added.")).toBeVisible();
}

for (const [width, tapNumber] of [
  [768, 61],
  [1024, 62],
] as const)
  test(`fields are mapped with a live preview at ${width}px`, async ({ page }, info: TestInfo) => {
    await signIn(page);
    await page.setViewportSize({ width, height: 900 });
    await addTap(page, tapNumber);
    const name = `Keezer ${width}`;
    const webhook = await addWebhook(page, name);
    expect(await webhook.send({ scale: { weight: 12.4 }, temp: 4.1, id: "keg" })).toBe(202);
    await page.reload();
    await expect(page.getByText("A message arrived. Choose what its fields mean.")).toBeVisible();
    await expect(page.getByRole("row", { name: "scale.weight Number" })).toBeVisible();
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath("unmapped.png"), fullPage: true });

    await page.getByRole("link", { name: "Edit mapping" }).click();
    // Text is never kept, so it can't be mapped.
    await expect(page.getByRole("row", { name: "id Text —" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Map id" })).toHaveCount(0);
    await mapField(page, "scale.weight");
    const weight = row(page, 0);
    await expect(weight.getByLabel("What it is")).toBeFocused();
    await expect(weight.getByLabel("Field", { exact: true })).toHaveValue("scale.weight");
    await weight.getByLabel("What it is").selectOption({ label: "Weight with keg, kg" });
    await weight.getByLabel("Belongs to").selectOption(`tap:${tapNumber}`);
    await expect(weight.getByText(`12.4 → 27.34 lb → Tap ${tapNumber} level`)).toBeVisible();
    // The preview follows typing, and never moves the cursor.
    await weight.getByRole("textbox", { name: "Scale" }).fill("2");
    await expect(weight.getByText("54.67 lb")).toBeVisible();
    await expect(weight.getByRole("textbox", { name: "Scale" })).toBeFocused();
    await weight.getByRole("textbox", { name: "Scale" }).fill("none");
    await expect(weight.getByText("Scale must be a number")).toBeVisible();
    await weight.getByRole("textbox", { name: "Scale" }).fill("1");
    await expect(weight.getByText("27.34 lb")).toBeVisible();
    await expectNoSidewaysScroll(page);
    await page.getByText("Advanced: mapping as JSON").click();
    await expect(page.getByRole("textbox", { name: "Mapping" })).toHaveValue(
      /"field": "scale\.weight"/u,
    );
    await page.screenshot({ path: info.outputPath("mapping.png"), fullPage: true });

    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    expect(await webhook.send({ scale: { weight: 12.3 }, temp: 4.1 })).toBe(200);
    await page.reload();
    await expect(page.getByRole("row", { name: /scale\.weight 12\.3/u })).toContainText("27.12 lb");
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath("mapped.png"), fullPage: true });
  });

test("only the preview of what is chosen now shows, whichever answer comes last", async ({
  page,
}) => {
  await signIn(page);
  const fixture = await createTapFixture(page, 9190);
  try {
    const webhook = await addWebhook(page, "Slow preview");
    expect(await webhook.send({ temp: 39.2 })).toBe(202);
    await page.getByRole("link", { name: "Edit mapping" }).click();
    await mapField(page, "temp");
    const first = row(page, 0);
    await first.getByLabel("Belongs to").selectOption("tap:9190");
    const slow = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    await page.route("**/mapping/actions/preview", async (route) => {
      if (!route.request().postData()!.includes('"temperature:c"')) return route.continue();
      await slow.promise;
      await route.continue();
      answered.resolve();
    });
    const asked = page.waitForRequest((request) =>
      (request.postData() ?? "").includes('"temperature:c"'),
    );
    await first.getByLabel("What it is").selectOption({ label: "Temperature, °C" });
    await asked;
    await first.getByLabel("What it is").selectOption({ label: "Temperature, °F" });
    await expect(first.getByText("39.2 → 39.2 °F → Tap 9190 temperature")).toBeVisible();
    slow.resolve();
    await answered.promise;
    await expect(first.getByText("39.2 → 39.2 °F → Tap 9190 temperature")).toBeVisible();
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, fixture);
  }
});

test("a mapping file is picked, checked and loaded into the form", async ({ page }, info) => {
  await signIn(page);
  await addWebhook(page, "From a file");
  await page.getByRole("link", { name: "Edit mapping" }).click();
  const file = info.outputPath("mapping.json");
  writeFileSync(
    file,
    JSON.stringify({
      tapboard_mapping: 1,
      rows: [{ field: "a", metric: "temperature", unit: "c", tap: 1 }],
    }),
  );
  await page.getByText("Advanced: mapping as JSON").click();
  await expect(page.getByLabel("Mapping file")).toBeVisible();
  await page.getByLabel("Mapping file").setInputFiles(file);
  await expect(page.getByText("mapping.json is ready to load.")).toBeVisible();
  await page.getByRole("button", { name: "Load into the form" }).click();
  await expect(row(page, 0).getByLabel("Field", { exact: true })).toHaveValue("a");
  await expect(row(page, 0).getByLabel("What it is")).toHaveValue("temperature:c");
});

test("a refused mapping says why on its row, and saves once it is corrected", async ({ page }) => {
  await signIn(page);
  const fixture = await createTapFixture(page, 93);
  try {
    const webhook = await addWebhook(page, "With a mistake");
    await webhook.send({ temp: 39.2 });
    await page.getByRole("link", { name: "Edit mapping" }).click();
    await mapField(page, "temp");
    await row(page, 0).getByLabel("What it is").selectOption({ label: "Temperature, °F" });
    await row(page, 0).getByLabel("Belongs to").selectOption("tap:93");
    await row(page, 0).getByRole("textbox", { name: "Scale" }).fill("0");
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByRole("alert").first()).toContainText("Not saved.");
    await row(page, 0).getByRole("textbox", { name: "Scale" }).fill("1");
    await expect(row(page, 0).getByText("39.2 → 39.2 °F → Tap 93 temperature")).toBeVisible();
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
  } finally {
    await retireTapFixture(page, fixture);
  }
});

test("a device's field names are text, whatever they hold", async ({ page }) => {
  await signIn(page);
  const webhook = await addWebhook(page, "<b>Hostile</b>");
  const field = '<img src=x onerror="document.title=1">';
  expect(await webhook.send({ [field]: 4 })).toBe(202);
  await page.getByRole("link", { name: "Edit mapping" }).click();
  await expect(page.locator("main code").first()).toContainText("onerror");
  await page.getByRole("button", { name: /^Map /u }).click();
  await expect(row(page, 0).getByLabel("Field", { exact: true })).toHaveValue(/onerror/u);
  await expect(page.locator("main img")).toHaveCount(0);
  await expect(page).toHaveTitle(/^<b>Hostile<\/b> · Edit mapping/u);
});

test("ADR-0010 b: a pulse delta input is configured with the existing mapping form", async ({
  page,
}) => {
  await signIn(page);
  const tapNumber = 92;
  await addTap(page, tapNumber);
  const webhook = await addWebhook(page, "Pulse delta meter");
  expect(await webhook.send({ pulses: 0 })).toBe(202);
  await page.getByRole("link", { name: "Edit mapping" }).click();
  await mapField(page, "pulses");
  const pulse = row(page, 0);
  await pulse.getByLabel("What it is").selectOption("pulses_delta:ml");
  await pulse.getByRole("textbox", { name: "Scale", exact: true }).fill("10");
  await pulse.getByLabel("Belongs to").selectOption(`tap:${tapNumber}`);
  await page.getByRole("button", { name: "Save mapping" }).click();
  await expect(page.getByText("Mapping saved.")).toBeVisible();
  expect(await webhook.send({ pulses: 0 })).toBe(200);
  expect(await webhook.send({ pulses: 12 })).toBe(200);
  await page.reload();
  await expect(page.getByRole("row", { name: /pulses 12/u })).toContainText(
    `Tap ${tapNumber} flow`,
  );
  await page.goto("/admin/taps");
  await page.getByRole("link", { name: `Open Tap ${tapNumber}`, exact: true }).click();
  await page.getByRole("link", { name: "Identity", exact: true }).click();
  await page.locator("summary", { hasText: "Retire Tap" }).click();
  await page.getByRole("button", { name: "Retire Tap" }).click();
  await expect(page.getByText(/retired tap/iu).first()).toBeVisible();
});
