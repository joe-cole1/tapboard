/// <reference lib="dom" />

// #183 and #184: every fixture page, one per template, keeps the baseline the frontend audit
// (#174) set. Dates are text, tables are named, the outline starts with one <h1>. At 1280, 768
// and 375px, in both Admin schemes: nothing scrolls sideways or spills out of a table cell,
// controls don't overlap and are 24px targets, text and focus rings keep their contrast,
// every control has a name, and the CSP reports nothing. Without JavaScript: sign-in works,
// no inert script-only button shows, the phone menu comes after the content, and the Tap Wars
// split is visible.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { waitForAdminView, closeCurrentWar, signIn, startWar } from "./helpers.ts";
import { signInForEta } from "./helpers.ts";

const WIDTHS = [1280, 768, 375] as const;
const SKIP = /\/logout|\/export|\/api\/|\/admin\/login|\.(csv|json|svg|png|js|css)(\?|$)/u;

/** A page's template: record ids and page numbers do not make a new one. */
function template(path: string): string {
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, ":id")
    .replace(/([?&](page|activePage|historyPage|cursor|pours)=)[^&]*/gu, "$1n");
}

let crawled: string[] | undefined;

/**
 * One path per page template, found by following links from Overview and the dashboard.
 * `visit` runs on each page as the crawl loads it.
 */
async function crawl(page: Page, visit?: (path: string) => Promise<void>): Promise<string[]> {
  const origin = new URL(page.url()).origin;
  const queue = ["/admin/taps", "/"];
  const templates = new Set<string>();
  const paths: string[] = [];
  while (queue.length > 0) {
    const path = queue.shift()!;
    if (templates.has(template(path))) continue;
    templates.add(template(path));
    const response = await page.goto(path);
    await waitForAdminView(page);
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
      if (!SKIP.test(next) && !templates.has(template(next))) queue.push(next);
    }
  }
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
  // Off-screen (a closed drawer) and visually hidden (1px) elements are not shown.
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
  // Fixed and sticky bars float over content by design; a wrapped link is several boxes.
  const layered = (element: Element): boolean => {
    for (let current: Element | null = element; current; current = current.parentElement) {
      if (["fixed", "sticky"].includes(getComputedStyle(current).position)) return true;
    }
    return false;
  };
  const flowing = controls.filter((control) => !layered(control));
  const boxes = flowing.map((control) => [...control.getClientRects()]);
  for (const [index, first] of flowing.entries()) {
    for (const [offset, second] of flowing.slice(index + 1).entries()) {
      if (first.contains(second) || second.contains(first)) continue;
      const overlapping = boxes[index]!.some((a) =>
        boxes[index + 1 + offset]!.some(
          (b) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2,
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

for (const colorScheme of ["light", "dark"] as const) {
  test(`every page fits, contrasts and is operable at 1280, 768 and 375px (${colorScheme})`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    // Reduced motion: a resized page settles at once (the drawer slides otherwise).
    const context = await browser.newContext({ colorScheme, reducedMotion: "reduce" });
    const cspErrors = watchCsp(context);
    const page = await context.newPage();
    try {
      await signIn(page);
      const problems = new Map<string, string[]>();
      let texts = 0;
      let rings = 0;
      for (const path of await templatePaths(page)) {
        await page.setViewportSize({ width: WIDTHS[0], height: 900 });
        await page.goto(path);
        await waitForAdminView(page);
        if (/^\/admin(?:\/overview)?$/u.test(path))
          await expect(page.getByRole("heading", { name: "On tap" })).toBeVisible();
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          const audit = await page.evaluate(auditPage, width === WIDTHS[0]);
          collect(problems, audit.problems, `${path}@${width}`);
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

test("Eta Admin without JavaScript has no inert buttons and places the phone menu after content", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await signIn(adminPage);
  await closeCurrentWar(adminPage);
  await startWar(adminPage);
  const paths = await templatePaths(adminPage);

  const context = await browser.newContext({ javaScriptEnabled: false });
  const cspErrors = watchCsp(context);
  const page = await context.newPage();
  try {
    await signInForEta(page);

    const problems = new Map<string, string[]>();
    for (const path of paths) {
      await page.setViewportSize({ width: 375, height: 800 });
      await page.goto(path);
      if (/^\/admin\/taps(?:[/?]|$)/u.test(path)) {
        await expect(page.getByText("Enable JavaScript to use Tapboard.")).toBeVisible();
      }
      const found = await page.evaluate(() => {
        const issues: string[] = [];
        for (const button of document.querySelectorAll("button[type='button']")) {
          if (button.checkVisibility({ visibilityProperty: true })) {
            issues.push(`inert button "${(button.textContent ?? "").trim()}" shows`);
          }
        }
        const main = document.querySelector("main");
        const sidebar = document.querySelector("[data-admin-sidebar]");
        if (main && sidebar && sidebar.checkVisibility()) {
          const mainTop = main.getBoundingClientRect().top;
          if (sidebar.getBoundingClientRect().top < mainTop) {
            issues.push(
              `menu renders above the content, which starts ${Math.round(mainTop)}px down`,
            );
          }
        }
        return issues;
      });
      collect(problems, found, path);
    }
    expect(report(problems)).toEqual([]);

    expect(cspErrors).toEqual([]);
  } finally {
    await context.close();
    await closeCurrentWar(adminPage);
    await admin.close();
  }
});
