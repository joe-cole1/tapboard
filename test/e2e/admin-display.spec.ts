/// <reference lib="dom" />

import { expect, test, type Locator, type Page } from "@playwright/test";

import { DISPLAY_THEMES } from "../../src/shared/display/types.ts";
import type { DefaultThemeView } from "../../src/shared/web/admin-display.ts";
import { logOut, secondDevice, signIn, unlock, waitForAdminView } from "./helpers.ts";

// Display Studio (ADR-0009, PR 4.5): the default theme, this browser's own choices, and the preview.

const LIVE_KEY = "tapboard.v2.display-preferences.v1";
const SIMULATION_KEY = "tapboard.v2.simulation.display-preferences.v1";
const VIEW = "**/api/admin/display/shared/view";

const preview = (page: Page) => page.frameLocator("[data-display-frame]");
const look = (page: Page) => page.locator('form[action$="/display/actions/shared"]');
const card = (page: Page, name: string, value: string) =>
  page.locator(`main label:has(input[name="${name}"][value="${value}"])`);
const chosen = (page: Page, name: string) => page.locator(`main input[name="${name}"]:checked`);
const saved = (page: Page) =>
  expect(look(page).locator("[data-autosave-status]")).toHaveText("Saved");
const stored = (page: Page, key: string) =>
  page.evaluate((name) => {
    const text = localStorage.getItem(name);
    return text === null ? null : (JSON.parse(text) as { overrides: unknown }).overrides;
  }, key);

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await waitForAdminView(page);
}
const openShared = (page: Page) => open(page, "/admin/display/shared");

const defaultTheme = async (page: Page) =>
  (await (await page.request.get("/api/admin/display/shared/view")).json()) as DefaultThemeView;

/** Runs a test that changes the default theme, and puts the theme back. */
async function keepingTheme(page: Page, run: () => Promise<void>): Promise<void> {
  const { revision: _revision, ...before } = (await defaultTheme(page)).look;
  try {
    await run();
  } finally {
    const session = (await (await page.request.get("/api/admin/session")).json()) as {
      csrfToken: string;
    };
    const { look: now } = await defaultTheme(page);
    const response = await page.request.post("/api/admin/display/actions/shared", {
      headers: {
        origin: new URL(page.url()).origin,
        "x-csrf-token": session.csrfToken,
        "x-tapboard-workspace": "live",
        "idempotency-key": crypto.randomUUID(),
      },
      data: { ...before, updatedAt: String(now.revision) },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}

test("the preview opens from Home, and after Back, although Home may not show frames", async ({
  page,
}) => {
  await signIn(page);
  await waitForAdminView(page);
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/u.test(message.text())) blocked.push(message.text());
  });
  const rail = page.getByRole("navigation", { name: "Admin" });
  await rail.getByRole("link", { name: "Display Studio" }).click();
  await waitForAdminView(page);
  await expect(page).toHaveTitle("Display Studio · Tapboard");
  await page.getByRole("link", { name: "Edit Tap cards" }).click();
  await expect(page).toHaveURL(/\/admin\/display\/shared#tap-card-settings$/u);
  await expect(page).toHaveTitle("Default theme · Display Studio · Tapboard");
  await expect(page.locator("#tap-card-settings")).toBeInViewport();
  await expect(preview(page).locator("[data-tap-id]").first()).toBeVisible();

  // Home opens in the same document. Loaded again there, the document may not show frames.
  await rail.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await page.reload();
  await waitForAdminView(page);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Default theme" })).toBeVisible();
  await expect(preview(page).locator("[data-tap-id]").first()).toBeVisible();
  expect(blocked).toEqual([]);
});

test("the preview draws each size at its own width, asks the server for nothing and keeps Mystery", async ({
  page,
}) => {
  await signIn(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.frame() !== page.mainFrame() && /\/api\//u.test(request.url()))
      asked.push(request.url());
  });
  await openShared(page);
  const frame = page.locator("[data-display-frame]");
  const inside = preview(page);
  for (const [name, width, height] of [
    ["Phone", 390, 844],
    ["Tablet", 1280, 800],
    ["TV", 1920, 1080],
  ] as const) {
    const button = page.getByRole("group", { name: "Screen size" }).getByRole("button", { name });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => inside.locator("html").evaluate(() => [innerWidth, innerHeight]))
      .toEqual([width, height]);
    // It is scaled down, never cut or wider than its card.
    const box = (await frame.boundingBox())!;
    const space = (await page.locator(".display-screen-space").boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(space.width + 1);
    expect(box.width / box.height).toBeCloseTo(width / height, 1);
  }
  await expect(inside.locator("[data-tap-id]")).toHaveCount(
    (await defaultTheme(page)).dashboard.taps.length,
  );
  await expect(inside.locator('[data-tap-number="3"]')).toContainText("Mystery Tap");
  await expect(inside.locator("body")).not.toContainText("PRIVATE_");
  // Nothing in it can be pressed or reached with the keyboard.
  await expect(inside.locator("#tapboard-root")).toHaveAttribute("inert", "");
  expect(asked).toEqual([]);
});

test("a narrower window never scrolls sideways before the preview fits it again", async ({
  page,
}) => {
  // Fits the preview once and never again, as if the page were looked at before it could.
  await page.addInitScript(() => {
    window.addEventListener("resize", (event) => event.stopImmediatePropagation(), true);
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  await signIn(page);
  await page.setViewportSize({ width: 768, height: 900 });
  await openShared(page);
  await expect(page.locator("[data-display-frame]")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 900 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
});

test("the preview only believes this page", async ({ page }) => {
  await signIn(page);
  await openShared(page);
  const brand = preview(page).locator(".public-header h1");
  const { dashboard } = await defaultTheme(page);
  await expect(brand).toHaveText(dashboard.header.tapboardName);
  const forged = {
    type: "tapboard:preview-draw",
    dashboard,
    display: { ...dashboard.sharedDisplay, tapboardName: "Forged" },
  };
  // The frame gets a message from itself, and this page gets one that isn't from the frame.
  await preview(page)
    .locator("html")
    .evaluate((_, message) => window.postMessage(message, location.origin), forged);
  await page.evaluate(() => window.postMessage({ type: "tapboard:preview-ready" }, "*"));
  await page.route("**/api/admin/display/actions/shared", () => undefined);
  await look(page).getByLabel("Tapboard name").fill("Typed here");
  await expect(brand).toHaveText("Typed here");
});

test("every theme and font shows in the preview before it is saved", async ({ page }) => {
  await signIn(page);
  await openShared(page);
  // No save answers, so what shows is the choice itself.
  await page.route("**/api/admin/display/actions/shared", () => undefined);
  const html = preview(page).locator("html");
  for (const theme of DISPLAY_THEMES) {
    await card(page, "theme", theme).click();
    await expect(html).toHaveAttribute("data-theme", theme);
    await expect(preview(page).locator("[data-display-stylesheet]")).toHaveAttribute(
      "href",
      new RegExp(`theme=${theme}&`, "u"),
    );
  }
  await card(page, "font", "rye").click();
  await expect(html).toHaveAttribute("data-font", "rye");
  await card(page, "accent", "custom").click();
  await expect(html).toHaveAttribute("data-accent", /^#[0-9a-f]{6}$/u);
});

test("without Taps the preview shows a card and says that it is a sample", async ({ page }) => {
  await signIn(page);
  // test/admin-live-save-settings-web.test.ts checks that the server sends this card.
  await page.route(VIEW, async (route) => {
    const view = (await (await route.fetch()).json()) as DefaultThemeView;
    const [first] = view.dashboard.taps;
    await route.fulfill({
      json: { ...view, isSample: true, dashboard: { ...view.dashboard, taps: [first] } },
    });
  });
  await openShared(page);
  await expect(page.getByText("No Tap is on display yet, so this is a sample.")).toBeVisible();
  await expect(preview(page).locator("[data-tap-id]")).toHaveCount(1);
});

test("radio cards work with the keyboard and are at least 48px high", async ({ page }) => {
  await signIn(page);
  for (const path of ["/admin/display/shared", "/admin/display/this-display"]) {
    for (const width of [1280, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, path);
      const heights = await page
        .locator("main label:has(input[type=radio])")
        .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
      expect(heights.length).toBeGreaterThan(20);
      expect(Math.min(...heights), `${path} at ${width}px`).toBeGreaterThanOrEqual(48);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${path} at ${width}px`,
      ).toBe(true);
    }
  }
  await page.locator('main input[name="theme"][value=""]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(chosen(page, "theme")).toHaveValue("modern_dark");
  await expect(chosen(page, "theme")).toBeFocused();
  await expect(preview(page).locator("html")).toHaveAttribute("data-theme", "modern_dark");
  const outline = await card(page, "theme", "modern_dark").evaluate(
    (label) => getComputedStyle(label).outlineStyle,
  );
  expect(outline).not.toBe("none");
  await page.getByRole("button", { name: "Reset to default theme" }).click();
});

test("two hosts edit one form: other fields merge, and the same field asks", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await keepingTheme(page, async () => {
    const other = await secondDevice(browser);
    try {
      await openShared(page);
      await openShared(other);
      const name = look(page).getByLabel("Tapboard name");
      await name.fill("Typed here");
      await card(other, "font", "rye").click();
      await saved(other);
      await expect(chosen(page, "font")).toHaveValue("rye");
      await expect(name).toHaveValue("Typed here");
      await name.blur();
      await saved(page);
      await expect(look(other).getByLabel("Tapboard name")).toHaveValue("Typed here");

      await name.fill("Mine");
      await look(other).getByLabel("Tapboard name").fill("Theirs");
      await look(other).getByLabel("Tapboard name").blur();
      await expect(look(page).getByRole("alert")).toContainText("Theirs");
      await expect(name).toHaveValue("Mine");
      await look(page).getByRole("button", { name: "Keep the other change" }).click();
      await expect(name).toHaveValue("Theirs");
    } finally {
      await other.context().close();
    }
  });
});

test("Undo brings back a custom color, and a color that is none is refused at its field", async ({
  page,
}) => {
  await signIn(page);
  await keepingTheme(page, async () => {
    await openShared(page);
    await card(page, "accent", "custom").click();
    const color = page.locator("[data-accent-custom-color]");
    await expect(color).toBeVisible();
    await color.fill("#3a7bd5");
    await expect.poll(async () => (await defaultTheme(page)).look.accentCustom).toBe("#3a7bd5");
    await expect(preview(page).locator("html")).toHaveAttribute("data-accent", "#3a7bd5");
    await saved(page);

    await card(page, "accent", "rose").click();
    await expect.poll(async () => (await defaultTheme(page)).look.accent).toBe("rose");
    await expect(color).toBeHidden();
    await look(page).getByRole("button", { name: "Undo" }).click();
    await expect(chosen(page, "accent")).toHaveValue("custom");
    await expect.poll(async () => (await defaultTheme(page)).look.accentCustom).toBe("#3a7bd5");
    await expect(preview(page).locator("html")).toHaveAttribute("data-accent", "#3a7bd5");

    await color.evaluate((input: HTMLInputElement) => (input.type = "text"));
    await color.fill("blue");
    await color.blur();
    await expect(color).toHaveAttribute("aria-invalid", "true");
    await expect(color).toHaveAccessibleDescription("Choose a custom color as #rrggbb.");
    expect((await defaultTheme(page)).look.accentCustom).toBe("#3a7bd5");
    await color.fill("#3a7bd6");
    await color.blur();
    await expect(color).not.toHaveAttribute("aria-invalid");
    await saved(page);
  });
});

test("a lock keeps what was typed, and a reload shows what was saved", async ({ page }) => {
  await signIn(page);
  await openShared(page);
  const name = look(page).getByLabel("Tapboard name");
  const before = await name.inputValue();
  await name.fill("Typed before the lock");
  await logOut(page);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await unlock(page);
  await expect(name).toHaveValue("Typed before the lock");
  await expect(page.getByText(/What you typed before the lock is back/u)).toBeVisible();
  await expect(preview(page).locator("[data-tap-id]").first()).toBeVisible();
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await waitForAdminView(page);
  await expect(name).toHaveValue(before);
});

test("this display keeps its choices, shares them with its pages and gives them up", async ({
  page,
  context,
}) => {
  await signIn(page);
  await open(page, "/admin/display/this-display");
  await card(page, "theme", "steampunk").click();
  await card(page, "accent", "custom").click();
  await page.locator("[data-accent-custom-color]").fill("#3a7bd5");
  await page.getByLabel("Units", { exact: true }).selectOption("metric");
  await page.getByLabel("Serving temperature").selectOption("true");
  await page.getByLabel("More than six Taps").selectOption("rotation");
  await expect(page.getByText("This display saved locally.")).toBeVisible();
  expect(await stored(page, LIVE_KEY)).toEqual({
    theme: "steampunk",
    accent: "#3a7bd5",
    unitSystem: "metric",
    showServingTemperature: true,
    layoutMode: "rotation",
  });
  const guest = await context.newPage();
  await guest.goto("/");
  await expect(guest.locator("html")).toHaveAttribute("data-theme", "steampunk");
  await expect(guest.locator("html")).toHaveAttribute("data-accent", "#3a7bd5");

  // The page opens with the choices that are stored, and follows another tab.
  await page.reload();
  await waitForAdminView(page);
  await expect(chosen(page, "theme")).toHaveValue("steampunk");
  await expect(chosen(page, "accent")).toHaveValue("custom");
  await expect(page.locator("[data-accent-custom-color]")).toHaveValue("#3a7bd5");
  await expect(page.getByLabel("Units", { exact: true })).toHaveValue("metric");
  await guest.evaluate(
    (key) =>
      localStorage.setItem(key, JSON.stringify({ version: 1, overrides: { theme: "warm_pub" } })),
    LIVE_KEY,
  );
  await expect(chosen(page, "theme")).toHaveValue("warm_pub");
  await expect(page.getByLabel("Units", { exact: true })).toHaveValue("");

  await page.getByRole("button", { name: "Reset to default theme" }).click();
  await expect(page.getByText("This display now uses the default theme.")).toBeVisible();
  await expect(chosen(page, "theme")).toHaveValue("");
  expect(await stored(page, LIVE_KEY)).toBeNull();
  await expect(guest.locator("html")).not.toHaveAttribute("data-theme", "warm_pub");
});

test("a browser without storage says so, and the choice shows in the preview only", async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
  });
  const page = await context.newPage();
  try {
    await signIn(page);
    await open(page, "/admin/display/this-display");
    await card(page, "theme", "hop_garden").click();
    await expect(
      page.getByText("This browser doesn't let Tapboard keep choices", { exact: false }),
    ).toBeVisible();
    await expect(preview(page).locator("html")).toHaveAttribute("data-theme", "hop_garden");
    await page.getByRole("button", { name: "Reset to default theme" }).click();
    await expect(page.getByText("This display now uses the default theme.")).toBeVisible();
    await expect(chosen(page, "theme")).toHaveValue("");
  } finally {
    await context.close();
  }
});

test("Live and Simulation have their own choices, also when the workspace changes in place", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  await open(page, "/admin/display/this-display");
  await card(page, "theme", "warm_pub").click();
  const rail = page.getByRole("navigation", { name: "Admin" });
  const workspace = page.locator("[data-admin-workspace]");
  await page.evaluate(() => ((window as unknown as { sameDocument: true }).sameDocument = true));
  await rail.getByRole("link", { name: "Sandbox" }).click();
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  try {
    await expect(workspace).toHaveText("Simulation", { timeout: 20_000 });
    await rail.getByRole("link", { name: "Display Studio" }).click();
    await page.getByRole("link", { name: "Edit this display" }).click();
    await expect(chosen(page, "theme")).toHaveValue("");
    await expect(preview(page).locator("[data-tap-id]").first()).toBeVisible();
    await expect(preview(page).locator("html")).toHaveAttribute("data-workspace-enabled", "true");
    await card(page, "theme", "chalkboard").click();
    expect(await stored(page, SIMULATION_KEY)).toEqual({ theme: "chalkboard" });
    expect(await stored(page, LIVE_KEY)).toEqual({ theme: "warm_pub" });
    expect(
      await page.evaluate(() => (window as unknown as { sameDocument?: true }).sameDocument),
    ).toBe(true);
    await page.getByRole("button", { name: "Reset to default theme" }).click();
    expect(await stored(page, LIVE_KEY)).toEqual({ theme: "warm_pub" });
  } finally {
    await rail.getByRole("link", { name: "Sandbox" }).click();
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    await expect(workspace).toHaveText("Live", { timeout: 20_000 });
  }
});

test("Tap order moves with the buttons, follows on every screen and refuses an older one", async ({
  page,
  browser,
}) => {
  await signIn(page);
  const guests = await browser.newContext();
  const guest = await guests.newPage();
  const other = await secondDevice(browser);
  const numbers = (cards: Locator) =>
    cards.evaluateAll((all) => all.map((card) => Number((card as HTMLElement).dataset.tapNumber)));
  const onScreen = () => numbers(guest.locator("[data-tap-id]"));
  const drawn = () => numbers(preview(page).locator("[data-tap-id]"));
  const reset = page.getByRole("button", { name: "Use number order" });
  try {
    await guest.goto("/");
    await expect.poll(onScreen).toEqual([1, 2, 3, 4, 5, 6]);
    await openShared(page);
    const rows = page.locator(".display-order li");
    const up = rows.filter({ hasText: "Tap 3" }).getByRole("button", { name: /^Move up/u });
    await expect(reset).toHaveCount(0);
    await expect(rows.first().getByRole("button", { name: /^Move up/u })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // The button stays under the finger or the keyboard while its row moves.
    await up.focus();
    await page.keyboard.press("Enter");
    await expect.poll(onScreen).toEqual([1, 3, 2, 4, 5, 6]);
    await expect.poll(drawn).toEqual([1, 3, 2, 4, 5, 6]);
    await expect(up).toBeFocused();
    await expect(up).toHaveAttribute("aria-disabled", "false");
    await page.keyboard.press("Enter");
    await expect.poll(onScreen).toEqual([3, 1, 2, 4, 5, 6]);
    await expect(page.getByText("Tap order saved.")).toBeVisible();

    // The other device doesn't hear of the next move before it makes its own.
    await openShared(other);
    const { promise: late, resolve: hear } = Promise.withResolvers<void>();
    await other.route(VIEW, async (route) => {
      await late;
      await route.continue();
    });
    await rows
      .filter({ hasText: "Tap 6" })
      .getByRole("button", { name: /^Move up/u })
      .click();
    await expect.poll(onScreen).toEqual([3, 1, 2, 4, 6, 5]);
    const theirs = other.locator(".display-order li");
    await theirs
      .filter({ hasText: "Tap 2" })
      .getByRole("button", { name: /^Move down/u })
      .click();
    await expect(other.getByRole("alert")).toContainText("changed on another device");
    hear();
    await expect(theirs.nth(4)).toContainText("Tap 6");
    expect(await onScreen()).toEqual([3, 1, 2, 4, 6, 5]);

    // Admin and phone tags keep the numbers.
    await open(other, "/admin/taps");
    const listed = await other
      .locator("tr[data-tap-id] a:first-of-type")
      .evaluateAll((links) =>
        links.flatMap((link) => /Tap (\d+)/u.exec(link.textContent)?.slice(1).map(Number) ?? []),
      );
    expect(listed.length).toBeGreaterThan(5);
    expect(listed).toEqual([...listed].sort((left, right) => left - right));
    await reset.click();
    await expect.poll(onScreen).toEqual([1, 2, 3, 4, 5, 6]);
    await expect(reset).toHaveCount(0);
  } finally {
    if (await reset.count()) {
      await reset.click();
      await expect(reset).toHaveCount(0);
    }
    await guests.close();
    await other.context().close();
  }
});

test("A second move starts from the first one's answer, also after the order came back", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await openShared(page);
  const other = await secondDevice(browser);
  await openShared(other);
  const reset = page.getByRole("button", { name: "Use number order" });
  const rows = page.locator(".display-order li");
  const moveOn = (host: Page, tap: string, direction: "up" | "down") =>
    host
      .locator(".display-order li")
      .filter({ hasText: tap })
      .getByRole("button", { name: new RegExp(`^Move ${direction}`, "u") })
      .click();
  try {
    // The page doesn't get the new order until both moves were made.
    const { promise: late, resolve: show } = Promise.withResolvers<void>();
    await page.route(VIEW, async (route) => {
      await late;
      await route.continue();
    });
    for (let move = 0; move < 2; move += 1) {
      const answered = page.waitForResponse((response) => response.url().endsWith("/tap-order"));
      await moveOn(page, "Tap 6", "up");
      expect((await answered).status()).toBe(200);
      await expect(page.getByText("Tap order saved.")).toBeVisible();
    }
    show();
    await expect(rows.nth(3)).toContainText("Tap 6");
    await page.unroute(VIEW);

    await moveOn(page, "Tap 6", "up");
    await expect(rows.nth(2)).toContainText("Tap 6");
    await moveOn(page, "Tap 6", "down");
    await expect(rows.nth(3)).toContainText("Tap 6");
    await expect(other.locator(".display-order li").nth(3)).toContainText("Tap 6");
    await moveOn(other, "Tap 6", "up");
    await expect(rows.nth(2)).toContainText("Tap 6");
    await moveOn(page, "Tap 6", "up");
    await expect(rows.nth(1)).toContainText("Tap 6");
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    await reset.click();
    await expect(reset).toHaveCount(0);
    await other.context().close();
  }
});

test("Pages with the public look keep the chosen font after Default theme was open", async ({
  page,
}) => {
  await signIn(page);
  await openShared(page);
  const stylesheet = page.locator("[data-display-stylesheet]");
  await expect(stylesheet).toHaveAttribute("href", /font=all/u);
  await page.getByRole("link", { name: "Taps", exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Taps" })).toBeVisible();
  await expect(stylesheet).toHaveAttribute("href", /font=(?!all)[^&]+/u);
});
