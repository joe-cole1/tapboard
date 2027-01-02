/// <reference lib="dom" />

// #183 and #184: every fixture page, one per template, keeps the baseline the frontend audit
// (#174) set. Dates are text, tables are named, the outline starts with one <h1>. At each width, in
// both Admin schemes: nothing scrolls sideways or is drawn outside its table cell, form controls
// stay in their column, controls don't overlap and are 24px targets, text and focus rings keep their contrast,
// every control has a name, and the CSP reports nothing. On a phone the menu stays closed, so the
// content starts right after the header.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { waitForAdminView, signIn } from "./helpers.ts";

/** The layout is the same in both schemes, so only one is measured at 1024px as well. */
const WIDTHS = { light: [1280, 768, 375], dark: [1280, 1024, 768, 375] } as const;
const SKIP = /\/logout|\/export|\/api\/|\/admin\/login|\.(csv|json|svg|png|js|css)(\?|$)/u;

/** A page's template: record ids and page numbers do not make a new one. */
function template(path: string): string {
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, ":id")
    .replace(/([?&](page|activePage|historyPage|cursor|pours)=)[^&]*/gu, "$1n");
}

let crawled: string[] | undefined;

/**
 * One path per page template, found by following links from Overview and the dashboard. Every
 * link has to lead to a page.
 * `visit` runs on each page as the crawl loads it.
 */
async function crawl(page: Page, visit?: (path: string) => Promise<void>): Promise<string[]> {
  const origin = new URL(page.url()).origin;
  const queue = ["/admin/taps", "/"];
  const from = new Map<string, string>();
  const broken: string[] = [];
  const templates = new Set<string>();
  const paths: string[] = [];
  while (queue.length > 0) {
    const path = queue.shift()!;
    if (templates.has(template(path))) continue;
    templates.add(template(path));
    const response = await page.goto(path);
    await waitForAdminView(page);
    // A page that Admin draws says it itself: the server answers 200 for it.
    if (
      !response?.ok() ||
      (await page.getByRole("heading", { level: 1, name: "Page not found" }).count()) > 0
    )
      broken.push(`${path} (linked from ${from.get(path)})`);
    if (!(response?.headers()["content-type"] ?? "").includes("text/html")) continue;
    if (/^\/admin(?:\/overview)?$/u.test(path))
      await expect(page.getByRole("heading", { name: "On tap" })).toBeVisible();
    paths.push(path);
    await visit?.(path);
    const links = await page.evaluate(() =>
      [...document.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")!),
    );
    for (const href of links) {
      const url = new URL(href, new URL(path, origin));
      if (url.origin !== origin) continue;
      const next = url.pathname + url.search;
      if (SKIP.test(next) || templates.has(template(next))) continue;
      queue.push(next);
      if (!from.has(next)) from.set(next, path);
    }
  }
  expect(broken).toEqual([]);
  crawled = paths;
  return paths;
}

/** The crawled paths, crawling once if no earlier test in this file has. */
async function templatePaths(page: Page): Promise<string[]> {
  return crawled ?? crawl(page);
}

function watchCsp(context: BrowserContext): string[] {
  const errors: string[] = [];
  context.on("console", (message) => {
    if (/Content Security Policy/iu.test(message.text())) errors.push(message.text());
  });
  return errors;
}

/** Adds each problem once, listing every page and width where it appears. */
function collect(problems: Map<string, string[]>, found: readonly string[], where: string): void {
  for (const problem of found) problems.set(problem, [...(problems.get(problem) ?? []), where]);
}

function report(problems: Map<string, string[]>): string[] {
  return [...problems].map(([problem, places]) => {
    const shown = places.slice(0, 3).join(", ");
    return `${problem} (${shown}${places.length > 3 ? ` and ${places.length - 3} more` : ""})`;
  });
}

/**
 * The page's layout, target, contrast and naming problems at the current width, as short
 * descriptions that stay the same across pages (so one shared defect is reported once).
 * Runs in the page; `focus` also focuses every control to measure its focus ring.
 */
function auditPage(focus: boolean): { problems: string[]; texts: number; rings: number } {
  const problems: string[] = [];
  let texts = 0;
  let rings = 0;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true })!;
  const rgba = (value: string): number[] => {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = "#000";
    paint.fillStyle = value;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    return [r!, g!, b!, a! / 255];
  };
  const over = (top: number[], bottom: number[]): number[] =>
    [0, 1, 2].map((index) => top[index]! * top[3]! + bottom[index]! * (1 - top[3]!)).concat(1);
  /** The colour painted behind an element, or null under an image or gradient. */
  const ground = (node: Element | null): number[] | null => {
    const chain: Element[] = [];
    for (let current = node; current; current = current.parentElement) chain.unshift(current);
    let below = [255, 255, 255, 1];
    for (const current of chain) {
      const style = getComputedStyle(current);
      if (style.backgroundImage !== "none") return null;
      const colour = rgba(style.backgroundColor);
      if (colour[3]! > 0) below = over(colour, below);
    }
    return below;
  };
  const luminance = (colour: number[]): number =>
    colour
      .slice(0, 3)
      .map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const ratio = (first: number[], second: number[]): number => {
    const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (light! + 0.05) / (dark! + 0.05);
  };
  const describe = (element: Element): string => {
    const classes = [...element.classList].slice(0, 2).map((name) => `.${name}`);
    const data = element
      .getAttributeNames()
      .filter((name) => name.startsWith("data-"))
      .slice(0, 1)
      .map((name) => `[${name}]`);
    const text = (element.getAttribute("aria-label") ?? element.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 24);
    return `${element.tagName.toLowerCase()}${classes.join("")}${data.join("")}${text ? ` "${text}"` : ""}`;
  };
  // Off-screen and visually hidden (1px) elements are not shown.
  const shown = (element: Element): boolean => {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      rect.right > 0 &&
      rect.left < window.innerWidth &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    );
  };
  const inactive = (element: Element): boolean =>
    element.closest(":disabled, [aria-disabled='true'], [inert]") !== null;

  // Horizontal page scroll and content spilling out of a table cell.
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) {
    problems.push(`page scrolls sideways by ${root.scrollWidth - root.clientWidth}px`);
  }
  for (const cell of document.querySelectorAll("td, th")) {
    if (shown(cell) && cell.scrollWidth > cell.clientWidth + 1) {
      problems.push(`content spills out of cell ${describe(cell)}`);
    }
  }
  // The same for each element and text in a cell, also above, below and to the left of it.
  for (const cell of document.querySelectorAll("main table tbody :is(th, td)")) {
    const box = cell.getBoundingClientRect();
    const outside = (rect: DOMRect): boolean =>
      rect.width > 0 &&
      rect.height > 0 &&
      (rect.left < box.left - 1 ||
        rect.right > box.right + 1 ||
        rect.top < box.top - 1 ||
        rect.bottom > box.bottom + 1);
    // Closed <details> content and visually hidden text still have boxes, but are not drawn.
    const drawn = (node: Element): boolean => {
      if (!node.checkVisibility({ visibilityProperty: true })) return false;
      for (let current: Element | null = node; current && current !== cell;) {
        const style = getComputedStyle(current);
        if (style.clip !== "auto" || style.clipPath !== "none") return false;
        current = current.parentElement;
      }
      return true;
    };
    for (const element of cell.querySelectorAll("*")) {
      if (outside(element.getBoundingClientRect()) && drawn(element))
        problems.push(`${describe(element)} is drawn outside its cell`);
    }
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      if ([...range.getClientRects()].some(outside) && drawn(text.parentElement!))
        problems.push(`text "${text.textContent.trim().slice(0, 24)}" is drawn outside its cell`);
    }
  }
  // Form controls that stick out of their field, the form's column.
  for (const control of document.querySelectorAll(
    "main .field :is(input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea)",
  )) {
    if (!shown(control)) continue;
    const rect = control.getBoundingClientRect();
    const column = control.closest(".field")!.getBoundingClientRect();
    if (rect.left < column.left - 1 || rect.right > column.right + 1)
      problems.push(`${describe(control)} sticks out of its field`);
  }

  // Interactive targets: 24px, not overlapping, and named.
  const controls = [
    ...document.querySelectorAll(
      "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='switch'], [tabindex]:not([tabindex='-1'])",
    ),
  ].filter((element) => shown(element) && !element.closest("[aria-hidden='true']"));
  for (const control of controls) {
    // A focusable scroll region is reached by keyboard, not tapped.
    if (control.matches("[tabindex]:not(a, button, input, select, textarea, summary)")) continue;
    const rect = control.getBoundingClientRect();
    const style = getComputedStyle(control);
    const inlineLink =
      control.tagName === "A" &&
      style.display === "inline" &&
      (control.parentElement?.textContent ?? "").trim().length >
        (control.textContent ?? "").trim().length;
    if (!inlineLink && (rect.width < 23.5 || rect.height < 23.5)) {
      problems.push(
        `target ${describe(control)} is ${Math.round(rect.width)}×${Math.round(rect.height)}px`,
      );
    }
  }
  // From the top of the page, where the skip link waits above it. On a phone the display's
  // On Deck bar floats over the cards by design. A wrapped link is several boxes.
  window.scrollTo(0, 0);
  const flowing = controls.filter((control) => !control.matches("[data-on-deck-viewport]"));
  const boxes = flowing.map((control) => [...control.getClientRects()]);
  for (const [index, first] of flowing.entries()) {
    for (const [offset, second] of flowing.slice(index + 1).entries()) {
      if (first.contains(second) || second.contains(first)) continue;
      const overlapping = boxes[index]!.some((a) =>
        boxes[index + 1 + offset]!.some(
          (b) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1,
        ),
      );
      if (overlapping) problems.push(`${describe(first)} overlaps ${describe(second)}`);
    }
  }
  for (const field of document.querySelectorAll("input:not([type='hidden']), select, textarea")) {
    const input = field as HTMLInputElement;
    const named =
      (input.labels?.length ?? 0) > 0 ||
      input.hasAttribute("aria-label") ||
      input.hasAttribute("aria-labelledby") ||
      input.hasAttribute("title") ||
      (["submit", "button", "reset"].includes(input.type) && input.value.trim() !== "");
    if (!named) problems.push(`form control ${describe(input)} has no accessible name`);
  }
  for (const button of document.querySelectorAll("button, a[href]")) {
    const named =
      (button.textContent ?? "").trim() !== "" ||
      button.hasAttribute("aria-label") ||
      button.hasAttribute("aria-labelledby") ||
      button.querySelector("img[alt]:not([alt='']), svg title") !== null;
    if (!named) problems.push(`${describe(button)} has no accessible name`);
  }

  // Text contrast: 4.5:1, or 3:1 for large text; disabled controls are exempt.
  for (const element of document.querySelectorAll("body *")) {
    if (element.closest("svg, [hidden]") || inactive(element)) continue;
    const ownText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );
    if (!ownText || !shown(element)) continue;
    const behind = ground(element);
    if (behind === null) continue;
    const style = getComputedStyle(element);
    const size = Number.parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const contrast = ratio(over(rgba(style.color), behind), behind);
    texts += 1;
    if (contrast < (large ? 3 : 4.5)) {
      problems.push(`text ${describe(element)} has contrast ${contrast.toFixed(2)}`);
    }
  }

  // Focus rings: 3:1 against what surrounds the control. Measured once per kind of control.
  if (focus) {
    const seen = new Set<string>();
    const active = document.activeElement;
    for (const control of controls) {
      if (inactive(control)) continue;
      const kind = `${control.tagName} ${[...control.classList].sort().join(" ")}`;
      if (seen.has(kind)) continue;
      seen.add(kind);
      (control as HTMLElement).focus({ preventScroll: true });
      if (!control.matches(":focus-visible")) continue;
      const style = getComputedStyle(control);
      if (style.outlineStyle === "none" || Number.parseFloat(style.outlineWidth) === 0) {
        if (style.boxShadow === "none") problems.push(`focus ${describe(control)} shows no ring`);
        continue;
      }
      const outside = ground(control.parentElement);
      if (outside === null) continue;
      const contrast = ratio(over(rgba(style.outlineColor), outside), outside);
      rings += 1;
      if (contrast < 3) {
        problems.push(`focus ring of ${describe(control)} has contrast ${contrast.toFixed(2)}`);
      }
    }
    (active as HTMLElement | null)?.focus({ preventScroll: true });
  }
  return { problems, texts, rings };
}

test("every page shows readable dates, named tables, one h1 first, a favicon and theme-color", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page);
  const problems: string[] = [];
  const paths = await crawl(page, async (path) => {
    const found = await page.evaluate(() => {
      const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;
      const headings = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")];
      return {
        iso: iso.exec(document.body.innerText)?.[0] ?? null,
        unnamedTables: [...document.querySelectorAll("table")]
          .filter(
            (table) =>
              table.querySelector("caption") === null &&
              !table.hasAttribute("aria-label") &&
              !table.hasAttribute("aria-labelledby"),
          )
          .map((table) => table.querySelector("th")?.textContent?.trim() ?? "?"),
        h1Count: headings.filter((heading) => heading.tagName === "H1").length,
        firstHeading: headings[0]?.tagName ?? null,
        favicon: document.querySelector('link[rel="icon"]')?.getAttribute("href") ?? null,
        themeColors: document.querySelectorAll('meta[name="theme-color"]').length,
      };
    });
    if (found.iso) problems.push(`${path}: shows ${found.iso}`);
    if (found.unnamedTables.length)
      problems.push(`${path}: unnamed ${found.unnamedTables.join(", ")}`);
    if (found.h1Count !== 1) problems.push(`${path}: ${found.h1Count} h1`);
    if (found.firstHeading !== "H1") problems.push(`${path}: first heading ${found.firstHeading}`);
    if (found.favicon !== "/assets/svg/favicon.svg") problems.push(`${path}: no favicon`);
    if (found.themeColors === 0) problems.push(`${path}: no theme-color`);
  });
  expect(paths.length).toBeGreaterThan(40);
  expect(problems).toEqual([]);
});

/** On a phone the menu stays closed, and the page's content comes right after the header. */
const phoneMenuProblems = (page: Page) =>
  page.evaluate(() => {
    const sections = document.querySelector("#admin-sections");
    const header = document.querySelector(".admin-console-header");
    const main = document.querySelector("main");
    if (!sections || !header || !main) return [];
    const gap = main.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    return [
      ...(sections.checkVisibility() ? ["the menu is open"] : []),
      ...(gap > 1 ? [`the content starts ${Math.round(gap)}px below the header`] : []),
    ];
  });

for (const colorScheme of ["light", "dark"] as const) {
  const widths = WIDTHS[colorScheme];
  test(`every page fits, contrasts and is operable at ${widths.join(", ")}px (${colorScheme})`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    // Reduced motion: a resized page settles at once.
    const context = await browser.newContext({ colorScheme, reducedMotion: "reduce" });
    const cspErrors = watchCsp(context);
    const page = await context.newPage();
    try {
      await signIn(page);
      const problems = new Map<string, string[]>();
      let texts = 0;
      let rings = 0;
      for (const path of await templatePaths(page)) {
        await page.setViewportSize({ width: widths[0], height: 900 });
        await page.goto(path);
        await waitForAdminView(page);
        if (/^\/admin(?:\/overview)?$/u.test(path))
          await expect(page.getByRole("heading", { name: "On tap" })).toBeVisible();
        for (const width of widths) {
          await page.setViewportSize({ width, height: 900 });
          const audit = await page.evaluate(auditPage, width === widths[0]);
          collect(problems, audit.problems, `${path}@${width}`);
          if (width === 375) collect(problems, await phoneMenuProblems(page), path);
          texts += audit.texts;
          rings += audit.rings;
        }
      }
      // The audit measured something: a broken selector must not pass silently.
      expect(texts).toBeGreaterThan(5_000);
      expect(rings).toBeGreaterThan(50);
      expect(report(problems)).toEqual([]);
      expect(cspErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
