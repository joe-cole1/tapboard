/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";
import type { TapListView } from "../../src/shared/web/admin-taps.ts";
import { NOT_ON_SCREEN } from "../fixtures/screen-words.ts";
import { createTapFixture, retireTapFixture, signIn } from "./helpers.ts";

/** The words, names and hints the page shows, without addresses in code. */
async function visibleWords(page: Page): Promise<string> {
  return page.locator("body").evaluate((body) => {
    const words: string[] = [];
    for (const node of body.querySelectorAll("*")) {
      if (node.closest("script, style, code, pre")) continue;
      for (const child of node.childNodes)
        if (child.nodeType === Node.TEXT_NODE) words.push(child.textContent ?? "");
      for (const name of ["aria-label", "placeholder", "title"])
        words.push(node.getAttribute(name) ?? "");
    }
    return words.join(" | ").replace(/\s+/gu, " ");
  });
}

test("each Tap page names itself, keeps to plain words and has at most one main button", async ({
  page,
}) => {
  await signIn(page);
  const list = (await (
    await page.request.get("/api/admin/taps/views/list?state=assigned")
  ).json()) as TapListView;
  const pouring = list.taps.find(({ tapNumber }) => tapNumber === 5)!;
  const tap = `/admin/taps/${pouring.id}`;
  const heading = pouring.name ? `Tap 5 — ${pouring.name}` : "Tap 5";
  const spare = await createTapFixture(page, 9161);
  try {
    const pages: readonly (readonly [string, string, string])[] = [
      ["/admin/taps", "Taps", "Taps"],
      ["/admin/taps/new", "Add Tap · Taps", "Add Tap"],
      [tap, "Tap 5 · Public card", heading],
      [`${tap}/identity`, "Tap 5 · Identity", heading],
      [`${tap}/sensors`, "Tap 5 · Sensors", heading],
      [`${tap}/maintenance`, "Tap 5 · Maintenance", heading],
      [`${tap}/history`, "Tap 5 · History", heading],
      [`${tap}/scale`, "Check the scale · Tap 5", "Check the scale"],
      [`/admin/taps/${spare}`, "Tap 9161 · Public card", "Tap 9161"],
      [`/admin/taps/${spare}/identity`, "Tap 9161 · Identity", "Tap 9161"],
    ];
    const found: string[] = [];
    for (const [path, title, name] of pages) {
      await page.goto(path);
      await expect(page.locator("[data-tap-view]"), path).toHaveText(name);
      if (!(await page.title()).startsWith(`${title} · `))
        found.push(`${path} is titled ${await page.title()}`);
      const levels = await page
        .locator("h1, h2, h3, h4")
        .evaluateAll((nodes) => nodes.map(({ tagName }) => tagName));
      if (levels[0] !== "H1" || levels.lastIndexOf("H1") !== 0)
        found.push(`${path} headings: ${levels.join(" ")}`);
      const main = await page.locator(".button--primary:visible").allTextContents();
      if (main.length > 1) found.push(`${path} main buttons: ${main.join(", ")}`);
      const words = await visibleWords(page);
      for (const pattern of NOT_ON_SCREEN) {
        const match = pattern.exec(words);
        if (match !== null)
          found.push(
            `${path}: "${match[0]}" in "${words.slice(Math.max(0, match.index - 40), match.index + 40)}"`,
          );
      }
    }
    expect(found).toEqual([]);
  } finally {
    await retireTapFixture(page, spare);
  }
});

test("each Tap tab shows only its own sections, in order, with expert settings behind one disclosure", async ({
  page,
}) => {
  await signIn(page);
  const list = (await (
    await page.request.get("/api/admin/taps/views/list?state=assigned")
  ).json()) as TapListView;
  const { id } = list.taps.find(({ tapNumber }) => tapNumber === 5)!;
  const tabs: readonly (readonly [string, readonly string[], number])[] = [
    ["", ["Mystery Tap"], 0],
    ["/identity", ["Identity", "Filled Keg", "Retire Tap", "Delete Tap"], 1],
    ["/sensors", ["Sensors", "Pour detection", "Health rules"], 1],
    ["/maintenance", ["Line maintenance"], 0],
    ["/history", ["Fill history", "Activity"], 0],
  ];
  const every = tabs.flatMap(([, headings]) => headings);
  for (const [path, headings, disclosures] of tabs) {
    await page.goto(`/admin/taps/${id}${path}`);
    await expect(page.locator("[data-tap-view]")).toBeVisible();
    const shown = (await page.locator("main :is(h2, h3)").allTextContents()).map((text) =>
      text.trim(),
    );
    expect(
      shown.filter((text) => every.includes(text)),
      path,
    ).toEqual(headings);
    await expect(page.locator("main details.disclosure"), path).toHaveCount(disclosures);
  }
  await page.goto(`/admin/taps/${id}/sensors`);
  const advanced = page.locator("details", {
    has: page.locator("summary", { hasText: /^Advanced settings/u }),
  });
  await expect(advanced.locator("h3", { hasText: "Pour detection" })).toHaveCount(1);
  await expect(advanced.locator("h3", { hasText: "Health rules" })).toHaveCount(1);
  // Everyday actions come first; Kick keg sits apart, last.
  await page.goto(`/admin/taps/${id}/identity`);
  const text = (await page
    .locator("section", { has: page.locator("#assignment-heading") })
    .textContent())!;
  expect(text.indexOf("Take off tap")).toBeGreaterThan(-1);
  expect(text.indexOf("Take off tap")).toBeLessThan(text.indexOf("Kick keg"));
});

test("the Taps list filters with one Apply, offers Clear while filtered, and one way to add the first Tap", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/taps");
  const filter = page.getByRole("search", { name: "Filter Taps" });
  await expect(filter.getByRole("button")).toHaveText(["Apply"]);
  await expect(filter.getByRole("link", { name: "Clear" })).toHaveCount(0);
  await filter.getByRole("combobox").selectOption("retired");
  await filter.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/\?state=retired$/u);
  await filter.getByRole("link", { name: "Clear" }).click();
  await expect(page).toHaveURL(/\/admin\/taps$/u);

  await page.route("**/api/admin/taps/views/list", async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as TapListView;
    await route.fulfill({
      response,
      json: { ...view, taps: [], pagination: { ...view.pagination, total: 0 } },
    });
  });
  await page.reload();
  await expect(page.getByText("0 Taps")).toBeVisible();
  await expect(page.locator('main a[href="/admin/taps/new"]')).toHaveCount(1);
});

test("removing a keg or a Tap asks first, and the way back to a default is offered", async ({
  page,
}) => {
  await signIn(page);
  const list = (await (
    await page.request.get("/api/admin/taps/views/list?state=assigned")
  ).json()) as TapListView;
  const { id } = list.taps.find(({ tapNumber }) => tapNumber === 5)!;
  const spare = await createTapFixture(page, 9162);
  let deleted = false;
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    await page.locator("summary").filter({ hasText: /kick/iu }).click();
    const confirm = page.getByRole("switch", { name: /kick/iu });
    await expect(confirm).not.toBeChecked();
    await expect(confirm).toHaveAttribute("required", "");
    // Tap 5 has served, so it can only be retired once its keg is off.
    await expect(page.getByRole("button", { name: "Delete Tap" })).toHaveCount(0);

    await page.goto(`/admin/taps/${spare}/identity`);
    await expect(page.getByRole("switch", { name: "Keep it a mystery" })).not.toBeChecked();
    await expect(page.locator("summary").filter({ hasText: "Retire Tap" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Copy Tap 9162/u })).toBeVisible();
    const phrase = page.getByRole("textbox", { name: /to confirm$/u });
    await phrase.fill("Tap 9162");
    await page.getByRole("button", { name: "Delete Tap" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    expect((await page.request.get(`/api/admin/taps/${spare}`)).status()).toBe(200);
    await phrase.fill("Tap 9162 — (unnamed)");
    await page.getByRole("button", { name: "Delete Tap" }).click();
    await expect(page).toHaveURL(/\/admin\/taps\?/u);
    expect((await page.request.get(`/api/admin/taps/${spare}`)).status()).toBe(404);
    deleted = true;
  } finally {
    if (!deleted) await retireTapFixture(page, spare);
  }
});
