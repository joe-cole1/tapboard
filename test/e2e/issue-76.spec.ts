/// <reference lib="dom" />

import { expect, test, type Locator, type Page } from "@playwright/test";

import { refreshMeasuredTap, saveLive } from "./helpers.ts";
import { signInForEta } from "./helpers.ts";

async function login(page: Page, options: { readonly manualSubmit?: boolean } = {}): Promise<void> {
  if (options.manualSubmit) return signInForEta(page);
  await page.goto("/admin/login");
  await expect(page).toHaveURL(/\/admin\/login$/u);
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(/\/admin$/u);
}

async function openTapNameForm(page: Page, waitForAutosave = true): Promise<Locator> {
  const form = page.locator("form[data-tap-name-form]");
  // The name lives on the Tap page's Identity tab.
  if ((await form.count()) === 0)
    await page.getByRole("link", { name: "Identity", exact: true }).click();
  if (waitForAutosave) {
    await expect(form).toHaveAttribute("data-autosave-initialized", "true");
  }
  return form;
}

async function saveTapName(
  page: Page,
  name: string,
  options: { readonly waitForAutosave?: boolean } = {},
): Promise<void> {
  const waitForAutosave = options.waitForAutosave ?? true;
  const form = await openTapNameForm(page, waitForAutosave);
  await form.getByLabel("Tap name").fill(name);
  await saveLive(form, "Save name");
  if (waitForAutosave) {
    await expect(form.locator("[data-autosave-status]")).toHaveText("Saved");
  }
}

async function saveSharedTapboardName(page: Page, name: string): Promise<void> {
  await page.goto("/admin/display/shared");
  const form = page.locator("form[data-shared-display-form]");
  await form.getByLabel("Tapboard name").fill(name);
  await saveLive(form, "Save default theme");
}

test("public bootstrap renders through the compiled client and keeps private APIs protected", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/Tapboard/u);
  await expect(page.locator("header")).toHaveCount(1);
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("footer")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Tapboard");
  await expect(page.locator("header").getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(page.locator("header")).not.toContainText(/Connected|Partial|Disconnected/u);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await expect(page.locator("[data-tap-id]")).toHaveCount(6);
  await expect(page.getByText("Disabled fixture")).toHaveCount(0);
  await expect(page.getByText("E2E Pale Ale")).toBeVisible();
  await expect(page.getByText("PRIVATE_MAINTENANCE_NOTE")).toHaveCount(0);
  await expect(page.getByText("PRIVATE_BREWFATHER_API_KEY")).toHaveCount(0);
  const numbers = await page
    .locator("[data-tap-number]")
    .evaluateAll((cards) => cards.map((card) => Number((card as HTMLElement).dataset.tapNumber)));
  expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
  const api = await page.request.get("/api/admin/taps");
  expect(api.status()).toBe(401);
  const apiBody = (await api.json()) as { readonly error: { readonly code: string } };
  expect(apiBody.error.code).toBe("auth.unauthorized");
  const publicProjection = JSON.stringify(
    await (await page.request.get("/api/public/dashboard")).json(),
  );
  for (const forbidden of [
    "PRIVATE_MAINTENANCE_NOTE",
    "PRIVATE_BREWFATHER_USER",
    "PRIVATE_BREWFATHER_API_KEY",
    "Private fixture source",
    "Private machine key",
  ]) {
    expect(publicProjection).not.toContain(forbidden);
  }
  const privateTapResponses = await Promise.all(
    [
      "00000000-0000-4000-8000-000000000008",
      "00000000-0000-4000-8000-000000000009",
      "00000000-0000-4000-8000-000000000099",
      "not-a-tap-id",
    ].map((id) => page.request.get(`/api/public/dashboard/taps/${id}`)),
  );
  expect(privateTapResponses.map((privateResponse) => privateResponse.status())).toEqual([
    404, 404, 404, 404,
  ]);
  const privateTapBodies = await Promise.all(
    privateTapResponses.map((privateResponse) => privateResponse.text()),
  );
  expect(new Set(privateTapBodies)).toEqual(
    new Set(['{"error":{"code":"tap.not_public","message":"Tap not found."}}']),
  );
  await context.close();
});

test("Eta Admin navigation and mutations work without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await login(page, { manualSubmit: true });
  for (const [route, activeHref] of [
    ["integrations", "/admin/connections"],
    ["beverages", "/admin/beverages"],
    ["kegs", "/admin/keg-room"],
    ["fills", "/admin/keg-room"],
    ["taps", "/admin/taps"],
    ["tap-wars", "/admin/tap-wars"],
    ["display", "/admin/display"],
    ["system", "/admin/system"],
    ["logs", "/admin/logs"],
    ["simulator", "/admin/simulator"],
  ] as const) {
    await page.goto(route === "kegs" ? "/admin/kegs" : `/admin/${route}`);
    await expect(page.locator('nav[aria-label="Admin"] a[aria-current="page"]')).toHaveAttribute(
      "href",
      activeHref,
    );
    await expect(page.locator("main h1")).toBeVisible();
  }
  await page.goto("/admin/connections");
  await expect(page.getByText("PRIVATE_BREWFATHER_API_KEY")).toHaveCount(0);
  await expect(page.getByText("PRIVATE_BREWFATHER_USER")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("tbk_");
  await page.goto("/admin/taps");
  const firstTap = page.getByRole("table", { name: "Taps" }).locator("tbody tr").first();
  await firstTap.getByRole("link", { name: /^Open Tap /u }).click();
  await saveTapName(page, "Normal form Tap", { waitForAutosave: false });
  await expect(page.getByRole("heading", { name: /Normal form Tap/u })).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/admin\/login\?notice=/u);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login$/u);
  await context.close();
});

test("annotated Admin surfaces share compact tables, controls, and human labels", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await login(page);

  // What needs attention comes first, and only when something does.
  await expect(page.getByRole("heading", { name: "On tap" })).toBeVisible();
  const attention = page.locator("#attention-heading");
  if (await attention.count()) {
    const taps = (await page.locator("#tap-summary-heading").boundingBox())!;
    expect((await attention.boundingBox())!.y).toBeLessThan(taps.y);
  }

  await page.goto("/admin/keg-room");
  expect(await page.getByRole("table", { name: /Filled Kegs$/u }).count()).toBeGreaterThanOrEqual(
    2,
  );
  const referenceAction = page.getByRole("link", { name: "Put on a Tap", exact: true }).first();
  await expect(referenceAction).toBeVisible();
  const referenceHeight = await referenceAction.evaluate(
    (node) => node.getBoundingClientRect().height,
  );

  await page.goto("/admin/keg-room/kegs");
  await expect(page.getByRole("table", { name: "Kegs" })).toBeVisible();
  const inventoryAction = page.getByRole("link", { name: /^Open Keg /u }).first();
  await expect(inventoryAction).toBeVisible();
  const inventoryHeight = await inventoryAction.evaluate(
    (node) => node.getBoundingClientRect().height,
  );
  expect(Math.abs(referenceHeight - inventoryHeight)).toBeLessThanOrEqual(1);

  await page.goto("/admin/taps");
  const tapTable = page.getByRole("table", { name: "Taps" });
  await expect(tapTable).toBeVisible();
  const assignedRow = tapTable.locator("tbody tr").filter({ hasText: "Tap 1" }).first();
  await assignedRow.getByRole("link", { name: /^Open Tap /u }).click();

  await page.getByRole("link", { name: "Identity", exact: true }).click();
  const identity = page.locator('section[aria-labelledby="tap-identity-heading"]');
  await expect(identity.locator("dt")).toHaveText(["First used", "Last updated"]);
  const assignmentSection = page.locator('section[aria-labelledby="assignment-heading"]');
  // The Fill row's link, plus the section's "Open Filled Keg" header link (#253).
  await expect(assignmentSection.locator('a[href^="/admin/keg-room/fills/"]')).toHaveCount(2);
  await expect(assignmentSection.getByRole("link", { name: "Open Filled Keg" })).toBeVisible();
  await expect(assignmentSection.locator('a[href^="/admin/keg-room/kegs/"]')).toBeVisible();

  // Pour detector and Health rules share the Sensors tab's Advanced settings disclosure.
  await page.getByRole("link", { name: "Sensors", exact: true }).click();
  await page
    .locator("summary")
    .filter({ hasText: /^Advanced settings/u })
    .click();
  await expect(page.getByRole("heading", { name: "Pour detection" })).toBeVisible();
  await expect(page.getByText("When a pour starts", { exact: true })).toBeVisible();
  await expect(page.getByText("Smallest drop (fl oz)", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Health rules" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Low keg level" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("candidateLossMl");
  await expect(page.locator("main")).not.toContainText("low_keg");
  await expect(page.locator("main")).not.toContainText("stale_measurement");
  await expect(page.locator("main")).not.toContainText("scale_unavailable");
  await expect(page.locator("main")).not.toContainText("check_disabled");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.body.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true);

  await page.goto("/admin/tap-wars");
  await expect(page.getByRole("button", { name: "Start Tap War" })).toBeVisible();
  await context.close();
});

test("mobile Admin navigation is modal while open and Beverage rows have a safe full-row click target", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await login(page);
  await page.goto("/admin/taps");

  const sidebar = page.locator("[data-admin-sidebar]");
  await expect(sidebar).toHaveJSProperty("inert", true);
  await expect(sidebar).toHaveAttribute("aria-hidden", "true");

  const menu = page.getByRole("button", { name: "Admin menu", exact: true });
  await menu.click();
  await expect(sidebar).toHaveJSProperty("inert", false);
  await expect(sidebar).not.toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("main")).toHaveJSProperty("inert", true);
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(sidebar.getByRole("link", { name: "Overview" })).toBeFocused();
  // The menu button stays in the trap as the drawer's close control; focus then wraps to the
  // drawer's last control, Log out, which sits under the navigation.
  await page.keyboard.press("Shift+Tab");
  await expect(menu).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Log out", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sidebar).toHaveJSProperty("inert", true);
  await expect(page.locator("main")).toHaveJSProperty("inert", false);

  await page.setViewportSize({ width: 1180, height: 900 });
  await page.goto("/admin/beverages");
  const firstRow = page.locator("tr[data-row-href]").first();
  const destination = await firstRow.getAttribute("data-row-href");
  expect(destination).not.toBeNull();
  await firstRow.locator("td").last().click();
  await expect(page).toHaveURL(new RegExp(`${destination!.replaceAll("/", "\\/")}$`, "u"));
  await context.close();
});

test("targeted updates preserve the graphic node and On Deck updates do not rebuild the grid", async ({
  browser,
}) => {
  await refreshMeasuredTap();
  const context = await browser.newContext();
  const publicPage = await context.newPage();
  await publicPage.goto("/");
  await expect(publicPage.locator(".public-brand")).toHaveAttribute("href", "/");
  await expect(publicPage.locator('[data-tap-number="1"] .beer-bubble')).toHaveCount(24);
  await expect(
    publicPage.locator('[data-tap-number="1"] [data-field="forecast-servings"]'),
  ).toBeVisible();
  await expect(
    publicPage.locator('[data-tap-number="1"] [data-field="forecast-estimate"]'),
  ).toBeVisible();
  await expect(publicPage.locator("[data-on-deck-toggle]")).toHaveText("Pause");
  const publicTap1 = publicPage.locator('[data-tap-number="1"]');
  const tap1Id = await publicTap1.getAttribute("data-tap-id");
  expect(tap1Id).not.toBeNull();
  await publicPage.locator('[data-tap-number="1"] .tap-graphic').evaluate((node) => {
    (window as unknown as { savedGraphic: Element }).savedGraphic = node;
  });
  await publicPage.locator("[data-tap-grid]").evaluate((node) => {
    (window as unknown as { savedGrid: Element }).savedGrid = node;
  });
  const publicTitle = await publicPage
    .locator('[data-tap-number="1"] [data-field="tap-name"]')
    .textContent();

  const admin = await context.newPage();
  await login(admin);
  await admin.goto("/admin/taps");
  const row = admin.locator(`tr[data-tap-id="${tap1Id!}"]`);
  await expect(row).toHaveCount(1);
  await row.getByRole("link", { name: /^Open Tap /u }).click();
  const tapNameForm = await openTapNameForm(admin);
  const targetedRefresh = publicPage.waitForRequest((request) =>
    request.url().endsWith(`/api/public/dashboard/taps/${tap1Id}`),
  );
  await tapNameForm.getByLabel("Tap name").fill("Live renamed Tap");
  await saveLive(tapNameForm, "Save name");
  const targetedRequest = await targetedRefresh;
  expect(targetedRequest.url().endsWith(`/api/public/dashboard/taps/${tap1Id}`)).toBe(true);
  await expect(tapNameForm.locator("[data-autosave-status]")).toHaveText("Saved");

  await expect(publicPage.locator('[data-tap-number="1"] [data-field="tap-name"]')).toHaveText(
    publicTitle!,
  );
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { savedGraphic: Element }).savedGraphic ===
        document.querySelector('[data-tap-number="1"] .tap-graphic'),
    ),
  ).toBe(true);
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { savedGrid: Element }).savedGrid ===
        document.querySelector("[data-tap-grid]"),
    ),
  ).toBe(true);
  await admin.goto("/admin/keg-room");
  const fillRow = admin.locator("tr[data-fill-id]").filter({ hasText: "E2E Pale Ale" });
  await expect(fillRow).toHaveCount(1);
  const removeFromOnDeck = fillRow.getByRole("button", { name: "Remove from On Deck" });
  if ((await removeFromOnDeck.count()) > 0) {
    await removeFromOnDeck.click();
  } else {
    const fillId = await fillRow.getAttribute("data-fill-id");
    expect(fillId).not.toBeNull();
    const csrfToken = await admin.locator('input[name="_csrf"]').first().inputValue();
    const response = await admin.request.post(
      `/admin/fills/${encodeURIComponent(fillId!)}/remove-on-deck`,
      {
        form: { _csrf: csrfToken },
        headers: { Origin: new URL(admin.url()).origin },
      },
    );
    expect(response.ok()).toBe(true);
  }
  await expect(publicPage.locator("[data-on-deck]")).not.toContainText("E2E Pale Ale");
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { savedGrid: Element }).savedGrid ===
        document.querySelector("[data-tap-grid]"),
    ),
  ).toBe(true);

  await publicPage.locator(".public-header").evaluate((node) => {
    (window as unknown as { savedHeader: Element }).savedHeader = node;
  });
  const headerRefresh = publicPage.waitForRequest((request) =>
    request.url().endsWith("/api/public/dashboard/header"),
  );
  await admin.goto("/admin/connections/default");
  // The sync switch saves live; the public header still refreshes in place. The fixture
  // account starts with sync off, so turn it on and back off, leaving it as it was.
  const sync = admin.getByRole("switch", { name: "Turned on" });
  const syncStatus = admin
    .locator('form[action="/admin/connections/default/enabled"]')
    .locator("[data-autosave-status]");
  await expect(sync).toHaveAttribute("aria-checked", "false");
  await sync.click();
  await expect(sync).toHaveAttribute("aria-checked", "true");
  await headerRefresh;
  await sync.click();
  await expect(sync).toHaveAttribute("aria-checked", "false");
  await expect(syncStatus).toHaveAttribute("data-autosave-state", "saved");
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { savedHeader: Element }).savedHeader ===
        document.querySelector(".public-header"),
    ),
  ).toBe(true);
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { savedGrid: Element }).savedGrid ===
        document.querySelector("[data-tap-grid]"),
    ),
  ).toBe(true);
  // The empty line is gone; the layout tests below need it back.
  await expect(publicPage.locator("[data-on-deck]")).toBeHidden();
  await admin.goto("/admin/keg-room");
  await fillRow.getByRole("button", { name: "Put On Deck" }).click();
  await expect(publicPage.locator("[data-on-deck]")).toContainText("E2E Pale Ale");
  await context.close();
});

test("six public cards fill the viewport band without clipping at supported wall sizes", async ({
  page,
}) => {
  for (const viewport of [
    { width: 800, height: 900 },
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 3840, height: 2160 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator(".tap-card")).toHaveCount(6);
    const geometry = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".public-header");
      const grid = document.querySelector<HTMLElement>("[data-tap-grid]");
      const onDeck = document.querySelector<HTMLElement>("[data-on-deck]");
      if (!header || !grid || !onDeck) throw new Error("Expected dashboard layout landmarks.");
      const headerBounds = header.getBoundingClientRect();
      const gridBounds = grid.getBoundingClientRect();
      const onDeckBounds = onDeck.getBoundingClientRect();
      const cards = [...document.querySelectorAll<HTMLElement>(".tap-card")].map((card) => {
        const cardBounds = card.getBoundingClientRect();
        const descendants = [
          card.querySelector<HTMLElement>(".tap-copy"),
          card.querySelector<HTMLElement>(".tap-visual"),
          card.querySelector<HTMLElement>(".tap-graphic"),
          card.querySelector<HTMLElement>('[data-field="forecast"]'),
        ].filter((element): element is HTMLElement => element !== null);
        return {
          top: cardBounds.top,
          bottom: cardBounds.bottom,
          right: cardBounds.right,
          left: cardBounds.left,
          contentClipped:
            card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1,
          descendantOutside: descendants.some((element) => {
            const bounds = element.getBoundingClientRect();
            return (
              bounds.top < cardBounds.top - 1 ||
              bounds.bottom > cardBounds.bottom + 1 ||
              bounds.left < cardBounds.left - 1 ||
              bounds.right > cardBounds.right + 1
            );
          }),
        };
      });
      const availableBottom = Math.min(gridBounds.bottom, onDeckBounds.top - 1);
      return {
        documentOverflow: document.documentElement.scrollHeight - window.innerHeight,
        headerBeforeGrid: headerBounds.bottom <= gridBounds.top + 1,
        onDeckInsideViewport:
          onDeckBounds.top >= -1 &&
          onDeckBounds.bottom <= window.innerHeight + 1 &&
          onDeckBounds.left >= -1 &&
          onDeckBounds.right <= window.innerWidth + 1,
        gridTop: gridBounds.top,
        gridBottom: gridBounds.bottom,
        availableBottom,
        bottomCardBottom: Math.max(...cards.map((card) => card.bottom)),
        cards,
      };
    });
    expect(geometry.documentOverflow).toBeLessThanOrEqual(1);
    expect(geometry.headerBeforeGrid).toBe(true);
    expect(geometry.onDeckInsideViewport).toBe(true);
    expect(geometry.bottomCardBottom).toBeGreaterThanOrEqual(geometry.availableBottom - 24);
    expect(geometry.bottomCardBottom).toBeLessThanOrEqual(geometry.availableBottom + 2);
    expect(geometry.cards.every((card) => !card.contentClipped && !card.descendantOutside)).toBe(
      true,
    );
  }
});

test("narrow mobile keeps natural scrolling and leaves the last card above fixed On Deck", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".tap-card")).toHaveCount(6);
  const initial = await page.evaluate(() => ({
    documentHeight: document.documentElement.scrollHeight,
    viewportHeight: window.innerHeight,
  }));
  expect(initial.documentHeight).toBeGreaterThan(initial.viewportHeight);

  const last = page.locator(".tap-card").last();
  await last.scrollIntoViewIfNeeded();
  await last.evaluate((card) => card.scrollIntoView({ block: "center", inline: "nearest" }));
  const reachability = await last.evaluate((card) => {
    const onDeck = document.querySelector<HTMLElement>("[data-on-deck]");
    if (!onDeck) throw new Error("Expected fixed On Deck.");
    const cardBounds = card.getBoundingClientRect();
    const onDeckBounds = onDeck.getBoundingClientRect();
    return {
      cardTop: cardBounds.top,
      cardBottom: cardBounds.bottom,
      footerTop: onDeckBounds.top,
      footerBottom: onDeckBounds.bottom,
      viewportHeight: window.innerHeight,
    };
  });
  expect(reachability.cardTop).toBeGreaterThanOrEqual(-1);
  expect(reachability.cardBottom).toBeLessThanOrEqual(reachability.footerTop - 2);
  expect(reachability.footerBottom).toBeLessThanOrEqual(reachability.viewportHeight + 1);
});

test("light theme renders visible vessel contours with safe local glass gradients", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: "light_minimal" } }),
    );
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light_minimal");
  const styles = await page.evaluate(() => {
    const contour = document.querySelector<SVGPathElement>('[data-glass-contour="true"]');
    if (!contour) throw new Error("Expected a semantic glass contour path.");
    const svg = contour.ownerSVGElement;
    const reference = contour.getAttribute("fill")?.match(/^url\(#([\w-]+)\)$/u)?.[1];
    const gradient = reference
      ? svg?.querySelector<SVGGradientElement>(`#${CSS.escape(reference)}`)
      : null;
    const stops = [...(gradient?.querySelectorAll("stop") ?? [])].map((stop) => {
      const style = getComputedStyle(stop);
      const values = style.stopColor.match(/[\d.]+/gu)?.map(Number) ?? [];
      return {
        average: values.slice(0, 3).reduce((sum, value) => sum + value, 0) / 3,
        opacity: Number(style.stopOpacity),
      };
    });
    return {
      localGradient: gradient?.tagName === "linearGradient" && gradient.ownerSVGElement === svg,
      visible: getComputedStyle(contour).display !== "none" && contour.getBBox().height > 0,
      stops,
    };
  });
  expect(styles.localGradient).toBe(true);
  expect(styles.visible).toBe(true);
  expect(styles.stops.length).toBeGreaterThanOrEqual(2);
  expect(styles.stops.some((stop) => stop.average > 80 && stop.opacity > 0)).toBe(true);
});

test("On Deck overflow can pause and resume while the control remains focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/");
  await page.locator("[data-on-deck-list]").evaluate((list) => {
    const item = list.querySelector("li");
    if (!item) throw new Error("Expected an On Deck fixture item.");
    for (let index = 0; index < 18; index += 1) list.append(item.cloneNode(true));
    window.dispatchEvent(new Event("resize"));
  });
  const viewport = page.locator("[data-on-deck-viewport]");
  const toggle = page.locator("[data-on-deck-toggle]");
  await expect(toggle).toBeVisible();
  await expect.poll(() => viewport.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);

  await toggle.click();
  await expect(toggle).toHaveText("Resume");
  const pausedAt = await viewport.evaluate((node) => node.scrollLeft);
  await page.waitForTimeout(300);
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(pausedAt);

  await toggle.click();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveText("Pause");
  await expect.poll(() => viewport.evaluate((node) => node.scrollLeft)).toBeGreaterThan(pausedAt);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(toggle).toBeHidden();
});

test("an unavailable replay is reconciled from the authoritative dashboard on reconnect", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const publicPage = await context.newPage();
  await publicPage.route("**/api/public/events*", (route) => route.abort());
  await publicPage.goto("/");
  await expect(publicPage.locator('[data-tap-number="2"] [data-field="tap-name"]')).toHaveText(
    "Nothing on this Tap",
  );
  const publicBrand = publicPage.locator(".public-brand");
  const originalSharedName = (await publicBrand.textContent())?.trim();
  expect(originalSharedName).toBeTruthy();
  const publicTap2 = publicPage.locator('[data-tap-number="2"]');
  await publicTap2.evaluate((node) => {
    (window as unknown as { reconnectCard: Element }).reconnectCard = node;
    (window as unknown as { reconnectGraphic: Element }).reconnectGraphic =
      node.querySelector(".tap-graphic")!;
  });
  const admin = await context.newPage();
  await login(admin);
  await saveSharedTapboardName(admin, "Reconnect Stale Tapboard");
  let interceptedReconnectSnapshot = false;
  let reconnectSnapshotAttempts = 0;
  await publicPage.route("**/api/public/dashboard", async (route) => {
    reconnectSnapshotAttempts += 1;
    if (reconnectSnapshotAttempts === 1) {
      await route.abort("failed");
      return;
    }
    if (interceptedReconnectSnapshot) {
      await route.continue();
      return;
    }
    interceptedReconnectSnapshot = true;
    const snapshot = await route.fetch();
    await saveSharedTapboardName(admin, "Reconnect Handoff Tapboard");
    await route.fulfill({ response: snapshot });
  });
  await publicPage.unroute("**/api/public/events*");
  await publicPage.route("**/api/public/events*", (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("since", "retired-server.0");
    return route.continue({ url: url.href });
  });
  await expect.poll(() => interceptedReconnectSnapshot, { timeout: 10_000 }).toBe(true);
  await expect.poll(() => reconnectSnapshotAttempts, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await expect(publicBrand).toHaveText("Reconnect Handoff Tapboard", { timeout: 10_000 });
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { reconnectCard: Element }).reconnectCard ===
          document.querySelector('[data-tap-number="2"]') &&
        (window as unknown as { reconnectGraphic: Element }).reconnectGraphic ===
          document.querySelector('[data-tap-number="2"] .tap-graphic'),
    ),
  ).toBe(true);
  await publicPage.unroute("**/api/public/dashboard");
  await saveSharedTapboardName(admin, originalSharedName!);
  await context.close();
});

test("local display preferences are prepaint, strict, persistent, resettable, and cross-tab", async ({
  browser,
}) => {
  await refreshMeasuredTap();
  const context = await browser.newContext();
  await context.addInitScript(() => {
    if (location.hostname === "127.0.0.1") {
      localStorage.setItem(
        "tapboard.v2.display-preferences.v1",
        JSON.stringify({
          version: 1,
          overrides: { theme: "warm_pub", layoutMode: "scroll", unitSystem: "metric" },
        }),
      );
      const firstCard = new MutationObserver(() => {
        const remaining = document.querySelector(
          '[data-tap-number="1"] [data-field="remaining-readout"]',
        );
        const metric = document.querySelector(
          '[data-tap-number="1"] [data-field="temperature"] [data-unit="metric"]',
        );
        const us = document.querySelector(
          '[data-tap-number="1"] [data-field="temperature"] [data-unit="us"]',
        );
        if (!remaining || !metric || !us) return;
        firstCard.disconnect();
        Reflect.set(window, "firstFrameUnits", [
          remaining.textContent,
          metric.textContent,
          getComputedStyle(metric).display,
          getComputedStyle(us).display,
        ]);
      });
      firstCard.observe(document, { childList: true, subtree: true });
    }
  });
  const first = await context.newPage();
  // Hold the production entry so the test can check the prepaint bootstrap independently.
  const entry = "**/assets/app/public-*.js";
  const gate = Promise.withResolvers<void>();
  await first.route(
    entry,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await first.goto("/", { waitUntil: "commit" });
    await expect(first.locator("html")).toHaveAttribute("data-theme", "warm_pub");
    await expect(first.locator("html")).toHaveAttribute("data-unit-system", "metric");
    await expect(first.locator("[data-tap-grid]")).toHaveCount(0);
  } finally {
    gate.resolve();
  }
  await expect
    .poll(() => first.evaluate((): unknown => Reflect.get(window, "firstFrameUnits")))
    .toEqual(["63% remaining", "4.0 °C", "inline", "none"]);
  await expect(first.locator("html")).toHaveAttribute("data-theme", "warm_pub");
  await expect(first.locator("html")).toHaveAttribute("data-unit-system", "metric");
  await first.reload();
  await expect(first.locator("html")).toHaveAttribute("data-theme", "warm_pub");

  const second = await context.newPage();
  await second.goto("/");
  await first.evaluate(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: "cyberpunk", accent: "blue" } }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: "tapboard.v2.display-preferences.v1" }),
    );
  });
  await expect(second.locator("html")).toHaveAttribute("data-theme", "cyberpunk");
  await expect(second.locator("html")).toHaveAttribute("data-accent", "blue");
  await first.evaluate(() => {
    localStorage.removeItem("tapboard.v2.display-preferences.v1");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "tapboard.v2.display-preferences.v1" }),
    );
  });
  await expect(second.locator("html")).toHaveAttribute("data-theme", "modern_dark");

  await first.evaluate(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: null, accent: "blue" } }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: "tapboard.v2.display-preferences.v1" }),
    );
  });
  await expect(first.locator("html")).toHaveAttribute("data-theme", "modern_dark");
  await expect(first.locator("html")).toHaveAttribute("data-accent", "blue");

  await context.close();

  const malformedContext = await browser.newContext();
  await malformedContext.addInitScript(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      '{"version":1,"overrides":{"theme":"removed_theme"},"unknown":true}',
    );
  });
  const malformed = await malformedContext.newPage();
  await malformed.goto("/");
  await expect(malformed.locator("html")).toHaveAttribute("data-theme", "modern_dark");
  await malformedContext.close();
});

test("shared changes update inherited fields but retain explicit local overrides", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const display = await context.newPage();
  await display.goto("/");
  await display.evaluate(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { theme: "warm_pub" } }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: "tapboard.v2.display-preferences.v1" }),
    );
  });
  const admin = await context.newPage();
  await login(admin);
  await admin.goto("/admin/display/shared");
  // Each change saves live: the name when focus leaves it, each choice when it is made.
  await admin.getByLabel("Tapboard name").fill("Shared renamed Tapboard");
  await admin.getByText("Cyberpunk", { exact: true }).click();
  await admin.getByText("Blue", { exact: true }).click();
  await saveLive(admin.locator("form[data-shared-display-form]"), "Save default theme");
  await expect(display.locator("html")).toHaveAttribute("data-theme", "warm_pub");
  await expect(display.locator("html")).toHaveAttribute("data-accent", "blue");
  await expect(display.locator(".public-header h1")).toHaveText("Shared renamed Tapboard");
  await expect(display).toHaveTitle("Shared renamed Tapboard");
  await context.close();
});

test("six cards remain collision-free at supported display sizes and more than six stay available", async ({
  page,
}) => {
  for (const viewport of [
    { width: 800, height: 900 },
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 3840, height: 2160 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator("[data-tap-id]")).toHaveCount(6);
    const geometry = await page.evaluate(() => ({
      overflow: document.body.scrollWidth - document.documentElement.clientWidth,
      cards: [...document.querySelectorAll(".tap-card")].map((card) => {
        const copy = card.querySelector(".tap-copy")!.getBoundingClientRect();
        const visual = card.querySelector(".tap-visual")!.getBoundingClientRect();
        const graphic = card.querySelector(".tap-graphic")!.getBoundingClientRect();
        const remaining = card
          .querySelector('[data-field="remaining-readout"]')!
          .getBoundingClientRect();
        return {
          separated:
            copy.right <= visual.left + 1 ||
            visual.right <= copy.left + 1 ||
            copy.bottom <= visual.top + 1,
          graphicClear: graphic.bottom <= remaining.top + 1 || remaining.height === 0,
        };
      }),
    }));
    expect(geometry.overflow).toBeLessThanOrEqual(0);
    expect(geometry.cards.every((card) => card.separated && card.graphicClear)).toBe(true);
  }
  await login(page);
  await page.goto("/admin/taps");
  await page.getByRole("link", { name: "Add Tap" }).click();
  await expect(page).toHaveURL(/\/admin\/taps\/new$/u);
  await page.getByLabel("Tap number").fill("7");
  await page.getByLabel("Name").fill("Seventh Tap");
  await page.getByRole("button", { name: "Add Tap" }).click();
  await page.goto("/");
  await expect(page.locator("[data-tap-id]")).toHaveCount(7);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.reload();
  const scrollState = await page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>("[data-tap-grid]");
    const seventh = document.querySelector<HTMLElement>('[data-tap-number="7"]');
    if (!grid || !seventh) throw new Error("Expected the seven-card scroll fixture.");
    return {
      overflowY: getComputedStyle(grid).overflowY,
      canScroll: grid.scrollHeight > grid.clientHeight,
      seventhBelowViewport:
        seventh.getBoundingClientRect().bottom > grid.getBoundingClientRect().bottom,
    };
  });
  expect(scrollState.overflowY).toBe("auto");
  expect(scrollState.canScroll).toBe(true);
  expect(scrollState.seventhBelowViewport).toBe(true);
  await page
    .locator('[data-tap-number="7"]')
    .evaluate((card) => card.scrollIntoView({ block: "nearest" }));
  const seventhReachability = await page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>("[data-tap-grid]");
    const seventh = document.querySelector<HTMLElement>('[data-tap-number="7"]');
    if (!grid || !seventh) throw new Error("Expected the seven-card scroll fixture.");
    const gridBounds = grid.getBoundingClientRect();
    const cardBounds = seventh.getBoundingClientRect();
    return {
      scrollTop: grid.scrollTop,
      reachable: cardBounds.top >= gridBounds.top && cardBounds.bottom <= gridBounds.bottom,
    };
  });
  expect(seventhReachability.scrollTop).toBeGreaterThan(0);
  expect(seventhReachability.reachable).toBe(true);
  await page.evaluate(() => {
    localStorage.setItem(
      "tapboard.v2.display-preferences.v1",
      JSON.stringify({ version: 1, overrides: { layoutMode: "rotation" } }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: "tapboard.v2.display-preferences.v1" }),
    );
  });
  await expect(page.locator("[data-tap-id]:visible")).toHaveCount(6);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() =>
    document.dispatchEvent(new CustomEvent("tapboard:display-preferences")),
  );
  await expect(page.locator("[data-tap-id]:visible")).toHaveCount(7);
});

for (const returnToOriginal of [true, false]) {
  test(`autosave keeps the latest edit while saving A → B → ${returnToOriginal ? "A" : "C"}`, async ({
    page,
  }) => {
    await login(page);
    await page.goto("/admin/taps");
    await page
      .getByRole("table", { name: "Taps" })
      .locator("tbody tr")
      .first()
      .getByRole("link", { name: /^Open Tap /u })
      .click();
    const form = await openTapNameForm(page);
    const name = form.getByLabel("Tap name");
    const original = await name.inputValue();
    const intermediate = `${original} pending`;
    const final = returnToOriginal ? original : `${original} final`;
    const action = await form.getAttribute("action");
    expect(action).not.toBeNull();
    const firstRequest = Promise.withResolvers<void>();
    const submitted: string[] = [];
    await page.route(`**${action!}`, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const body = route.request().postDataJSON() as { name: string };
      submitted.push(body.name);
      if (submitted.length === 1) await firstRequest.promise;
      await route.continue();
    });
    try {
      await name.fill(intermediate);
      await name.dispatchEvent("change");
      await expect.poll(() => submitted).toEqual([intermediate]);
      await name.fill(final);
      await name.dispatchEvent("change");
      firstRequest.resolve();
      await expect.poll(() => submitted).toEqual([intermediate, final]);
      await expect(form.locator("[data-autosave-status]")).toHaveText("Saved");
      await expect(name).toHaveValue(final);
      await page.reload();
      const reloaded = await openTapNameForm(page);
      await expect(reloaded.getByLabel("Tap name")).toHaveValue(final);
    } finally {
      firstRequest.resolve();
    }
  });
}

test("failed targeted updates recover through bounded snapshots and preserve card identity", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const publicPage = await context.newPage();
  const pageErrors: string[] = [];
  publicPage.on("pageerror", (error) => pageErrors.push(error.message));
  const subscribed = publicPage.waitForResponse("**/api/public/events*");
  await publicPage.goto("/");
  await subscribed;
  const brand = publicPage.locator(".public-brand");
  const originalName = (await brand.textContent())!.trim();
  const card = publicPage.locator('[data-tap-number="1"]');
  await card.evaluate((node) => {
    (window as unknown as { recoveryCard: Element }).recoveryCard = node;
    (window as unknown as { recoveryGraphic: Element }).recoveryGraphic =
      node.querySelector(".tap-graphic")!;
  });

  let targetedFailures = 0;
  const snapshotTimes: number[] = [];
  await publicPage.route("**/api/public/dashboard/display", async (route) => {
    if (targetedFailures === 0) {
      targetedFailures += 1;
      await route.fulfill({ status: 503, json: { message: "Temporary test failure" } });
    } else await route.continue();
  });
  await publicPage.route("**/api/public/dashboard", async (route) => {
    snapshotTimes.push(Date.now());
    if (snapshotTimes.length === 1)
      await route.fulfill({ status: 503, json: { message: "Retry this snapshot" } });
    else if (snapshotTimes.length === 2) await route.abort("failed");
    else await route.continue();
  });

  const admin = await context.newPage();
  await login(admin);
  await saveSharedTapboardName(admin, "Recovered after targeted failure");
  const savedDisplay = (await (
    await admin.request.get("/api/public/dashboard/display")
  ).json()) as { revision: number };
  await expect.poll(() => targetedFailures).toBe(1);
  await expect.poll(() => snapshotTimes.length, { timeout: 10_000 }).toBe(3);
  await expect(publicPage.locator("html")).toHaveAttribute(
    "data-display-revision",
    String(savedDisplay.revision),
  );
  await expect(brand).toHaveText("Recovered after targeted failure", { timeout: 10_000 });
  expect(snapshotTimes).toHaveLength(3);
  expect(snapshotTimes[1]! - snapshotTimes[0]!).toBeGreaterThanOrEqual(1_000);
  expect(snapshotTimes[2]! - snapshotTimes[1]!).toBeGreaterThanOrEqual(1_000);
  expect(
    await publicPage.evaluate(
      () =>
        (window as unknown as { recoveryCard: Element }).recoveryCard ===
          document.querySelector('[data-tap-number="1"]') &&
        (window as unknown as { recoveryGraphic: Element }).recoveryGraphic ===
          document.querySelector('[data-tap-number="1"] .tap-graphic'),
    ),
  ).toBe(true);

  // A deliberate not-public response removes only that Tap, without recovery.
  const tap2 = publicPage.locator('[data-tap-number="2"]');
  const tap2Id = await tap2.getAttribute("data-tap-id");
  expect(tap2Id).not.toBeNull();
  await admin.goto(`/admin/taps/${tap2Id!}/identity`);
  await admin.locator('select[name="enabled"]').selectOption("false");
  const notPublic = publicPage.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/public/dashboard/taps/${tap2Id}`) && response.status() === 404,
  );
  await saveLive(
    admin.locator('form[action$="/update"]').filter({ has: admin.getByLabel("On the display") }),
    "Save Tap details",
  );
  await notPublic;
  await expect(tap2).toHaveCount(0);
  expect(snapshotTimes).toHaveLength(3);

  await admin.locator('select[name="enabled"]').selectOption("true");
  await saveLive(
    admin.locator('form[action$="/update"]').filter({ has: admin.getByLabel("On the display") }),
    "Save Tap details",
  );
  await expect(tap2).toHaveCount(1);
  await saveSharedTapboardName(admin, originalName);
  await expect(brand).toHaveText(originalName);
  expect(pageErrors).toEqual([]);
  await context.close();
});

test("targeted tap updates leave every card's bubble animation running", async ({ browser }) => {
  const context = await browser.newContext();
  const publicPage = await context.newPage();
  await publicPage.goto("/");
  const publicTap1 = publicPage.locator('[data-tap-number="1"]');
  await expect(publicTap1.locator(".beer-bubble")).toHaveCount(24);
  const tap1Id = await publicTap1.getAttribute("data-tap-id");
  expect(tap1Id).not.toBeNull();
  const captured = await publicPage.evaluate(() => {
    const bubbles = document
      .getAnimations()
      .filter((animation) => (animation as CSSAnimation).animationName === "tap-bubble-rise");
    (window as unknown as { bubbleAnimations: Animation[] }).bubbleAnimations = bubbles;
    return bubbles.length;
  });
  expect(captured).toBeGreaterThanOrEqual(24);
  const admin = await context.newPage();
  await login(admin);
  await admin.goto("/admin/taps");
  await admin
    .locator(`tr[data-tap-id="${tap1Id!}"]`)
    .getByRole("link", { name: /^Open Tap /u })
    .click();
  const form = await openTapNameForm(admin);
  const originalName = await form.getByLabel("Tap name").inputValue();
  const refreshed = publicPage.waitForResponse(`**/api/public/dashboard/taps/${tap1Id}`);
  await form.getByLabel("Tap name").fill("Bubble continuity Tap");
  await saveLive(form, "Save name");
  await expect(form.locator("[data-autosave-status]")).toHaveText("Saved");
  expect((await refreshed).ok()).toBe(true);

  // Moving a card in the DOM cancels its CSS animations, so the bubbles would jump back.
  expect(
    await publicPage.evaluate(() => {
      const current = new Set(document.getAnimations());
      return (window as unknown as { bubbleAnimations: Animation[] }).bubbleAnimations.filter(
        (animation) => animation.playState !== "running" || !current.has(animation),
      ).length;
    }),
  ).toBe(0);

  await form.getByLabel("Tap name").fill(originalName);
  await saveLive(form, "Save name");
  await expect(form.locator("[data-autosave-status]")).toHaveText("Saved");
  await context.close();
});

test("this display's local choices keep every font card and reset to the shared theme (#221)", async ({
  page,
}) => {
  await login(page);
  await page.goto("/admin/display/this-display");
  const link = page.locator("link[data-display-stylesheet]");
  const params = async () =>
    Object.fromEntries(
      new URL((await link.getAttribute("href")) ?? "", "http://tapboard.local").searchParams,
    );
  const shared = await params();
  expect(shared.font).toBe("all");
  const theme = shared.theme === "warm_pub" ? "cyberpunk" : "warm_pub";

  // The radios are visually hidden; choose by clicking the card, as a person does.
  await page.locator(`label:has(> input[name="theme"][value="${theme}"])`).click();
  await page.locator('label:has(> input[name="font"][value="rye"])').click();
  await expect(page.locator(`input[name="theme"][value="${theme}"]`)).toBeChecked();
  await expect.poll(params).toMatchObject({ theme, font: "all" });

  await page.getByRole("button", { name: "Reset to default theme" }).click();
  await expect.poll(params).toMatchObject({
    theme: shared.theme,
    accent: shared.accent,
    font: "all",
  });
});
