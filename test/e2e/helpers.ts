/// <reference lib="dom" />

import { expect, request, type Locator, type Page } from "@playwright/test";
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
  const stop = page.getByRole("button", { name: "Stop Tap War" });
  if (await stop.count()) {
    await stop.click();
    await expect(page.getByRole("heading", { name: "Published result" })).toBeVisible();
  }
  const dismiss = page.getByRole("button", { name: "Hide result from guests" });
  if (await dismiss.count()) {
    await dismiss.click();
    await expect(page.getByRole("heading", { name: "Start a Tap War" })).toBeVisible();
  }
}

/** Starts a Tap War between fixture Taps 4 and 5. */
export async function startWar(page: Page): Promise<void> {
  await page.goto("/admin/tap-wars");
  const selects = page.locator("[data-tap-wars-selector]");
  for (const [index, tapNumber] of [4, 5].entries()) {
    const value = await selects
      .nth(index)
      .locator(`option[data-tap-number="${tapNumber}"]`)
      .getAttribute("value");
    if (value === null) throw new Error(`Expected fixture Tap ${tapNumber}.`);
    await selects.nth(index).selectOption(value);
  }
  // Without JavaScript the Start form gets the pair from the previewed page.
  const update = page.getByRole("button", { name: "Update preview" });
  if (await update.isVisible()) await update.click();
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

/** Maps the first field a connection offers to Equipment. */
export async function belongsTo(page: Page, connection: string, equipment: string, what: string) {
  await page.goto(`${connection}/mapping`);
  const row = page.getByRole("group", { name: "Field 1", exact: true });
  await row.getByLabel("What it is").selectOption({ label: what });
  await row.getByLabel("Belongs to").selectOption(`equipment:${equipment}`);
  await page.getByRole("button", { name: "Save mapping" }).click();
  await expect(page.getByText("Mapping saved.")).toBeVisible();
}

/** Establish a session for tests of the remaining Eta routes with scripting disabled. */
export async function signInForEta(page: Page): Promise<void> {
  const response = await page.request.post("/admin/login", {
    headers: { origin: new URL((await page.request.get("/healthz")).url()).origin },
    form: { pin: "1234" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  expect(response.headers().location).toBe("/admin");
  await page.goto("/admin/system");
}

/** Waits for the Tap projection before tests measure the rendered UI. */
export async function waitForTapView(page: Page): Promise<void> {
  if (/^\/admin\/taps(?:\/|$)/u.test(new URL(page.url()).pathname)) {
    await expect(page.locator("main h1[data-tap-view]")).toBeVisible();
  }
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
