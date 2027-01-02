/// <reference lib="dom" />

import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import type { ConnectionsView, ConnectionView } from "../../src/shared/web/admin-connections.ts";
import type { AdminSession } from "../../src/shared/web/admin.ts";
import {
  addAddress,
  addHomeAssistant,
  addReceiver,
  addWebhook,
  adminMutationHeaders,
  createTapFixture,
  enterSimulation,
  holdLiveSignal,
  logOut,
  mapField,
  resetSimulation,
  retireTapFixture,
  secondDevice,
  signIn,
  unlock,
  waitForAdminView,
} from "./helpers.ts";

// Connections in the console: what two devices, a lock, a lost reply or Simulation do to them.

/** Leaves half-typed forms behind without asking. */
const leaveFreely = (page: Page) => page.on("dialog", (dialog) => void dialog.accept());

async function removeConnection(page: Page, path: string): Promise<void> {
  const response = await page.request.post(`/api${path}/actions/remove`, {
    headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
    data: {},
  });
  expect(response.ok(), await response.text()).toBe(true);
}

const named = async (page: Page, name: string) => {
  const list = await page.request.get("/api/admin/connections/views/list?q=" + name);
  return ((await list.json()) as ConnectionsView).connections;
};

/** Keeps the page's own reads waiting, and counts them. */
async function holdViews(page: Page, held: Promise<void>) {
  let reads = 0;
  await page.route("**/view", async (route) => {
    reads += 1;
    await held;
    await route.continue();
  });
  return () => reads;
}

/** Lets the next save reach the server, and loses its reply. */
async function loseReply(page: Page, path: string): Promise<void> {
  await page.route(
    path,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
}

test("a new key shows once: not after a reload, a lock or a lost reply", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  leaveFreely(page);
  const add = async (name: string) => {
    await page.goto("/admin/connections/new/scale");
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Add scale or sensor" }).click();
  };
  const shown = page.locator("#machine-key");

  await add("Once by reload");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Scale or sensor added");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  const key = await shown.innerText();
  expect(key).toMatch(/^tbk_/u);
  expect(page.url()).not.toContain(key);
  await page.getByRole("button", { name: "Copy key" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key);
  await page.reload();
  await expect(page.getByRole("button", { name: "Add scale or sensor" })).toBeVisible();
  expect(await page.content()).not.toContain(key);

  await add("Once by lock");
  const locked = await shown.innerText();
  await logOut(page);
  await expect(shown).toHaveCount(0);
  await unlock(page);
  await expect(page.getByRole("button", { name: "Add scale or sensor" })).toBeVisible();
  expect(await page.content()).not.toContain(locked);

  await loseReply(page, "**/connections/new/actions/scale");
  await add("Once by lost reply");
  await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
  await page.getByRole("button", { name: "Add scale or sensor" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Once by lost reply");
  await expect(page.getByRole("alert")).toContainText("can't be shown again");
  await expect(shown).toHaveCount(0);
  expect(await named(page, "Once by lost reply")).toHaveLength(1);

  // A replaced key follows the same rule, and the old one ends only once.
  await page.locator("summary", { hasText: "Replace key" }).click();
  await page.getByRole("button", { name: "Replace key" }).click();
  await expect(shown).toHaveText(/^tbk_/u);
  const replaced = await shown.innerText();
  // The message about the lost key is over.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Open Once by lost reply" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Address and key" })).toBeVisible();
  expect(await page.content()).not.toContain(replaced);

  for (const { href } of await named(page, "Once by")) await removeConnection(page, href);
});

test("a new scale's sample command is accepted, and sends no keg level", async ({ page }) => {
  await signIn(page);
  const fixture = await createTapFixture(page, 9303);
  try {
    await page.goto("/admin/connections/new/scale");
    await page.getByLabel("Name").fill("Sample command scale");
    await page.getByRole("button", { name: "Add scale or sensor" }).click();
    const command = (await page.getByRole("group", { name: "Example" }).innerText())
      // As the page says for another Tap.
      .replace("/taps/1", "/taps/9303");
    await page.goto(`/admin/taps/${fixture}/sensors`);
    await page
      .getByRole("group", { name: /^Temperature and pressure/u })
      .getByLabel("First choice")
      .selectOption({ label: "Sample command scale" });
    await expect(page.getByText("Sources saved.")).toBeVisible();

    // The shell expands the command as it would for the operator; only curl is replaced.
    const sent = execFileSync("sh", ["-c", `curl() { printf '%s\\n' "$@"; }\n${command}`])
      .toString()
      .trim()
      .split("\n");
    const after = (option: string) => sent[sent.indexOf(option) + 1]!;
    const headers = sent.filter((_, index) => sent[index - 1] === "--header");
    const response = await page.request.fetch(after("POST"), {
      method: after("--request"),
      headers: Object.fromEntries(
        headers.map((header) => header.split(": ", 2) as [string, string]),
      ),
      data: after("--data"),
    });
    expect(await response.json()).toMatchObject({ outcome: "accepted" });
    const body = JSON.parse(after("--data")) as { readings: { metric: string }[] };
    expect(body.readings.map(({ metric }) => metric)).toEqual(["temperature"]);
  } finally {
    await retireTapFixture(page, fixture);
  }
});

test("a new version of Tapboard never reloads the page while a key shows", async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  const { path } = await addWebhook(page, "Waits for the copy");
  await page.evaluate(() => {
    (window as unknown as { sameDocument: boolean }).sameDocument = true;
    // The page refuses a second reload within 30 seconds, which leaves time to get to the key.
    sessionStorage.setItem("tapboard:public-reload", String(Date.now()));
  });
  const isSame = () => page.evaluate(() => "sameDocument" in window).catch(() => true);
  await page.route("**/api/admin/session", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const session = (await response.json()) as AdminSession;
    await route.fulfill({ response, json: { ...session, buildId: "newer" } });
  });
  // A stale CSRF token makes the client read its session again, and then it knows.
  await page.route(
    "**/actions/rotate",
    (route) =>
      route.fulfill({
        status: 403,
        json: { error: { code: "csrf.invalid", message: "Refresh and try again." } },
      }),
    { times: 1 },
  );
  await page.locator("summary", { hasText: "Replace key" }).click();
  await page.getByRole("button", { name: "Replace key" }).click();
  // The client tries the refused action again by itself.
  await expect(page.getByText(/Tapboard was updated/u)).toBeVisible();
  const shown = page.locator("#machine-key");
  await expect(shown).toHaveText(/^tbk_/u);
  const key = await shown.innerText();
  await page.evaluate(() => sessionStorage.removeItem("tapboard:public-reload"));
  // The client asks for the reload every five seconds.
  await page.clock.runFor(6_000);
  expect(await isSame()).toBe(true);
  await expect(shown).toHaveText(key);
  await page.unroute("**/api/admin/session");
  await page.getByRole("button", { name: "Open Waits for the copy" }).click();
  await page.clock.runFor(6_000);
  await expect.poll(isSame, { timeout: 12_000 }).toBe(false);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Waits for the copy");
  await removeConnection(page, path);
});

test("two devices share a connection's settings, Undo takes a save back, and a stale mapping is refused", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  leaveFreely(page);
  const signal = await holdLiveSignal(page);
  const path = await addReceiver(page, "Shared receiver");
  const other = await secondDevice(browser);
  const fixture = await createTapFixture(page, 9193);
  try {
    const lowKeg = page.getByRole("switch", { name: "Low keg level" });
    await expect(lowKeg).toBeChecked();
    await lowKeg.click();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(lowKeg).toBeChecked();
    await page.reload();
    await expect(lowKeg).toBeChecked();

    // The other device's change arrives, and an edit of the same field asks which one stays.
    await other.goto(path);
    const mine = page.getByRole("textbox", { name: "Name", exact: true });
    const theirs = other.getByRole("textbox", { name: "Name", exact: true });
    await expect(theirs).toHaveValue("Shared receiver");
    await mine.fill("Mine, half-typed");
    await theirs.fill("Theirs");
    await theirs.blur();
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("Theirs");
    await signal();
    await expect(
      page.getByRole("alert").filter({ hasText: "changed on another device" }),
    ).toContainText("Theirs", { timeout: 25_000 });
    await expect(mine).toHaveValue("Mine, half-typed");

    // Turning it off and on again elsewhere still counts as a change for the page that waits.
    const power = other.getByRole("switch", { name: "Turned on" });
    await power.click();
    await expect(other.getByText("Turned off.").first()).toBeVisible();
    await signal();
    await expect(page.getByRole("switch", { name: "Turned on" })).not.toBeChecked({
      timeout: 25_000,
    });

    const { path: device, send } = await addWebhook(page, "Shared mapping");
    await send({ temp: 4.1 });
    for (const host of [page, other]) {
      await host.goto(`${device}/mapping`);
      await mapField(host, "temp");
      const row = host.getByRole("group", { name: "Field 1", exact: true });
      await row.getByLabel("What it is").selectOption({ label: "Temperature, °C" });
      await row.getByLabel("Belongs to").selectOption("tap:9193");
    }
    // Only one of them can be the next mapping. The other keeps what it had typed.
    await page.route("**/mapping/view", (route) => route.abort());
    await other.getByRole("button", { name: "Save mapping" }).click();
    await expect(other.getByText("Mapping saved.")).toBeVisible();
    const row = page.getByRole("group", { name: "Field 1", exact: true });
    await row.getByRole("textbox", { name: "Offset" }).fill("1");
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("changed on another device")).toBeVisible();
    await expect(row.getByRole("textbox", { name: "Offset" })).toHaveValue("1");
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await removeConnection(page, path);
    await retireTapFixture(page, fixture);
    await other.context().close();
  }
});

test("an unfinished edit stays with its row when another device removes the row above it", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  leaveFreely(page);
  const signal = await holdLiveSignal(page);
  const fixture = await createTapFixture(page, 9211);
  const { path, send } = await addWebhook(page, "Moving rows");
  const receiver = await addReceiver(page, "Moving headers");
  const other = await secondDevice(browser);
  try {
    await send({ temp: 4.1, weight: 12 });
    await page.goto(`${path}/mapping`);
    const row = (host: Page, number: number) =>
      host.getByRole("group", { name: `Field ${number}`, exact: true });
    for (const [index, [field, use]] of [
      ["temp", "temperature:c"],
      ["weight", "total_weight:kg"],
    ].entries()) {
      await mapField(page, field!);
      await row(page, index + 1)
        .getByLabel("What it is")
        .selectOption(use!);
      await row(page, index + 1)
        .getByLabel("Belongs to")
        .selectOption("tap:9211");
    }
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    await page.goto(`${path}/mapping`);
    const weight = row(page, 2);
    await weight.getByRole("textbox", { name: "Offset" }).fill("2");
    await expect(weight.getByText("12 → ")).toBeVisible();

    await other.goto(`${path}/mapping`);
    await row(other, 1).getByLabel("What it is").selectOption("");
    await row(other, 1).getByLabel("Field", { exact: true }).fill("");
    await other.getByRole("button", { name: "Save mapping" }).click();
    await expect(other.getByText("Mapping saved.")).toBeVisible();
    await signal();
    await expect(row(page, 1).getByLabel("Field", { exact: true })).toHaveValue("", {
      timeout: 25_000,
    });
    await expect(weight.getByLabel("Field", { exact: true })).toHaveValue("weight");
    await expect(weight.getByRole("textbox", { name: "Offset" })).toHaveValue("2");
    // A message that arrives is previewed with what the form holds now.
    await send({ temp: 4.1, weight: 13 });
    await signal();
    await expect(weight.getByText("13 → ")).toBeVisible({ timeout: 25_000 });
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    await page.goto(`${path}/mapping`);
    await expect(row(page, 1).getByLabel("Field", { exact: true })).toHaveValue("weight");
    await expect(row(page, 1).getByRole("textbox", { name: "Offset" })).toHaveValue("2");

    // A secret typed for one header never goes to another.
    const openHeaders = async (host: Page) => {
      await host.goto(receiver);
      await host.locator("summary", { hasText: "Extra headers" }).click();
      return host.locator('form[action$="/headers"]');
    };
    const mine = await openHeaders(page);
    for (const [index, name] of ["X-First", "X-Second"].entries()) {
      await mine.getByRole("button", { name: "Add secret header" }).click();
      await mine.locator(`[name="secret_header_${index}_name"]`).fill(name);
      await mine.locator(`[name="secret_header_${index}_value"]`).fill(`fake-${name}`);
    }
    await mine.getByRole("button", { name: "Save headers" }).click();
    await expect(page.getByText("Headers saved.")).toBeVisible();
    await openHeaders(page);
    const slot = await mine.locator('[name="secret_header_1_slot"]').inputValue();
    await mine.locator('[name="secret_header_1_value"]').fill("fake-new-value");
    const theirs = await openHeaders(other);
    await theirs.locator('[name="secret_header_0_name"]').fill("");
    await theirs.getByRole("button", { name: "Save headers" }).click();
    await expect(other.getByText("Headers saved.")).toBeVisible();
    await signal();
    await expect(mine.locator('[name="secret_header_0_name"]')).toHaveValue("", {
      timeout: 25_000,
    });
    const sent = page.waitForRequest("**/actions/headers");
    await mine.getByRole("button", { name: "Save headers" }).click();
    expect((await sent).postDataJSON()).toMatchObject({
      secret_header_1_name: "X-Second",
      secret_header_1_slot: slot,
      secret_header_1_value: "fake-new-value",
    });
    await expect(page.getByText("Headers saved.")).toBeVisible();
  } finally {
    await removeConnection(page, receiver);
    await retireTapFixture(page, fixture);
    await other.context().close();
  }
});

test("a mapping edited as JSON outlasts a lock and a new build, and asks before it is left", async ({
  page,
}) => {
  await page.clock.install();
  await signIn(page);
  const { path, send } = await addWebhook(page, "Edited as JSON");
  await send({ temp: 4.1 });
  await page.goto(`${path}/mapping`);
  await page.getByText("Advanced: mapping as JSON").click();
  const json = page.getByLabel("Mapping", { exact: true });
  const edited = JSON.stringify({
    tapboard_mapping: 1,
    rows: [{ field: "temp", metric: "temperature", unit: "c", tap: 1 }],
  });
  await json.fill(edited);

  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Edited as JSON", exact: true }).click();
  await expect.poll(() => asked).toEqual(["Leave without saving?"]);
  await expect(json).toHaveValue(edited);

  await logOut(page);
  await unlock(page);
  await expect(json).toBeVisible();
  await expect(json).toHaveValue(edited);
  await expect(page.getByText("What you typed before the lock is back.")).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as { sameDocument: boolean }).sameDocument = true;
  });
  await page.route("**/api/admin/session", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const session = (await response.json()) as AdminSession;
    await route.fulfill({ response, json: { ...session, buildId: "newer" } });
  });
  // A stale CSRF token makes the client read its session again, and then it knows.
  await page.route("**/mapping/actions/load", (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: "csrf.invalid", message: "Refresh and try again." } },
    }),
  );
  const load = page.getByRole("button", { name: "Load into the form" });
  await load.click();
  await expect(page.getByText(/Tapboard was updated/u)).toBeVisible();
  // The client asks for the reload every five seconds.
  await page.clock.runFor(6_000);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  expect(asked).toHaveLength(1);
  await expect(json).toHaveValue(edited);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await load.click();
  await expect(
    page.getByRole("group", { name: "Field 1", exact: true }).getByLabel("Field", { exact: true }),
  ).toHaveValue("temp");
});

test("a lock keeps an unfinished mapping, but never a token or a secret address", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  leaveFreely(page);
  const fixture = await createTapFixture(page, 9194);
  const { path, send } = await addWebhook(page, "Locked mapping");
  try {
    await send({ temp: 4.1, weight: 12, flow: 3 });
    await page.goto(`${path}/mapping`);
    for (const field of ["temp", "weight"]) await mapField(page, field);
    const second = page.getByRole("group", { name: "Field 2", exact: true });
    await second.getByLabel("What it is").selectOption({ label: "Weight with keg, kg" });
    await second.getByLabel("Belongs to").selectOption("tap:9194");
    await logOut(page);
    await unlock(page);
    await expect(second.getByLabel("Field", { exact: true })).toHaveValue("weight");
    await expect(second.getByLabel("What it is")).toHaveValue("total_weight:kg");
    await expect(second.getByLabel("Belongs to")).toHaveValue("tap:9194");
    // The next field gets a row of its own, and the rows that came back stay as they are.
    await mapField(page, "flow");
    await expect(
      page
        .getByRole("group", { name: "Field 3", exact: true })
        .getByLabel("Field", { exact: true }),
    ).toHaveValue("flow");
    await expect(
      page
        .getByRole("group", { name: "Field 1", exact: true })
        .getByLabel("Field", { exact: true }),
    ).toHaveValue("temp");
    // Loading the page again starts from what is saved.
    await page.reload();
    await expect(page.getByRole("button", { name: "Map temp" })).toBeVisible();
    await expect(second).toHaveCount(0);

    await page.goto("/admin/connections/new/home-assistant");
    await page.getByLabel("Name", { exact: true }).fill("Half-typed Home Assistant");
    await page.getByLabel("Access token").fill("HALF_TYPED_TOKEN");
    await page.getByRole("button", { name: "Add secret header" }).click();
    await page.getByLabel("Header name").fill("X-Key");
    await page.getByLabel("Secret value").fill("HALF_TYPED_HEADER");
    await logOut(page);
    await unlock(page);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Half-typed Home Assistant");
    await expect(page.getByLabel("Access token")).toHaveValue("");
    await expect(page.getByLabel("Header name")).toHaveValue("X-Key");
    await expect(page.getByLabel("Secret value")).toHaveValue("");

    await page.goto("/admin/connections/new/webhook");
    await page.getByLabel("Name", { exact: true }).fill("Half-typed webhook");
    await page
      .getByLabel("Address", { exact: true })
      .fill("https://hooks.invalid/HALF_TYPED_ADDRESS");
    await logOut(page);
    await unlock(page);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Half-typed webhook");
    await expect(page.getByLabel("Address", { exact: true })).toHaveValue("");
  } finally {
    await removeConnection(page, path);
    await retireTapFixture(page, fixture);
  }
});

test("no answer ever holds a saved secret, and another address asks for it again", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const secrets = ["E2E_SECRET_TOKEN", "E2E_SECRET_HEADER", "E2E_SECRET_NEXT", "E2E_SECRET_PATH"];
  const leaks: string[] = [];
  const reads: Promise<void>[] = [];
  page.on("response", (response) => {
    if (!new URL(response.url()).pathname.startsWith("/api/")) return;
    if (/event-stream/u.test(response.headers()["content-type"] ?? "")) return;
    reads.push(
      response.text().then(
        (body) => {
          for (const secret of secrets)
            if (body.includes(secret) || response.url().includes(secret))
              leaks.push(`${response.url()}: ${secret}`);
        },
        () => undefined,
      ),
    );
  });
  await signIn(page);
  await page.goto("/admin/connections/new/home-assistant");
  await page.getByLabel("Name", { exact: true }).fill("Keeps secrets");
  await page.getByLabel("Address", { exact: true }).fill("http://ha.invalid:8123");
  await page.getByLabel("Access token").fill("E2E_SECRET_TOKEN");
  await page.getByRole("button", { name: "Add secret header" }).click();
  await page.getByLabel("Header name").fill("X-Key");
  await page.getByLabel("Secret value").fill("E2E_SECRET_HEADER");
  await page.getByRole("switch", { name: /^Turned on/u }).click();
  await page.getByRole("button", { name: "Add Home Assistant" }).click();
  await expect(page.getByText("Connection added.")).toBeVisible();
  const { pathname } = new URL(page.url());
  const address = page.getByRole("region", { name: "Address and access token" });
  await expect(address).toContainText("Access token: Saved");

  // A refused secret says why, without repeating it, and nothing changes.
  await address.locator("summary", { hasText: "Extra headers" }).click();
  await address.getByLabel("New value for X-Key").fill("E2E_SECRET_NEXT ☃");
  await address.getByRole("button", { name: "Replace value" }).click();
  const refusal = address.getByRole("alert");
  await expect(refusal).toBeVisible();
  await expect(refusal).not.toContainText("E2E_SECRET");
  await expect(address).toContainText("Secret value: Saved");

  // Another host never gets the token or the header that were entered for the first one.
  await address.locator("summary", { hasText: "Change address" }).click();
  await address.getByLabel("New address", { exact: true }).fill("http://other.invalid:8123");
  await address.getByRole("button", { name: "Change address" }).click();
  await expect(page.getByText("Address saved.").first()).toBeVisible();
  await expect(address).toContainText("Access token: No token");
  await expect(address).toContainText("Secret value: No value yet");
  await removeConnection(page, pathname);

  await page.goto("/admin/connections/new/webhook");
  await page.getByLabel("Name", { exact: true }).fill("Keeps its address");
  await page.getByLabel("Address", { exact: true }).fill("https://hooks.invalid/E2E_SECRET_PATH");
  await page.getByRole("button", { name: "Add Webhook" }).click();
  await expect(page.getByText("Connection added.")).toBeVisible();
  const webhook = new URL(page.url()).pathname;
  for (const part of ["", "/filter", "/format", "/live-state"]) {
    await page.goto(`${webhook}${part}`);
    await waitForAdminView(page);
  }
  await page.goto("/admin/connections");
  await waitForAdminView(page);
  await removeConnection(page, webhook);
  await Promise.all(reads);
  expect(reads.length).toBeGreaterThan(10);
  expect(leaks).toEqual([]);
});

test("a saved form keeps the new values until the page shows them", async ({ page }) => {
  await signIn(page);
  leaveFreely(page);
  await addAddress(page, "Moved scale", "http://device.example/old");
  const [added] = await named(page, "Moved scale");
  const path = added!.href;
  try {
    await page.goto(path);
    const address = page.getByRole("textbox", { name: "Address", exact: true });
    await expect(address).toHaveValue("http://device.example/old");
    const held = Promise.withResolvers<void>();
    const reads = await holdViews(page, held.promise);
    await address.fill("http://device.example/new");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(reads).toBeGreaterThan(0);
    // The reply is here and the page's data is not.
    await page.waitForTimeout(300);
    await expect(address).toHaveValue("http://device.example/new");
    held.resolve();
    await expect(page.getByText("Settings saved.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save settings" })).toBeEnabled();
    await expect(address).toHaveValue("http://device.example/new");

    // The data can't be read: the old address must not come back either.
    await page.unrouteAll({ behavior: "wait" });
    await page.route("**/view", (route) => route.abort());
    await address.fill("http://device.example/newest");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Tapboard could not be reached. Try again.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save settings" })).toBeEnabled();
    await expect(address).toHaveValue("http://device.example/newest");
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await removeConnection(page, path);
  }
});

test("a change whose answer was lost happens once", async ({ page }) => {
  await signIn(page);
  leaveFreely(page);
  await loseReply(page, "**/connections/new/actions/json-polling");
  await page.goto("/admin/connections/new/json-polling");
  await page.getByLabel("Name", { exact: true }).fill("Lost answer");
  await page.getByLabel("Address", { exact: true }).fill("http://device.example/status");
  await page.getByText("Allow private network address").click();
  const add = page.getByRole("button", { name: "Add JSON address" });
  await add.click();
  await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
  await add.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edit mapping");
  const [added, ...more] = await named(page, "Lost answer");
  expect(more).toEqual([]);

  // One test is one result, however often the button is pressed for it.
  await page.goto(added!.href);
  await loseReply(page, "**/actions/test");
  const button = page.getByRole("button", { name: "Test connection" });
  await button.click();
  await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
  await button.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  // Adding it read the address once, and this test once more.
  await expect(page.getByRole("region", { name: "History" })).toContainText(
    /Test worked\s*2 times since/u,
  );

  await loseReply(page, "**/actions/remove");
  await page.locator("summary", { hasText: "Remove connection" }).click();
  await page.getByRole("button", { name: "Remove connection" }).click();
  // The page follows what the server did, so nothing is left to press a second time.
  await expect(page.getByRole("region", { name: "Status" })).toContainText("Removed.");
  await expect(page.getByRole("button", { name: /Remove|Save|Test/u })).toHaveCount(0);
});

test("the list says when it is empty or nothing matches, and each kind says what it is for", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/connections?q=there+is+no+such+connection");
  await expect(page.getByText("No matching connections.")).toBeVisible();
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.getByRole("table", { name: "Connections" })).toBeVisible();
  await page.route("**/connections/views/list", async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as ConnectionsView;
    await route.fulfill({ response, json: { ...view, hasAny: false, connections: [] } });
  });
  await page.goto("/admin/connections");
  await expect(page.getByText("No connections yet.")).toBeVisible();
  await expect(page.locator("main .button--primary")).toHaveCount(1);
  await page.getByRole("link", { name: "Add connection" }).click();
  await expect(page.getByRole("region", { name: "Kinds of connection" }).locator("p")).toHaveCount(
    9,
  );

  // Events stand under what they are about.
  await page.goto("/admin/connections/new/discord");
  for (const [group, count] of [
    ["Serving", 3],
    ["Alerts", 3],
    ["System", 1],
  ] as const)
    await expect(
      page.getByRole("group", { name: group, exact: true }).getByRole("switch"),
    ).toHaveCount(count);
  await expect(page.getByRole("button", { name: "Add header" })).toHaveCount(0);
  await page.goto("/admin/connections/no-such-connection");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
});

test("old addresses still lead to their connection", async ({ page }) => {
  await signIn(page);
  for (const [old, now] of [
    ["", ""],
    ["/telemetry", ""],
    ["/outbound", ""],
    ["/brewfather", "/default"],
    ["/telemetry/new", "/new/scale"],
    ["/outbound/new?transport=webhook", "/new/webhook"],
    ["/outbound/new", "/new/home-assistant"],
  ] as const) {
    await page.goto(`/admin/integrations${old}`);
    await expect(page).toHaveURL(new RegExp(`/admin/connections${now}$`, "u"));
    await waitForAdminView(page);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Page not found");
  }
});

test("in Simulation the samples can be explored, and nothing is tested, added or saved", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  await enterSimulation(page);
  try {
    await page.goto("/admin/connections");
    await expect(page.getByText("Connections can't be added or changed in")).toBeVisible();
    await expect(page.getByRole("link", { name: "Add connection" })).toHaveCount(0);
    await expect(page.getByText("Private fixture source")).toHaveCount(0);
    await page.getByRole("link", { name: "Simulation sensor 5" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Simulation sensor 5");
    await page.locator("summary", { hasText: "Replace key" }).click();
    await page.getByRole("button", { name: "Replace key" }).click();
    await expect(page.getByRole("alert")).toContainText("Simulation");
    await expect(page.locator("#machine-key")).toHaveCount(0);

    await page.goto(`${page.url()}/mapping`);
    const row = page.getByRole("group", { name: "Field 1", exact: true });
    await expect(row.getByText(/→ Tap 5 level/u)).toBeVisible();
    await row.getByLabel("What it is").selectOption({ label: "Weight with keg, kg" });
    await expect(row.getByText(/→ Tap 5 level/u)).toBeVisible();
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByRole("alert").first()).toContainText("Simulation");
    await page.goto("/admin/connections/new/webhook");
    await expect(page).toHaveURL(/\/admin\/connections$/u);
    await expect(page.getByRole("alert")).toContainText("Simulation");
  } finally {
    leaveFreely(page);
    await resetSimulation(page);
  }
  await page.goto("/admin/connections");
  await expect(page.getByRole("link", { name: "Private fixture source" })).toBeVisible();
});

test("ADR-0010 a: a new scale's own JSON is mapped by clicking its fields", async ({ page }) => {
  await signIn(page);
  const fixture = await createTapFixture(page, 9195);
  const { path, send } = await addWebhook(page, "Odd scale");
  try {
    const message = (mass: number) => ({
      device: { name: "Odd scale", battery: 87 },
      cells: [{ mass }, { mass: 1 }],
      sent: new Date().toISOString(),
    });
    expect(await send(message(12_400))).toBe(202);
    await page.getByRole("link", { name: "Edit mapping" }).click();
    await mapField(page, "cells[0].mass");
    const row = page.getByRole("group", { name: "Field 1", exact: true });
    await row.getByLabel("What it is").selectOption({ label: "Weight with keg, kg" });
    await row.getByRole("textbox", { name: "Scale" }).fill("0.001");
    await row.getByLabel("Belongs to").selectOption("tap:9195");
    await page.getByRole("button", { name: "Use as time sent" }).click();
    await expect(page.getByLabel("Time field (optional)")).toHaveValue("sent");
    await expect(row.getByText("27.34 lb → Tap 9195 level")).toBeVisible();
    // A field that has a row leads to it instead of getting a second one.
    await page.getByRole("button", { name: "Go to cells[0].mass" }).click();
    await expect(row.getByLabel("What it is")).toBeFocused();
    await page.getByRole("button", { name: "Save mapping" }).click();
    await expect(page.getByText("Mapping saved.")).toBeVisible();
    expect(await send(message(12_300))).toBe(200);
    await expect(async () => {
      await page.goto(path);
      await expect(page.getByRole("row", { name: /cells\[0\]\.mass 12300/u })).toContainText(
        "27.12 lb",
        { timeout: 500 },
      );
    }).toPass();
  } finally {
    await retireTapFixture(page, fixture);
  }
});

test("ADR-0010 e: one Tap takes its level from a scale and its pours from a flow meter", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const fixture = await createTapFixture(page, 9196);
  const scale = await addWebhook(page, "Shared Tap scale");
  const meter = await addWebhook(page, "Shared Tap meter");
  try {
    for (const [device, field, what] of [
      [scale, "kg", "Weight with keg, kg"],
      [meter, "liters", "Volume poured so far, L"],
    ] as const) {
      expect(await device.send({ [field]: 12 })).toBe(202);
      await page.goto(`${device.path}/mapping`);
      await mapField(page, field);
      const row = page.getByRole("group", { name: "Field 1", exact: true });
      await row.getByLabel("What it is").selectOption({ label: what });
      await row.getByLabel("Belongs to").selectOption("tap:9196");
      await page.getByRole("button", { name: "Save mapping" }).click();
      await expect(page.getByText("Mapping saved.")).toBeVisible();
    }
    // Which device decides what is chosen here, for each Tap, by the Tap page's own rules.
    const taps = page.getByRole("region", { name: "Taps that use it" });
    await taps.locator("summary", { hasText: "Tap 9196" }).click();
    const level = taps.getByRole("group", { name: "Scale (keg level" }).getByLabel("First choice");
    const flow = taps.getByRole("group", { name: /^Flow meter/u }).getByLabel("First choice");
    await expect(level.locator("option:checked")).toHaveText("Shared Tap scale");
    await expect(flow.locator("option:checked")).toHaveText("Shared Tap meter");
    await flow.selectOption({ label: "None" });
    await expect(taps.getByText("Sources saved.")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${meter.path}$`, "u"));
    await flow.selectOption({ label: "Shared Tap meter" });
    await expect(taps.getByRole("button", { name: "Undo" })).toBeVisible();
    await taps.getByRole("link", { name: /other sensor settings/u }).click();
    await expect(page).toHaveURL(/\/admin\/taps\/[^/]+\/sensors$/u);
    await expect(
      page
        .getByRole("group", { name: /^Flow meter/u })
        .getByLabel("First choice")
        .locator("option:checked"),
    ).toHaveText("Shared Tap meter");
  } finally {
    await retireTapFixture(page, fixture);
  }
});

test("ADR-0010 g: Taplist.io gets each Tap's level with its own method, address and key", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/connections/new/webhook");
  await page.getByLabel("Name", { exact: true }).fill("Taplist.io");
  await page
    .getByLabel("Address", { exact: true })
    .fill("https://api.taplist.invalid/venues/7/taps/{{tap.number}}/current-keg");
  await page.getByLabel("HTTP method").selectOption("PUT");
  await page.getByRole("button", { name: "Add secret header" }).click();
  await page.getByLabel("Header name").fill("X-Api-Key");
  await page.getByLabel("Secret value").fill("E2E_TAPLIST_KEY");
  await page.getByRole("switch", { name: /^Turned on/u }).click();
  await page.getByRole("button", { name: "Add Webhook" }).click();
  await expect(page.getByText("Connection added.")).toBeVisible();
  const { pathname } = new URL(page.url());

  await page.getByRole("link", { name: "Message format", exact: true }).click();
  await page.getByLabel("Message format").selectOption({ label: "My own JSON" });
  await page
    .getByLabel("Template for live state")
    .fill('{"percent_full":"{{level.percent}}","served":"{{beverage.name}}"}');
  await expect(page.getByRole("region", { name: "Live state preview" })).toContainText(
    /"percent_full": \d/u,
  );
  await page.getByRole("button", { name: "Save format" }).click();
  await expect(page.getByText("Format saved.")).toBeVisible();
  await page.getByRole("link", { name: "Live state", exact: true }).click();
  await page.getByText("Send live state").click();
  await page.getByRole("button", { name: "Save live state" }).click();
  await expect(page.getByText("Live state saved.")).toBeVisible();

  const settings = page.locator('form[action$="/actions/settings"]');
  await expect(settings.getByLabel("HTTP method")).toHaveValue("PUT");
  await settings.getByLabel("HTTP method").selectOption("PATCH");
  await expect(settings.locator("[data-autosave-status]")).toHaveAttribute(
    "data-autosave-state",
    "saved",
  );
  await page.reload();
  await expect(settings.getByLabel("HTTP method")).toHaveValue("PATCH");
  await expect(page.getByText("Secret value: Saved")).toHaveCount(1);
  expect(await page.content()).not.toMatch(/E2E_TAPLIST_KEY|current-keg/u);
  await removeConnection(page, pathname);
});

test("removing a saved key, token or header asks first", async ({ page }) => {
  await signIn(page);
  const name = `Secret keeper ${Date.now()}`;
  const path = await addHomeAssistant(page, name);
  const removals: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /remove/u.test(request.url()))
      removals.push(new URL(request.url()).pathname);
  });
  const remove = async (summary: string, button: string, address: string) => {
    const confirm = page.getByRole("button", { name: button });
    const ask = page.locator("summary").filter({ hasText: new RegExp(`^${summary}$`, "u") });
    await expect(ask).toBeVisible();
    await expect(confirm).toBeHidden();
    await ask.click();
    await expect(confirm).toBeVisible();
    expect(removals).toEqual([]);
    await confirm.click();
    await expect.poll(() => removals).toEqual([address]);
    removals.length = 0;
  };
  try {
    const headers = page.locator("summary", { hasText: "Extra headers" });
    await headers.click();
    await page.getByRole("button", { name: "Add secret header" }).click();
    await page.locator('[name="secret_header_0_name"]').fill("X-Proxy-Key");
    await page.locator('[name="secret_header_0_value"]').fill("fixture-proxy-key");
    await page.getByRole("button", { name: "Save headers" }).click();
    await expect(page.getByText("Headers saved.")).toBeVisible();
    await page.goto(path);
    await headers.click();
    await remove(
      "Remove value",
      "Remove value and stop sending",
      `/api${path}/header-secret/actions/remove`,
    );
    await expect(page.getByText(/^Secret header value removed\./u)).toBeVisible();
    await remove(
      "Remove token",
      "Remove token and stop sending",
      `/api${path}/token/actions/remove`,
    );
    await expect(page.locator("summary", { hasText: "Remove token" })).toHaveCount(0);

    // A Brewfather key would be tried with Brewfather, so the page only gets the look of one.
    await page.route(`**/api${path}/view*`, async (route) => {
      const response = await route.fetch();
      const view = (await response.json()) as ConnectionView;
      const brewfather = {
        revision: "1",
        canStoreSecrets: true,
        isKeySaved: true,
        statuses: [],
        lastDataUpdate: null,
        linkedBeverages: 0,
        links: { refreshed: 0, waiting: 0, failed: 0 },
        oldestRefresh: null,
        candidates: 0,
      } satisfies ConnectionView["brewfather"];
      await route.fulfill({ response, json: { ...view, destination: undefined, brewfather } });
    });
    await page.route("**/connections/brewfather/actions/remove-key", (route) =>
      route.fulfill({ json: { path, notice: "API key removed." } }),
    );
    await page.goto(path);
    await remove(
      "Remove API key",
      "Remove API key and stop updates",
      "/api/admin/connections/brewfather/actions/remove-key",
    );
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await removeConnection(page, path);
  }
});
