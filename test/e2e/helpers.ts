/// <reference lib="dom" />

import { expect, request, type Browser, type Locator, type Page } from "@playwright/test";
import type { AdminSession } from "../../src/shared/web/admin.ts";

/** Signs in through the JavaScript keypad, which submits once four digits are typed. */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(/\/admin$/u);
}

/** Gives the measured fixture a current reading before specs that require fresh telemetry. */
export async function refreshMeasuredTap(): Promise<void> {
  const origin = `http://127.0.0.1:${process.env.TAPBOARD_E2E_PORT ?? "4176"}`;
  const client = await request.newContext({ baseURL: origin });
  try {
    const login = await client.post("/admin/login", {
      headers: { origin },
      form: { pin: "1234" },
      maxRedirects: 0,
    });
    expect(login.status()).toBe(303);
    const sessionResponse = await client.get("/api/admin/session");
    expect(sessionResponse.ok()).toBe(true);
    const session = (await sessionResponse.json()) as AdminSession;
    expect(session.workspace).toBe("live");
    const sourcesResponse = await client.get("/api/admin/telemetry/sources");
    expect(sourcesResponse.ok()).toBe(true);
    const { sources } = (await sourcesResponse.json()) as {
      sources: readonly { id: string; name: string }[];
    };
    const source = sources.find(({ name }) => name === "Private fixture source");
    if (!source) throw new Error("Expected the measured fixture telemetry source.");
    const rotate = await client.post(`/api/admin/telemetry/sources/${source.id}/rotate`, {
      headers: {
        origin,
        "x-csrf-token": session.csrfToken,
        "x-tapboard-workspace": session.workspace,
      },
      data: {},
    });
    expect(rotate.ok()).toBe(true);
    const { replacementToken } = (await rotate.json()) as { replacementToken: string };
    const now = new Date().toISOString();
    const reading = await client.post("/api/v1/telemetry/taps/1", {
      headers: { authorization: `Bearer ${replacementToken}` },
      data: {
        client_sample_id: `fresh-fixture-${now}`,
        measured_at: now,
        measurement: { kind: "remaining_volume", value: 12_000, unit: "ml" },
        temperature: { value: 4, unit: "c" },
      },
    });
    expect(reading.ok()).toBe(true);
    await expect(reading.json()).resolves.toMatchObject({ outcome: "accepted", duplicate: false });
  } finally {
    await client.dispose();
  }
}

/** The element's computed colours, and what each named role resolves to in its scope. */
export async function colours(
  locator: Locator,
  roles: readonly string[],
): Promise<Record<string, string>> {
  return locator.evaluate((node, names) => {
    const probe = document.createElement("span");
    node.parentElement!.append(probe);
    const resolved: Record<string, string> = {};
    for (const name of names) {
      probe.style.color = `var(${name})`;
      resolved[name] = getComputedStyle(probe).color;
    }
    probe.remove();
    const style = getComputedStyle(node);
    return {
      background: style.backgroundColor,
      color: style.color,
      border: style.borderTopColor,
      ...resolved,
    };
  }, roles);
}

/**
 * Saves a live-saving Admin form. With JavaScript the form saved itself when a field changed
 * or lost focus, so this commits the focused field and waits for that save; without
 * JavaScript it presses the form's Save button.
 */
export async function saveLive(form: Locator, button: string): Promise<void> {
  const save = form.getByRole("button", { name: button, exact: true });
  if (await save.isVisible()) {
    await save.click();
    return;
  }
  await form.evaluate((node) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && node.contains(active)) active.blur();
  });
  await expect(form.locator("[data-autosave-status]")).toHaveAttribute(
    "data-autosave-state",
    "saved",
  );
}

/** Stops a running Tap War and dismisses its published result, so the next one can start. */
export async function closeCurrentWar(page: Page): Promise<void> {
  await page.goto("/admin/tap-wars");
  await waitForAdminView(page);
  const stop = page.getByRole("button", { name: "Stop Tap War" });
  if (await stop.count()) {
    await stop.click();
    await expect(page.getByRole("heading", { name: "Published result" })).toBeVisible();
  }
  const dismiss = page.getByRole("button", { name: "Hide result from guests" });
  if (await dismiss.count()) {
    await dismiss.click();
    await expect(page.getByRole("heading", { name: "Start a Tap War" })).toBeVisible();
    await expect(dismiss).toHaveCount(0);
  }
}

/** Starts a Tap War, between fixture Taps 4 and 5 unless a test names others. */
export async function startWar(page: Page, firstTap = 4, secondTap = 5): Promise<void> {
  await page.goto("/admin/tap-wars");
  const selects = page.locator("[data-tap-wars-selector]");
  for (const [index, tapNumber] of [firstTap, secondTap].entries()) {
    const value = await selects
      .nth(index)
      .locator(`option[data-tap-number="${tapNumber}"]`)
      .getAttribute("value");
    if (value === null) throw new Error(`Expected fixture Tap ${tapNumber}.`);
    await selects.nth(index).selectOption(value);
  }
  // "What guests see" shows the real banner for the chosen pair before the war starts.
  const guest = page.locator("[data-tap-wars-guest-preview]");
  await expect(guest.locator('[data-tap-wars-tap="1"]')).toHaveText(`Tap ${firstTap}`);
  await expect(guest.locator('[data-tap-wars-tap="2"]')).toHaveText(`Tap ${secondTap}`);
  await expect(guest.locator("[data-tap-wars-status]")).toHaveText("Tap Wars! Vote below");
  await page.getByRole("button", { name: "Start Tap War" }).click();
  await expect(page.getByRole("heading", { name: "Current Tap War" })).toBeVisible();
}

/** Adds a JSON address, which a fake device answers, and stays where saving leads. */
export async function addAddress(page: Page, name: string, url: string): Promise<void> {
  await page.goto("/admin/connections/new");
  await page.getByRole("link", { name: "JSON address" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Address", { exact: true }).fill(url);
  await expect(page.getByLabel("Read every")).toHaveValue("10");
  await expect(page.getByLabel("Allow private network address")).not.toBeChecked();
  await page.getByText("Allow private network address").click();
  await page.getByRole("button", { name: "Add JSON address" }).click();
}

/** Adds a JSON webhook and opens its page; `send` posts to it as its device would. */
export async function addWebhook(page: Page, name: string) {
  await page.goto("/admin/connections/new");
  await page.getByRole("link", { name: "JSON webhook" }).click();
  await page.getByLabel("Name").fill(name);
  await expect(page.getByLabel("In a header (recommended)")).toBeChecked();
  await page.getByRole("button", { name: "Add JSON webhook" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "JSON webhook added" })).toBeVisible();
  const key = await page.locator("#machine-key").innerText();
  await page.getByRole("link", { name: `Open ${name}` }).click();
  const { pathname } = new URL(page.url());
  return {
    path: pathname,
    send: async (message: unknown) => {
      const response = await fetch(
        new URL(`/api/v1/webhooks/${pathname.split("/").at(-1)}`, page.url()),
        {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
          body: JSON.stringify(message),
        },
      );
      return response.status;
    },
  };
}

/** Adds a connection to the fake Home Assistant and gives its page's path once it is signed in. */
export async function addHomeAssistant(page: Page, name: string): Promise<string> {
  const port = Number(process.env.TAPBOARD_E2E_PORT ?? "4176") + 2;
  await page.goto("/admin/connections/new/home-assistant");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Address", { exact: true }).fill(`http://127.0.0.1:${port}`);
  await page.getByLabel("Access token").fill("fake-ha-token");
  await page.getByRole("button", { name: "Add Home Assistant" }).click();
  await expect(page.getByText("Connection added.")).toBeVisible();
  const { pathname } = new URL(page.url());
  await expect(async () => {
    await page.goto(pathname);
    await waitForAdminView(page);
    await expect(page.getByText("Connected to Home Assistant").first()).toBeVisible({
      timeout: 200,
    });
  }).toPass();
  return pathname;
}

/** Adds a webhook connection to an address that doesn't exist, and gives its page's path. */
export async function addReceiver(page: Page, name: string): Promise<string> {
  await page.goto("/admin/connections/new/webhook");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Address", { exact: true }).fill("https://receiver.invalid/hook");
  await page.getByRole("button", { name: "Add Webhook" }).click();
  await expect(page.getByText("Connection added.")).toBeVisible();
  return new URL(page.url()).pathname;
}

/** Adds a connection to the fake broker, which every mqtt:// address leads to. */
export async function addBroker(page: Page, name: string): Promise<string> {
  await page.goto("/admin/connections/new");
  await page.getByRole("link", { name: "MQTT broker" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Address", { exact: true }).fill("mqtt://broker.example");
  await page.getByText("Allow private network address").click();
  await page.getByRole("button", { name: "Add MQTT broker" }).click();
  await expect(page.getByText("Connection added.")).toBeVisible();
  return new URL(page.url()).pathname;
}

/** Adds a read key and gives its page's path with the key, which only this page shows. */
export async function addReadKey(page: Page, name: string) {
  await page.goto("/admin/connections/new");
  await page.getByRole("link", { name: "Read key" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Add Read key" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Read key added" })).toBeVisible();
  const key = await page.locator("#machine-key").innerText();
  await page.getByRole("link", { name: `Open ${name}` }).click();
  return { key, path: new URL(page.url()).pathname };
}

/** Adds a maintenance key and gives its page's path. */
export async function addMaintenanceKey(page: Page, name: string): Promise<string> {
  await page.goto("/admin/connections/new");
  await page.getByRole("link", { name: "Maintenance key" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Add Maintenance key" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Maintenance key added" }),
  ).toBeVisible();
  await page.getByRole("link", { name: `Open ${name}` }).click();
  return new URL(page.url()).pathname;
}

/** Adds Equipment and gives its page's path. */
export async function addEquipment(page: Page, name: string, kind = "Keezer or fridge") {
  await page.goto("/admin/equipment/new");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Kind").selectOption({ label: kind });
  await page.getByRole("button", { name: "Add Equipment" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return { name, path: new URL(page.url()).pathname };
}

/** Picks a field of the last message, which gives it a row of its own to say what it is. */
export async function mapField(page: Page, field: string): Promise<void> {
  await page.getByRole("button", { name: `Map ${field}`, exact: true }).click();
}

/** Maps the first field a connection offers to Equipment. */
export async function belongsTo(page: Page, connection: string, equipment: string, what: string) {
  await page.goto(`${connection}/mapping`);
  await page.getByRole("button", { name: /^Map /u }).first().click();
  const row = page.getByRole("group", { name: "Field 1", exact: true });
  await row.getByLabel("What it is").selectOption({ label: what });
  await row.getByLabel("Belongs to").selectOption(`equipment:${equipment}`);
  await page.getByRole("button", { name: "Save mapping" }).click();
  await expect(page.getByText("Mapping saved.")).toBeVisible();
}

/** Signs in with the form itself, which also works for a browser without JavaScript. */
export async function signInByForm(page: Page): Promise<void> {
  const response = await page.request.post("/admin/login", {
    headers: { origin: new URL((await page.request.get("/healthz")).url()).origin },
    form: { pin: "1234" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  expect(response.headers().location).toBe("/admin");
  await page.goto("/admin/system");
}

/** Waits until an Admin page shows its record, before a test measures or reads it. */
export async function waitForAdminView(page: Page): Promise<void> {
  const isHtml = await page.evaluate(() => document.contentType === "text/html");
  if (!isHtml || !/^\/(?:admin|t|k)(?:\/|$)/u.test(new URL(page.url()).pathname)) return;
  await expect(page.locator("main h1").first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^(?:Loading|Checking)/u })).toHaveCount(
    0,
  );
  await expect(page.locator("main h1").first()).toBeVisible();
  // A page whose record could not be read has nothing to measure.
  await expect(page.getByRole("heading", { name: "Admin page unavailable" })).toHaveCount(0);
}

/** The words, names and hints the page shows, without addresses in code. */
export async function visibleWords(page: Page): Promise<string> {
  return page.locator("body").evaluate((body) => {
    const words: string[] = [];
    for (const node of body.querySelectorAll("*")) {
      if (node.closest("script, style, code, pre")) continue;
      for (const child of node.childNodes)
        if (child.nodeType === Node.TEXT_NODE) words.push(child.textContent ?? "");
      for (const name of ["aria-label", "placeholder", "title"])
        words.push(node.getAttribute(name) ?? "");
    }
    return words.join(" | ").replace(/\s+/gu, " ");
  });
}

/** Signs in on another device, with its own session. */
export async function secondDevice(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page);
  return page;
}

/**
 * Runs `check` where the layout changes: on a tablet, and beside the menu on a narrow screen.
 * The page ends at 768px, where the tests that use this do their work.
 */
export async function atNarrowWidths(page: Page, check: (width: number) => Promise<void>) {
  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await check(width);
  }
}

export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  await atNarrowWidths(page, async (width) => {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${page.url()} scrolls sideways at ${width}px`).toBeLessThanOrEqual(0);
  });
}

/** Lets a test send the live signal itself, in place of waiting up to 15 seconds for the server's. */
export async function holdLiveSignal(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        Object.assign(window, { liveStream: this });
      }
    };
  });
  return async () => {
    await page.evaluate(() =>
      (window as unknown as { liveStream: EventSource }).liveStream.dispatchEvent(
        new MessageEvent("heartbeat", { data: "{}" }),
      ),
    );
  };
}

/** Ends the session on the server, as a timeout would, while the page stays open. */
export async function logOut(page: Page): Promise<void> {
  const session = (await (await page.request.get("/api/admin/session")).json()) as AdminSession;
  await page.request.post("/admin/logout", {
    form: { _csrf: session.csrfToken },
    headers: { origin: new URL(page.url()).origin },
    maxRedirects: 0,
  });
}

export async function unlock(page: Page): Promise<void> {
  const curtain = page.getByRole("dialog", { name: "Admin session locked" });
  await curtain.getByLabel("Admin PIN").fill("1234");
  await expect(curtain).toHaveCount(0);
}

/** Adds a beverage of the operator's own and gives its id. */
export async function createBeverageFixture(
  page: Page,
  fields: Readonly<Record<string, unknown>> & { name: string },
): Promise<string> {
  const response = await page.request.post("/api/admin/beverages", {
    headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
    data: { beverageType: "beer", ...fields },
  });
  expect(response.status(), await response.text()).toBe(201);
  const detail = (await response.json()) as { beverage: { beverage: { id: string } } };
  return detail.beverage.beverage.id;
}

export async function deleteBeverageFixture(page: Page, id: string, name: string): Promise<void> {
  const response = await page.request.delete(`/api/admin/beverages/${id}`, {
    headers: await adminMutationHeaders(page),
    data: { confirmationName: name },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** Fills a new keg with a new beverage. `remove` takes all three away again. */
export async function createFilledKegFixture(
  page: Page,
  kegNumber: number,
  name: string,
): Promise<{ beverageId: string; kegId: string; fillId: string; remove: () => Promise<void> }> {
  const post = async <T>(path: string, data: object): Promise<T> => {
    const response = await page.request.post(path, {
      headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as T;
  };
  const beverageId = await createBeverageFixture(page, { name });
  const { keg } = await post<{ keg: { id: string } }>("/api/admin/kegs", {
    kegNumber,
    capacityMl: 18_927,
  });
  const { fill } = await post<{ fill: { id: string } }>("/api/admin/fills", {
    beverageId,
    kegId: keg.id,
  });
  return {
    beverageId,
    kegId: keg.id,
    fillId: fill.id,
    async remove() {
      // A test may have kicked or deleted the Filled Keg already.
      const view = await page.request.get(`/api/admin/fills/${fill.id}`);
      if (view.ok() && ((await view.json()) as { fill: { state: string } }).fill.state !== "ended")
        await post(`/api/admin/fills/${fill.id}/kick`, {});
      await deleteBeverageFixture(page, beverageId, name);
      const response = await page.request.delete(`/api/admin/kegs/${keg.id}`, {
        headers: await adminMutationHeaders(page),
        data: { confirmation: `Keg ${kegNumber}` },
      });
      expect(response.ok(), await response.text()).toBe(true);
    },
  };
}

export async function adminMutationHeaders(page: Page) {
  const response = await page.request.get("/api/admin/session");
  expect(response.ok()).toBe(true);
  const session = (await response.json()) as AdminSession;
  return {
    origin: new URL(page.url()).origin,
    "x-csrf-token": session.csrfToken,
    "x-tapboard-workspace": session.workspace,
  };
}

/** Sets up a Tap for a legacy Connector scenario that runs with scripting disabled. */
export async function createTapFixture(page: Page, tapNumber: number): Promise<string> {
  const response = await page.request.post("/api/admin/taps", {
    headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
    data: { tapNumber },
  });
  expect(response.status()).toBe(201);
  const { tap } = (await response.json()) as { tap: { id: string } };
  return tap.id;
}

export async function retireTapFixture(page: Page, id: string): Promise<void> {
  const response = await page.request.post(`/api/admin/taps/${id}/retire`, {
    headers: await adminMutationHeaders(page),
    data: {},
  });
  expect(response.ok()).toBe(true);
}

const SCORES = ["Aroma", "Appearance", "Flavor", "Mouthfeel", "Overall Impression"];

/** Gives every category of an open BJCP scoresheet the same score. */
export async function fillSheet(page: Page, value: string): Promise<void> {
  for (const name of SCORES) await page.getByRole("slider", { name: `${name} score` }).fill(value);
  await page.getByLabel("Overall feedback").fill(`Scored ${value} throughout`);
}

export const submitSheet = (page: Page) =>
  page.getByRole("button", { name: "Submit evaluation", exact: true }).first().click();

/** Turns Simulation on, from Live, and waits for its sample Taps. */
export async function enterSimulation(page: Page): Promise<void> {
  await page.goto("/admin/simulator");
  await page.getByRole("switch", { name: "Enable simulation" }).click();
  await expect(page.locator("[data-simulation-sensor]")).toHaveCount(6, { timeout: 20_000 });
}

/** Puts the original samples back and returns to Live, so later specs start from there. */
export async function resetSimulation(page: Page): Promise<void> {
  await page.goto("/admin/simulator");
  const power = page.getByRole("switch", { name: "Enable simulation" });
  if ((await power.getAttribute("aria-checked")) === "false") return;
  await page
    .getByRole("switch", { name: "I want to replace my simulation and its history." })
    .check();
  await page.getByRole("button", { name: "Reset simulation", exact: true }).click();
  await expect(page.getByText("Simulation reset.")).toBeVisible();
  await power.click();
  await expect(power).toHaveAttribute("aria-checked", "false");
}

/** Starts a tasting of some beverages, or a judging session with `structured`, as its host. */
export async function startGuestParty(
  page: Page,
  beverage: string | readonly string[],
  fields: Readonly<Record<string, string>> = {},
) {
  const post = async (path: string, data: Readonly<Record<string, string>>) => {
    const response = await page.request.post(`/api/admin/tasting-parties${path}`, {
      headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as { path: string };
  };
  const started = await post("/actions/start", {
    id: crypto.randomUUID(),
    ...(typeof beverage === "string" && fields.structured
      ? { beverage, fill: "" }
      : { beers: [beverage].flat().join(",") }),
    ...fields,
  });
  await page.goto(started.path);
  const link = await page.getByLabel("Guest link", { exact: true }).inputValue();
  const party = started.path.replace("/admin/tasting-parties", "").replace(/\/judging$/u, "");
  return {
    link,
    end: () => post(`${party}/actions/end`, {}),
    closeScoring: async () => {
      const response = await page.request.get(`/api${started.path}/view`);
      const view = (await response.json()) as { status: { version: number } };
      await post(`${party}/judging/actions/control`, {
        act: "close",
        expectedVersion: String(view.status.version),
      });
    },
  };
}
