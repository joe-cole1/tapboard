/// <reference lib="dom" />

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { displayStylesheetHref } from "../../src/features/display/palette.ts";
import { DISPLAY_THEMES, type DisplayTheme } from "../../src/features/display/types.ts";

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
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    child = started;
    const ready = await new Promise<string>((resolve, reject) => {
      started.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString()));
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

test("Taps without a current reading say one thing, also without JavaScript", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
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
  expect(await words(1)).toEqual(["79% remaining", "42 servings", "85 days"]);
  await expect(offline(page)).toHaveCount(0);
  await context.close();
});

test("a reading that passes its limit loses its forecast on an open page", async ({ page }) => {
  await page.clock.install();
  await openLive(page, server.url);
  const card = cardAt(page, 3);
  await expect(card).toContainText("2 servings");
  await expect(card).toContainText("5 days");
  await expect(card).not.toContainText("Last reading");

  await expect
    .poll(
      async () => {
        await page.clock.fastForward(60_000);
        return (await card.innerText()).includes("Last reading under a minute ago");
      },
      { timeout: 25_000, intervals: [2_000] },
    )
    .toBe(true);
  await expect(card).toContainText("5% remaining");
  await expect(card).not.toContainText(/servings|days/u);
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
  // With every card gone, the returning page has to build them all itself.
  await page.locator("[data-tap-grid]").evaluate((grid) => grid.replaceChildren());

  await server.start();
  for (const open of [page, story]) await expect(offline(open)).toHaveCount(0);
  await expect(page.locator(".tap-card")).toHaveCount(12);
  // Tap 3's reading is old by now, so it is the one card that may differ.
  const rebuilt = await page
    .locator(".tap-card")
    .evaluateAll((cards) =>
      cards.map((card) => [card.getAttribute("aria-label"), (card as HTMLElement).innerText]),
    );
  const steady = (cards: typeof rendered) => cards.filter((_, index) => index !== 2);
  expect(steady(rebuilt)).toEqual(steady(rendered));

  await context.setOffline(true);
  await expect(offline(page)).toBeVisible();
  await context.setOffline(false);
  await expect(offline(page)).toHaveCount(0);
});
