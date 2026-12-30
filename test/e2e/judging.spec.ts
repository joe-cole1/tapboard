/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { publicBootstrap } from "../fixtures/public-bootstrap.ts";

async function signIn(page: Page) {
  await page.goto("/admin/login");
  await page.getByRole("textbox", { name: "Admin PIN" }).fill("1234");
  await expect(page).toHaveURL(/\/admin\/overview$/u);
}

test("blind scoring, independent publication, lost first response and shared-device recovery", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Browser fixture needs a base URL.");
  const host = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  const first = await browser.newContext({
    baseURL,
    viewport: { width: 360, height: 820 },
    hasTouch: true,
    isMobile: true,
  });
  const second = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const third = await browser.newContext({ baseURL, viewport: { width: 430, height: 900 } });
  const admin = await host.newPage();
  try {
    await signIn(admin);
    await admin.goto("/admin/tastings");
    const form = admin
      .locator("form")
      .filter({ has: admin.getByRole("button", { name: "Start party" }) });
    const option = form.locator("option").filter({ hasText: "E2E Pale Ale" }).first();
    await form.getByLabel("Beverage").selectOption((await option.getAttribute("value")) ?? "");
    await form.getByRole("button", { name: "Start party" }).click();
    await admin.getByRole("checkbox", { name: "BJCP Scoring" }).check();
    await admin.getByRole("button", { name: "Configure scoring" }).click();
    await admin.getByLabel("Judging style").selectOption("18B");
    await admin.getByRole("button", { name: "Set judging style" }).click();
    const setup = admin.locator('form[method="post"][action="/admin/tasting-parties"]').first();
    await setup.getByLabel("I am not judging this party").check();
    await setup.getByLabel("Entry number").fill("048");
    await setup.getByRole("button", { name: "Start party" }).click();
    const share = await admin.getByLabel("Guest link").inputValue();
    const management = new URL(admin.url()).pathname;
    const guestPath = new URL(share).pathname;
    await admin.getByRole("link", { name: "Judging and participant access" }).click();

    const guestA = await first.newPage();
    const guestB = await second.newPage();
    const transferable = await third.newPage();
    for (const [page, name] of [
      [guestA, "Cooper"],
      [guestB, "Val"],
      [transferable, "Kim"],
    ] as const) {
      await page.goto(share);
      await expect(page.getByRole("heading", { name: "Tasting party", exact: true })).toBeVisible();
      expect(await page.content()).not.toContain("E2E Pale Ale");
      await expect(page.getByRole("link", { name: /18B · American Pale Ale/u })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        page.viewportSize()!.width,
      );
      await page.getByLabel("Display name").fill(name);
      const aroma = page.getByRole("slider", { name: "Aroma score" });
      if (name === "Cooper") {
        await aroma.scrollIntoViewIfNeeded();
        const box = (await aroma.boundingBox())!;
        const cdp = await first.newCDPSession(page);
        const y = box.y + box.height / 2;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: box.x + 8, y }],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: box.x + box.width * 0.7, y }],
        });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(aroma).toHaveAttribute("aria-valuetext", /^[7-9] out of 12$/u);
        await cdp.detach();
      }
      await aroma.fill("8");
      await page.getByRole("slider", { name: "Appearance score" }).fill("3");
      await page.getByRole("slider", { name: "Flavor score" }).fill(name === "Val" ? "13" : "20");
      await page.getByRole("slider", { name: "Mouthfeel score" }).fill("4");
      await page.getByRole("slider", { name: "Overall Impression score" }).fill("7");
      await page.getByLabel("Overall feedback").fill("Balanced finish.");
      if (name === "Cooper")
        await page.screenshot({ path: testInfo.outputPath("blind-beer-360.png"), fullPage: true });
    }
    for (const page of [guestA, guestB]) {
      await page.getByRole("button", { name: "Submit evaluation", exact: true }).first().click();
      await expect(page.getByRole("heading", { name: "Your evaluation is saved" })).toBeVisible();
    }
    const recovery = await guestA.getByLabel("Private recovery link").inputValue();
    const oldSession = (await first.cookies(share)).find(
      (cookie) => cookie.name === "tapboard_party_session",
    )?.value;
    expect(oldSession).toBeTruthy();
    await guestA.getByRole("link", { name: "Return to tasting" }).click();
    await expect(guestA.getByText("Balanced finish.")).toBeVisible();

    // API request commits with the third browser's proof. Discard Set-Cookie and the body,
    // then race two exact replays through independent requests with the original cookie.
    const cookie = (await third.cookies(share)).find(
      (item) => item.name === "tapboard_party_browser",
    )!;
    const formBody = new URLSearchParams({
      operation: "structured",
      submissionId: randomUUID(),
      expectedRevision: "0",
      displayName: "Kim",
      "score.aroma": "8",
      "score.appearance": "3",
      "score.flavor": "20",
      "score.mouthfeel": "4",
      "score.overall": "7",
      "observation.overall": "Balanced finish.",
    });
    const send = (browserProof: string) =>
      fetch(baseURL + guestPath + "/scoring", {
        method: "POST",
        headers: {
          origin: baseURL,
          "content-type": "application/x-www-form-urlencoded",
          cookie: "tapboard_party_browser=" + browserProof,
        },
        body: formBody,
      });
    const dropped = await send(cookie.value);
    expect(dropped.status).toBe(200);
    await dropped.body?.cancel();
    const replays = await Promise.all([send(cookie.value), send(cookie.value)]);
    const replacementLinks = new Set<string>();
    for (const response of replays) {
      expect(response.status).toBe(200);
      const page = publicBootstrap(await response.text()).data;
      expect(page.page).toBe("recovery");
      if (page.page !== "recovery") throw new Error("Expected an authorized recovery response.");
      expect(page.party.receipt).toBe("003");
      if (page.party.recoveryLink) replacementLinks.add(page.party.recoveryLink);
    }
    expect(replacementLinks.size).toBe(1);
    const denied = await send("A".repeat(43));
    expect(denied.status).toBe(409);
    await admin.reload();
    await expect(admin.getByText("3 participants", { exact: false })).toBeVisible();
    const exclude = admin.getByRole("link", { name: "Exclude evaluation" }).last();
    await exclude.click();
    await admin.getByLabel("Private reason").fill("Test fixture");
    await admin.getByRole("checkbox", { name: "Confirm exclusion" }).check();
    await admin.getByRole("button", { name: "Exclude evaluation" }).click();
    await admin.getByRole("button", { name: "Close BJCP scoring" }).click();
    await expect(admin.getByRole("button", { name: "Start discussion round" })).toHaveCount(0);
    expect((await guestA.request.get(guestPath + "/discussion")).status()).toBe(404);
    expect((await host.request.get("/api" + management + "/discussion")).status()).toBe(404);
    while (await admin.getByRole("button", { name: "Approve sheet", exact: true }).count())
      await admin.getByRole("button", { name: "Approve sheet", exact: true }).first().click();
    await guestA.reload();
    await expect(guestA.getByText("Waiting for the host", { exact: false })).toBeVisible();
    await admin
      .getByRole("checkbox", {
        name: "Publish this snapshot of the approved sheets to eligible guests.",
      })
      .check();
    await admin.getByRole("button", { name: "Publish party results" }).click();
    await expect(admin.getByText("Party results publication 1", { exact: false })).toBeVisible();
    await guestA.reload();
    await expect(guestA.getByRole("heading", { name: "Tasting party", exact: true })).toBeVisible();
    await expect(guestA.getByText("Waiting for the host", { exact: false })).toHaveCount(0);
    await admin.goto(management);
    await admin.getByRole("button", { name: "End voting" }).click();
    await guestA.reload();
    await expect(guestA.getByRole("heading", { name: "E2E Pale Ale", exact: true })).toBeVisible();

    await admin.goto(management + "/judging");
    await admin.getByRole("link", { name: "Restore evaluation" }).click();
    await admin.getByRole("checkbox", { name: "Confirm restoration" }).check();
    await admin.getByRole("button", { name: "Restore evaluation" }).click();
    await admin.getByRole("button", { name: "Approve sheet", exact: true }).click();
    await admin
      .getByRole("checkbox", {
        name: "Publish this snapshot of the approved sheets to eligible guests.",
      })
      .check();
    await admin.getByRole("button", { name: "Republish party results" }).click();
    await admin.getByRole("link", { name: "Preview Story score" }).click();
    await admin.getByRole("checkbox", { name: "Publish this score for the beverage." }).check();
    await admin.getByRole("button", { name: "Publish score to Story" }).click();
    await expect(admin.getByText("This party supplies the published Story score.")).toBeVisible();

    await admin.getByRole("link", { name: "Exclude evaluation" }).last().click();
    await expect(admin.getByText("The public Story score will be removed.")).toBeVisible();
    await admin.getByLabel("Private reason").fill("Test moderation preview");
    await admin.getByRole("checkbox", { name: "Confirm exclusion" }).check();
    await admin.getByRole("button", { name: "Exclude evaluation" }).click();
    await admin.getByRole("link", { name: "Restore evaluation" }).click();
    await expect(admin.getByText("The public Story score will return.")).toBeVisible();
    await admin.getByRole("checkbox", { name: "Confirm restoration" }).check();
    await admin.getByRole("button", { name: "Restore evaluation" }).click();
    await expect(admin.getByText("This party supplies the published Story score.")).toBeVisible();
    await guestA.reload();
    await expect(guestA.getByRole("region", { name: "Judging result" })).toContainText(
      "3 accepted sheets",
    );

    await guestA.getByText("Switch participant", { exact: true }).click();
    await guestA.getByRole("button", { name: "Confirm participant switch" }).click();
    await expect(guestA.getByText("Balanced finish.")).toHaveCount(0);
    await guestA.goBack();
    await expect(guestA.getByText("Balanced finish.")).toHaveCount(0);
    await transferable.goto(recovery);
    await expect(transferable.getByText("Balanced finish.")).toBeVisible();
    await expect(transferable).toHaveURL(new RegExp(guestPath + "$", "u"));
    await transferable.getByRole("link", { name: "Print my evaluation" }).click();
    await expect(transferable.getByRole("heading", { name: "BJCP Scoresheet" })).toBeVisible();
    expect(await transferable.evaluate(() => document.documentElement.scrollWidth)).toBe(430);
    await transferable.emulateMedia({ media: "print" });
    await transferable.pdf({ path: testInfo.outputPath("guest-print-a4.pdf"), format: "A4" });
    await transferable.pdf({
      path: testInfo.outputPath("guest-print-letter.pdf"),
      format: "Letter",
    });
  } finally {
    await Promise.all([host.close(), first.close(), second.close(), third.close()]);
  }
});

test("solo beer, mead and cider scoresheets fit mobile and tablet and print in light mode", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Browser fixture needs a base URL.");
  const context = await browser.newContext({ baseURL, viewport: { width: 768, height: 960 } });
  const page = await context.newPage();
  try {
    await signIn(page);
    await page.goto("/admin/tastings/solo");
    const beverageId = await page
      .locator('select[name="beverage"] option')
      .filter({ hasText: "E2E Pale Ale" })
      .first()
      .getAttribute("value");
    expect(beverageId).toBeTruthy();
    for (const [format, style, width, categories] of [
      ["beer", "18B", 360, 5],
      ["mead", "M4D", 390, 4],
      ["cider", "C4C", 768, 4],
    ] as const) {
      await page.setViewportSize({ width, height: 880 });
      await page.goto(
        "/admin/tastings/solo/start?" +
          new URLSearchParams({ beverage: beverageId!, format, styleId: style }).toString(),
      );
      await page.getByRole("button", { name: "Start evaluation" }).click();
      await expect(page.locator("[data-score]")).toHaveCount(categories);
      await expect(
        page.getByRole("slider", { name: /^Aroma(?: \/ Bouquet)? score$/u }),
      ).toHaveAttribute("aria-valuetext", "Unanswered");
      await page.getByLabel("Display name").fill("Solo Judge");
      await page.getByText("Judge details (optional)", { exact: true }).click();
      await page.getByLabel("BJCP ID").fill("TEST42");
      await page.getByLabel("Email (optional)").fill("print-test@example.test");
      await page.getByRole("button", { name: "Decrease Aroma" }).click();
      await expect(
        page.getByRole("slider", { name: /^Aroma(?: \/ Bouquet)? score$/u }),
      ).toHaveAttribute("aria-valuetext", /0 out of/u);
      for (const input of await page.getByRole("slider").all()) await input.fill("1");
      await page.getByLabel("Overall feedback").fill("Clear and balanced.");
      await expect(page.locator("[data-progress]")).toContainText(categories + " of " + categories);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({
        path: testInfo.outputPath("solo-" + format + "-" + width + ".png"),
        fullPage: true,
      });
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await expect(page.getByRole("dialog")).toContainText("courtesy minimum");
      await page.getByRole("dialog").getByRole("button", { name: "Submit evaluation" }).click();
      await expect(page.getByRole("link", { name: "Print evaluation" })).toBeVisible();
      await page.getByRole("link", { name: "Print evaluation" }).click();
      await expect(page.getByRole("heading", { name: "BJCP Scoresheet" })).toBeVisible();
      expect(await page.content()).not.toContain("print-test@example.test");
      expect(await page.content()).not.toContain("TEST42");
      await page.getByRole("checkbox", { name: "Include judge email" }).check();
      await page.getByRole("button", { name: "Apply print options" }).click();
      await expect(page.getByText("print-test@example.test", { exact: false })).toBeVisible();
      await page.emulateMedia({ media: "print", colorScheme: "dark" });
      await expect(page.getByRole("button", { name: "Apply print options" })).toBeHidden();
      expect(
        await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor),
      ).toBe("rgb(255, 255, 255)");
      await page.emulateMedia({ media: "screen" });
    }
  } finally {
    await context.close();
  }
});
