/// <reference lib="dom" />

import { expect, test } from "@playwright/test";
import type { TapSwapView } from "../../src/shared/web/admin-taps.ts";
import { adminMutationHeaders, createTapFixture, retireTapFixture, signIn } from "./helpers.ts";

const scaleStream = (url: string) => new URL(url).pathname === "/api/admin/scales/events";

test("Live Tap pages keep filters and signed-in tag actions in the Foundation shell", async ({
  page,
}) => {
  const streams: string[] = [];
  page.on("request", (request) => {
    if (scaleStream(request.url())) streams.push(request.url());
  });
  await signIn(page);
  const rail = page.getByRole("navigation", { name: "Admin sections" });
  await rail.getByRole("link", { name: "Taps", exact: true }).click();
  await page.getByRole("link", { name: "Manage taps" }).click();
  await page.getByRole("searchbox", { name: "Search" }).fill("Fixture Tap 6");
  await page.getByLabel("Show").selectOption("unassigned");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL("/admin/taps?q=Fixture+Tap+6&state=unassigned");
  await expect(page.getByRole("table", { name: "Taps" }).getByRole("row")).toHaveCount(2);
  await page.getByRole("link", { name: /^Open Tap 6/u }).click();
  await expect(page.getByRole("main")).toBeFocused();
  await page.getByRole("link", { name: "Sensors", exact: true }).click();
  await page.getByRole("link", { name: "Check the scale" }).click();
  await expect(page.getByRole("heading", { name: "No scale to check" })).toBeVisible();
  expect(streams).toHaveLength(0);

  await page.goto("/t/3");
  const cleaned = page.getByRole("button", { name: "This line cleaned", exact: true });
  await cleaned.click();
  await expect(page.getByRole("status")).toContainText(/Line logged as cleaned|Already logged/u);
  await page.goto("/t/6");
  await page.route(/\/api\/admin\/taps\/[^/]+\/swap(?:\?.*)?$/u, async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as TapSwapView;
    await route.fulfill({ response, json: { ...view, waiting: [] } });
  });
  await page.getByRole("link", { name: "Put a keg on" }).click();
  await expect(page.getByRole("heading", { name: "No keg is ready" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Put it on" })).toHaveCount(0);
});

test("Live Scale Check renders a missing reading, receives ticks and closes the stream on exit", async ({
  page,
}) => {
  await signIn(page);
  const auth = await adminMutationHeaders(page);
  const number = 9142;
  const created = await page.request.post("/api/admin/taps", {
    headers: { ...auth, "idempotency-key": crypto.randomUUID() },
    data: { tapNumber: number, name: "Temporary scale check" },
  });
  expect(created.ok()).toBe(true);
  const { tap } = (await created.json()) as { tap: { id: string } };
  const sourceResponse = await page.request.post("/api/admin/telemetry/sources", {
    headers: auth,
    data: { name: "Temporary scale-check source" },
  });
  expect(sourceResponse.ok()).toBe(true);
  const { source, initialToken } = (await sourceResponse.json()) as {
    source: { id: string };
    initialToken: string;
  };
  try {
    const path = `/admin/taps/${tap.id}`;
    await page.goto(path + "/sensors");
    await page
      .getByRole("group", { name: /^Scale/u })
      .getByLabel("First choice")
      .selectOption(source.id);
    await page.getByRole("button", { name: "Save sources" }).click();
    await expect(page.getByText(/Sources saved/u)).toBeVisible();

    const opened = page.waitForRequest((request) => scaleStream(request.url()));
    await page.getByRole("link", { name: "Check the scale" }).click();
    await opened;
    await expect(page.getByText("This scale has not sent a weight yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "The scale is empty" })).toBeDisabled();
    for (const [index, value] of [40, 40, 40].entries()) {
      const posted = await page.request.post(`/api/v1/telemetry/taps/${number}`, {
        headers: { authorization: `Bearer ${initialToken}` },
        data: {
          client_sample_id: `scale-check-${index}`,
          measured_at: new Date().toISOString(),
          measurement: { kind: "total_weight", unit: "g", value },
        },
      });
      expect(posted.ok()).toBe(true);
    }
    await expect(page.getByRole("button", { name: "The scale is empty" })).toBeEnabled();
    const canceled = page.waitForEvent("requestfailed", (request) => scaleStream(request.url()));
    await page
      .getByRole("navigation", { name: "Admin sections" })
      .getByRole("link", { name: "Home", exact: true })
      .click();
    await canceled;
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  } finally {
    const retired = await page.request.post(`/api/admin/taps/${tap.id}/retire`, {
      headers: auth,
      data: {},
    });
    expect(retired.ok()).toBe(true);
    await page.request.post(`/api/admin/telemetry/sources/${source.id}/disable`, { headers: auth });
  }
});

test("Simulation keeps a stale scale check paused across navigation and resumes from the phone tag", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const rail = page.getByRole("navigation", { name: "Admin sections" });
  await rail.getByRole("link", { name: "Sandbox" }).click();
  await page.getByRole("button", { name: "Enter Simulation" }).click();
  await expect(page.locator("[data-admin-workspace]")).toHaveText("Simulation", {
    timeout: 20_000,
  });
  try {
    await rail.getByRole("link", { name: "Home", exact: true }).click();
    await page
      .getByRole("region", { name: "Needs attention", exact: true })
      .getByRole("link", { name: /Sample Quiet Tap/u })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Sample Quiet Tap");
    await page.getByRole("link", { name: "Check the scale" }).click();
    await page.getByRole("button", { name: "Start the check" }).click();
    await expect(page.getByText(/The last weight came/u)).toBeVisible();
    await expect(page.getByRole("button", { name: "The scale is empty" })).toBeDisabled();

    const canceled = page.waitForEvent("requestfailed", (request) => scaleStream(request.url()));
    await rail.getByRole("link", { name: "Home", exact: true }).click();
    await canceled;
    await page.goto("/t/7");
    const finish = page.getByRole("link", { name: /^Finish the scale check/u });
    await expect(finish).toBeVisible();
    await finish.click();
    await expect(
      page.getByRole("heading", { name: "1. Take everything off the scale" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page).toHaveURL(/\/sensors\?notice=/u);
    await expect(page.getByText(/Scale check finished/u)).toBeVisible();
    await page.getByRole("link", { name: "Maintenance", exact: true }).click();
    await page.getByLabel("Maintenance type").selectOption("inspection");
    await page.getByRole("button", { name: "Record maintenance" }).click();
    await expect(page.getByRole("table", { name: /Line maintenance/u })).toContainText(
      "Inspection",
    );
  } finally {
    const auth = await adminMutationHeaders(page);
    if (auth["x-tapboard-workspace"] === "simulation") {
      const switched = await page.request.post("/api/admin/workspace", {
        headers: auth,
        data: { workspace: "live" },
      });
      expect(switched.ok()).toBe(true);
    }
  }
});

test("a second Tap form saves with the acknowledged revision while the view refresh is held", async ({
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9143);
  const api = `/api/admin/taps/${id}`;
  const refresh = `${api}/view/identity`;
  const release = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const name = page.getByLabel("Tap name", { exact: true });
    const notes = page.getByLabel("Notes", { exact: true });
    await expect(name).toBeVisible();
    await page.route(`**${refresh}`, async (route) => {
      requested.resolve();
      await release.promise;
      await route.continue().catch(() => undefined);
    });

    await name.fill("Revision fixture");
    await name.dispatchEvent("change");
    await expect(page.locator("form[data-tap-name-form] output")).toHaveText("Saved");
    await requested.promise;

    await notes.fill("Saved while the refresh was held");
    await notes.dispatchEvent("change");
    await expect(page.locator("form").filter({ has: notes }).locator("output")).toHaveText("Saved");
    const response = await page.request.get(api);
    expect(response.ok()).toBe(true);
    await expect(response.json()).resolves.toMatchObject({
      tap: { name: "Revision fixture", notes: "Saved while the refresh was held" },
    });
  } finally {
    release.resolve();
    await page.unroute(`**${refresh}`);
    await retireTapFixture(page, id);
  }
});
