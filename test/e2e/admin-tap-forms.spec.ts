/// <reference lib="dom" />

import { expect, test, type Browser, type Page } from "@playwright/test";
import type { AdminSession } from "../../src/shared/web/admin.ts";
import { adminMutationHeaders, createTapFixture, retireTapFixture, signIn } from "./helpers.ts";

/** Another signed-in device, with its own session. */
async function secondDevice(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page);
  return page;
}

async function tapOf(page: Page, id: string): Promise<Record<string, unknown>> {
  const response = await page.request.get(`/api/admin/taps/${id}`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { tap: Record<string, unknown> }).tap;
}

async function logOut(page: Page): Promise<void> {
  const session = (await (await page.request.get("/api/admin/session")).json()) as AdminSession;
  await page.request.post("/admin/logout", {
    form: { _csrf: session.csrfToken },
    headers: { origin: new URL(page.url()).origin },
    maxRedirects: 0,
  });
}

async function unlock(page: Page): Promise<void> {
  const curtain = page.getByRole("dialog", { name: "Admin session locked" });
  await curtain.getByLabel("Admin PIN").fill("1234");
  await curtain.getByRole("button", { name: "Unlock" }).click();
  await expect(curtain).toHaveCount(0);
}

test("a Tap form follows another device's change and keeps it when saving a different field", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9151);
  const other = await secondDevice(browser);
  try {
    const path = `/admin/taps/${id}/identity`;
    await page.goto(path);
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    await notes.fill("First note");
    await notes.blur();
    await expect.poll(async () => (await tapOf(page, id)).notes).toBe("First note");

    await other.goto(path);
    const otherNotes = other.getByRole("textbox", { name: "Notes", exact: true });
    await expect(otherNotes).toHaveValue("First note");
    await otherNotes.fill("Replaced on the other device");
    await otherNotes.blur();
    await expect(notes).toHaveValue("Replaced on the other device");

    await page.getByLabel("Gas type").fill("Beer gas");
    await page.getByLabel("Gas type").blur();
    await expect.poll(async () => (await tapOf(page, id)).gasType).toBe("Beer gas");
    expect((await tapOf(page, id)).notes).toBe("Replaced on the other device");
  } finally {
    await other.context().close();
    await retireTapFixture(page, id);
  }
});

test("two devices editing one field get a choice, and a refused save of another field retries", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9152);
  const other = await secondDevice(browser);
  try {
    const path = `/admin/taps/${id}/identity`;
    await page.goto(path);
    await other.goto(path);
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    const otherNotes = other.getByRole("textbox", { name: "Notes", exact: true });
    const gas = page.getByLabel("Gas type");
    await expect(otherNotes).toBeVisible();
    await notes.pressSequentially("Mine");
    await otherNotes.fill("Theirs");
    await otherNotes.blur();
    const choice = page.getByRole("alert").filter({ hasText: "Notes changed on another device" });
    await expect(choice).toContainText("Theirs");
    await notes.blur();
    await expect(notes).toHaveValue("Mine");
    expect((await tapOf(page, id)).notes).toBe("Theirs");
    await page.getByRole("button", { name: "Keep the other change" }).click();
    await expect(notes).toHaveValue("Theirs");
    await expect(choice).toHaveCount(0);

    await notes.pressSequentially(" and mine");
    await otherNotes.fill("Theirs again");
    await otherNotes.blur();
    await expect(choice).toContainText("Theirs again");
    await page.getByRole("button", { name: "Save Tap details" }).click();
    await expect.poll(async () => (await tapOf(page, id)).notes).toBe("Theirs and mine");

    // The view cannot refresh first, so the server refuses the old revision.
    const view = `**/api/admin/taps/${id}/view/identity`;
    const release = Promise.withResolvers<void>();
    await page.route(view, async (route) => {
      await release.promise;
      await route.continue().catch(() => undefined);
    });
    await expect(otherNotes).toHaveValue("Theirs and mine");
    await otherNotes.fill("Newest note");
    await otherNotes.blur();
    await expect.poll(async () => (await tapOf(page, id)).notes).toBe("Newest note");
    const refused = page.waitForResponse(
      (response) => response.url().endsWith("/actions/update") && response.status() === 409,
    );
    await gas.fill("Nitrogen");
    await gas.blur();
    await refused;
    release.resolve();
    await expect.poll(async () => (await tapOf(page, id)).gasType).toBe("Nitrogen");
    expect((await tapOf(page, id)).notes).toBe("Newest note");
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await other.context().close();
    await retireTapFixture(page, id);
  }
});

test("keeping the other change still saves the other fields, and a number can go back to its old value", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9156);
  const other = await secondDevice(browser);
  try {
    const path = `/admin/taps/${id}/identity`;
    await page.goto(path);
    await other.goto(path);
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    const otherNotes = other.getByRole("textbox", { name: "Notes", exact: true });
    await expect(otherNotes).toBeVisible();
    await notes.pressSequentially("Mine");
    await otherNotes.fill("Theirs");
    await otherNotes.blur();
    const keep = page.getByRole("button", { name: "Keep the other change" });
    await expect(keep).toBeVisible();
    await page.getByLabel("Gas type").fill("Beer gas");
    await page.getByLabel("Gas type").blur();
    await keep.click();
    await expect.poll(async () => (await tapOf(page, id)).gasType).toBe("Beer gas");
    expect((await tapOf(page, id)).notes).toBe("Theirs");

    const length = page.getByLabel(/^Line length/u);
    const otherLength = other.getByLabel(/^Line length/u);
    const step = async (key: string, times: number) => {
      await length.focus();
      for (let count = 0; count < times; count += 1) await length.press(key);
      await length.blur();
    };
    await step("ArrowUp", 3);
    await expect(otherLength).toHaveValue("3");
    await otherLength.fill("5");
    await otherLength.blur();
    await expect(length).toHaveValue("5");
    await step("ArrowDown", 2);
    await expect(length).toHaveValue("3");
    await expect(otherLength).toHaveValue("3");
  } finally {
    await other.context().close();
    await retireTapFixture(page, id);
  }
});

test("a choice that another device also changed is asked about, not replaced", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const auth = await adminMutationHeaders(page);
  const id = await createTapFixture(page, 9157);
  const sources: string[] = [];
  for (const name of ["Conflict scale A", "Conflict scale B"]) {
    const created = await page.request.post("/api/admin/telemetry/sources", {
      headers: auth,
      data: { name },
    });
    sources.push(((await created.json()) as { source: { id: string } }).source.id);
  }
  const other = await secondDevice(browser);
  const first = (device: Page) =>
    device.getByRole("group", { name: /^Scale/u }).getByLabel("First choice");
  try {
    const path = `/admin/taps/${id}/sensors`;
    await page.goto(path);
    await other.goto(path);
    await expect(first(page)).toBeVisible();
    // This page can't see the other save before it makes its own.
    const release = Promise.withResolvers<void>();
    await page.route(`**/api/admin/taps/${id}/view/sensors`, async (route) => {
      await release.promise;
      await route.continue().catch(() => undefined);
    });
    await first(other).selectOption(sources[0]!);
    await expect(other.getByText(/Sources saved/u)).toBeVisible();
    const refused = page.waitForResponse((response) => response.status() === 409);
    await first(page).selectOption(sources[1]!);
    await refused;
    release.resolve();
    await expect(
      page.getByRole("alert").filter({ hasText: "changed on another device" }),
    ).toContainText("Conflict scale A");
    await expect(first(page)).toHaveValue(sources[1]!);
    await expect(first(other)).toHaveValue(sources[0]!);
    await page.getByRole("button", { name: "Keep the other change" }).click();
    await expect(first(page)).toHaveValue(sources[0]!);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await other.context().close();
    await retireTapFixture(page, id);
    for (const source of sources)
      await page.request.post(`/api/admin/telemetry/sources/${source}/disable`, { headers: auth });
  }
});

test("a save that the server trims is not taken for another device's change", async ({ page }) => {
  await signIn(page);
  const id = await createTapFixture(page, 9158);
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const name = page.getByRole("textbox", { name: "Tap name" });
    await expect(name).toBeVisible();
    const release = Promise.withResolvers<void>();
    await page.route(`**/api/admin/taps/${id}/view/identity`, async (route) => {
      await release.promise;
      await route.continue().catch(() => undefined);
    });
    await name.fill("Porch ");
    await name.blur();
    await expect.poll(async () => (await tapOf(page, id)).name).toBe("Porch");
    await name.focus();
    await name.press("End");
    await name.pressSequentially("Left");
    const refreshed = page.waitForResponse((response) => response.url().endsWith("/view/identity"));
    release.resolve();
    await refreshed;
    await expect(
      page.getByRole("heading", { name: "Tap 9158 — Porch", exact: true }),
    ).toBeVisible();
    await expect(name).toHaveValue("Porch Left");
    await expect(page.getByText(/changed on another device/u)).toHaveCount(0);
    await name.blur();
    await expect.poll(async () => (await tapOf(page, id)).name).toBe("Porch Left");
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, id);
  }
});

test("changing a reveal setting never turns off Mystery that another device turned on", async ({
  browser,
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/taps?state=assigned");
  await page
    .getByRole("link", { name: /^Open /u })
    .first()
    .click();
  const mystery = page.getByRole("switch", { name: "Mystery Tap" });
  await expect(mystery).toBeVisible();
  const path = new URL(page.url()).pathname;
  const wasOn = await mystery.isChecked();
  const other = await secondDevice(browser);
  const otherMystery = other.getByRole("switch", { name: "Mystery Tap" });
  try {
    await other.goto(path);
    for (const on of [true, false]) {
      await mystery.setChecked(on);
      await expect(otherMystery).toBeChecked({ checked: on });
    }
    await page.route(`**/api${path}/view`, (route) => route.abort());
    await otherMystery.check();
    await expect(other.locator("form", { has: otherMystery }).locator("output")).toHaveText(
      /saved/iu,
    );
    const refused = page.waitForResponse((response) => response.status() === 409);
    await page.getByRole("switch", { name: "Fill history" }).click();
    await refused;
    await page.unrouteAll();
    await other.reload();
    await expect(otherMystery).toBeChecked();
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await otherMystery.setChecked(wasOn);
    await expect(other.locator("form", { has: otherMystery }).locator("output")).toHaveText(
      /saved/iu,
    );
    await other.context().close();
  }
});

test("a number saves once when it loses focus, and maintenance starts fresh after a save", async ({
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9153);
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes(`/taps/${id}/actions/`))
      saves.push(request.url());
  });
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const length = page.getByLabel(/^Line length/u);
    await length.focus();
    for (let step = 0; step < 6; step += 1) await length.press("ArrowUp");
    await expect(length).toHaveValue("6");
    expect(saves).toHaveLength(0);
    // Leaving the page must not lose the save that leaving the field starts.
    await page.getByRole("link", { name: "Maintenance", exact: true }).click();
    await expect.poll(async () => (await tapOf(page, id)).lineLengthMm).not.toBeNull();
    expect(saves).toHaveLength(1);

    await page.getByLabel("Maintenance type").selectOption("repair");
    await page.getByLabel("Notes").fill("Replaced the shank");
    await page.getByRole("button", { name: "Record maintenance" }).click();
    await expect(page.getByRole("table", { name: /Line maintenance/u })).toContainText("Repair");
    await expect(page.getByLabel("Notes")).toHaveValue("");
    await expect(page.getByLabel("Maintenance type")).toHaveValue("line_cleaned");
    await expect(page.getByRole("switch", { name: "For every Tap's line" })).not.toBeChecked();
  } finally {
    await retireTapFixture(page, id);
  }
});

test("typing while maintenance is being recorded stays, and the next save clears the form", async ({
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9159);
  const recorded = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  try {
    await page.goto(`/admin/taps/${id}/maintenance`);
    await page.route(
      `**/taps/${id}/actions/**`,
      async (route) => {
        const response = await route.fetch();
        recorded.resolve();
        await answer.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const kind = page.getByLabel("Maintenance type");
    const notes = page.getByLabel("Notes");
    const record = page.getByRole("button", { name: "Record maintenance" });
    const repairs = page.getByRole("table", { name: /Line maintenance/u }).getByText("Repair");
    await kind.selectOption("repair");
    await notes.fill("Replaced the shank");
    await record.click();
    await recorded.promise;
    await notes.fill("Replaced the shank\nand the washer");
    answer.resolve();

    // The page shows the first record, and the newer words wait beside the type they belong to.
    await expect(repairs).toHaveCount(1);
    await expect(record).toBeEnabled();
    await expect(notes).toHaveValue("Replaced the shank\nand the washer");
    await expect(kind).toHaveValue("repair");

    await record.click();
    await expect(repairs).toHaveCount(2);
    await expect(notes).toHaveValue("");
    await expect(kind).toHaveValue("line_cleaned");
  } finally {
    answer.resolve();
    await retireTapFixture(page, id);
  }
});

test("a lock keeps what was typed out of the page and brings it back unsaved after the PIN", async ({
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9154);
  try {
    await page.goto("/admin/taps/new");
    await page.getByLabel("Name", { exact: true }).fill("Half-typed Tap");
    await logOut(page);
    await expect(page.getByRole("dialog", { name: "Admin session locked" })).toBeVisible();
    await expect(page.locator('input[name="name"]')).toHaveCount(0);
    await unlock(page);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Half-typed Tap");
    await expect(page.getByText(/What you typed before the lock is back/u)).toBeVisible();

    await page.goto(`/admin/taps/${id}/identity`);
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    await notes.pressSequentially("Typed before the lock");
    await logOut(page);
    await expect(page.getByRole("dialog", { name: "Admin session locked" })).toBeVisible();
    await unlock(page);
    await expect(notes).toHaveValue("Typed before the lock");
    expect((await tapOf(page, id)).notes).toBeNull();
    await page.getByRole("button", { name: "Save Tap details" }).click();
    await expect.poll(async () => (await tapOf(page, id)).notes).toBe("Typed before the lock");
  } finally {
    await retireTapFixture(page, id);
  }
});

test("a new build waits for unsaved typing, and reloads once nothing is left to lose", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/taps/new");
  await page.evaluate(() => {
    (window as unknown as { sameDocument: boolean }).sameDocument = true;
  });
  const isSame = () => page.evaluate(() => "sameDocument" in window);
  await page.getByLabel("Name", { exact: true }).fill("Half-typed Tap");
  await page.route("**/api/admin/session", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const session = (await response.json()) as AdminSession;
    await route.fulfill({ response, json: { ...session, buildId: "newer" } });
  });
  // A stale CSRF token makes the client read its session again, as a lost stream does.
  await page.route("**/api/admin/taps/actions/create", (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: "csrf.invalid", message: "Refresh and try again." } },
    }),
  );
  await page.getByRole("button", { name: "Add Tap" }).click();
  await expect(page.getByText(/Tapboard was updated/u)).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Half-typed Tap");
  expect(await isSame()).toBe(true);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  // The page refuses a second reload within 30 seconds, so the client asks again later.
  await page.evaluate(() =>
    sessionStorage.setItem("tapboard:public-reload", String(Date.now() - 27_000)),
  );
  await page.getByLabel("Name", { exact: true }).fill("");
  await expect.poll(() => isSame().catch(() => true), { timeout: 12_000 }).toBe(false);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
});

test("opening another Admin page reports activity, and a refresh does not", async ({ page }) => {
  await signIn(page);
  const activity: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/admin/session")
      activity.push(request.url());
  });
  await page.goto("/admin/taps");
  await expect(page.getByRole("table", { name: "Taps" })).toBeVisible();
  expect(activity).toHaveLength(0);
  const answered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/admin/session" &&
      response.request().method() === "POST",
  );
  await page.getByRole("link", { name: "Add Tap" }).click();
  expect((await answered).status()).toBe(200);
  expect(activity).toHaveLength(1);
});

test("Scale Check opens its stream again after the server refused it", async ({ page }) => {
  await signIn(page);
  const auth = await adminMutationHeaders(page);
  const id = await createTapFixture(page, 9155);
  const created = await page.request.post("/api/admin/telemetry/sources", {
    headers: auth,
    data: { name: "Reconnecting scale" },
  });
  const { source } = (await created.json()) as { source: { id: string } };
  try {
    await page.goto(`/admin/taps/${id}/sensors`);
    await page
      .getByRole("group", { name: /^Scale/u })
      .getByLabel("First choice")
      .selectOption(source.id);
    await expect(page.getByText(/Sources saved/u)).toBeVisible();
    let refusals = 0;
    await page.route("**/api/admin/scales/events?*", (route) => {
      refusals += 1;
      return refusals <= 2 ? route.fulfill({ status: 502, body: "" }) : route.continue();
    });
    await page.getByRole("link", { name: "Check the scale" }).click();
    await expect(page.getByText("Reconnecting to the scale…")).toBeVisible();
    await expect(page.getByText("This scale has not sent a weight yet.")).toBeVisible();
    await expect(page.getByText("Reconnecting to the scale…")).toHaveCount(0);
    expect(refusals).toBe(3);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, id);
    await page.request.post(`/api/admin/telemetry/sources/${source.id}/disable`, { headers: auth });
  }
});
