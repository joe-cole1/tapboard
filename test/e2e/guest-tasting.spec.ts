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

// Guests' answers: the words, the drafts, and what a lost connection or the host does to one.

const word = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: new RegExp(`^${name}`, "iu") });
const bar = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const draft = (page: Page) =>
  page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key.startsWith("tapboard-judging:party:"))
      .map(([key, value]) => ({ key, values: JSON.parse(value as string) as object })),
  );

test("an answer takes three words at most, keeps a v3.0.0 draft and is sent once", async ({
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
    const fourth = body.getByRole("radio").nth(3);
    await fourth.check();
    await expect(page.getByText("1 of 6 bars")).toBeVisible();
    // Choosing it again clears the bar, by touch and by keyboard.
    await fourth.click({ force: true });
    await expect(body.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(fourth).toBeFocused();
    await expect(body.getByText("Tap a step")).toBeVisible();
    await page.keyboard.press("Space");
    await expect(fourth).toBeChecked();
    await page.keyboard.press("Space");
    await expect(fourth).not.toBeChecked();

    // As v3.0.0 stored it: a list of the checked values under each name, at the same key.
    const [now] = await draft(page);
    expect(now!.key).toMatch(
      new RegExp(`:party:${new URL(party.link).pathname.split("/")[2]!}:.*:casual$`, "u"),
    );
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
    const submit = page.getByRole("button", { name: "Submit", exact: true });
    await submit.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Connection lost. Your draft is saved on this device.",
    );
    await context.setOffline(false);
    await expect(page.getByRole("status")).toHaveText(
      "Connection restored. Submit again when ready.",
    );
    await submit.dblclick();
    await expect(page.getByText("Your answer is in.")).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(sent.map((form) => form.id)).toEqual([submissionId, submissionId]);
    expect(await draft(page)).toEqual([]);

    const change = page.getByRole("link", { name: "Change my answer" });
    await change.click();
    await expect(body.getByRole("radio").nth(2)).toBeChecked();
    await body.getByRole("radio").nth(4).check();
    const save = page.getByRole("button", { name: "Save changes" });
    await save.click();
    await expect(page.getByText("You: Full")).toBeVisible();
    await expect(page).toHaveURL(`${party.link}?beer=1`);
    await change.click();
    await body.getByRole("radio").nth(0).check();
    await party.end();
    await save.click();
    await expect(page.getByRole("alert")).toHaveText(
      "The host has closed voting. Your draft was kept.",
    );
    await expect(save).toHaveCount(0);
    // What was saved stays, and so does the text that came too late.
    await expect(page.getByText("You: Full")).toBeVisible();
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
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Answer at least one question.");
  await bar(page, "Body").getByRole("radio").nth(1).check();
  await page.context().setOffline(true);
  await expect(page.getByText("Connection lost. Try again.")).toBeVisible();
  await page.context().setOffline(false);
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByText("Your answer is in.")).toBeVisible();
  await expect(page.getByText("You can change it until the host ends the tasting.")).toBeVisible();
  await expect(page.getByText("The result is in.")).toBeVisible();
  expect(posted).toEqual([
    { id: answerId, body: "clear" },
    { id: answerId, body: "1" },
  ]);
  // These pages never kept a draft.
  expect(await draft(page)).toEqual([]);
});

test("a recipe hint is named, and stays when the bar is cleared", async ({ page, browser }) => {
  const host = await secondDevice(browser);
  const name = "Hinted Bar Bitter";
  const id = await createBeverageFixture(host, { name });
  try {
    const { link } = await startGuestParty(host, id);
    const response = await page.request.get(link);
    const html = await response.text();
    const initial = publicBootstrap(html);
    const { data } = initial;
    if (data.page !== "tasting" || !data.party.form) throw new Error("Expected a tasting.");
    // As it opens to change a saved answer, with the recipe's hints on.
    const form = {
      ...data.party.form,
      bars: data.party.form.bars.map((one) => ({
        ...one,
        selected: 3 as const,
        shown: 1 as const,
      })),
    };
    const changed = { ...initial, data: { ...data, party: { ...data.party, form } } };
    await page.route(link, (route) =>
      route.fulfill({
        response,
        body: html.replace(bootstrapJson(initial), () => bootstrapJson(changed)),
      }),
    );
    await page.goto(link);
    const body = bar(page, "Body");
    await expect(page.getByText("Recipe hint", { exact: true })).toBeVisible();
    await expect(body.getByRole("radio", { name: "Medium-full" })).toBeChecked();
    await body.getByRole("radio", { name: "Medium-full" }).click({ force: true });
    await expect(body.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(body.getByRole("radio", { name: "Light (recipe hint)" })).toBeVisible();
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("one link leads through four beers, each with its own answer, up to one saved result", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const host = await secondDevice(browser);
  const names = [
    "First Festbier",
    "Second Stout with a Name That Is Long",
    "Third Tripel",
    "Fourth",
  ];
  const ids: string[] = [];
  for (const name of names) ids.push(await createBeverageFixture(host, { name }));
  try {
    const { link } = await startGuestParty(host, ids, { identity: "1", group: "1" });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(link);
    const heading = page.getByRole("heading", { level: 1 });
    const beers = page.getByRole("navigation", { name: "Beers of this tasting" });
    const submit = page.getByRole("button", { name: "Submit", exact: true });
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    await expect(beers.getByRole("link")).toHaveCount(4);
    for (const [index, name] of names.slice(0, 3).entries()) {
      await expect(heading).toHaveText(name);
      await fits();
      await bar(page, "Body").getByRole("radio").nth(index).check();
      await submit.click();
      await expect(page.getByText("Your answer is in.")).toBeVisible();
      await expect(page.getByText("1 guest has answered.")).toBeVisible();
      await fits();
      await page.getByRole("link", { name: `Next beer: ${names[index + 1]!}` }).click();
    }
    await expect(heading).toHaveText(names[3]!);
    await expect(beers.getByText("✓ Done")).toHaveCount(3);

    // Each beer keeps a draft of its own, also while the guest looks at another one.
    await bar(page, "Body").getByRole("radio").nth(4).check();
    await beers.getByRole("link").first().click();
    await expect(heading).toHaveText(names[0]!);
    await beers.getByRole("link").last().click();
    await expect(bar(page, "Body").getByRole("radio").nth(4)).toBeChecked();

    // Passing the phone on starts fresh.
    await beers.getByRole("link").first().click();
    await page.getByRole("button", { name: "New participant" }).click();
    await expect(heading).toHaveText(names[0]!);
    await expect(beers.getByText("✓ Done")).toHaveCount(0);
    await bar(page, "Body").getByRole("radio").nth(2).check();
    await submit.click();
    await expect(page.getByText("2 guests have answered.")).toBeVisible();

    // The host keeps three of them.
    await host.reload();
    await host.getByRole("button", { name: "End tasting" }).click();
    await expect(host.getByText("Nobody answered, so there is nothing to save.")).toBeVisible();
    await host.getByRole("button", { name: `Leave out ${names[1]!}` }).click();
    await expect(host.getByText("Saves 2 beers")).toBeVisible();
    await host.getByRole("button", { name: "Save result" }).click();
    await expect(host.getByRole("link", { name: /^Open tasting of/u })).toHaveCount(2);
    await expect(page.getByText("The result is in.")).toBeVisible({ timeout: 15_000 });
    await page.getByText("All answers of the group", { exact: true }).click();
    await expect(page.getByText("Body: 1 Very light, 1 Medium")).toBeVisible();
    await fits();
  } finally {
    for (const [index, id] of ids.entries()) await deleteBeverageFixture(host, id, names[index]!);
    await host.context().close();
  }
});

test("eight beers never scroll sideways, on a phone or on the big screen", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const host = await secondDevice(browser);
  const names = Array.from({ length: 8 }, (_, index) => `Unusually_Long_Name_${index}_of_a_Beer`);
  const ids: string[] = [];
  for (const name of names) ids.push(await createBeverageFixture(host, { name }));
  try {
    const { link } = await startGuestParty(host, ids, { identity: "1" });
    const check = async (on: Page, widths: readonly number[], where: string) => {
      for (const width of widths) {
        await on.setViewportSize({ width, height: 800 });
        const overflow = await on.evaluate(() => {
          const wide = [...document.querySelectorAll("nav, ul, .taste-bars, .tasting-rows")].filter(
            (node) => node.scrollWidth > node.clientWidth + 1,
          );
          return [
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
            ...wide.map((node) => node.className),
          ];
        });
        expect(overflow, `${where} at ${width}px`).toEqual([0]);
      }
    };
    await page.goto(link);
    const beers = page.getByRole("navigation", { name: "Beers of this tasting" });
    await expect(beers.getByRole("link")).toHaveCount(8);
    // Five to a row, and nothing to scroll to.
    await page.setViewportSize({ width: 360, height: 800 });
    const tops = await beers
      .getByRole("link")
      .evaluateAll((links) => links.map((one) => Math.round(one.getBoundingClientRect().top)));
    expect(tops.filter((top) => top === tops[0])).toHaveLength(5);
    await check(page, [360, 768, 1280], "the guest's page");
    await expect(host.getByRole("heading", { name: "Answers so far" })).toBeVisible();
    await check(host, [360, 768, 1280], "the host's page");
    await host.getByRole("link", { name: "Open big screen" }).click();
    await expect(
      host.getByRole("navigation", { name: "Beers of this tasting" }).getByRole("link"),
    ).toHaveCount(8);
    await check(host, [360, 768, 1280, 1920], "the big screen");
    await host.goto("/admin/tastings");
    await expect(host.getByRole("link", { name: /^Open Unusually/u })).toBeVisible();
    await check(host, [360, 768, 1280], "the list");
  } finally {
    for (const [index, id] of ids.entries()) await deleteBeverageFixture(host, id, names[index]!);
    await host.context().close();
  }
});

test("a guest answers in Simulation too", async ({ page, browser }) => {
  await signIn(page);
  await enterSimulation(page);
  const phone = await browser.newContext();
  try {
    const id = await createBeverageFixture(page, { name: "Simulated Saison" });
    const { link } = await startGuestParty(page, id, { identity: "0" });
    const guest = await phone.newPage();
    const errors: string[] = [];
    guest.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await guest.goto(link);
    await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Beer 1");
    await bar(guest, "Body").getByRole("radio").nth(1).check();
    await guest.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(guest.getByText("Your answer is in.")).toBeVisible();
    expect(await guest.content()).not.toContain("Simulated Saison");
    expect(errors).toEqual([]);
  } finally {
    await phone.close();
    await resetSimulation(page);
  }
});

test("a guest whose browser keeps no cookies keeps what they chose", async ({ browser }) => {
  const host = await secondDevice(browser);
  const name = "Cookieless Kölsch";
  const id = await createBeverageFixture(host, { name });
  const guest = await browser.newContext();
  try {
    const party = await startGuestParty(host, id);
    const page = await guest.newPage();
    await page.clock.install();
    await page.goto(party.link);
    const third = bar(page, "Body").getByRole("radio").nth(2);
    await third.check();
    const keyOf = async () => (await draft(page)).map(({ key }) => key);
    const before = await keyOf();
    for (let update = 0; update < 2; update += 1) {
      await guest.clearCookies();
      const answered = page.waitForResponse(`${party.link}?*`);
      await page.clock.runFor(5_000);
      expect((await answered).status()).toBe(200);
      await page.clock.runFor(100);
    }
    await expect(third).toBeChecked();
    // Each update named another draft, or this test wouldn't show anything.
    await bar(page, "Body").getByRole("radio").nth(3).check();
    expect(await keyOf()).not.toEqual(before);
  } finally {
    await guest.close();
    await deleteBeverageFixture(host, id, name);
  }
});
