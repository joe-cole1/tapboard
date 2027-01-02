import { expect, test } from "@playwright/test";
import type { AdminSession, ApiError } from "../../src/shared/web/admin.ts";
import { signIn } from "./helpers.ts";

test("Admin rail uses browser history, focuses main and hands off to the public page", async ({
  page,
}) => {
  const violations: string[] = [];
  await page.exposeFunction("recordCsp", (value: string) => violations.push(value));
  await page.addInitScript(() => {
    addEventListener("securitypolicyviolation", (event) => {
      void (window as unknown as { recordCsp(value: string): Promise<void> }).recordCsp(
        event.violatedDirective,
      );
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  const response = await page.goto("/admin");
  expect(response?.headers()["cache-control"]).toBe("no-store");
  expect(response?.headers()["content-security-policy"]).toContain(
    "script-src 'self'; style-src 'self'",
  );
  const rail = page.getByRole("navigation", { name: "Admin sections" });
  // Eight sections, and the pages of Events and Hardware & Settings listed under them.
  await expect(rail.locator(":scope > ul > li > a")).toHaveCount(8);
  await expect(rail.locator("ul ul a")).toHaveText([
    "Tastings",
    "BJCP Judging",
    "Tap Wars",
    "Mystery Taps",
    "Connections",
    "Equipment",
    "System",
    "Activity log",
  ]);
  const taps = rail.getByRole("link", { name: "Taps", exact: true });
  await taps.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveTitle(/^Taps ·/u);
  await expect(page.getByRole("main")).toBeFocused();
  await expect(taps).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await rail.getByRole("link", { name: "Taps", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/taps$/u);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Taps");
  await expect(rail).toBeVisible();
  await page.getByRole("banner").getByRole("link").click();
  await expect(page.locator('[data-area="public"] h1')).toBeVisible();
  expect(violations).toEqual([]);
});

test("the public theme changes neither the console's colors nor its font", async ({ page }) => {
  await signIn(page);
  const look = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.body);
      const heading = getComputedStyle(document.querySelector("h1")!);
      return [style.backgroundColor, style.color, style.fontFamily, heading.fontFamily];
    });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Home");
  const before = await look();
  for (const [theme, font] of [
    ["steampunk", "system"],
    ["light_minimal", "rye"],
    ["cyberpunk", "bungee"],
  ] as const) {
    await page.evaluate(
      async ([theme, font]) => {
        const link = document.querySelector<HTMLLinkElement>("[data-display-stylesheet]")!;
        const href = new URL(link.href);
        href.searchParams.set("theme", theme);
        href.searchParams.set("font", font);
        await new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.href = href.href;
        });
      },
      [theme, font] as const,
    );
    expect(await look(), theme).toEqual(before);
  }
});

test("signed-in phone tags share the Admin stream and retry a stale CSRF token with the same action key", async ({
  page,
}) => {
  await signIn(page);
  let streams = 0;
  const attempts: string[] = [];
  page.on("request", (request) => {
    // The page that signed in can still be opening its own.
    if (new URL(request.frame().url()).pathname !== "/t/1") return;
    if (new URL(request.url()).pathname === "/api/admin/events") streams += 1;
  });
  await page.route("**/api/admin/taps/*/line-cleaned", async (route) => {
    const headers = route.request().headers();
    attempts.push(headers["idempotency-key"]!);
    await route.continue(
      attempts.length === 1 ? { headers: { ...headers, "x-csrf-token": "stale" } } : {},
    );
  });
  await page.goto("/t/1");
  await expect(page.getByRole("heading", { name: /^Tap 1/u })).toBeVisible();
  await expect(page).toHaveTitle(/^Tap 1 · Phone tag · /u);
  await expect(page.getByRole("main").locator(".button--primary")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Log out" })).not.toHaveClass(/button--primary/u);
  await page.getByRole("button", { name: "This line cleaned" }).click();
  await expect(page.getByRole("status").filter({ hasText: /logged/u })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toBe(attempts[1]);
  expect(streams).toBe(1);
  await page.goto("/k/2");
  await expect(page.getByRole("heading", { name: /^Keg 2/u })).toBeVisible();
  await expect(page).toHaveTitle(/^Keg 2 · Phone tag · /u);
  await expect(page.getByRole("main").locator(".button--primary")).toHaveCount(1);
});

test("logout closes the stream, locks a tag once and removes its Admin-only data", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/t/1");
  await expect(page.getByText(/Measured fixture beer/u)).toBeVisible();
  const session = (await (await page.request.get("/api/admin/session")).json()) as AdminSession;
  const response = await page.request.post("/admin/logout", {
    form: { _csrf: session.csrfToken },
    headers: { origin: new URL(page.url()).origin },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  const curtain = page.getByRole("dialog", { name: "Admin session locked" });
  await expect(curtain).toHaveCount(1);
  await expect(curtain).toBeVisible();
  await expect(curtain.getByLabel("Admin PIN")).toBeFocused();
  await expect(page.getByText(/Measured fixture beer/u)).toHaveCount(0);
  await expect(page.locator("#tapboard-root [inert]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(curtain).toBeVisible();
  await curtain.getByLabel("Admin PIN").fill("1234");
  await expect(curtain).toHaveCount(0);
  await expect(page.getByText(/Measured fixture beer/u)).toBeVisible();
});

test("Sandbox switches workspace in place and rejects an old workspace mutation", async ({
  page,
}) => {
  test.setTimeout(45_000);
  // Home opens its own stream, which must not count below.
  const homeStream = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/admin/events",
  );
  await signIn(page);
  await homeStream;
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  const streams: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/events") streams.push(request.url());
  });
  await page.goto("/admin/sections/sandbox");
  await expect(page.locator("[data-admin-workspace]")).toHaveText("Live");
  await expect.poll(() => streams.length).toBe(1);
  try {
    const entered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/admin/workspace" &&
        response.request().method() === "POST",
    );
    await page.getByRole("switch", { name: "Enable simulation" }).click();
    expect((await entered).ok()).toBe(true);
    await expect(page.locator("[data-admin-workspace]")).toHaveText("Simulation", {
      timeout: 20_000,
    });
    await expect.poll(() => streams.length).toBe(2);
    const session = (await (await page.request.get("/api/admin/session")).json()) as AdminSession;
    const stale = await page.request.post("/api/admin/kegs", {
      data: { kegNumber: 9998, capacityMl: 19_000, currentTareG: 4_000 },
      headers: {
        origin: new URL(page.url()).origin,
        "x-tapboard-workspace": "live",
        "x-csrf-token": session.csrfToken,
      },
    });
    expect(stale.status()).toBe(409);
    expect(((await stale.json()) as { error: ApiError }).error.code).toBe("workspace.mismatch");
  } finally {
    const enabled = page.getByRole("switch", { name: "Enable simulation" });
    if (await enabled.isChecked().catch(() => false)) {
      await enabled.click();
    } else {
      const probe = await page.request.get("/api/admin/session");
      if (probe.ok()) {
        const session = (await probe.json()) as AdminSession;
        if (session.workspace === "simulation") {
          await page.request.post("/api/admin/workspace", {
            data: { workspace: "live" },
            headers: {
              origin: new URL(page.url()).origin,
              "x-tapboard-workspace": session.workspace,
              "x-csrf-token": session.csrfToken,
            },
          });
        }
      }
    }
  }
  await expect(page.locator("[data-admin-workspace]")).toHaveText("Live");
  await expect.poll(() => streams.length).toBe(3);
});
