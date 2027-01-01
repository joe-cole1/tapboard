/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { bootstrapJson } from "../../src/features/web/shell.ts";
import { publicBootstrap } from "../fixtures/public-bootstrap.ts";
import {
  createBeverageFixture,
  deleteBeverageFixture,
  enterSimulation,
  resetSimulation,
  secondDevice,
  signIn,
  startGuestParty,
} from "./helpers.ts";

// Guests' tasting votes: the words, the drafts, and what a lost connection or the host does to one.

const word = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: new RegExp(`^${name}`, "iu") });
const bar = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const draft = (page: Page) =>
  page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key.startsWith("tapboard-judging:party:"))
      .map(([key, value]) => ({ key, values: JSON.parse(value as string) as object })),
  );

test("a vote takes three words at most, keeps its draft from before the update and is sent once", async ({
  page,
  browser,
  context,
}) => {
  const host = await secondDevice(browser);
  const name = "Three Word Wheat";
  const id = await createBeverageFixture(host, { name });
  try {
    const party = await startGuestParty(host, id);
    const sent: Record<string, string>[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") sent.push(request.postDataJSON() as Record<string, string>);
    });
    await page.goto(party.link);
    const hint = page.getByText("Choose up to three.");
    await expect(hint).toBeVisible();
    await page.getByText("More words", { exact: true }).click();
    const filter = page.getByLabel("Filter words");
    const extra = page.locator("details.taste-more").getByRole("checkbox");
    const all = await extra.count();
    await filter.fill("  CA ");
    await expect.poll(() => extra.count()).toBeLessThan(all);
    for (const box of await extra.all())
      expect((await box.getAttribute("name"))!.slice(5)).toContain("ca");
    await extra.first().check();
    await filter.fill("zzz");
    await expect(extra).toHaveCount(1);
    await filter.fill("");
    const suggested = page.locator("fieldset.taste-words > .cluster").getByRole("checkbox");
    await suggested.nth(0).check();
    await suggested.nth(1).check();
    await expect(page.getByText("That’s three. Tap one again to remove it.")).toBeVisible();
    await suggested.nth(2).click();
    await expect(suggested.nth(2)).not.toBeChecked();
    const none = word(page, "None of these");
    await none.check();
    await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(1);
    await expect(hint).toBeVisible();
    await suggested.nth(0).check();
    await expect(none).not.toBeChecked();

    const body = bar(page, "Body");
    const clear = body.getByRole("button", { name: "Clear Body" });
    await expect(clear).toBeHidden();
    await body.getByRole("radio").nth(3).check();
    await clear.click();
    await expect(body.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(body.getByRole("radio").nth(3)).toBeFocused();
    await expect(clear).toBeHidden();

    // As `judging.js` stored it: a list of the checked values under each name.
    const [now] = await draft(page);
    const submissionId = "0f8a3a52-58a5-4a0e-8a29-51c0a4f3d001";
    const older = { ...now!.values, id: submissionId, body: ["2"], roast: ["clear"] };
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [
      now!.key,
      JSON.stringify(older),
    ] as const);
    await page.reload();
    await expect(body.getByRole("radio").nth(2)).toBeChecked();
    await expect(suggested.nth(0)).toBeChecked();

    await context.setOffline(true);
    await page.getByRole("button", { name: "Submit answer" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "Connection lost. Your draft is saved on this device.",
    );
    await context.setOffline(false);
    await expect(page.getByRole("status")).toHaveText(
      "Connection restored. Submit again when ready.",
    );
    await page.getByRole("button", { name: "Submit answer" }).dblclick();
    await expect(page.getByText("Receipt #001")).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(sent.map((form) => form.id)).toEqual([submissionId, submissionId]);
    expect(await draft(page)).toEqual([]);

    await page.getByRole("link", { name: "Return to my evaluation" }).click();
    await page.getByRole("link", { name: "Edit my answer" }).click();
    await expect(body.getByRole("radio").nth(2)).toBeChecked();
    await body.getByRole("radio").nth(4).check();
    await page.getByRole("button", { name: "Update answer" }).click();
    await expect(page.getByText("Your tasting is saved.")).toBeVisible();
    await expect(page).toHaveURL(`${party.link}?section=casual`);
    await page.getByRole("link", { name: "Edit my answer" }).click();
    await body.getByRole("radio").nth(0).check();
    await party.end();
    await page.getByRole("button", { name: "Update answer" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "Casual voting has closed. Your draft was kept.",
    );
    await expect(page.getByRole("button", { name: "Update answer" })).toHaveCount(0);
    expect(await draft(page)).toMatchObject([{ values: { body: ["0"] } }]);
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a party from before tasting links had participants takes its answer on the same page", async ({
  page,
  baseURL,
}) => {
  const link = `${baseURL}/party/older-party`;
  const answerId = "11111111-2222-4333-8444-555555555555";
  const comparison = { bars: [], words: ["citrus"], group: null, approved: false };
  const results = {
    title: "Answer saved",
    editHref: "/party/older-party?edit=1",
    refreshHref: "/party/older-party",
    phase: "voting",
    immediate: false,
    comparison,
  };
  const form = {
    path: "/party/older-party",
    answerId,
    answered: false,
    facts: [],
    bars: [{ key: "body", label: "Body", stops: ["a", "b", "c", "d", "e"] }],
    suggestions: ["citrus"],
    picks: [],
    tinted: [],
    extra: [],
    none: false,
  };
  const shell = await (await page.request.get("/party/recover")).text();
  const posted: unknown[] = [];
  await page.route(`${link}*`, async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      const isResult = request.url().includes("view=results");
      if (isResult) return route.fulfill({ json: { ...results, phase: "approved" } });
      const data = { page: "party", party: { title: "Older Ale", form } };
      return route.fulfill({
        contentType: "text/html",
        body: shell.replace(
          /(id="tapboard-bootstrap">)([^<]*)/u,
          (_all, tag: string, text: string) =>
            tag + JSON.stringify({ ...(JSON.parse(text) as object), data }),
        ),
      });
    }
    posted.push(request.postDataJSON());
    if (posted.length === 1)
      return route.fulfill({
        status: 400,
        json: { error: { code: "party.answers", message: "Answer at least one question." } },
      });
    await route.fulfill({ json: { page: "party", party: results } });
  });
  await page.goto(link);
  await expect(page.getByRole("link", { name: "BJCP 2021 Beer Style Guidelines" })).toBeVisible();
  await expect(
    page.getByText(
      /^Used with permission\. Copyright 2021, Beer Judge Certification Program, Inc\./u,
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByRole("alert")).toHaveText("Answer at least one question.");
  await bar(page, "Body").getByRole("radio").nth(1).check();
  await page.context().setOffline(true);
  await expect(page.getByText("Connection lost. Try again.")).toBeVisible();
  await page.context().setOffline(false);
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByText("Your answer is in.")).toBeVisible();
  await expect(page.getByText("You can edit your answer")).toBeVisible();
  await expect(page.getByText("The host approved the party result.")).toBeVisible();
  expect(posted).toEqual([
    { id: answerId, body: "clear" },
    { id: answerId, body: "1" },
  ]);
  // These pages never kept a draft.
  expect(await draft(page)).toEqual([]);
});

test("a bar that is cleared says it has no answer, beside the recipe's guess", async ({
  page,
  browser,
}) => {
  const host = await secondDevice(browser);
  const name = "Cleared Bar Bitter";
  const id = await createBeverageFixture(host, { name });
  try {
    const { link } = await startGuestParty(host, id);
    const response = await page.request.get(link);
    const html = await response.text();
    const initial = publicBootstrap(html);
    const { data } = initial;
    if (data.page !== "judging" || !data.party.casual) throw new Error("Expected a tasting.");
    // As it opens to change a saved answer, with the recipe's estimates on.
    const casual = {
      ...data.party.casual,
      bars: data.party.casual.bars.map((one) => ({
        ...one,
        selected: 3 as const,
        shown: 1 as const,
      })),
    };
    const changed = { ...initial, data: { ...data, party: { ...data.party, casual } } };
    await page.route(link, (route) =>
      route.fulfill({
        response,
        body: html.replace(bootstrapJson(initial), () => bootstrapJson(changed)),
      }),
    );
    await page.goto(link);
    const body = bar(page, "Body");
    await expect(body.getByRole("radio").nth(3)).toBeChecked();
    await expect(body.getByText("Not answered")).toBeHidden();
    await body.getByRole("button", { name: "Clear Body" }).click();
    await expect(body.getByText(/^Not answered · .+ \(recipe\)$/u)).toBeVisible();
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a guest votes in Simulation too", async ({ page, browser }) => {
  await signIn(page);
  await enterSimulation(page);
  const phone = await browser.newContext();
  try {
    const id = await createBeverageFixture(page, { name: "Simulated Saison" });
    const { link } = await startGuestParty(page, id);
    const guest = await phone.newPage();
    const errors: string[] = [];
    guest.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await guest.goto(link);
    await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Tasting party");
    await bar(guest, "Body").getByRole("radio").nth(1).check();
    await guest.getByRole("button", { name: "Submit answer" }).click();
    await expect(guest.getByText("Receipt #001")).toBeVisible();
    await guest.getByRole("link", { name: "Return to my evaluation" }).click();
    await expect(guest.getByText("Your tasting is saved.")).toBeVisible();
    expect(await guest.content()).not.toContain("Simulated Saison");
    expect(errors).toEqual([]);
  } finally {
    await phone.close();
    await resetSimulation(page);
  }
});
