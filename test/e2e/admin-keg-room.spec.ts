/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";
import type { FilledKegView, KegRoomView } from "../../src/shared/web/admin-keg-room.ts";
import { NOT_ON_SCREEN } from "../fixtures/screen-words.ts";
import {
  adminMutationHeaders,
  createFilledKegFixture,
  createTapFixture,
  logOut,
  retireTapFixture,
  secondDevice,
  signIn,
  unlock,
  visibleWords,
  waitForAdminView,
} from "./helpers.ts";

const filledKeg = (id: string) => `/admin/keg-room/fills/${id}`;

async function viewOf(page: Page, id: string): Promise<FilledKegView> {
  const response = await page.request.get(`/api/admin/fills/${id}/view`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as FilledKegView;
}

async function onDeckIds(page: Page): Promise<string[]> {
  const response = await page.request.get("/api/admin/keg-room/views/list?state=on_deck");
  return ((await response.json()) as KegRoomView).sections[0]!.fills.map(({ id }) => id);
}

async function act(page: Page, id: string, action: string, data: object = {}): Promise<void> {
  const response = await page.request.post(`/api/admin/fills/${id}/actions/${action}`, {
    headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test("each Keg Room page names itself, keeps to plain words and has at most one main button", async ({
  page,
}) => {
  await signIn(page);
  const active = await createFilledKegFixture(page, 9201, "Plain Room Pale");
  const ended = await createFilledKegFixture(page, 9202, "Finished Room Pale");
  try {
    await act(page, ended.fillId, "kick", { confirmKick: "true" });
    const found: string[] = [];
    for (const [path, title, heading] of [
      ["/admin/keg-room", "Keg Room", "Keg Room"],
      ["/admin/keg-room?state=ended", "History · Keg Room", "Keg Room"],
      ["/admin/keg-room/fills/new", "Add Filled Keg · Keg Room", "Add Filled Keg"],
      [
        filledKeg(active.fillId),
        "Keg 9201 · Plain Room Pale · Filled Keg",
        "Plain Room Pale — Keg 9201",
      ],
      [
        filledKeg(ended.fillId),
        "Keg 9202 · Finished Room Pale · Filled Keg",
        "Finished Room Pale — Keg 9202",
      ],
    ] as const) {
      await page.goto(path);
      await waitForAdminView(page);
      await expect(page.locator("main h1"), path).toHaveText(heading);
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
        if (match !== null) found.push(`${path}: "${match[0]}"`);
      }
    }
    expect(found).toEqual([]);

    // A Filled Keg that has ended keeps its record, and no settings.
    await expect(page.getByRole("switch")).toHaveCount(0);
    await expect(page.locator("#assignment, #filled-keg-lifecycle")).toHaveCount(0);
    await expect(page.getByText("No ratings yet")).toBeVisible();

    // The old addresses still lead here.
    for (const [old, now] of [
      ["/admin/fills", "/admin/keg-room"],
      [`/admin/fills/${active.fillId}`, filledKeg(active.fillId)],
      ["/admin/keg-room/fill", "/admin/keg-room/fills/new"],
    ] as const) {
      await page.goto(old);
      expect(new URL(page.url()).pathname).toBe(now);
    }
    const gone = await page.goto(filledKeg("00000000-0000-4000-8000-000000000000"));
    expect(gone?.status()).toBe(404);
  } finally {
    await active.remove();
    await ended.remove();
  }
});

test("a keg is filled, put On Deck and moved, and a retried move happens once", async ({
  page,
}) => {
  await signIn(page);
  // Two made ahead, so that there are places to move between.
  const first = await createFilledKegFixture(page, 9203, "Queue First");
  const second = await createFilledKegFixture(page, 9204, "Queue Second");
  try {
    await act(page, first.fillId, "on-deck");
    await page.goto("/admin/keg-room");
    const row = page.locator(`tr[data-fill-id="${second.fillId}"]`);
    await expect(
      page.getByRole("table", { name: "Available Filled Kegs" }).locator(row),
    ).toBeVisible();
    await row.getByRole("button", { name: "Put On Deck" }).click();
    const queue = page.getByRole("table", { name: "On Deck Filled Kegs" });
    await expect(queue.locator(row)).toBeVisible();
    await expect(page.getByText("Filled Keg put On Deck.")).toBeVisible();
    const before = await onDeckIds(page);
    expect(before.slice(-2)).toEqual([first.fillId, second.fillId]);

    // The server moves the keg, but the reply is lost.
    const move = `**/api/admin/fills/${second.fillId}/actions/move`;
    const keys: (string | undefined)[] = [];
    await page.route(move, async (route) => {
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    const up = row.getByRole("button", { name: "Move up Queue Second, Keg 9204" });
    await up.click();
    await expect(row.getByRole("alert")).toBeVisible();
    await up.click();
    await expect(row.getByRole("alert")).toHaveCount(0);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    const moved = [...before.slice(0, -2), second.fillId, first.fillId];
    expect(await onDeckIds(page)).toEqual(moved);
    await expect
      .poll(() =>
        queue
          .locator("tr[data-fill-id]")
          .evaluateAll((rows) => rows.map((node) => (node as HTMLElement).dataset.fillId)),
      )
      .toEqual(moved);
    // The row moved, and the button that moved it is still the one in hand.
    await expect(up).toBeFocused();

    const down = row.getByRole("button", { name: /^Move down/u });
    await down.click();
    await expect.poll(() => onDeckIds(page)).toEqual(before);
    await expect(down).toBeFocused();
    await down.click();
    await expect(row.getByText("This Filled Keg is already last.")).toBeVisible();
    expect(await onDeckIds(page)).toEqual(before);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await second.remove();
    await first.remove();
  }
});

test("adding a Filled Keg says what is missing, and starts from the chosen keg", async ({
  page,
}) => {
  await signIn(page);
  const { beverageId, kegId, fillId, remove } = await createFilledKegFixture(
    page,
    9205,
    "Add Form Pale",
  );
  try {
    await act(page, fillId, "kick", { confirmKick: "true" });
    const view = "**/api/admin/keg-room/views/new*";
    await page.route(view, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as object;
      await route.fulfill({
        json: {
          ...body,
          kegs: [],
          missing: {
            title: "Almost ready",
            text: "There is no empty Keg to fill.",
            actions: [{ label: "Add Keg", href: "/admin/keg-room/kegs/new", primary: true }],
          },
        },
      });
    });
    await page.goto("/admin/keg-room/fills/new");
    await expect(page.getByRole("heading", { name: "Almost ready" })).toBeVisible();
    await expect(page.locator("main form")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Add Keg" })).toHaveAttribute(
      "href",
      "/admin/keg-room/kegs/new",
    );
    await page.unrouteAll();

    await page.goto(`/admin/keg-room/fills/new?keg=${kegId}`);
    await expect(page.getByLabel("Keg", { exact: true })).toHaveValue(kegId);
    await expect(page.getByLabel("Fill date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/u);
    // The keg goes to someone else meanwhile. What was chosen here stays.
    await page.getByLabel("Beverage").selectOption(beverageId);
    await page.getByLabel("Fill date").fill("2026-08-04");
    const taken = await page.request.post("/api/admin/fills", {
      headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
      data: { beverageId, kegId },
    });
    expect(taken.ok()).toBe(true);
    const { fill } = (await taken.json()) as { fill: { id: string } };
    await page.getByRole("button", { name: "Add Filled Keg" }).click();
    await expect(page.locator("main form").getByRole("alert")).toBeVisible();
    await expect(page.getByLabel("Beverage")).toHaveValue(beverageId);
    await expect(page.getByLabel("Fill date")).toHaveValue("2026-08-04");
    await act(page, fill.id, "kick", { confirmKick: "true" });
    await page.getByRole("button", { name: "Add Filled Keg" }).click();
    await expect(page).toHaveURL(/\/admin\/keg-room$/u);
    await expect(page.getByText("Filled Keg added.")).toBeVisible();
    const added = page
      .getByRole("table", { name: "Available Filled Kegs" })
      .getByRole("row")
      .filter({ hasText: "Add Form Pale" });
    await added.getByRole("link", { name: /^Open /u }).click();
    await expect(page.locator("main")).toContainText("Aug 4, 2026");
    await act(page, new URL(page.url()).pathname.split("/").at(-1)!, "kick", {
      confirmKick: "true",
    });
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await remove();
  }
});

test("Featured and Mystery on two devices keep each other's change", async ({ browser, page }) => {
  await signIn(page);
  const { fillId, remove } = await createFilledKegFixture(page, 9206, "Two Device Porter");
  const other = await secondDevice(browser);
  try {
    await page.goto(filledKeg(fillId));
    await other.goto(filledKeg(fillId));
    const featured = page.getByRole("switch", { name: "Featured" });
    const mystery = page.getByRole("switch", { name: "Keep it a mystery" });
    const otherFeatured = other.getByRole("switch", { name: "Featured" });
    const otherMystery = other.getByRole("switch", { name: "Keep it a mystery" });
    await expect(otherFeatured).not.toBeChecked();
    await featured.check();
    await expect.poll(async () => (await viewOf(page, fillId)).inUse?.featured).toBe(true);
    // The other page was read before that, so its save is refused, merged and sent again.
    const refused = other.waitForResponse((response) => response.status() === 409);
    await otherMystery.check();
    await refused;
    await expect.poll(async () => (await viewOf(page, fillId)).inUse?.mystery).toBe(true);
    await expect(otherFeatured).toBeChecked();
    expect((await viewOf(page, fillId)).inUse?.featured).toBe(true);
    await expect(mystery).toBeChecked();

    await featured.uncheck();
    await expect.poll(async () => (await viewOf(page, fillId)).inUse?.featured).toBe(false);
    expect((await viewOf(page, fillId)).inUse?.mystery).toBe(true);

    // Undo puts back what was there.
    await featured.check();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(featured).not.toBeChecked();
    await expect.poll(async () => (await viewOf(page, fillId)).inUse?.featured).toBe(false);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await other.context().close();
    await remove();
  }
});

test("a mystery On Deck never reaches a guest by name", async ({ browser, page }) => {
  await signIn(page);
  const name = "Guest Leak Stout";
  const { fillId, remove } = await createFilledKegFixture(page, 9207, name);
  const guests = await (await browser.newContext()).newPage();
  try {
    await guests.goto("/");
    await guests.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      const events = new EventSource("/api/public/events");
      for (const type of ["ondeck.updated", "fill.updated", "tap.updated"])
        events.addEventListener(type, (event) => seen.push(`${type} ${String(event.data)}`));
      return new Promise<void>((resolve) => (events.onopen = () => resolve()));
    });
    await page.goto(filledKeg(fillId));
    await page.getByRole("switch", { name: "Keep it a mystery" }).check();
    await expect.poll(async () => (await viewOf(page, fillId)).inUse?.mystery).toBe(true);
    await act(page, fillId, "on-deck");
    await expect(guests.locator("[data-on-deck]")).toContainText("Mystery beer");
    const seen = () =>
      guests.evaluate(() => (window as unknown as { seen: string[] }).seen.join("\n"));
    await expect.poll(seen).not.toBe("");
    expect(await seen()).not.toContain(name);
    await expect(guests.locator("body")).not.toContainText(name);
    for (const path of [
      "/",
      "/api/public/dashboard",
      "/api/public/dashboard/on-deck",
      "/api/on-deck",
    ])
      expect(await (await guests.request.get(path)).text(), path).not.toContain(name);

    await page.getByRole("switch", { name: "Keep it a mystery" }).uncheck();
    await expect(guests.locator("[data-on-deck]")).toContainText(name);
  } finally {
    await guests.context().close();
    await remove();
  }
});

test("a keg goes from the queue to a Tap, survives a lock while it is kicked, and is deleted", async ({
  page,
}) => {
  await signIn(page);
  const name = "Lifecycle Lager";
  const { fillId, remove } = await createFilledKegFixture(page, 9208, name);
  const tapId = await createTapFixture(page, 9209);
  try {
    await act(page, fillId, "on-deck");
    await page.goto("/admin/keg-room");
    await page.getByRole("link", { name: `Put on a Tap ${name}, Keg 9208` }).click();
    // The link opens the page at its Tap section, after the choice to hide the beer.
    await expect(page.locator("#assignment")).toBeInViewport();
    const sections = await page
      .locator("main h2[id]")
      .evaluateAll((nodes) => nodes.map(({ id }) => id));
    expect(sections.indexOf("filled-keg-mystery")).toBeLessThan(sections.indexOf("assignment"));
    const deletion = page.getByRole("region", { name: "Delete Filled Keg" });
    await expect(deletion).toContainText(
      "This Filled Keg is still in use, so it can't be deleted.",
    );
    await expect(deletion.locator("form")).toHaveCount(0);
    await page.getByRole("button", { name: "Assign to Tap 9209" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/taps/${tapId}/identity$`, "u"));

    await page.goto(filledKeg(fillId));
    await expect(page.getByRole("region", { name: "Tap", exact: true })).toContainText(
      "On Tap 9209.",
    );
    await deletion.getByRole("link", { name: "Kick it first" }).click();
    const kick = page.getByRole("region", { name: "Kick keg" });
    await kick.locator("summary").click();
    await kick.getByLabel("Reason").fill("Ran dry at the party");
    await kick.getByRole("button", { name: "Kick keg" }).click();
    // Without the confirmation the browser keeps the form.
    expect((await viewOf(page, fillId)).fill.state).toBe("on_tap");
    await kick.getByRole("switch", { name: "Kick this keg for good." }).check();
    await logOut(page);
    await unlock(page);
    // The section that held it opens again, so the text is in sight.
    await expect(kick.getByLabel("Reason")).toBeVisible();
    await expect(kick.getByLabel("Reason")).toHaveValue("Ran dry at the party");
    await expect(kick.getByRole("switch", { name: "Kick this keg for good." })).toBeChecked();
    expect((await viewOf(page, fillId)).fill.state).toBe("on_tap");
    await kick.getByRole("button", { name: "Kick keg" }).click();
    await expect(page).toHaveURL(/\/admin\/keg-room$/u);
    await expect(page.getByText("Keg kicked.")).toBeVisible();

    await page
      .getByRole("navigation", { name: "Keg Room pages" })
      .getByRole("link", { name: "History" })
      .click();
    await page.getByRole("link", { name: `Open ${name}, Keg 9208` }).click();
    await deletion.locator("summary").click();
    const label = deletion.getByRole("textbox", { name: /^Type/u });
    await label.fill("Something else");
    await deletion.getByRole("button", { name: "Delete Filled Keg" }).click();
    await expect(deletion.getByRole("alert")).toBeVisible();
    await expect(label).toHaveValue("Something else");
    await label.fill((await viewOf(page, fillId)).fill.confirmationLabel);
    await deletion.getByRole("button", { name: "Delete Filled Keg" }).click();
    await expect(page.getByText("Filled Keg deleted.")).toBeVisible();
    expect((await page.request.get(`/api/admin/fills/${fillId}/view`)).status()).toBe(404);
  } finally {
    await remove().catch(() => undefined);
    await retireTapFixture(page, tapId);
  }
});

test("pours and ratings read as tables, and older pours open in place", async ({ page }) => {
  await signIn(page);
  const { fillId, remove } = await createFilledKegFixture(page, 9210, "Pour Table Pale");
  const pour = (minute: number) => ({
    completedAt: `2026-08-01T12:0${minute}:00.000Z`,
    absoluteLabel: `Aug 1, 2026, 12:0${minute} PM UTC`,
    relativeLabel: "2 weeks ago",
    volumeLabel: "12.0 fl oz",
  });
  const path = filledKeg(fillId);
  await page.route(`**/api/admin/fills/${fillId}/view*`, async (route) => {
    const view = (await (await route.fetch()).json()) as FilledKegView;
    const isOlder = new URL(route.request().url()).searchParams.get("pours") === "older";
    await route.fulfill({
      json: {
        ...view,
        pours: {
          available: true,
          cursorRejected: false,
          entries: [pour(isOlder ? 1 : 2)],
          isFirstPage: !isOlder,
          olderHref: isOlder ? null : `${path}?pours=older#pour-history`,
        },
        ratings: { hasBlind: true, rows: [{ label: "Love it", named: 2, blind: 1 }] },
      },
    });
  });
  const cleared: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/clear-ratings"))
      cleared.push(request.url());
  });
  try {
    await page.goto(path);
    const pours = page.getByRole("table", { name: "Pours from this Filled Keg, newest first" });
    await expect(pours.locator("time")).toHaveAttribute("datetime", pour(2).completedAt);
    await page.evaluate(() => Object.assign(window, { samePage: true }));
    await page.getByRole("link", { name: "Older pours" }).click();
    await expect(pours.locator("time")).toHaveAttribute("datetime", pour(1).completedAt);
    await expect(page.locator("#pour-history")).toBeInViewport();
    await expect(page.getByRole("link", { name: "Older pours" })).toHaveCount(0);
    await page.getByRole("link", { name: "Newest pours" }).click();
    await expect(pours.locator("time")).toHaveAttribute("datetime", pour(2).completedAt);
    expect(await page.evaluate(() => "samePage" in window)).toBe(true);

    const ratings = page.getByRole("table", { name: "Ratings of this Filled Keg" });
    await expect(ratings.getByRole("row").last()).toContainText("Love it");
    await expect(ratings.getByRole("cell")).toHaveText(["2", "1"]);
    const clear = page.getByRole("button", { name: "Clear ratings" });
    await expect(clear).toBeHidden();
    await page.getByRole("region", { name: "Guest ratings" }).locator("summary").click();
    // Dismissed, so nothing is cleared.
    await clear.click();
    expect(cleared).toHaveLength(0);
    page.once("dialog", (dialog) => void dialog.accept());
    await clear.click();
    await expect(page.getByText("Ratings cleared.")).toBeVisible();
    expect(cleared).toHaveLength(1);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await remove();
  }
});

test("Simulation has its own Keg Room, and a kick there leaves Live alone", async ({ page }) => {
  await signIn(page);
  const live = await (await page.request.get("/api/admin/keg-room/views/list")).text();
  await page.goto("/admin/simulator");
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6);
  try {
    await page.goto("/admin/keg-room");
    const onTap = page.getByRole("table", { name: "On Tap Filled Kegs" });
    await expect(onTap.locator("tr[data-fill-id]")).toHaveCount(6);
    await onTap
      .getByRole("link", { name: /^Open /u })
      .first()
      .click();
    const kick = page.getByRole("region", { name: "Kick keg" });
    await kick.locator("summary").click();
    await kick.getByRole("switch", { name: "Kick this keg for good." }).check();
    await kick.getByRole("button", { name: "Kick keg" }).click();
    await expect(page.getByText("Keg kicked.")).toBeVisible();
    await expect(onTap.locator("tr[data-fill-id]")).toHaveCount(5);
  } finally {
    await page.goto("/admin/simulator");
    await page
      .getByRole("switch", { name: "I want to replace my simulation and its history." })
      .check();
    await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("reset");
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    await expect(page.locator("[data-simulation-sensor]")).toHaveCount(0);
  }
  const ids = (text: string) =>
    (JSON.parse(text) as KegRoomView).sections.flatMap(({ fills }) => fills.map(({ id }) => id));
  expect(ids(await (await page.request.get("/api/admin/keg-room/views/list")).text())).toEqual(
    ids(live),
  );
});
