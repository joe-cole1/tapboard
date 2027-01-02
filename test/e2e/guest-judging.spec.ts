/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import {
  createBeverageFixture,
  deleteBeverageFixture,
  enterSimulation,
  fillSheet,
  resetSimulation,
  secondDevice,
  signIn,
  startGuestParty,
  submitSheet,
} from "./helpers.ts";

// Guests' scoresheets: what a shared phone, a lost connection or the host does to one.

const JUDGED = {
  structured: "1",
  format: "beer",
  styleId: "20B",
  entryNumber: "042",
  serving: "Draft",
  hostOptOut: "true",
};
const PREFIX = "tapboard-judging:";

const stored = (page: Page) =>
  page.evaluate(
    (prefix) =>
      Object.fromEntries(
        Object.entries(localStorage).filter(([key]) => key.startsWith(prefix)),
      ) as Record<string, string>,
    PREFIX,
  );
const draftKeys = async (page: Page) =>
  Object.keys(await stored(page)).filter((key) => key.startsWith(`${PREFIX}party:`));
const aroma = (page: Page) => page.getByRole("slider", { name: "Aroma score" });
const saved = (page: Page) => page.getByRole("heading", { name: "Your evaluation is saved" });

/** What a guest's page sends, in order. */
function submissions(page: Page): { submissionId: string; expectedRevision: string }[] {
  const sent: { submissionId: string; expectedRevision: string }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/scoring"))
      sent.push(request.postDataJSON() as { submissionId: string; expectedRevision: string });
  });
  return sent;
}

test("a sheet from before the update opens, survives a reload and Back, and is sent once", async ({
  page,
  browser,
  context,
}) => {
  const host = await secondDevice(browser);
  const name = "Older Draft Stout";
  const id = await createBeverageFixture(host, { name });
  try {
    const { link } = await startGuestParty(host, id, JUDGED);
    const sent = submissions(page);
    await page.goto(link);
    await expect(aroma(page)).toHaveAttribute("aria-valuetext", "Unanswered");
    await expect(
      page.getByText(/^Used with permission\. Copyright 2021, Beer Judge/u),
    ).toBeVisible();
    await page.getByLabel("Display name").fill("x");
    const [key] = await draftKeys(page);
    // As `judging.js` stored it: every field by its name, and the submission's ID among them.
    const submissionId = "6b1f2a10-4c55-4a6e-9a3d-0d1c2b3a4f50";
    await page.evaluate(
      ([at, draft, profile]) => {
        localStorage.setItem(at!, draft!);
        localStorage.setItem("tapboard-judging:profile", profile!);
      },
      [
        key!,
        JSON.stringify({
          submissionId,
          displayName: "Pat",
          email: "pat@example.test",
          remember: "1",
          "qualification.Cicerone": "",
          "score.aroma": "0",
          "score.appearance": "",
          "score.flavor": "10",
          "observation.overall": "Started before the update",
        }),
        JSON.stringify({ displayName: "Somebody else", email: "other@example.test" }),
      ],
    );
    const isBack = async () => {
      await expect(page.getByLabel("Display name")).toHaveValue("Pat");
      // A chosen zero and an unanswered score stay different.
      await expect(aroma(page)).toHaveAttribute("aria-valuetext", "0 out of 12");
      await expect(page.getByRole("slider", { name: "Appearance score" })).toHaveAttribute(
        "aria-valuetext",
        "Unanswered",
      );
      await expect(page.getByLabel("Overall feedback")).toHaveValue("Started before the update");
      await expect(page.locator("[data-progress]")).toHaveText("10 / 50 · 2 of 5 scored");
    };
    await page.reload();
    await isBack();
    await page.goto("/");
    await expect(page.locator("main")).toBeVisible();
    await page.goBack();
    await isBack();

    // An unfinished sheet isn't sent.
    await submitSheet(page);
    expect(sent).toHaveLength(0);
    for (const category of ["Appearance", "Mouthfeel"]) {
      const slider = page.getByRole("slider", { name: `${category} score` });
      await slider.focus();
      await page.keyboard.press("Home");
      await expect(slider).toHaveAttribute("aria-valuetext", /^0 out of/u);
    }
    await page.getByRole("button", { name: "Increase Overall Impression" }).click();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Review evaluation" });
    await expect(review).toContainText(
      "Total 11 / 50 · Problematic. The BJCP courtesy minimum is 13.",
    );

    // Two taps send it once, and so does trying again after its answer got lost.
    await page.route("**/scoring", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await route.fetch();
      await route.abort();
    });
    await review.getByRole("button", { name: "Submit evaluation" }).dblclick();
    await expect(page.getByRole("alert")).toHaveText(
      "Connection lost. Your draft is saved on this device.",
    );
    expect(sent).toHaveLength(1);
    await page.unroute("**/scoring");
    // The lost answer had the session in it, which `route.fetch` stored all the same.
    await context.clearCookies({ name: "tapboard_party_session" });
    await page.reload();
    await expect(aroma(page)).toHaveAttribute("aria-valuetext", "0 out of 12");
    await submitSheet(page);
    await expect(saved(page)).toBeVisible();
    await expect(page.getByText("Receipt #001")).toBeVisible();
    expect(sent.map((form) => form.submissionId)).toEqual([submissionId, submissionId]);
    expect(await draftKeys(page)).toEqual([]);
    expect((await stored(page))[`${PREFIX}profile`]).toContain("pat@example.test");
    await host.reload();
    await expect(host.getByText("1 participant", { exact: false })).toBeVisible();
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a cleared judge profile stays gone, and a refused field says what is wrong with it", async ({
  page,
  browser,
}) => {
  const host = await secondDevice(browser);
  const name = "Shared Phone Stout";
  const id = await createBeverageFixture(host, { name });
  const PROFILE = /judge@home|TEST42|Ada/u;
  try {
    const { link } = await startGuestParty(host, id, JUDGED);
    await page.goto(link);
    const judge = page.getByLabel("Display name");
    const email = page.getByLabel("Email (optional)");
    const details = page.getByText("Judge details (optional)", { exact: true });
    await judge.fill("Ada");
    await details.click();
    await email.fill("judge@home");
    await page.getByLabel("BJCP ID (optional)").fill("TEST42");
    await page.getByLabel("Remember my judge profile on this device").check();
    await fillSheet(page, "3");

    // The browser accepts this address and the server doesn't. The folded section opens for it.
    await details.click();
    await expect(email).toBeHidden();
    await submitSheet(page);
    await expect(email).toBeFocused();
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAccessibleDescription("Enter an email address.");
    await email.fill("judge@home.test");
    await judge.fill("   ");
    await submitSheet(page);
    await expect(judge).toBeFocused();
    await expect(judge).toHaveAccessibleDescription("Complete this field.");
    await expect(email).not.toHaveAttribute("aria-invalid");
    await judge.fill("Ada");

    expect(JSON.stringify(await stored(page))).toMatch(PROFILE);
    await page.getByRole("button", { name: "Clear saved judge profile" }).click();
    expect(JSON.stringify(await stored(page))).not.toMatch(PROFILE);
    // What is on screen can still be submitted, and another edit doesn't store it again.
    await expect(email).toHaveValue("judge@home.test");
    await aroma(page).fill("4");
    expect(JSON.stringify(await stored(page))).not.toMatch(PROFILE);
    // Nor does a submission that the server refuses.
    await judge.fill("   ");
    await submitSheet(page);
    await expect(judge).toHaveAccessibleDescription("Complete this field.");
    expect(JSON.stringify(await stored(page))).not.toMatch(PROFILE);
    await judge.fill("");
    await page.reload();
    await expect(aroma(page)).toHaveValue("4");
    await expect(page.getByLabel("Overall feedback")).toHaveValue("Scored 3 throughout");
    await expect(judge).toHaveValue("");
    await expect(email).toHaveValue("");
    await aroma(page).fill("5");
    expect(JSON.stringify(await stored(page))).not.toMatch(PROFILE);
    await expect(page.getByLabel("Remember my judge profile on this device")).not.toBeChecked();
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a sheet stays open while the connection is gone, also where nothing can be stored", async ({
  browser,
}) => {
  const host = await secondDevice(browser);
  const name = "Offline Stout";
  const id = await createBeverageFixture(host, { name });
  const phones = [await browser.newContext(), await browser.newContext()];
  try {
    const { link } = await startGuestParty(host, id, JUDGED);
    await phones[1]!.addInitScript(() => {
      const refuse = () => {
        throw new DOMException("Storage is blocked.", "SecurityError");
      };
      Object.assign(Storage.prototype, { getItem: refuse, setItem: refuse, removeItem: refuse });
    });
    for (const [index, phone] of phones.entries()) {
      const page = await phone.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.goto(link);
      await page.getByLabel("Display name").fill(`Guest ${index + 1}`);
      await fillSheet(page, "3");
      await phone.setOffline(true);
      const isLost =
        "Connection lost. " +
        (index === 0
          ? "Your draft is saved on this device."
          : "Keep this page open. This browser does not store your draft.");
      await expect(page.getByRole("status").filter({ hasText: "Connection lost" })).toBeVisible();
      await submitSheet(page);
      await expect(page.getByRole("alert")).toHaveText(isLost);
      await expect(page.getByRole("alert")).toBeFocused();
      await expect(aroma(page)).toHaveValue("3");
      await phone.setOffline(false);
      await expect(page.getByText("Connection restored. Submit again when ready.")).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
      await submitSheet(page);
      await expect(saved(page)).toBeVisible();
      await expect(page.getByText(`Receipt #00${index + 1}`)).toBeVisible();
      expect(errors).toEqual([]);
    }
  } finally {
    await Promise.all(phones.map((phone) => phone.close()));
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("switching the participant leaves nothing of them on a shared phone, and their link works elsewhere", async ({
  page,
  browser,
}) => {
  const host = await secondDevice(browser);
  const name = "Shared Phone Porter";
  const id = await createBeverageFixture(host, { name });
  const other = await browser.newContext();
  try {
    const { link } = await startGuestParty(host, id, { ...JUDGED, blind: "0" });
    await page.goto(link);
    await page.getByText("Judge details (optional)").click();
    await page.getByLabel("Display name").fill("Ada");
    await page.getByLabel("Email (optional)").fill("ada@example.test");
    await page.getByLabel("Remember my judge profile on this device").check();
    await fillSheet(page, "4");
    await submitSheet(page);
    await expect(saved(page)).toBeVisible();
    const recovery = await page.getByLabel("Private recovery link").inputValue();
    await page.getByRole("link", { name: "Return to my evaluation" }).click();
    await page.getByRole("link", { name: "Edit evaluation" }).click();
    await page.getByLabel("Overall feedback").fill("Something Ada did not send");
    expect(await draftKeys(page)).toHaveLength(1);

    // A switch that fails leaves nothing on the phone either. The open sheet keeps its text.
    await page.route("**/switch", (route) => route.abort());
    await page.getByText("Switch participant", { exact: true }).click();
    await page.getByRole("button", { name: "Confirm participant switch" }).click();
    await expect(page.getByRole("alert")).toHaveText("Connection lost. Try again.");
    expect(await stored(page)).toEqual({});
    await expect(page.getByLabel("Overall feedback")).toHaveValue("Something Ada did not send");
    await page.unroute("**/switch");
    // The server switches, but its answer is lost.
    await page.route("**/switch", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await page.getByRole("button", { name: "Confirm participant switch" }).click();
    await expect(page.getByRole("button", { name: "Confirm participant switch" })).toBeEnabled();
    await expect(page.getByRole("alert")).toHaveText("Connection lost. Try again.");
    await page.unroute("**/switch");
    await page.goto(link);
    await expect(page.getByLabel("Display name")).toHaveValue("");
    await page.getByText("Switch participant", { exact: true }).click();
    await page.getByRole("button", { name: "Confirm participant switch" }).click();
    await expect(page).toHaveURL(/\?switched=1$/u);
    await expect(page.getByLabel("Display name")).toHaveValue("");
    expect(await stored(page)).toEqual({});
    await page.goto("/");
    await page.goBack();
    await expect(page.getByLabel("Display name")).toHaveValue("");
    await expect(page.getByText(/Ada|Scored 4/u)).toHaveCount(0);

    const second = await other.newPage();
    const addresses: string[] = [];
    second.on("request", (request) => addresses.push(request.url()));
    const messages: string[] = [];
    second.on("console", (message) => messages.push(message.text()));
    // The connection fails first. The address has no token by then, but trying again works.
    await second.route("**/party/recover", (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue(),
    );
    await second.goto(recovery);
    await expect(second.getByRole("alert")).toHaveText("Connection lost. Try again.");
    expect(new URL(second.url()).hash).toBe("");
    await second.unroute("**/party/recover");
    await second.getByRole("button", { name: "Try again" }).click();
    await expect(second.getByText("Scored 4 throughout")).toBeVisible();
    await expect(second).toHaveURL(link);
    const token = new URL(recovery).hash.slice(1);
    expect(addresses.concat(messages).filter((text) => text.includes(token))).toEqual([]);
    expect(await stored(second)).toEqual({});
    await second.goBack();
    await expect(second).not.toHaveURL(/recover/u);

    // A link works once per replacement, and a cut-off one says so.
    await second.goto(new URL("/party/recover#short", link).href);
    await expect(second.getByRole("status")).toHaveText(
      "Open the complete recovery link you saved after submitting.",
    );
    await second.goto(new URL(`/party/recover#${"A".repeat(43)}`, link).href);
    await expect(second.getByRole("heading", { name: "Recovery unavailable" })).toBeVisible();
    await second.goto(recovery);
    await expect(second.getByText("Scored 4 throughout")).toBeVisible();
    await second.getByRole("button", { name: "Issue a replacement recovery link" }).click();
    await expect(second.getByLabel("Private recovery link")).not.toHaveValue(recovery);
    await second.reload();
    await expect(second.getByText("Scored 4 throughout")).toBeVisible();
  } finally {
    await other.close();
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a newer revision or closed scoring keeps what a guest is typing", async ({
  page,
  browser,
  context,
}) => {
  const host = await secondDevice(browser);
  const name = "Closing Time Stout";
  const id = await createBeverageFixture(host, { name });
  try {
    const party = await startGuestParty(host, id, { ...JUDGED, blind: "0" });
    const sent = submissions(page);
    await page.goto(party.link);
    await page.getByLabel("Display name").fill("Nell");
    await fillSheet(page, "2");
    await submitSheet(page);
    await page.getByRole("link", { name: "Return to my evaluation" }).click();
    await page.getByRole("link", { name: "Edit evaluation" }).click();
    await page.getByLabel("Overall feedback").fill("Typed in the first tab");

    const tab = await context.newPage();
    await tab.goto(`${party.link}?edit=1`);
    await aroma(tab).fill("5");
    await submitSheet(tab);
    await expect(tab.getByText("Your evaluation is saved.")).toBeVisible();
    await expect(tab).toHaveURL(`${party.link}?section=scoring`);

    // The first tab goes on from the newer revision with its own text, and can then save it.
    await submitSheet(page);
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(page.getByLabel("Overall feedback")).toHaveValue("Typed in the first tab");
    await submitSheet(page);
    await expect(page.getByText("Your evaluation is saved.")).toBeVisible();
    await expect(page.getByText("Typed in the first tab")).toBeVisible();
    expect(sent.map(({ expectedRevision }) => expectedRevision)).toEqual(["0", "1", "2"]);
    expect(new Set(sent.map(({ submissionId }) => submissionId)).size).toBe(3);
    expect(await draftKeys(page)).toEqual([]);

    await page.getByRole("link", { name: "Edit evaluation" }).click();
    await page.getByLabel("Overall feedback").fill("Too late");
    await party.closeScoring();
    await submitSheet(page);
    await expect(page.getByRole("alert")).toHaveText("Scoring has closed. Your draft was kept.");
    await expect(page.getByText("Scoring is closed.")).toBeVisible();
    await expect(aroma(page)).toHaveCount(0);
    expect(Object.values(await stored(page)).join()).toContain("Too late");
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a mead and a cider session credit their own BJCP guidelines", async ({ page, browser }) => {
  const host = await secondDevice(browser);
  const sessions = [
    { format: "mead", styleId: "M4D", guidelines: "BJCP 2026 Mead Style Guidelines", year: 2026 },
    { format: "cider", styleId: "C1A", guidelines: "BJCP 2025 Cider Style Guidelines", year: 2025 },
  ];
  try {
    for (const { format, styleId, guidelines, year } of sessions) {
      const name = `Credited ${format}`;
      const id = await createBeverageFixture(host, { name });
      try {
        const party = await startGuestParty(host, id, { ...JUDGED, format, styleId });
        await page.goto(party.link);
        await expect(page.locator("footer", { hasText: "Style reference" })).toHaveText(
          `Style reference ${guidelines}.Used with permission. Copyright ${year}, Beer Judge ` +
            "Certification Program, Inc. Current guidelines are available at bjcp.org.",
        );
        await expect(page.getByRole("link", { name: guidelines })).toBeVisible();
      } finally {
        await deleteBeverageFixture(host, id, name);
      }
    }
  } finally {
    await host.context().close();
  }
});

test("a batch prints each scoresheet on its own page, and no print opens without access", async ({
  page,
  browser,
}) => {
  const host = await secondDevice(browser);
  const name = "Paper Mead";
  const id = await createBeverageFixture(host, { name });
  try {
    const party = await startGuestParty(host, id, { ...JUDGED, format: "mead", styleId: "M4D" });
    for (const judge of ["Ada", "Ben", "Cleo"]) {
      const phone = await browser.newContext();
      const guest = await phone.newPage();
      await guest.goto(party.link);
      await guest.getByLabel("Display name").fill(judge);
      await expect(guest.getByRole("slider")).toHaveCount(4);
      for (const slider of await guest.getByRole("slider").all()) await slider.fill("3");
      await guest.getByLabel("Overall feedback").fill("Honey");
      await submitSheet(guest);
      await expect(saved(guest)).toBeVisible();
      await phone.close();
    }
    await party.closeScoring();
    await host.reload();
    await host.getByRole("link", { name: "Print all accepted sheets" }).click();
    await expect(host.getByRole("heading", { level: 1 })).toHaveText(
      "BJCP Scoring · Party summary",
    );
    await expect(host.getByRole("heading", { name: "BJCP Scoresheet" })).toHaveCount(3);
    await expect(host.getByText("Range")).toBeVisible();
    // The summary names each part as a mead's scoresheet does, with its points.
    const result = host.getByRole("region", { name: "Judging result" });
    await expect(result.locator("dl > div", { hasText: "Aroma / Bouquet" })).toContainText(
      /3\.00 \/ \d+$/u,
    );
    await host.emulateMedia({ media: "print" });
    await expect(result).toHaveCSS("border-top-color", "rgb(128, 128, 128)");
    await host.emulateMedia({ media: null });
    for (const format of ["Letter", "A4"]) {
      const pdf = (await host.pdf({ format })).toString("latin1");
      expect(pdf.match(/\/Type\s*\/Page\b/gu)).toHaveLength(4);
    }

    const refused = await page.goto(`${party.link}/print`);
    expect(refused!.status()).toBe(404);
    await expect(page.getByRole("alert")).toHaveText("This evaluation is unavailable.");
    await expect(page.getByText("Ada")).toHaveCount(0);
  } finally {
    await deleteBeverageFixture(host, id, name);
    await host.context().close();
  }
});

test("a guest judges in Simulation too, and a page from there is not one of Live", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await enterSimulation(page);
  const phone = await browser.newContext();
  try {
    const name = "Simulated Stout";
    const id = await createBeverageFixture(page, { name });
    const { link } = await startGuestParty(page, id, JUDGED);
    const guest = await phone.newPage();
    const errors: string[] = [];
    guest.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const answers: Promise<string>[] = [];
    guest.on("response", (response) => {
      if (response.url().includes("/party/")) answers.push(response.text());
    });
    await guest.goto(link);
    await expect(guest.getByRole("heading", { name: "BJCP judging" })).toBeVisible();
    await expect(guest.getByText("Simulation", { exact: false }).first()).toBeVisible();
    await guest.getByLabel("Display name").fill("Sim Sam");
    await guest.getByText("Judge details (optional)").click();
    await guest.getByLabel("Email (optional)").fill("sam@example.test");
    await fillSheet(guest, "1");
    await submitSheet(guest);
    await expect(saved(guest)).toBeVisible();
    // Neither the page, its data, its title nor any answer names the drink or the email.
    await guest.getByRole("link", { name: "Return to my evaluation" }).click();
    await expect(guest.getByText("Scored 1 throughout")).toBeVisible();
    const seen = (await Promise.all(answers)).join() + (await guest.content());
    expect(seen).not.toMatch(/Simulated Stout|sam@example/u);
    await guest.getByRole("link", { name: "Print my evaluation" }).click();
    await expect(guest.getByRole("heading", { name: "BJCP Scoresheet" })).toBeVisible();
    const banner = guest.getByRole("note", { name: "Simulation mode" });
    await expect(banner).toBeVisible();
    await guest.emulateMedia({ media: "print" });
    await expect(banner).toBeHidden();
    await expect(guest.getByText("Scored 1 throughout")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await phone.close();
    await resetSimulation(page);
  }
});
