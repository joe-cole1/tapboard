import { publicBootstrap } from "./fixtures/public-bootstrap.ts";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { sanitizeBatchSummary } from "../src/features/beverages/brewfather/sanitizer.ts";
import { saveBrewingStatus } from "../src/features/beverages/repositories/brewing.ts";
import { upsertCandidate } from "../src/features/beverages/repository.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { beverageList, beverageTab } from "./fixtures/beverage-views.ts";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Tapboard with batches that Brewfather offered earlier; nothing here asks it anything. */
async function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  beverages.setBrewfatherAccount({ userId: "fake-user" });
  for (const [id, status, recipe] of [
    ["fake-lager", "Fermenting", "Lager Royale"],
    ["fake-stout", "Conditioning", "Velvet Stout"],
    ["fake-ale", "Completed", "Old Ale"],
    ["fake-plan", "Planning", "Someday Sour"],
  ] as const)
    upsertCandidate(database, {
      ...sanitizeBatchSummary({
        _id: id,
        name: "Batch",
        status,
        recipe: { _id: `r-${id}`, name: recipe, style: { name: `Style of ${recipe}` } },
      })!,
      accountId: "default",
      sourceBatchId: id,
      syncedAt: daysAgo(0),
    });
  const admin = await adminApp(context, database);
  return {
    database,
    admin,
    idOf: (name: string) =>
      beverages.listBeverages().find((item) => item.effectivePresentation.name === name)!.beverage
        .id,
    line: async () => {
      const { body } = await admin.request("GET", "/api/public/dashboard/on-deck");
      return JSON.parse(body) as {
        items: unknown[];
        brewing: { label: string; items: { name: string; style: string | null; days: string }[] }[];
      };
    },
    show: async (...groups: string[]) => {
      const page = await admin.get("/admin/display/shared");
      const revision = /bottom-line-form[\s\S]*?name="expectedRevision" value="(\d+)"/u.exec(
        page,
      )![1]!;
      return admin.post("/admin/display/bottom-line", {
        expectedRevision: revision,
        ...Object.fromEntries(groups.map((group) => [group, "true"])),
      });
    },
    brewing: async (id: string, values: Record<string, string>) => {
      const { revision } = (await beverageTab(admin, id, "info")).brewing;
      return admin.post(`/admin/beverages/${id}/brewing`, { brewingRevision: revision, ...values });
    },
  };
}

const ALL = ["showOnDeck", "showConditioning", "showColdCrashing", "showFermenting"];

void test("batches are chosen by name, several at once, with a mystery among them", async (context) => {
  const { admin, database, line, show, idOf } = await taproom(context);
  const offered = async () =>
    (await beverageList(admin)).coming!.candidates.map(({ name }) => name).sort();
  assert.deepEqual(await offered(), ["Lager Royale", "Old Ale", "Velvet Stout"]);

  assert.match(await admin.post("/admin/beverages/brewfather/link", {}), /error=/u);
  assert.match(
    await admin.post("/admin/beverages/brewfather/link", {
      batch0: "fake-lager",
      mystery0: "true",
      batch2: "fake-stout",
      batch5: "fake-ale",
      mystery7: "true",
    }),
    /notice=3/u,
  );
  const { brewing, readyToKeg } = (await beverageList(admin)).coming!;
  assert.deepEqual(readyToKeg, [{ beverageId: idOf("Old Ale"), name: "Old Ale" }]);
  assert.match(
    brewing.find(({ name }) => name === "Lager Royale")?.display ?? "",
    /Fermenting is switched off on the display/u,
  );
  assert.deepEqual(await offered(), [], "an added batch isn't offered again");

  assert.deepEqual(await line(), { items: [], brewing: [] });
  await show(...ALL);
  saveBrewingStatus(
    database,
    idOf("Velvet Stout"),
    { status: "Conditioning", since: daysAgo(3), steps: [] },
    daysAgo(0),
  );
  assert.deepEqual(await line(), {
    items: [],
    brewing: [
      {
        label: "Conditioning",
        items: [{ name: "Velvet Stout", style: "Style of Velvet Stout", days: "3 days" }],
      },
      { label: "Fermenting", items: [{ name: "Mystery beer", style: null, days: null }] },
    ],
  });
});

void test("hidden, mystery and switched-off batches are nowhere guests can look", async (context) => {
  const { admin, idOf, show, brewing, database } = await taproom(context);
  await admin.post("/admin/beverages/brewfather/link", {
    batch0: "fake-lager",
    mystery0: "true",
    batch1: "fake-stout",
  });
  await show(...ALL);
  const publicText = async () => {
    const pages = await Promise.all(
      [
        "/",
        "/api/public/dashboard",
        "/api/public/dashboard/on-deck",
        "/api/on-deck",
        "/api/public/taps",
      ].map((path) => admin.request("GET", path)),
    );
    for (const { status } of pages) assert.equal(status, 200);
    return pages.map(({ body }) => body).join("\n");
  };
  const open = await publicText();
  assert.match(open, /Velvet Stout/u);
  assert.match(open, /Mystery beer/u);
  // The mystery's name, style, source and identity, and any batch's own.
  const secret = [/Lager Royale/u, /fake-/u, new RegExp(idOf("Lager Royale"), "u")];
  for (const pattern of [...secret, new RegExp(idOf("Velvet Stout"), "u")])
    assert.doesNotMatch(open, pattern);

  assert.match(await brewing(idOf("Velvet Stout"), { hidden: "true" }), /notice=/u);
  for (const pattern of [...secret, /Velvet Stout/u])
    assert.doesNotMatch(await publicText(), pattern);
  assert.match(
    (await beverageList(admin)).coming!.brewing.find(({ name }) => name === "Velvet Stout")
      ?.display ?? "",
    /Hidden from guests/u,
  );

  await brewing(idOf("Velvet Stout"), {});
  assert.match(await publicText(), /Velvet Stout/u);
  await show("showOnDeck", "showFermenting");
  assert.doesNotMatch(await publicText(), /Velvet Stout/u);

  // Its keg is a mystery from the first moment, also before anyone looks at the keg's page.
  const keg = createKegService(database).createKeg({ kegNumber: 1, capacityMl: 19_000 });
  await admin.post(`/admin/beverages/${idOf("Lager Royale")}/create-fill`, { kegId: keg.id });
  const [fill] = database.prepare<[], { id: string }>("SELECT id FROM fills").all();
  await admin.post(`/admin/fills/${fill!.id}/on-deck`, {});
  const onDeck = await publicText();
  assert.match(onDeck, new RegExp(fill!.id, "u"));
  for (const pattern of secret) assert.doesNotMatch(onDeck, pattern);

  // Without On Deck, the older address is empty too.
  await show("showFermenting");
  assert.doesNotMatch(await publicText(), new RegExp(fill!.id, "u"));
});

void test("initial dashboard projection leaves the bottom line empty until a stage is enabled", async (context) => {
  const { admin, show, brewing } = await taproom(context);
  const bottomLine = async () => {
    const { data } = publicBootstrap((await admin.request("GET", "/")).body);
    assert.equal(data.page, "dashboard");
    return data.dashboard.onDeck;
  };
  assert.deepEqual(await bottomLine(), { items: [], brewing: [] });
  const created = await admin.post("/admin/beverages/create", {
    name: "Garage Cider",
    beverageType: "cider",
  });
  const id = /beverages\/([0-9a-f-]{36})/u.exec(created)![1]!;
  await brewing(id, { stage: "fermenting", since: daysAgo(3).slice(0, 10) });
  assert.deepEqual(await bottomLine(), { items: [], brewing: [] });
  await show("showFermenting");
  const [stage] = (await bottomLine()).brewing;
  assert.equal(stage?.label, "Fermenting");
  assert.equal(stage.items[0]?.name, "Garage Cider");
  assert.match(stage.items[0]?.days ?? "", /^\d days$/u);
});

void test("an outdated switch or brewing form is refused", async (context) => {
  const { admin, show } = await taproom(context);
  await show(...ALL);
  const refused = await admin.autosave("/admin/display/bottom-line", {
    expectedRevision: "1",
    showOnDeck: "false",
  });
  assert.equal(refused.status, 409);
  assert.match(
    await admin.get("/admin/display/shared"),
    /name="showOnDeck"\s+value="true" checked/u,
  );
});
