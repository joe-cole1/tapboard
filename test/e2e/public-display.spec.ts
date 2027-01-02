/// <reference lib="dom" />

import { publicBootstrap } from "../fixtures/public-bootstrap.ts";
import { bootstrapJson } from "../../src/features/web/shell.ts";

import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { displayStylesheetHref } from "../../src/features/display/palette.ts";
import { DISPLAY_THEMES, type DisplayTheme } from "../../src/shared/display/types.ts";
import { VESSEL_IDS } from "../../src/shared/story/types.ts";
import { getVesselDescriptor } from "../../src/features/story/vessels.ts";

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 3840, height: 2160 },
] as const;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A dashboard of twelve Taps that a test can stop and start again on the same database. */
async function displayServer() {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-display-e2e-"));
  const port = await freePort();
  let child: ChildProcess | undefined;
  let story: string | null = null;
  const start = async (): Promise<void> => {
    const started = spawn(
      process.execPath,
      ["test/e2e/display-server.ts", String(port), join(directory, "display.sqlite3")],
      { stdio: ["ignore", "pipe", "inherit", "ipc"] },
    );
    child = started;
    const ready = await new Promise<string>((resolve, reject) => {
      started.stdout!.once("data", (chunk: Buffer) => resolve(chunk.toString()));
      started.once("error", reject);
      started.once("exit", (code) => reject(new Error(`The display server exited: ${code}`)));
    });
    story ??= (JSON.parse(ready) as { story: string | null }).story;
  };
  const stop = async (): Promise<void> => {
    const running = child;
    child = undefined;
    if (running === undefined || running.exitCode !== null) return;
    const exited = new Promise((resolve) => running.once("exit", resolve));
    running.kill("SIGTERM");
    await exited;
  };
  await start();
  return {
    url: `http://127.0.0.1:${port}/`,
    storyUrl: `http://127.0.0.1:${port}/taps/${story}/story`,
    start,
    stop,
    async advanceTime(milliseconds: number): Promise<void> {
      if (!child?.connected) throw new Error("The display fixture is not running.");
      const acknowledged = once(child, "message");
      child.send(milliseconds);
      await acknowledged;
    },
    async close(): Promise<void> {
      await stop();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

let server: Awaited<ReturnType<typeof displayServer>>;
test.beforeEach(async () => {
  server = await displayServer();
});
test.afterEach(async () => server.close());

const cardAt = (page: Page, tapNumber: number) =>
  page.locator(`.tap-card[data-tap-number="${tapNumber}"]`);
const offline = (page: Page) => page.getByRole("status").filter({ hasText: /^Offline$/u });

/** Waits for the live stream, so a test that breaks it is not racing the page load. */
async function openLive(page: Page, url: string): Promise<void> {
  const stream = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/events"),
  );
  await page.goto(url);
  await stream;
}

async function useTheme(page: Page, theme: DisplayTheme): Promise<void> {
  await page.evaluate(
    async (href) => {
      const link = document.querySelector<HTMLLinkElement>('link[href*="/display.css"]')!;
      if (link.getAttribute("href") === href) return;
      await new Promise((resolve) => {
        link.addEventListener("load", resolve, { once: true });
        link.href = href;
      });
    },
    displayStylesheetHref(theme, "theme", "system"),
  );
}

/** Every way a card can cut or lose what it should show. */
async function layoutProblems(page: Page): Promise<string[]> {
  return page.locator(".tap-card").evaluateAll((cards) =>
    cards.flatMap((card) => {
      const tap = card.getAttribute("data-tap-number")!;
      const problems: string[] = [];
      const bounds = card.getBoundingClientRect();
      /** The text's lines: `whole` ones a guest can read, and ones their box cuts through or hides. */
      const lines = (node: HTMLElement) => {
        const box = node.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(node);
        // A line's middle half must be inside: some fonts are taller than their line.
        const seen = [...text.getClientRects()]
          .filter((line) => line.width > 0 && line.left < box.right - 1)
          .map((line) => [line.top + line.height / 4, line.bottom - line.height / 4] as const);
        const whole = seen.filter(([top, bottom]) => top >= box.top && bottom <= box.bottom);
        const hidden = seen.filter(([top]) => top >= box.bottom);
        return {
          whole: whole.length,
          hidden: hidden.length,
          broken: seen.length - whole.length - hidden.length,
          wide: node.scrollWidth > node.clientWidth + 1,
        };
      };

      const rows = (node: HTMLElement) => {
        const text = document.createRange();
        text.selectNodeContents(node);
        return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size;
      };
      const name = card.querySelector<HTMLElement>("h2")!;
      const title = lines(name);
      if (name.clientHeight > 2.1 * Number.parseFloat(getComputedStyle(name).lineHeight))
        problems.push(`${tap}: the name has more than two lines`);
      if (title.hidden + title.broken > 0 || title.wide)
        problems.push(`${tap}: the name is cut: ${name.textContent}`);

      const style = card.querySelector<HTMLElement>('[data-field="style-line"]')!;
      if (!style.hidden && rows(style) !== 1) problems.push(`${tap}: the style wraps`);

      const description = card.querySelector<HTMLElement>('[data-field="description"]')!;
      const shown = lines(description);
      if (!description.hidden && (shown.whole < 1 || shown.broken > 0))
        problems.push(`${tap}: the description shows ${shown.whole} lines and part of another`);

      const values = card.querySelectorAll<HTMLElement>(
        '.tap-metrics dt, .tap-metrics dd, [data-field="temperature"], ' +
          '[data-field="remaining-readout"], [data-field^="forecast-"], .tap-badges > *',
      );
      for (const value of values) {
        const box = value.getBoundingClientRect();
        if (box.height === 0) continue;
        const inside =
          box.top >= bounds.top &&
          box.bottom <= bounds.bottom &&
          box.left >= bounds.left &&
          box.right <= bounds.right;
        const words = value.textContent.trim();
        if (!inside) problems.push(`${tap}: "${words}" is outside its card`);
        const { hidden, broken, wide } = lines(value);
        if (hidden + broken > 0 || wide) problems.push(`${tap}: "${words}" is cut`);
        if (box.bottom > card.querySelector(".tap-badges")!.getBoundingClientRect().bottom + 1)
          problems.push(`${tap}: "${words}" is below the badges`);
      }
      return problems;
    }),
  );
}

for (const viewport of VIEWPORTS) {
  test(`cards keep names, values and whole lines at ${viewport.width} px in every theme`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto(server.url);
    for (const theme of DISPLAY_THEMES) {
      await useTheme(page, theme);
      // The one accepted limit: three columns here have no room for all of a 62-character name.
      const accepted = viewport.width === 1024 ? /^1: the name is cut/u : /^$/u;
      const problems = (await layoutProblems(page)).filter((problem) => !accepted.test(problem));
      expect(problems, theme).toEqual([]);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
}

test("a very large screen gets larger type and columns that fit the number of Taps", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  // A server that just started refreshes every card, which would bring removed ones back.
  await page.route("**/api/public/dashboard/taps/*", (route) => route.abort());
  await page.goto(server.url);
  const cards = page.locator(".tap-card");
  const columns = () =>
    cards.evaluateAll(
      (all) => new Set(all.map((card) => Math.round(card.getBoundingClientRect().left))).size,
    );
  const expected = new Map([
    [12, 4],
    [10, 4],
    [9, 3],
    [8, 4],
    [7, 4],
    [6, 3],
    [5, 3],
    [4, 2],
    [3, 3],
    [2, 2],
    [1, 1],
  ]);
  for (const [taps, wanted] of expected) {
    await cards.evaluateAll((all, keep) => all.slice(keep).forEach((card) => card.remove()), taps);
    expect(await columns(), `${taps} Taps`).toBe(wanted);
    expect(await layoutProblems(page), `${taps} Taps`).toEqual([]);
  }
  const rootSize = () =>
    page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(await rootSize()).toBeCloseTo(32, 0);

  await page.goto(server.storyUrl);
  expect(await rootSize()).toBeCloseTo(32, 0);
  const left = (selector: string) =>
    page.locator(selector).evaluate((node) => node.getBoundingClientRect().left);
  expect(await left('[aria-labelledby="story-sensory"]')).toBeGreaterThan(
    await left(".story-overview"),
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test("Taps without a current reading say one thing", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.url);
  const empty = cardAt(page, 6);
  await expect(empty.getByRole("heading")).toHaveText("Nothing on this Tap");
  await expect(empty).toHaveAccessibleName("Tap 6, Nothing on this Tap");
  expect((await empty.innerText()).match(/nothing|measurement|unavailable|empty/giu)).toEqual([
    "Nothing",
  ]);
  const words = async (tapNumber: number) =>
    (await cardAt(page, tapNumber).locator(".tap-visual").innerText()).split(/\n+/u);
  expect(await words(5)).toEqual(["Waiting for measurement"]);
  expect(await words(4)).toEqual(["63% remaining", "Last reading 5 hours ago"]);
  expect(await words(1)).toEqual(["79% remaining", "42 servings", "New!"]);
  await expect(offline(page)).toHaveCount(0);
  await context.close();
});

test("a reading that passes its limit loses its forecast on an open page", async ({ page }) => {
  await page.clock.install();
  await openLive(page, server.url);
  const card = cardAt(page, 3);
  await expect(card).toContainText("2 servings");
  await expect(card).toContainText("New!");
  await expect(card).not.toContainText("Last reading");

  await server.advanceTime(25_000);
  await page.clock.fastForward(60_000);
  await expect(card).toContainText("Last reading under a minute ago");
  await expect(card).toContainText("5% remaining");
  await expect(card).not.toContainText(/servings|New!/u);
});

test("the dashboard and Story show Offline while the connection is lost", async ({
  context,
  page,
}) => {
  const story = await context.newPage();
  await openLive(page, server.url);
  await openLive(story, server.storyUrl);
  for (const open of [page, story]) {
    await expect(open.locator(".public-header")).not.toContainText(
      /offline|connected|partial|disconnected/iu,
    );
  }
  const rendered = await page
    .locator(".tap-card")
    .evaluateAll((cards) =>
      cards.map((card) => [card.getAttribute("aria-label"), (card as HTMLElement).innerText]),
    );

  await server.stop();
  for (const open of [page, story]) await expect(offline(open)).toBeVisible();
  // The beers stay readable.
  await expect(cardAt(page, 9)).toContainText("Hazy IPA");

  await server.start();
  for (const open of [page, story]) await expect(offline(open)).toHaveCount(0);
  await expect(page.locator(".tap-card")).toHaveCount(12);
  // Tap 3's reading is old by now, so it is the one card that may differ.
  const refreshed = await page
    .locator(".tap-card")
    .evaluateAll((cards) =>
      cards.map((card) => [card.getAttribute("aria-label"), (card as HTMLElement).innerText]),
    );
  const steady = (cards: typeof rendered) => cards.filter((_, index) => index !== 2);
  expect(steady(refreshed)).toEqual(steady(rendered));

  await context.setOffline(true);
  await expect(offline(page)).toBeVisible();
  await context.setOffline(false);
  await expect(offline(page)).toHaveCount(0);
});

type Card = Record<string, unknown>;

/**
 * Opens the first six Taps with the page's clock in the test's hands. The function it returns
 * gives every card these values, as if the server had sent them, once the page refreshes itself.
 */
async function openSix(page: Page) {
  let change: (card: Card) => Card = (card) => card;
  let round = 0;
  await page.clock.install();
  const intercept = (path: string, edit: (body: Card) => Card) =>
    page.route(path, async (route) => {
      try {
        const response = await route.fetch();
        const body = (await response.json()) as Card;
        // The other Taps are gone, also when the server has news about one.
        if (Number(body.tapNumber) > 6) await route.fulfill({ status: 404 });
        else await route.fulfill({ response, json: edit(body) });
      } catch {
        // The server is gone, or the page is.
        await route.abort().catch(() => undefined);
      }
    });
  await intercept("**/api/public/dashboard/taps/*", (card) => change(card));
  // Limit the authoritative snapshot to the same six cards as the first load.
  await intercept("**/api/public/dashboard", (dashboard) => ({
    ...dashboard,
    taps: (dashboard.taps as readonly Card[]).slice(0, 6).map((card) => change(card)),
  }));
  await page.route(server.url, async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const bootstrap = publicBootstrap(html);
    if (bootstrap.data.page !== "dashboard") throw new Error("Expected the dashboard shell.");
    const { dashboard } = bootstrap.data;
    const six = { ...dashboard, taps: dashboard.taps.slice(0, 6) };
    await route.fulfill({
      response,
      body: html.replace(bootstrapJson(bootstrap), () =>
        bootstrapJson({
          ...bootstrap,
          data: { page: "dashboard", dashboard: six },
        }),
      ),
    });
  });
  await openLive(page, server.url);
  const cards = page.locator(".tap-card");
  return {
    show: async (next: Card): Promise<void> => {
      round += 1;
      // Two digits throughout, so that the words take the same room every time.
      const style = `State ${round + 9}`;
      change = (card) => ({ ...card, ...next, style, metrics: [] });
      await page.clock.fastForward(60_000);
      await expect(cards.locator('[data-field="style-line"]')).toHaveText(
        Array.from({ length: 6 }, () => style),
      );
    },
    /** What the server says from now on, without waiting for the page to ask. */
    answer: (next: (card: Card) => Card): void => {
      change = next;
    },
  };
}

const glasses = (page: Page) =>
  page.locator(".tap-graphic").evaluateAll((all) =>
    all.map((glass) => {
      const { x, y, width, height } = glass.getBoundingClientRect();
      return [x, y, width, height].map((value) => Math.round(value * 100) / 100);
    }),
  );

const READING: Card = {
  fillPercent: 79,
  remainingVolumeMl: 15_010,
  capacityMl: 19_000,
  servingsRemaining: 42,
  daysRemaining: 10,
  estimate: "About 10 days",
  waitingForMeasurement: false,
  statusMessage: null,
  pouring: false,
};
const STATES: Readonly<Record<string, Card>> = {
  pouring: { ...READING, pouring: true },
  "after the pour": { ...READING, fillPercent: 77 },
  "no estimate": { ...READING, daysRemaining: null },
  "an old reading": { ...READING, statusMessage: "Last reading 5 hours ago" },
  "waiting for a reading": {
    ...READING,
    fillPercent: null,
    remainingVolumeMl: null,
    servingsRemaining: null,
    daysRemaining: null,
    estimate: null,
    waitingForMeasurement: true,
    statusMessage: "Waiting for measurement",
  },
};

for (const [width, height] of [
  [1920, 1080],
  [1920, 970],
  [1920, 945],
  [1920, 911],
  [1536, 730],
  [1366, 768],
  [390, 844],
] as const)
  test(`the glass keeps its size and place in every state at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const { show } = await openSix(page);
    await show(READING);
    const idle = await glasses(page);
    expect(idle).toHaveLength(6);
    for (const [state, card] of Object.entries(STATES)) {
      await show(card);
      expect(await glasses(page), state).toEqual(idle);
    }
  });

test("every kind of glass keeps its size and place during a pour", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1536, height: 730 });
  const { show } = await openSix(page);
  for (const id of VESSEL_IDS) {
    const glass = { graphicId: id, graphic: getVesselDescriptor(id) };
    await show({ ...READING, ...glass });
    const idle = await glasses(page);
    await show({ ...READING, ...glass, pouring: true });
    expect(await glasses(page), id).toEqual(idle);
  }
});

const pourStyles = (page: Page) =>
  cardAt(page, 1).evaluate((card) => {
    const style = (selector: string) => getComputedStyle(card.querySelector(selector)!);
    return {
      stream: Number(style(".beer-pour-stream").opacity) > 0,
      bubbles: style(".beer-bubble").animationDuration,
      words: card.querySelector<HTMLElement>(".forecast")!.innerText.split(/\n+/u),
    };
  });

test("a real pour shows the stream and says so until it ends", async ({ page }) => {
  const { show } = await openSix(page);
  await show(READING);
  const idle = await pourStyles(page);
  expect(idle.stream).toBe(false);
  expect(idle.words).toEqual(["42 servings", "About 10 days"]);

  await show({ ...READING, pouring: true });
  await page.clock.runFor(1_000);
  const pouring = await pourStyles(page);
  expect(pouring.stream).toBe(true);
  expect(pouring.bubbles).not.toBe(idle.bubbles);
  expect(pouring.words).toEqual(["Now pouring"]);
  // The glass shows the true level: it never empties and fills up again.
  await expect(cardAt(page, 1)).toContainText("79% remaining");

  await show(READING);
  await page.clock.runFor(1_000);
  expect(await pourStyles(page)).toEqual(idle);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await show({ ...READING, pouring: true });
  const still = await pourStyles(page);
  expect(still.stream).toBe(false);
  expect(still.words).toEqual(["Now pouring"]);
});

test("an open page asks again every ten seconds while a Tap pours, and stops when nothing answers", async ({
  page,
}) => {
  const { show, answer } = await openSix(page);
  await show({ ...READING, pouring: true });
  const pouring = page.locator(".tap-card.is-pouring");
  await expect(pouring).toHaveCount(6);

  // Only the first Tap's pour ended, and no event says so.
  answer((card) => ({ ...card, ...READING, pouring: card.tapNumber !== 1 }));
  await page.clock.runFor(10_000);
  await expect(pouring).toHaveCount(5);
  await expect(cardAt(page, 1)).not.toHaveClass(/is-pouring/u);

  await server.stop();
  await page.clock.runFor(10_000);
  await expect(pouring).toHaveCount(0);
});

/** Opens a page whose clock only moves when the test moves it. */
async function openStopped(page: Page, url: string): Promise<void> {
  await page.clock.install();
  await page.goto(url);
  await page.clock.pauseAt(Date.now() + 10_000);
}

test("forty silent seconds are a lost connection, and a heartbeat keeps it", async ({ page }) => {
  // The test sends the heartbeats itself. The server's own would come at their real pace.
  await page.addInitScript(() => {
    const Native = window.EventSource;
    const streams: EventSource[] = [];
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        streams.push(this);
        this.addEventListener("heartbeat", (event) => {
          if (event.isTrusted) event.stopImmediatePropagation();
        });
      }
    };
    Object.assign(window, { streams });
  });
  const streams = () =>
    page.evaluate(() =>
      (window as unknown as { streams: EventSource[] }).streams.map(({ readyState }) => readyState),
    );
  const beat = () =>
    page.evaluate(() =>
      (window as unknown as { streams: EventSource[] }).streams
        .at(-1)!
        .dispatchEvent(new MessageEvent("heartbeat", { data: "{}" })),
    );
  const stream = page.waitForResponse((response) => response.url().includes("/events"));
  await openStopped(page, server.url);
  await stream;
  for (let beats = 0; beats < 3; beats += 1) {
    await beat();
    await page.clock.fastForward(39_000);
    await expect(offline(page)).toHaveCount(0);
  }
  expect(await streams()).toHaveLength(1);

  await page.clock.fastForward(1_000);
  await expect(offline(page)).toBeVisible();
  expect(await streams()).toEqual([2]);
  await page.clock.fastForward(1_500);
  await expect(offline(page)).toHaveCount(0);
  expect(await streams()).toHaveLength(2);
});

test("a Tap with a problem says so to guests, and one nothing is known about doesn't", async ({
  page,
}) => {
  const { show } = await openSix(page);
  for (const health of ["healthy", "unknown"]) {
    await show({ ...READING, health });
    await expect(page.locator(".tap-card")).toHaveCount(6);
    await expect(page.locator("main")).not.toContainText(/attention|unknown|degraded|healthy/iu);
  }
  await show({ ...READING, health: "degraded" });
  await expect(cardAt(page, 1)).toContainText("Needs attention");
});

test("each tap on a rating button counts, and the buttons come back for the next guest", async ({
  page,
}) => {
  await openStopped(page, server.storyUrl);
  const loveIt = page.getByRole("button", { name: "Love it" });
  const thanks = page.getByText("Thanks!");
  const answers: number[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/ratings")) answers.push(response.status());
  });
  for (let guest = 1; guest <= 2; guest += 1) {
    await loveIt.click();
    await expect(thanks).toBeVisible();
    await expect(loveIt).toBeDisabled();
    await page.clock.runFor(1_000);
    await expect(thanks).toHaveCount(0);
    await expect(loveIt).toBeEnabled();
    expect(answers).toEqual(Array(guest).fill(200));
  }
  expect(page.url()).toBe(server.storyUrl);

  await server.stop();
  await loveIt.click();
  await expect(page.getByText("That could not be counted.")).toBeVisible();
  await page.clock.runFor(1_000);
  await expect(loveIt).toBeEnabled();
});

test("a Story nobody touches goes back to the dashboard after two minutes", async ({ page }) => {
  await openStopped(page, server.storyUrl);
  // Stream reconnects stay in place and do not count as gestures.
  await page.clock.runFor(90_000);
  await page.getByRole("heading", { level: 1 }).click();
  await page.clock.runFor(115_000);
  expect(page.url()).toBe(server.storyUrl);
  await page.clock.runFor(10_000);
  await expect(page).toHaveURL(server.url);

  // The same without a keg to show, and it waits while the server is away.
  await page.goto(server.storyUrl.replace(/[^/]+(?=\/story$)/u, crypto.randomUUID()));
  await expect(page.getByRole("heading", { name: "Story unavailable" })).toBeVisible();
  await server.stop();
  await page.clock.runFor(125_000);
  await expect(page.getByRole("heading", { name: "Story unavailable" })).toBeVisible();
  await server.start();
  await page.clock.runFor(5_000);
  await expect(page).toHaveURL(server.url);
});

test("a Story in the background stays, and coming back to it is touching it", async ({ page }) => {
  await openStopped(page, server.storyUrl.replace(/[^/]+(?=\/story$)/u, crypto.randomUUID()));
  // The page asks this before it leaves.
  let leaving = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/healthz")) leaving += 1;
  });
  const setHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  await page.clock.runFor(180_000);
  await setHidden(false);
  await page.clock.runFor(110_000);
  await expect(page.getByRole("heading", { name: "Story unavailable" })).toBeVisible();
  expect(leaving).toBe(0);
  await page.clock.runFor(15_000);
  await expect(page).toHaveURL(server.url);
});

test("the public header stays on one compact row on phones, online, offline, and with a long name", async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const measureHeader = () =>
    page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".public-header")!;
      const brand = document.querySelector<HTMLElement>(".public-brand")!;
      const settings = header.querySelector<HTMLElement>('a[href="/admin/system"]')!;
      const status = header.querySelector<HTMLElement>("[data-offline-status]")!;
      const rect = (element: HTMLElement) => {
        const box = element.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          width: box.width,
          height: box.height,
          centerY: box.top + box.height / 2,
        };
      };
      return {
        header: rect(header),
        brand: rect(brand),
        settings: rect(settings),
        status: rect(status),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

  for (const viewport of [
    { width: 375, height: 812 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const url of [server.url, server.storyUrl]) {
      await openLive(page, url);
      const online = await measureHeader();
      expect(online.header.height).toBeLessThanOrEqual(60);
      expect(Math.abs(online.brand.centerY - online.settings.centerY)).toBeLessThanOrEqual(4);
      expect(online.brand.right).toBeLessThanOrEqual(online.settings.left);
      expect(online.settings.right).toBeLessThanOrEqual(online.innerWidth + 1);
      expect(online.scrollWidth).toBeLessThanOrEqual(online.innerWidth);
    }
  }

  // Offline on a phone shows only the colored dot so the header stays one row.
  await page.setViewportSize({ width: 375, height: 812 });
  await openLive(page, server.url);
  await context.setOffline(true);
  await expect(offline(page)).toBeVisible();
  const phoneOffline = await measureHeader();
  expect(phoneOffline.header.height).toBeLessThanOrEqual(60);
  expect(Math.abs(phoneOffline.brand.centerY - phoneOffline.settings.centerY)).toBeLessThanOrEqual(
    4,
  );
  expect(Math.abs(phoneOffline.status.centerY - phoneOffline.settings.centerY)).toBeLessThanOrEqual(
    4,
  );
  expect(phoneOffline.brand.right).toBeLessThanOrEqual(phoneOffline.status.left);
  expect(phoneOffline.status.right).toBeLessThanOrEqual(phoneOffline.settings.left);
  expect(phoneOffline.status.width).toBeGreaterThanOrEqual(10);
  expect(phoneOffline.status.width).toBeLessThanOrEqual(20);
  expect(phoneOffline.scrollWidth).toBeLessThanOrEqual(phoneOffline.innerWidth);

  // Even an 80-character Tapboard name truncates in place instead of wrapping the header.
  await page.locator(".public-brand").evaluate((node) => {
    node.textContent = "A".repeat(80);
  });
  const longNameOffline = await measureHeader();
  expect(longNameOffline.header.height).toBeLessThanOrEqual(60);
  expect(
    Math.abs(longNameOffline.brand.centerY - longNameOffline.settings.centerY),
  ).toBeLessThanOrEqual(4);
  expect(longNameOffline.settings.right).toBeLessThanOrEqual(longNameOffline.innerWidth + 1);
  expect(longNameOffline.scrollWidth).toBeLessThanOrEqual(longNameOffline.innerWidth);

  // Wider screens show the "Offline" label beside the dot.
  await page.setViewportSize({ width: 1280, height: 720 });
  const desktopOffline = await measureHeader();
  expect(desktopOffline.header.height).toBeLessThanOrEqual(64);
  expect(desktopOffline.status.width).toBeGreaterThan(36);
  expect(desktopOffline.scrollWidth).toBeLessThanOrEqual(desktopOffline.innerWidth);

  await context.setOffline(false);
  await expect(offline(page)).toHaveCount(0);
});
