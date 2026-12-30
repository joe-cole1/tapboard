/// <reference lib="dom" />
import { expect, test } from "@playwright/test";
import { publicBootstrap } from "../fixtures/public-bootstrap.ts";
import type { PublicDashboardView } from "../../src/shared/web/dashboard.ts";

test("the wall display routes with the keyboard, focuses main, and honors reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const response = await page.goto("/");
  const initial = publicBootstrap((await response?.text()) ?? "");
  if (initial.data.page !== "dashboard") throw new Error("Expected the dashboard shell.");
  const name = initial.data.dashboard.header.tapboardName;
  const main = page.locator("main");
  await expect(main).toBeVisible();
  const card = page.locator("a.tap-card").first();
  await card.focus();
  const path = await card.getAttribute("href");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(path + "$", "u"));
  await expect(main).toBeFocused();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeVisible();
  const story = (await (await page.request.get(`/api/public${path}`)).json()) as {
    title: string;
  };
  await expect(page).toHaveTitle(`${story.title} · ${name}`);
  await page.goBack();
  await expect(main).toBeFocused();
  await expect(page.locator("[data-on-deck-toggle]")).toBeHidden();
  const settings = await page.getByRole("link", { name: "Settings" }).boundingBox();
  expect(settings?.height).toBeGreaterThanOrEqual(48);
});

test("an unavailable replay triggers one snapshot and passes the captured position into EventSource", async ({
  page,
  request,
}) => {
  const initial = publicBootstrap(await (await request.get("/")).text());
  const fixture = (await (
    await request.get("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  let connections = 0;
  let snapshots = 0;
  let since = "";
  await page.route("**/api/public/dashboard", async (route) => {
    snapshots++;
    await route.fulfill({
      json: { ...fixture, header: { ...fixture.header, tapboardName: "Resynced tapboard" } },
    });
  });
  await page.route("**/api/public/events?*", async (route) => {
    if (++connections !== 1) return route.abort();
    since = new URL(route.request().url()).searchParams.get("since") ?? "";
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        "event: hello\ndata: " +
        JSON.stringify({ buildId: initial.buildId, workspace: initial.workspace }) +
        "\n\n" +
        "id: retry.1\nevent: resync\ndata: {}\n\n",
    });
  });
  const document = await page.goto("/");
  const position = publicBootstrap((await document?.text()) ?? "").livePosition;
  await expect(page.getByRole("heading", { name: "Resynced tapboard" })).toBeVisible();
  expect(since).toBe(position);
  expect(snapshots).toBe(1);
});

test("stale-build and module-load signals share a single reload guard", async ({
  page,
  request,
}) => {
  const { workspace } = publicBootstrap(await (await request.get("/")).text());
  let documents = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === "/") documents++;
  });
  await page.route("**/api/public/events?*", async (route) => {
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        "event: hello\ndata: " +
        JSON.stringify({ buildId: "deployed-after-render", workspace }) +
        "\n\n",
    });
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(() => documents).toBe(2);
  await expect(page.locator("main")).toBeVisible();
  await page.evaluate(() => {
    dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    dispatchEvent(new Event("tapboard:reload"));
  });
  expect(documents).toBe(2);
});

test("a failed resync snapshot retries without another stream invalidation", async ({
  page,
  request,
}) => {
  const { buildId, workspace } = publicBootstrap(await (await request.get("/")).text());
  const fixture = (await (
    await request.get("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  let snapshots = 0;
  await page.route("**/api/public/dashboard", async (route) => {
    if (++snapshots === 1) return route.fulfill({ status: 503 });
    await route.fulfill({
      json: { ...fixture, header: { ...fixture.header, tapboardName: "Recovered tapboard" } },
    });
  });
  await page.route("**/api/public/events?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("since") === "retry.1") {
      await route.abort();
      return;
    }
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        "event: hello\ndata: " +
        JSON.stringify({ buildId, workspace }) +
        "\n\nid: retry.1\nevent: resync\ndata: {}\n\n",
    });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Recovered tapboard" })).toBeVisible();
  expect(snapshots).toBe(2);
});
