/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";

import { signIn } from "./helpers.ts";

test.use({ viewport: { width: 390, height: 844 } });

async function fitsThePhone(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

// Other files expect the original samples, also when this one fails halfway.
test.afterEach(async ({ page }) => {
  await page.goto("/admin/simulator");
  if ((await page.locator("[data-simulation-sensor]").count()) === 0) return;
  await page
    .getByRole("switch", { name: "I want to replace my simulation and its history." })
    .check();
  await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("reset");
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(0);
});

test("on a phone: check a scale, swap a keg, log the cleanings and weigh a keg", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto("/admin/simulator");
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6);
  const simulator = await context.newPage();
  const putOnScale = async (what: string): Promise<void> => {
    await simulator.goto("/admin/simulator");
    const sensor = simulator.locator("[data-simulation-sensor]").first();
    const select = sensor.getByLabel("Standing on Tap 1's scale");
    if (!(await select.isVisible())) await sensor.getByText("On the scale").click();
    await select.selectOption({ label: what });
    await sensor.getByRole("button", { name: "Put it on" }).click();
    await expect(simulator.getByText("The scale has something else on it now.")).toBeVisible();
  };

  await page.goto("/t/1");
  await fitsThePhone(page);
  const swap = page.getByRole("link", { name: /^Swap the keg/u });
  await expect(swap).toBeVisible();
  expect((await swap.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await page.getByRole("link", { name: "Check the scale" }).click();
  await page.getByRole("button", { name: "Start the check" }).click();
  await putOnScale("Nothing");
  // The page follows the scale by itself.
  const reading = page.locator("[data-live-reading]");
  await expect(reading.locator(".scale-reading__weight")).toHaveText(/^0(?:\.\d+)? lb$/u, {
    timeout: 15_000,
  });
  await expect(reading.getByRole("status")).toHaveText("Steady", { timeout: 15_000 });
  await fitsThePhone(page);
  await page.getByRole("button", { name: "The scale is empty" }).click();
  await putOnScale("A 25 lb (11.3 kg) weight");
  await expect(reading.locator(".scale-reading__weight")).toHaveText(/^25(?:\.0+)? lb$/u, {
    timeout: 15_000,
  });
  await expect(reading.getByRole("status")).toHaveText("Steady", { timeout: 15_000 });
  await page.getByLabel("It weighs (lb)").fill("25");
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByRole("heading", { name: "Your scale is right" })).toBeVisible();
  await page.goto("/t/1");
  await page.getByRole("link", { name: /^Finish the scale check/u }).click();
  await putOnScale("Its keg, as usual");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Scale check finished.")).toBeVisible();

  await page.goto("/t/1");
  await swap.click();
  await fitsThePhone(page);
  await expect(page.getByRole("radio", { name: /^Hefeweizen/u })).toBeChecked();
  await page.getByText("I cleaned the line").click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Swap", exact: true }).click();
  await expect(page.getByText(/^Hefeweizen \(Keg \d+\) is on the Tap\.$/u)).toBeVisible();
  await expect(page).toHaveURL(/\/t\/1$/u);

  // The same button for a guest first asks for the PIN, and then opens the keg.
  await page.goto("/admin/keg-room/kegs");
  await page
    .getByRole("row")
    .filter({ hasText: "Not cleaned since Oktoberfest" })
    .getByRole("link")
    .first()
    .click();
  const tag = new URL(await page.locator("#keg-tag-address").innerText()).pathname;
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const guest = await phone.newPage();
  await guest.goto(tag);
  await expect(guest).toHaveURL(/\/admin\/login/u);
  await guest.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(guest).toHaveURL(new RegExp(`${tag}$`, "u"));
  await fitsThePhone(guest);
  await expect(guest.getByText("Not cleaned since", { exact: true })).toBeVisible();
  await guest.getByRole("button", { name: "Keg cleaned" }).click();
  await expect(guest.getByText("Keg logged as cleaned.")).toBeVisible();
  await expect(guest.getByText("Not cleaned since", { exact: true })).toHaveCount(0);
  await phone.close();

  // The keg on Tap 1 is weighed on its own scale, while an empty one stands there.
  await page.goto("/admin/keg-room/kegs");
  await page
    .getByRole("row")
    .filter({ hasText: "Hefeweizen" })
    .getByRole("link", { name: /^Open Keg/u })
    .click();
  await page.getByRole("link", { name: "Weigh this empty keg" }).click();
  await expect(reading.getByRole("status")).toBeVisible();
  await fitsThePhone(page);
  await putOnScale("An empty keg");
  await expect(reading.locator(".scale-reading__weight")).toHaveText(/^\d(?:\.\d+)? lb$/u, {
    timeout: 15_000,
  });
  await expect(reading.getByRole("status")).toHaveText("Steady", { timeout: 15_000 });
  await page.getByRole("button", { name: "Use this weight" }).click();
  await page.getByRole("button", { name: /^Save [\d.]+ lb$/u }).click();
  await expect(page.getByText(/^Empty weight saved: /u)).toBeVisible();
});
