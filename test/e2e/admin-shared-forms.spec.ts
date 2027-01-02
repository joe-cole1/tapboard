/// <reference lib="dom" />

import { devices, expect, test, type Page } from "@playwright/test";
import type { BeverageListView } from "../../src/shared/web/admin-beverages.ts";
import {
  adminMutationHeaders,
  createBeverageFixture,
  createTapFixture,
  deleteBeverageFixture,
  logOut,
  retireTapFixture,
  signIn,
} from "./helpers.ts";

async function savedNotes(page: Page, id: string): Promise<unknown> {
  const response = await page.request.get(`/api/admin/taps/${id}`);
  return ((await response.json()) as { tap: { notes: unknown } }).tap.notes;
}

const notesOf = (page: Page) => page.getByRole("textbox", { name: "Notes", exact: true });

test("Undo takes back the last save, and goes away after a new edit or another device's change", async ({
  page,
}) => {
  await signIn(page);
  const auth = await adminMutationHeaders(page);
  const id = await createTapFixture(page, 9171);
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const notes = notesOf(page);
    const undo = page.getByRole("button", { name: "Undo" });
    await notes.fill("First");
    await notes.blur();
    await expect(undo).toBeVisible();
    await notes.pressSequentially(" and more");
    await expect(undo).toHaveCount(0);
    await notes.blur();
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(notes).toHaveValue("First");
    await expect.poll(() => savedNotes(page, id)).toBe("First");

    await notes.fill("Second");
    await notes.blur();
    await expect(undo).toBeVisible();
    const patched = await page.request.patch(`/api/admin/taps/${id}`, {
      headers: auth,
      data: { gasType: "Nitro" },
    });
    expect(patched.ok(), await patched.text()).toBe(true);
    await expect(page.getByLabel("Gas type")).toHaveValue("Nitro");
    await expect(undo).toHaveCount(0);
    expect(await savedNotes(page, id)).toBe("Second");
  } finally {
    await retireTapFixture(page, id);
  }
});

test("Undo also takes back a Tap number, and is offered for eight seconds", async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  const id = await createTapFixture(page, 9172);
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const number = page.getByLabel("Tap number");
    const undo = page.getByRole("button", { name: "Undo" });
    await expect(number).toHaveValue("9172");
    await number.fill("9173");
    // Leaving the number saves it, which turns this off again, maybe before check() could look.
    await page.getByRole("switch", { name: /update my devices/u }).click();
    await number.blur();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("9173");
    await undo.click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("9172");
    await expect(undo).toBeVisible();
    await page.clock.runFor(8_500);
    await expect(undo).toHaveCount(0);
  } finally {
    await retireTapFixture(page, id);
  }
});

test("the server's answer stands beside its field, and Save shows only while a save waits", async ({
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9174);
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const gas = page.getByLabel("Gas type");
    const save = page.getByRole("button", { name: "Save Tap details" });
    await expect(gas).toBeVisible();
    await expect(save).toBeHidden();
    await gas.evaluate((input: HTMLInputElement) => input.removeAttribute("maxlength"));
    await gas.fill("x".repeat(80));
    await gas.blur();
    await expect(gas).toHaveAttribute("aria-invalid", "true");
    await expect(gas).toHaveAccessibleDescription("This must not exceed 64 characters.");
    await expect(gas).toHaveAccessibleName("Gas type");
    await expect(save).toBeVisible();
    await gas.fill("Beer gas");
    await gas.blur();
    await expect(save).toBeHidden();
    await expect(gas).not.toHaveAttribute("aria-invalid");
    await expect(gas).not.toHaveAccessibleDescription(/./u);
  } finally {
    await retireTapFixture(page, id);
  }
});

/** Holds the first save until `release`, and lists the notes that each save sent. */
async function holdFirstSave(page: Page, id: string) {
  const held = Promise.withResolvers<void>();
  const sent: string[] = [];
  await page.route(`**/api/admin/taps/${id}/actions/*`, async (route) => {
    sent.push((route.request().postDataJSON() as { notes: string }).notes);
    if (sent.length === 1) await held.promise;
    await route.continue();
  });
  return { sent, release: held.resolve };
}

test("an edit that returns to what is being saved sends nothing more", async ({ page }) => {
  await signIn(page);
  const id = await createTapFixture(page, 9197);
  const { sent, release } = await holdFirstSave(page, id);
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const notes = notesOf(page);
    for (const text of ["On its way", "Something else", "On its way"]) {
      await notes.fill(text);
      await notes.blur();
      await expect.poll(() => sent).toEqual(["On its way"]);
    }
    release();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(sent).toEqual(["On its way"]);
    await expect(notes).toHaveValue("On its way");
    expect(await savedNotes(page, id)).toBe("On its way");
  } finally {
    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, id);
  }
});

test("a correction typed behind a refused save is saved, and Undo skips what was refused", async ({
  page,
}) => {
  await signIn(page);
  const id = await createTapFixture(page, 9198);
  const { sent, release } = await holdFirstSave(page, id);
  const tooLong = "x".repeat(5_000);
  try {
    await page.goto(`/admin/taps/${id}/identity`);
    const notes = notesOf(page);
    const undo = page.getByRole("button", { name: "Undo" });
    await expect(notes).toBeVisible();
    await notes.evaluate((area: HTMLTextAreaElement) => area.removeAttribute("maxlength"));
    await notes.fill(tooLong);
    await notes.blur();
    await expect.poll(() => sent.length).toBe(1);
    await notes.fill("Corrected");
    await notes.blur();
    release();
    await expect.poll(() => savedNotes(page, id)).toBe("Corrected");
    expect(sent).toEqual([tooLong, "Corrected"]);
    await expect(undo).toBeVisible();
    await expect(notes).not.toHaveAttribute("aria-invalid");

    // A save that is refused offers no Undo, and the next one goes back to what was saved.
    await notes.fill(tooLong);
    await notes.blur();
    await expect(notes).toHaveAttribute("aria-invalid", "true");
    await expect(undo).toHaveCount(0);
    await notes.fill("Next");
    await notes.blur();
    await expect.poll(() => savedNotes(page, id)).toBe("Next");
    await undo.click();
    await expect(notes).toHaveValue("Corrected");
    await expect.poll(() => savedNotes(page, id)).toBe("Corrected");
  } finally {
    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, id);
  }
});

test("a refused Add Tap keeps what was typed and moves to the field", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/taps/new");
  const length = page.getByLabel(/^Line length/u);
  await page.getByLabel("Name", { exact: true }).fill('Left "one"');
  await page.getByLabel("On the display").selectOption("false");
  await page.getByLabel("Notes").fill("By the window");
  await length.evaluate((input: HTMLInputElement) => input.removeAttribute("min"));
  await length.fill("-3.5");
  await page.getByRole("button", { name: "Add Tap" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(length).toBeFocused();
  await expect(length).toHaveValue("-3.5");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue('Left "one"');
  await expect(page.getByLabel("On the display")).toHaveValue("false");
  await expect(page.getByLabel("Notes")).toHaveValue("By the window");
});

test("leaving asks about an unsaved edit, and never about a saved one", async ({ page }) => {
  await signIn(page);
  const id = await createTapFixture(page, 9175);
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.type() === "beforeunload" ? "beforeunload" : dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  try {
    await page.goto("/admin/taps");
    await page.getByRole("link", { name: "Add Tap" }).click();
    const name = page.getByLabel("Name", { exact: true });
    await name.fill("Half-typed");
    await page.getByRole("link", { name: "Cancel" }).click();
    expect(asked).toEqual(["Leave without saving?"]);
    await expect(name).toHaveValue("Half-typed");
    await page.goBack();
    await expect.poll(() => asked.length).toBe(2);
    await expect(page).toHaveURL(/\/admin\/taps\/new$/u);
    await expect(name).toHaveValue("Half-typed");
    await page
      .getByRole("link", { name: "Return to site" })
      .or(page.locator(".admin-brand"))
      .click();
    await expect.poll(() => asked.at(-1)).toBe("beforeunload");
    await expect(name).toHaveValue("Half-typed");
    answer = true;
    await page.goBack();
    await expect(page.getByRole("table", { name: "Taps" })).toBeVisible();

    asked.length = 0;
    await page.goto(`/admin/taps/${id}/identity`);
    const notes = notesOf(page);
    await notes.fill("Saves itself");
    // Leaving the field starts the save, so the link has nothing to ask about.
    await page.getByRole("link", { name: "Maintenance", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Line maintenance" })).toBeVisible();
    expect(asked).toEqual([]);
    await expect.poll(() => savedNotes(page, id)).toBe("Saves itself");

    // An invalid value can't save itself, so it is asked about.
    await page.getByRole("link", { name: "Identity", exact: true }).click();
    await page.getByLabel(/^Line length/u).fill("-4");
    await page.getByRole("link", { name: "Maintenance", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Line maintenance" })).toBeVisible();
    expect(asked).toEqual(["Leave without saving?"]);
  } finally {
    answer = true;
    await retireTapFixture(page, id);
  }
});

test("a click while a save is on its way waits until the server has stored it", async ({
  page,
}) => {
  await signIn(page);
  const taken = await createTapFixture(page, 9181);
  const id = await createTapFixture(page, 9182);
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.type() === "beforeunload" ? "beforeunload" : dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  const identity = new RegExp(`/admin/taps/${id}/identity$`, "u");
  const tab = (name: string) => page.getByRole("link", { name, exact: true });
  let release = () => {};
  /** Keeps every save from the server until `release`. */
  const hold = async () => {
    release();
    await page.unrouteAll({ behavior: "wait" });
    const held = Promise.withResolvers<void>();
    release = held.resolve;
    await page.route(`**/api/admin/taps/${id}/actions/*`, async (route) => {
      await held.promise;
      await route.continue();
    });
  };
  try {
    await page.goto("/admin/taps");
    await page.locator(`a[href^="/admin/taps/${id}"]`).first().click();
    await tab("Identity").click();
    const notes = notesOf(page);
    const number = page.getByLabel("Tap number");
    const saving = page.locator("[data-autosave-state=saving]");

    // Refused: the page stays, with what was typed and the reason.
    await hold();
    await number.fill("9181");
    await page.getByRole("switch", { name: /update my devices/u }).click();
    await expect(saving).toHaveCount(1);
    await tab("Maintenance").click();
    await expect(page).toHaveURL(identity);
    release();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(identity);
    await expect(number).toHaveValue("9181");
    await number.fill("9182");
    await number.blur();
    await expect(page.getByRole("alert")).toHaveCount(0);

    // Stored: the page opens that was chosen last.
    await hold();
    await notes.fill("Two clicks");
    await tab("Maintenance").click();
    await tab("History").click();
    await expect(page).toHaveURL(identity);
    release();
    await expect(page).toHaveURL(/\/history$/u);
    expect(await savedNotes(page, id)).toBe("Two clicks");

    // Back waits too.
    await tab("Identity").click();
    await hold();
    await notes.fill("Going back");
    await notes.blur();
    await expect(saving).toHaveCount(1);
    await page.goBack();
    await expect(notes).toHaveValue("Going back");
    release();
    await expect(page).toHaveURL(/\/history$/u);
    expect(await savedNotes(page, id)).toBe("Going back");

    // No answer: it asks. A link that loads another document can't wait, so the browser asks.
    await tab("Identity").click();
    await hold();
    await notes.fill("No answer");
    await notes.blur();
    await expect(saving).toHaveCount(1);
    expect(asked).toEqual([]);
    await page.locator(".admin-brand").click();
    await expect.poll(() => asked).toEqual(["beforeunload"]);
    await tab("Maintenance").click();
    await expect.poll(() => asked.length).toBe(2);
    expect(asked[1]).toBe("Leave without saving?");
    await expect(page).toHaveURL(identity);
    answer = true;
    await tab("Maintenance").click();
    await expect(page).toHaveURL(/\/maintenance$/u);
    release();
    await expect.poll(() => savedNotes(page, id)).toBe("No answer");
  } finally {
    answer = true;
    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retireTapFixture(page, id);
    await retireTapFixture(page, taken);
  }
});

test("a message leaves the address, so loading the page again does not repeat it", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/taps?q=Tap&notice=Tap%20added.");
  await expect(page.getByText("Tap added.")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/taps\?q=Tap$/u);
  await page.reload();
  await expect(page.getByRole("heading", { name: "All Taps" })).toBeVisible();
  await expect(page.getByText("Tap added.")).toHaveCount(0);

  // The page's own link leads to where the operator already is, so nothing typed is lost.
  const id = await createTapFixture(page, 9189);
  try {
    await page.goto(`/admin/taps/${id}/maintenance?notice=Tap%20swapped.`);
    await expect(page.getByText("Tap swapped.")).toBeVisible();
    const notes = page.getByLabel("Notes");
    await notes.fill("Half-typed");
    await page.getByRole("link", { name: "Maintenance", exact: true }).click();
    await expect(page).toHaveURL(`/admin/taps/${id}/maintenance`);
    await expect(notes).toHaveValue("Half-typed");
  } finally {
    await retireTapFixture(page, id);
  }
});

test("on a phone the menu opens from the header, and choosing a page closes it", async ({
  browser,
}) => {
  const page = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
  try {
    await signIn(page);
    const rail = page.getByRole("navigation", { name: "Admin sections" });
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    await expect(rail).toBeHidden();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(rail.getByRole("link")).toHaveText([
      "Home",
      "Taps",
      "Beverages",
      "Keg Room",
      "Events",
      "Tastings",
      "BJCP Judging",
      "Tap Wars",
      "Mystery Taps",
      "Display Studio",
      "Hardware & Settings",
      "Connections",
      "Equipment",
      "System",
      "Activity log",
      "Sandbox",
    ]);
    await rail.getByRole("link", { name: "Taps", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Taps");
    await expect(rail).toBeHidden();
  } finally {
    await page.context().close();
  }
});

test("everything to press on an Admin page is at least 48px high", async ({ page }) => {
  await signIn(page);
  const id = await createTapFixture(page, 9176);
  const beverage = await createBeverageFixture(page, { name: "Large Buttons" });
  // No Brewfather account answers here, so its batches are added to the page's own data.
  await page.route("**/api/admin/beverages/views/list*", async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as BeverageListView;
    const batch = { sourceBatchId: "b1", name: "Batch", number: "1", status: "Fermenting" };
    const coming = {
      brewing: [],
      readyToKeg: [],
      readyToKegMore: 0,
      candidates: [{ ...batch, style: null }],
      notOffered: [],
    };
    await route.fulfill({ response, json: { ...view, coming } });
  });
  try {
    for (const path of [
      "",
      "/taps",
      "/taps/new",
      `/taps/${id}/identity`,
      `/taps/${id}/sensors`,
      "/beverages",
      `/beverages/${beverage}/presentation`,
    ]) {
      await page.goto(`/admin${path}`);
      await expect(
        page.getByRole("status").filter({ hasText: /^(?:Loading|Checking)/u }),
      ).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const small = await page.locator(".admin-console").evaluate((root) =>
        Array.from(
          root.querySelectorAll<HTMLElement>(
            "button, select, textarea, summary, .button, .switch, .tabs__link, nav a, input:not([type=checkbox], [type=radio], [type=hidden])",
          ),
        )
          .filter((node) => node.checkVisibility() && !node.closest(".admin-breadcrumbs"))
          .map((node) => [node.textContent, node.getBoundingClientRect().height] as const)
          .filter(([, height]) => height < 47.5),
      );
      expect(small, path).toEqual([]);
      if (path !== "/beverages") continue;
      const mystery = page.getByRole("checkbox", { name: "Keep Batch a mystery" });
      const box = await mystery.evaluate((tick: HTMLInputElement) => {
        const { width, height } = tick.labels![0]!.getBoundingClientRect();
        return { width, height };
      });
      expect(box.height).toBeGreaterThanOrEqual(48);
      expect(box.width).toBeGreaterThanOrEqual(48);
    }
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await deleteBeverageFixture(page, beverage, "Large Buttons");
    await retireTapFixture(page, id);
  }
});

test("the lock screen has the sign-in keypad", async ({ page }) => {
  await signIn(page);
  await logOut(page);
  const curtain = page.getByRole("dialog", { name: "Admin session locked" });
  await expect(curtain).toBeVisible();
  const press = async (pin: string) => {
    for (const digit of pin)
      await curtain.getByRole("button", { name: digit, exact: true }).click();
  };
  await press("9999");
  await expect(curtain.getByRole("alert")).toHaveText("Sign-in failed.");
  await expect(curtain.getByText("0 of 4 digits entered")).toBeAttached();
  await press("1234");
  await expect(curtain).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});

test("a phone tag page that could not load offers another try", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/admin/tags/tap/1", (route) => route.abort(), { times: 1 });
  await page.goto("/t/1");
  await expect(page.getByRole("alert")).toHaveText("Tapboard could not be reached. Try again.");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("region", { name: "Actions" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
