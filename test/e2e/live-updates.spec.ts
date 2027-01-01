/// <reference lib="dom" />

import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import type { AdminTapView } from "../../src/features/taps/types.ts";
import type { KegRoomView } from "../../src/shared/web/admin-keg-room.ts";
import { adminMutationHeaders, closeCurrentWar, signInByForm, startWar } from "./helpers.ts";

/** Opens a page whose live connection waits until `release`, and counts what it fetches after. */
async function openHeld(page: Page, path: string, eventsPath = "/api/public/events") {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let connections = 0;
  await page.route(`**${eventsPath}*`, async (route) => {
    connections += 1;
    if (connections === 1) await held;
    await route.continue();
  });
  await page.goto(path);
  await expect.poll(() => connections).toBe(1);
  await page.waitForLoadState("load");
  const fetched: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/public/") && pathname !== "/api/public/workspace")
      fetched.push(pathname);
  });
  return {
    fetched,
    async release() {
      const connected = page.waitForResponse(
        (response) => new URL(response.url()).pathname === eventsPath,
      );
      release();
      await connected;
    },
  };
}

async function admin(page: Page) {
  await signInByForm(page);
  const { taps } = (await (await page.request.get("/api/admin/taps")).json()) as {
    readonly taps: readonly AdminTapView[];
  };
  /** Sends a form as the page of its Tap or Filled Keg does, based on the record as it is now. */
  const post = async (
    record: string,
    action: string,
    form: Readonly<Record<string, string>> = {},
  ) => {
    const { updatedAt } = Object.values(
      (await (await page.request.get(record)).json()) as Record<string, { updatedAt: string }>,
    )[0]!;
    const response = await page.request.post(`${record}/actions/${action}`, {
      headers: { ...(await adminMutationHeaders(page)), "idempotency-key": randomUUID() },
      data: { updatedAt, ...form },
    });
    expect(response.status(), await response.text()).toBe(200);
  };
  return { taps, post };
}

test("a name that Mystery hides while a public page connects goes away", async ({ browser }) => {
  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const { taps, post } = await admin(adminPage);
  await closeCurrentWar(adminPage);
  await startWar(adminPage);
  const names = ["Tap Wars Amber", "Tap Wars Lager"];
  const tap = taps.find((candidate) => candidate.activeAssignment?.beverageName === names[0]);
  if (tap === undefined) throw new Error("Expected the Tap War fixture Tap.");
  const setMystery = (on: boolean) =>
    post(`/api/admin/taps/${tap.id}`, "mystery", on ? { enabled: "true" } : {});
  // An earlier spec may have taken the fixture's Filled Keg off the queue; put it back meanwhile.
  const list = await adminPage.request.get("/api/admin/keg-room/views/list");
  const queued = ((await list.json()) as KegRoomView).sections
    .flatMap(({ fills }) => fills)
    .find(({ beverageName }) => beverageName === "E2E Pale Ale");
  if (queued === undefined) throw new Error("Expected the fixture's Filled Keg.");
  const fillPath = `/api/admin/fills/${queued.id}`;
  const wasOffDeck = queued.state === "available";
  if (wasOffDeck) await post(fillPath, "on-deck");
  const guests = await browser.newContext();
  const { onDeck } = (await (await guests.request.get("/api/public/dashboard")).json()) as {
    readonly onDeck: { readonly items: readonly { readonly fillId: string; name: string }[] };
  };
  const waiting = onDeck.items.find(({ name }) => name !== "Mystery beer");
  if (waiting === undefined) throw new Error("Expected a beer On Deck.");
  const setWaitingMystery = (on: boolean) =>
    post(`/api/admin/fills/${waiting.fillId}`, "mystery", { mystery: String(on) });
  try {
    const dashboard = await guests.newPage();
    const board = await openHeld(dashboard, "/");
    const card = dashboard.locator(`[data-tap-id="${tap.id}"]`);
    const war = dashboard.locator("[data-tap-wars]");
    await expect(card).toContainText(names[0]!);
    await expect(war).toContainText(names[0]!);
    const next = dashboard.locator("[data-on-deck]");
    await expect(next).toContainText(waiting.name);
    const story = await guests.newPage();
    const page = await openHeld(story, `/taps/${tap.id}/story`);
    await expect(story.getByRole("heading", { level: 1 })).toContainText(names[0]!);

    await setMystery(true);
    await setWaitingMystery(true);
    await board.release();
    await page.release();

    await expect(card).toContainText("Mystery Tap");
    await expect(dashboard.locator("body")).not.toContainText(names[0]!);
    await expect(war).toContainText("Mystery Tap");
    await expect(next).toContainText("Mystery beer");
    await expect(next).not.toContainText(waiting.name);
    await expect(story.getByRole("heading", { level: 1 })).toContainText("Mystery Tap");
    await expect(story.locator("body")).not.toContainText(names[0]!);
    // Only what changed is fetched again, not the whole dashboard.
    expect(board.fetched).not.toContain("/api/public/dashboard");
  } finally {
    await setMystery(false);
    await setWaitingMystery(false);
    if (wasOffDeck) await post(fillPath, "remove-on-deck");
    await closeCurrentWar(adminPage);
    await guests.close();
    await adminContext.close();
  }
});

test("a page that missed nothing fetches nothing again", async ({ page }) => {
  // The fixture's own readings and checks can fall in between, so one quiet try is enough.
  await expect(async () => {
    const held = await openHeld(page, "/");
    await held.release();
    await page.waitForTimeout(500);
    expect(held.fetched).toEqual([]);
  }).toPass({ timeout: 30_000 });
});
