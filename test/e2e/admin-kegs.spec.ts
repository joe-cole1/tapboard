/// <reference lib="dom" />

import { expect, test, type Page } from "@playwright/test";
import type { KegListView, KegView } from "../../src/shared/web/admin-kegs.ts";
import { NOT_ON_SCREEN } from "../fixtures/screen-words.ts";
import {
  adminMutationHeaders,
  createFilledKegFixture,
  createTapFixture,
  logOut,
  retireTapFixture,
  secondDevice,
  signIn,
  unlock,
  visibleWords,
  waitForAdminView,
} from "./helpers.ts";

const KEGS = "/admin/keg-room/kegs";

async function viewOf(page: Page, id: string): Promise<KegView> {
  const response = await page.request.get(`/api/admin/kegs/${id}/view`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as KegView;
}

/** A keg of 5 gallons that weighs 9.5 lb empty. */
async function createKeg(page: Page, kegNumber: number): Promise<string> {
  const response = await page.request.post("/api/admin/kegs", {
    headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
    data: { kegNumber, capacityMl: 18_927, currentTareG: 4_309 },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { keg: { id: string } }).keg.id;
}

async function removeKeg(page: Page, id: string): Promise<void> {
  const response = await page.request.get(`/api/admin/kegs/${id}/view`);
  if (!response.ok()) return;
  const { deletion } = (await response.json()) as KegView;
  const removed = await page.request.delete(`/api/admin/kegs/${id}`, {
    headers: await adminMutationHeaders(page),
    data: { confirmation: deletion.confirmationLabel },
  });
  expect(removed.ok(), await removed.text()).toBe(true);
}

test("Kegs belong to Equipment, name themselves and have at most one main button", async ({
  page,
}) => {
  await signIn(page);
  const { kegId, remove } = await createFilledKegFixture(page, 9301, "Kegged Plain Pale");
  try {
    await page.getByRole("link", { name: "Hardware & Settings" }).click();
    await page.getByRole("main").getByRole("link", { name: "Equipment" }).click();
    await expect(page).toHaveURL(KEGS);
    const rail = page.getByRole("navigation", { name: "Admin sections" });
    await expect(rail.locator('[aria-current="page"]')).toHaveText("Hardware & Settings");

    const found: string[] = [];
    for (const [path, title, heading] of [
      [KEGS, "Kegs", "Kegs"],
      [`${KEGS}/new`, "Add Keg · Kegs", "Add Keg"],
      [`${KEGS}/${kegId}`, "Keg 9301 · Kegs", "Keg 9301"],
      [`${KEGS}/${kegId}/weigh`, "Weigh Keg 9301 · Kegs", "Weigh Keg 9301"],
    ] as const) {
      await page.goto(path);
      await waitForAdminView(page);
      await expect(page.locator("main h1"), path).toHaveText(heading);
      await expect(rail.locator('[aria-current="page"]')).toHaveText("Hardware & Settings");
      if (!(await page.title()).startsWith(`${title} · `))
        found.push(`${path} is titled ${await page.title()}`);
      const levels = await page
        .locator("h1, h2, h3, h4")
        .evaluateAll((nodes) => nodes.map(({ tagName }) => tagName));
      if (levels[0] !== "H1" || levels.lastIndexOf("H1") !== 0)
        found.push(`${path} headings: ${levels.join(" ")}`);
      const main = await page.locator(".button--primary:visible").allTextContents();
      if (main.length > 1) found.push(`${path} main buttons: ${main.join(", ")}`);
      const words = await visibleWords(page);
      for (const pattern of NOT_ON_SCREEN) {
        const match = pattern.exec(words);
        if (match !== null) found.push(`${path}: "${match[0]}"`);
      }
    }
    expect(found).toEqual([]);

    // The switch goes both ways, also from the page that is still rendered by the server.
    await page.goto(KEGS);
    const tabs = page.getByRole("navigation", { name: "Equipment pages" });
    await tabs.getByRole("link", { name: "Other equipment" }).click();
    await expect(page).toHaveURL("/admin/equipment");
    await expect(tabs.locator('[aria-current="page"]')).toHaveText("Other equipment");
    await tabs.getByRole("link", { name: "Kegs" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Kegs");

    for (const [old, now] of [
      ["/admin/kegs", KEGS],
      [`/admin/kegs/${kegId}`, `${KEGS}/${kegId}`],
    ] as const) {
      await page.goto(old);
      expect(new URL(page.url()).pathname).toBe(now);
    }
    const gone = await page.goto(`${KEGS}/00000000-0000-4000-8000-000000000000`);
    expect(gone?.status()).toBe(404);
  } finally {
    await remove();
  }
});

test("an empty list, and a search without a match, each say so", async ({ page }) => {
  await signIn(page);
  await page.goto(KEGS);
  await page.getByRole("searchbox", { name: "Search" }).fill("no such keg");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(`${KEGS}?q=no+such+keg`);
  await expect(page.getByText("No matching Kegs.")).toBeVisible();
  await page.route("**/api/admin/kegs/views/list*", async (route) => {
    const view = (await (await route.fetch()).json()) as KegListView;
    await route.fulfill({
      json: { ...view, kegs: [], pagination: { ...view.pagination, total: 0 } },
    });
  });
  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page.getByText("No Kegs yet.")).toBeVisible();
  await expect(page.locator(`main a[href="${KEGS}/new"]`)).toHaveCount(1);
});

test("a keg is added from a typical one, and a refused form keeps what was typed", async ({
  page,
}) => {
  await signIn(page);
  const taken = await createKeg(page, 9302);
  try {
    await page.goto(`${KEGS}/new?number=9302`);
    await expect(page.getByLabel("Keg number")).toHaveValue("9302");
    const advanced = page.locator("details", { hasText: "Advanced settings" });
    await expect(advanced).not.toHaveAttribute("open");
    await page.getByRole("link", { name: "5 gal ball lock" }).click();
    await expect(page.getByRole("link", { name: "5 gal ball lock" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(page.getByLabel("Keg number")).toHaveValue("9302");
    await expect(page.getByLabel("Capacity (gal)")).toHaveValue("5");
    await expect(page.getByLabel("Empty keg weight (lb)")).toHaveValue("9.5");
    await page.getByLabel("Label").fill("Dented");
    await page.getByLabel("Capacity (gal)").fill("2.5");
    await page.getByRole("button", { name: "Add Keg" }).click();
    const form = page.locator("main form");
    await expect(form.getByRole("alert")).toHaveText("There is already a Keg with this number.");
    await expect(page.getByLabel("Label")).toHaveValue("Dented");
    await expect(page.getByLabel("Capacity (gal)")).toHaveValue("2.5");
    await page.getByLabel("Keg number").fill("9303");
    await page.getByRole("button", { name: "Add Keg" }).click();
    await expect(page).toHaveURL(KEGS);
    await expect(page.getByText("Keg added.")).toBeVisible();
    await page.getByRole("link", { name: "Open Keg 9303 — Dented" }).click();
    await expect(page.getByText("9.5 lb (typical, not weighed)")).toBeVisible();
  } finally {
    const response = await page.request.get("/api/admin/kegs/views/list?q=9303");
    for (const { id } of ((await response.json()) as KegListView).kegs) await removeKeg(page, id);
    await removeKeg(page, taken);
  }
});

test("two devices on one keg keep each other's change, and settle one they both made", async ({
  browser,
  page,
}) => {
  await signIn(page);
  const id = await createKeg(page, 9304);
  const other = await secondDevice(browser);
  try {
    await page.goto(`${KEGS}/${id}`);
    await other.goto(`${KEGS}/${id}`);
    await expect(other.getByLabel("Status")).toHaveValue("true");
    await page.getByLabel("Label").fill("From the bar");
    await page.getByLabel("Label").press("Tab");
    await expect.poll(async () => (await viewOf(page, id)).keg.label).toBe("From the bar");
    // The other page was read before that, so its save is refused, merged and sent again.
    const refused = other.waitForResponse((response) => response.status() === 409);
    await other.getByLabel("Status").selectOption("false");
    await refused;
    await expect.poll(async () => (await viewOf(page, id)).keg.isActive).toBe(false);
    await expect(other.getByLabel("Label")).toHaveValue("From the bar");
    expect((await viewOf(page, id)).keg.label).toBe("From the bar");

    // Both now change the empty weight. The second one has to choose.
    await page.reload();
    for (const device of [page, other])
      await device.locator("summary", { hasText: "Advanced settings" }).click();
    const weight = (device: Page) => device.getByLabel("Empty keg weight (lb)");
    await weight(other).pressSequentially("1");
    await weight(page).fill("9.8");
    await weight(page).press("Tab");
    await expect.poll(async () => (await viewOf(page, id)).keg.emptyWeight).toBe("9.8");
    await weight(other).fill("10.2");
    await weight(other).press("Tab");
    await expect(other.getByText(/changed on another device to “9\.8”/u)).toBeVisible();
    expect((await viewOf(page, id)).keg.emptyWeight).toBe("9.8");
    await other.getByRole("button", { name: "Save weight" }).click();
    await expect.poll(async () => (await viewOf(page, id)).keg.emptyWeight).toBe("10.2");
  } finally {
    await other.context().close();
    await removeKeg(page, id);
  }
});

test("a correction reason is recorded once, and Undo takes the weight back", async ({ page }) => {
  await signIn(page);
  const id = await createKeg(page, 9305);
  try {
    await page.goto(`${KEGS}/${id}`);
    await page.locator("summary", { hasText: "Advanced settings" }).click();
    const weight = page.getByLabel("Empty keg weight (lb)");
    const reason = page.getByLabel("Correction reason");
    await reason.fill("Weighed empty");
    await weight.fill("9.9");
    await weight.press("Tab");
    await expect(page.getByText(/9\.5 lb → 9\.9 lb .* Weighed empty/u)).toBeVisible();
    await expect(reason).toHaveValue("");
    await weight.fill("10.1");
    await weight.press("Tab");
    await expect(page.getByText(/9\.9 lb → 10\.1 lb/u)).not.toContainText("Weighed empty");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(weight).toHaveValue("9.9");
    await expect.poll(async () => (await viewOf(page, id)).keg.emptyWeight).toBe("9.9");
  } finally {
    await removeKeg(page, id);
  }
});

test("a keg survives a lock while its maintenance is typed, and is deleted by name once empty", async ({
  page,
}) => {
  await signIn(page);
  const { fillId, kegId, remove } = await createFilledKegFixture(page, 9306, "Blocking Bock");
  try {
    await page.goto(`${KEGS}/${kegId}`);
    const deletion = page.getByRole("region", { name: "Delete Keg" });
    await expect(deletion).toContainText(
      "Keg 9306 holds a Filled Keg that is still in use, so it can't be deleted.",
    );
    await expect(deletion.locator("form")).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Fill history" }).getByRole("link", { name: "Keg Room" }),
    ).toHaveAttribute("href", "/admin/keg-room");
    const kicked = await page.request.post(`/api/admin/fills/${fillId}/actions/kick`, {
      headers: { ...(await adminMutationHeaders(page)), "idempotency-key": crypto.randomUUID() },
      data: { confirmKick: "true" },
    });
    expect(kicked.ok()).toBe(true);
    // The page follows the kick by itself.
    await expect(page.getByText("Not cleaned since Blocking Bock.")).toBeVisible();

    const maintenance = page.getByRole("region", { name: "Maintenance" });
    await maintenance.getByLabel("Type").fill("Repaired");
    await maintenance.getByLabel("Notes").fill("New lid seal");
    await logOut(page);
    await unlock(page);
    await expect(maintenance.getByLabel("Type")).toHaveValue("Repaired");
    await expect(maintenance.getByLabel("Notes")).toHaveValue("New lid seal");
    // The server records it, but the reply is lost. Pressing again records it once.
    const keys: (string | undefined)[] = [];
    await page.route(`**/api/admin/kegs/${kegId}/actions/maintenance`, async (route) => {
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await maintenance.getByRole("button", { name: "Record maintenance" }).click();
    await expect(maintenance.getByRole("alert")).toBeVisible();
    await maintenance.getByRole("button", { name: "Record maintenance" }).click();
    await expect(maintenance.getByText("Maintenance recorded.")).toBeVisible();
    expect(keys[0]).toBe(keys[1]);
    expect((await viewOf(page, kegId)).maintenance.map(({ type }) => type)).toEqual(["Repaired"]);

    await page.getByRole("button", { name: "It is clean now" }).click();
    await expect(page.getByText("Not cleaned since Blocking Bock.")).toHaveCount(0);
    await expect(maintenance.getByRole("listitem").first()).toContainText("Cleaned");

    await deletion.locator("summary").click();
    const name = deletion.getByRole("textbox", { name: /^Type/u });
    await name.fill("Keg 1");
    await deletion.getByRole("button", { name: "Delete Keg" }).click();
    await expect(deletion.getByRole("alert")).toBeVisible();
    await expect(name).toHaveValue("Keg 1");
    // Asked not to throw it away, the browser stays on the page.
    await page.getByRole("link", { name: "Taps", exact: true }).click();
    await expect(page).toHaveURL(`${KEGS}/${kegId}`);
    await name.fill("Keg 9306");
    await deletion.getByRole("button", { name: "Delete Keg" }).click();
    await expect(page.getByText("Keg deleted.")).toBeVisible();
    await expect(page).toHaveURL(KEGS);
    expect((await page.request.get(`/api/admin/kegs/${kegId}/view`)).status()).toBe(404);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await remove().catch(() => undefined);
  }
});

test("a keg is weighed on a free Tap's scale, also after its connection was lost", async ({
  page,
}) => {
  await signIn(page);
  const headers = await adminMutationHeaders(page);
  const id = await createKeg(page, 9307);
  const tapId = await createTapFixture(page, 9308);
  const created = await page.request.post("/api/admin/telemetry/sources", {
    headers,
    data: { name: "Weighing bench" },
  });
  const { source, initialToken } = (await created.json()) as {
    source: { id: string };
    initialToken: string;
  };
  const show = async (...grams: number[]) => {
    for (const value of grams) {
      const sent = await page.request.post("/api/v1/telemetry/taps/9308", {
        headers: { authorization: `Bearer ${initialToken}` },
        data: {
          client_sample_id: crypto.randomUUID(),
          measured_at: new Date().toISOString(),
          measurement: { kind: "total_weight", value, unit: "g" },
        },
      });
      expect(sent.ok(), await sent.text()).toBe(true);
    }
  };
  const streams: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/admin/scales/events") streams.push(url);
  });
  try {
    await page.goto(`/admin/taps/${tapId}/sensors`);
    await page
      .getByRole("group", { name: /^Scale/u })
      .getByLabel("First choice")
      .selectOption(source.id);
    await expect(page.getByText(/Sources saved/u)).toBeVisible();

    await page.goto(`${KEGS}/${id}`);
    await page.getByRole("link", { name: "Weigh this empty keg" }).click();
    expect(streams).toHaveLength(0);
    await expect(page.getByRole("heading", { name: "Weigh Keg 9307" })).toBeVisible();
    // Without another free scale, that page follows this one by itself. Count the next page alone.
    await page.goto("about:blank");
    streams.length = 0;
    // Any other free scale makes the page ask which one it is.
    await page.goto(`${KEGS}/${id}/weigh?tap=${tapId}`);
    const use = page.getByRole("button", { name: "Use this weight" });
    await expect(page.getByText("This scale has not sent a weight yet.")).toBeVisible();
    await expect(use).toBeDisabled();
    const reading = page.locator("[data-live-reading]");
    await show(0, 6_000, 4_400);
    await expect(reading.getByRole("status")).toHaveText("Not steady yet");
    await show(6_350, 6_350, 6_350);
    await expect(reading.getByRole("status")).toHaveText("Steady");
    await expect(reading.locator(".scale-reading__weight")).toHaveText("14 lb");
    expect(streams).toHaveLength(1);

    // The connection breaks. The last weight is not offered as if it were still true.
    let refusals = 0;
    await page.route("**/api/admin/scales/events?*", (route) => {
      refusals += 1;
      return refusals === 1 ? route.fulfill({ status: 502, body: "" }) : route.continue();
    });
    await page.reload();
    await expect(page.getByText("Reconnecting to the scale…")).toBeVisible();
    await expect(use).toBeDisabled();
    await expect(reading.getByRole("status")).toHaveText("Steady");
    await use.click();

    // Nearly 5 lb heavier than saved, so the page asks. It stops listening to the scale.
    await expect(page.getByText("14 lb (4.5 lb heavier than saved)")).toBeVisible();
    await expect(reading).toHaveCount(0);
    const { length } = streams;
    await page.getByRole("button", { name: "Save 14 lb" }).click();
    expect((await viewOf(page, id)).keg.emptyWeightLabel).toBe("9.5 lb");
    await page.getByRole("switch", { name: /^The keg is empty/u }).check();
    await page.getByRole("button", { name: "Save 14 lb" }).click();
    await expect(page).toHaveURL(`${KEGS}/${id}`);
    await expect(page.getByText("Empty weight saved: 14 lb.")).toBeVisible();
    await page.locator("summary", { hasText: "Advanced settings" }).click();
    await expect(page.getByText(/9\.5 lb → 14 lb .* Weighed on Tap 9308/u)).toBeVisible();
    expect(streams).toHaveLength(length);

    // A weight that no empty keg has can't be saved.
    await page.goto(`${KEGS}/${id}/weigh?tap=${tapId}&weight=18000`);
    await expect(page.getByText(/^That is too heavy for an empty keg/u)).toBeVisible();
    await expect(page.locator("main form")).toHaveCount(0);
    await page.getByRole("link", { name: "Weigh again" }).click();
    await expect(reading).toBeVisible();
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, tapId);
    await page.request.post(`/api/admin/telemetry/sources/${source.id}/disable`, { headers });
    await removeKeg(page, id);
  }
});
