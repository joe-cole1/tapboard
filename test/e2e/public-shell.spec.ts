/// <reference lib="dom" />
import { expect, test, type APIRequestContext } from "@playwright/test";
import { publicBootstrap } from "../fixtures/public-bootstrap.ts";
import { bootstrapJson } from "../../src/features/web/shell.ts";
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
  // A script moved the focus there, so the page has no ring around it. The controls keep theirs.
  await expect(main).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveCSS("outline-style", "solid");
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

test("a second build soon after the first one says Offline until the page may reload", async ({
  page,
  request,
}) => {
  const { workspace } = publicBootstrap(await (await request.get("/")).text());
  let documents = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === "/") documents++;
  });
  await page.route("**/api/public/events?*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      // Every document meets a build that is newer than its own, until the last one.
      body:
        documents < 3
          ? `event: hello\ndata: ${JSON.stringify({ buildId: "build-" + documents, workspace })}\n\n`
          : ": connected\n\n",
    }),
  );
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(() => documents).toBe(2);
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  expect(documents).toBe(2);
  // The same as half a minute going by.
  await page.evaluate(() =>
    sessionStorage.setItem("tapboard:public-reload", String(Date.now() - 31_000)),
  );
  await expect.poll(() => documents).toBe(3);
});

test("guest pages load without an error in the console", async ({ page, request }) => {
  const { data } = publicBootstrap(await (await request.get("/")).text());
  if (data.page !== "dashboard") throw new Error("Expected the dashboard.");
  const storyPath = data.dashboard.taps.find((tap) => tap.storyPath)!.storyPath!;
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${page.url()} ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  for (const path of ["/", storyPath, "/admin/login", "/party/recover"]) {
    const access = ["/", storyPath].includes(path)
      ? page.waitForResponse("**/api/admin/display/access")
      : undefined;
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    await access;
  }
  expect(errors).toEqual([]);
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

test("a shared display rename updates the dashboard and Story headers and titles", async ({
  page,
  request,
}) => {
  const initial = publicBootstrap(await (await request.get("/")).text());
  if (initial.data.page !== "dashboard") throw new Error("Expected the dashboard shell.");
  const { dashboard } = initial.data;
  const storyPath = dashboard.taps.find((tap) => tap.storyPath)?.storyPath;
  expect(storyPath).toBeTruthy();
  const story = publicBootstrap(await (await request.get(storyPath!)).text());
  if (story.data.page !== "story" || !story.data.story) throw new Error("Expected a Brew Story.");

  const tapboardName = "Renamed tapboard";
  await page.route("**/api/public/dashboard/display", (route) =>
    route.fulfill({ json: { ...dashboard.sharedDisplay, tapboardName } }),
  );
  await page.route("**/api/public/dashboard/header", (route) =>
    route.fulfill({ json: { ...dashboard.header, tapboardName } }),
  );
  await page.route("**/api/public/events?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("since") === "rename.1") {
      await route.abort();
      return;
    }
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        "event: hello\ndata: " +
        JSON.stringify({ buildId: initial.buildId, workspace: initial.workspace }) +
        '\n\nid: rename.1\nevent: display.updated\ndata: {"target":"display"}\n\n',
    });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: tapboardName })).toBeVisible();
  await expect(page).toHaveTitle(tapboardName);
  await page.goto(storyPath!);
  await expect(page.getByRole("link", { name: tapboardName, exact: true })).toBeVisible();
  await expect(page).toHaveTitle(`${story.data.story.title} · ${tapboardName}`);
});

test("operator Story ages its current fill without a live event", async ({ page, request }) => {
  const dashboard = (await (
    await request.get("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  const storyPath = dashboard.taps.find((tap) => tap.storyPath)?.storyPath;
  expect(storyPath).toBeTruthy();
  const response = await request.get(storyPath!);
  const html = await response.text();
  const initial = publicBootstrap(html);
  const data = initial.data;
  if (data.page !== "story" || !data.story) throw new Error("Expected a Brew Story.");
  const story = data.story;
  const fresh = {
    ...story,
    currentFill: { ...story.currentFill, statusMessage: null, estimate: "About 10 days" },
  };
  const aged = {
    ...story,
    currentFill: {
      ...story.currentFill,
      statusMessage: "Last reading 5 hours ago",
      estimate: null,
    },
  };
  await page.route(response.url(), (route) =>
    route.fulfill({
      response,
      body: html.replace(bootstrapJson(initial), () =>
        bootstrapJson({ ...initial, data: { ...data, story: fresh } }),
      ),
    }),
  );
  await page.route("**/api/admin/display/access", (route) =>
    route.fulfill({ json: { signedIn: true } }),
  );
  await page.route("**/api/public/events?*", (route) => route.abort());
  await page.route(`**/api/public${storyPath}`, (route) => route.fulfill({ json: aged }));

  await page.clock.install();
  await page.goto(storyPath!);
  const fill = page.getByRole("region", { name: "Current fill" });
  await expect(fill.getByText("About 10 days")).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(fill.getByText("Last reading 5 hours ago")).toBeVisible();
  await expect(fill.getByText("About 10 days")).toHaveCount(0);
});

/** The Story of a Tap that has one, as its page starts. */
async function openStory(request: APIRequestContext) {
  const dashboard = (await (
    await request.get("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  const path = dashboard.taps.find((tap) => tap.storyPath)!.storyPath!;
  const response = await request.get(path);
  const html = await response.text();
  const initial = publicBootstrap(html);
  const { data } = initial;
  if (data.page !== "story" || !data.story) throw new Error("Expected a Brew Story.");
  return { path, response, html, initial, data, story: data.story };
}

test("a guest's own like gives way to a newer count", async ({ page, request }) => {
  const { path, initial, data, story } = await openStory(request);
  let likes = 0;
  await page.route("**/api/public/taps/*/ratings", (route) =>
    route.fulfill({ json: { likes: "5 likes" } }),
  );
  await page.route(`**/api/public${path}`, (route) => route.fulfill({ json: { ...story, likes } }));
  await page.route("**/api/public/events?*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body:
        `event: hello\ndata: ${JSON.stringify({ buildId: initial.buildId, workspace: initial.workspace })}\n\n` +
        (likes ? `event: tap.updated\ndata: ${JSON.stringify({ tapId: data.tapId })}\n\n` : ""),
    }),
  );
  await page.goto(path);
  const count = page.locator("[data-rating-likes]");
  await page.getByRole("button", { name: "Good" }).click();
  await expect(count).toContainText("5 likes");
  likes = 7;
  await expect(count).toContainText("7 likes");
});

test("the current fill says when it was filled and put on, in the device's time", async ({
  browser,
  baseURL,
  request,
}) => {
  const { path, response, html, initial, data, story } = await openStory(request);
  const dated = {
    ...story,
    currentFill: {
      ...story.currentFill,
      fillDate: "2026-12-24",
      assignedAt: "2026-12-25T02:30:00.000Z",
    },
  };
  const context = await browser.newContext({
    baseURL: baseURL!,
    locale: "en-US",
    timezoneId: "America/New_York",
  });
  try {
    const page = await context.newPage();
    await page.route(response.url(), (route) =>
      route.fulfill({
        response,
        body: html.replace(bootstrapJson(initial), () =>
          bootstrapJson({ ...initial, data: { ...data, story: dated } }),
        ),
      }),
    );
    const fill = page.getByRole("region", { name: "Current fill" });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(fill).toHaveCount(0);
    await page.route("**/api/admin/display/access", (route) =>
      route.fulfill({ json: { signedIn: true } }),
    );
    await page.reload();
    await expect(fill).toContainText(/Filled\s*Dec 24, 2026/u);
    await expect(fill).toContainText(/Assigned\s*Dec 24, 2026, 9:30\sPM/u);
  } finally {
    await context.close();
  }
});

test("turning a wheel or moving a finger keeps a Story on screen", async ({ page, request }) => {
  const { path } = await openStory(request);
  for (const activity of ["wheel", "touchmove"]) {
    await page.clock.install();
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.clock.runFor(110_000);
    await page.evaluate((name) => document.body.dispatchEvent(new Event(name)), activity);
    await page.clock.runFor(60_000);
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(new RegExp(`${path}$`, "u"));
  }
  await page.clock.runFor(70_000);
  await expect(page).toHaveURL(/\/$/u);
});

test("a page that met another build goes on when its own build is back", async ({
  page,
  request,
}) => {
  const initial = publicBootstrap(await (await request.get("/")).text());
  if (initial.data.page !== "dashboard") throw new Error("Expected the dashboard shell.");
  const { dashboard } = initial.data;
  const named = (tapboardName: string) => ({ ...dashboard.header, tapboardName });
  let build = "another-build";
  let renamed = "";
  await page.route("**/api/public/dashboard", (route) =>
    route.fulfill({ json: { ...dashboard, header: named("Loaded anew") } }),
  );
  await page.route("**/api/public/dashboard/header", (route) =>
    route.fulfill({ json: named(renamed) }),
  );
  await page.route("**/api/public/events?*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body:
        `event: hello\ndata: ${JSON.stringify({ buildId: build, workspace: initial.workspace })}\n\n` +
        (renamed ? 'event: display.updated\ndata: {"target":"display"}\n\n' : ""),
    }),
  );
  // It reloaded a moment ago, so it may not reload for this build yet.
  await page.addInitScript(() =>
    sessionStorage.setItem("tapboard:public-reload", String(Date.now())),
  );
  await page.goto("/");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  build = initial.buildId;
  await expect(page.getByRole("heading", { name: "Loaded anew" })).toBeVisible();
  renamed = "Changed later";
  await expect(page.getByRole("heading", { name: "Changed later" })).toBeVisible();
});

test("the keyboard leaves the PIN's dots, and a click on them goes to the field", async ({
  page,
}) => {
  await page.goto("/admin/login");
  const pin = page.getByRole("textbox", { name: "Admin PIN" });
  await expect(pin).toBeVisible();
  await page.getByRole("button", { name: "1", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(pin).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("link", { name: "Return to site" })).toBeFocused();
  await page.getByRole("group", { name: "PIN digits" }).click();
  await expect(pin).toBeFocused();
});

test("the not-found page has a Settings button as large as the other guest pages", async ({
  page,
}) => {
  await page.goto("/nothing-here");
  const settings = page.getByRole("link", { name: "Settings" });
  await expect(settings).toBeVisible();
  expect((await settings.boundingBox())!.height).toBeGreaterThanOrEqual(48);
});

test("the beers that come next pass by at 18 pixels a second", async ({ page, request }) => {
  const response = await request.get("/");
  const html = await response.text();
  const initial = publicBootstrap(html);
  const { data } = initial;
  if (data.page !== "dashboard") throw new Error("Expected the dashboard shell.");
  const items = Array.from({ length: 12 }, (_, index) => ({
    ...data.dashboard.onDeck.items[0]!,
    fillId: `fill-${index}`,
    name: `A beer with quite a long name ${index}`,
  }));
  const dashboard = { ...data.dashboard, onDeck: { ...data.dashboard.onDeck, items } };
  await page.route(response.url(), (route) =>
    route.fulfill({
      response,
      body: html.replace(bootstrapJson(initial), () =>
        bootstrapJson({ ...initial, data: { ...data, dashboard } }),
      ),
    }),
  );
  await page.route("**/api/public/events?*", (route) => route.abort());
  await page.clock.install();
  await page.goto("/");
  const coming = page.getByRole("group", { name: "Coming up" });
  await expect(page.getByRole("button", { name: "Pause scrolling" })).toBeVisible();
  const before = await coming.evaluate((node) => node.scrollLeft);
  await page.clock.runFor(2_000);
  const moved = (await coming.evaluate((node) => node.scrollLeft)) - before;
  expect(moved).toBeGreaterThan(30);
  expect(moved).toBeLessThan(40);
});
