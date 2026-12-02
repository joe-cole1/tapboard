// #195: Integrations lists every beverage source with its own status, not Brewfather alone.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { saveRecipeSnapshot } from "../src/features/beverages/repository.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";

const BEERXML = readFileSync(
  new URL("./fixtures/recipe-files/pale-ale.beerxml.xml", import.meta.url),
  "utf8",
);

/** One source's row on the Beverage sources card: its badge, counts and link. */
function sourceRow(html: string, name: string) {
  const card = html.slice(html.indexOf(">Beverage sources<"));
  const start = card.indexOf(`>${name}</h3>`);
  assert.notEqual(start, -1, `${name} row`);
  const row = card.slice(start, card.indexOf("</li>", start));
  return {
    badge: /class="badge[^"]*">([^<]+)<\/span>/u.exec(row)?.[1],
    counts: Object.fromEntries(
      [...row.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/gu)].map((match): [string, string] => [
        match[1] ?? "",
        match[2] ?? "",
      ]),
    ),
    link: /<a class="button[^"]*" href="([^"]+)">([^<]+)<\/a>/u.exec(row)?.slice(1),
  };
}

void test("Integrations shows Brewfather and Recipe files as separate beverage sources", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const html = await admin.get("/admin/integrations");

  assert.deepEqual(sourceRow(html, "Brewfather"), {
    badge: "Not configured",
    counts: { "Linked beverages": "0" },
    link: ["/admin/integrations/brewfather", "Open Brewfather"],
  });
  assert.deepEqual(sourceRow(html, "Recipe files"), {
    badge: "Available",
    counts: { "Imported recipes": "0" },
    link: ["/admin/beverages", "Open Beverages"],
  });
  assert.doesNotMatch(html, /Import candidates/u);
});

void test("Imported recipes counts file imports, not recipes kept after a Brewfather unlink", async (context) => {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  beverages.configureBrewfatherAccount({ userId: "brewer" });
  database
    .prepare(
      `INSERT INTO brewfather_candidate_cache
       (id, account_id, source_batch_id, batch_name, status, raw_summary_json,
        summary_fingerprint, synced_at)
       VALUES (?, 'default', 'unlinked-batch', 'Unlinked batch', 'Completed', ?, ?, ?)`,
    )
    .run(randomUUID(), '{"beverageType":"beer"}', "c".repeat(64), "2026-12-01T00:00:00.000Z");
  const linked = beverages.linkBrewfatherCandidate({ sourceBatchId: "unlinked-batch" });
  saveRecipeSnapshot(
    database,
    {
      beverageId: linked.beverage.id,
      accountId: "default",
      sourceBatchId: "unlinked-batch",
      sourceRecipeId: "recipe-1",
      state: "linked_current",
      recipeJson: '{"title":"Brewfather recipe"}',
      recipeFingerprint: "1".repeat(64),
      createdAt: "2026-12-01T01:00:00.000Z",
    },
    randomUUID,
  );
  beverages.unlinkBeverage(linked.beverage.id);
  assert.equal(beverages.countImportedRecipes(), 0, "a detached Brewfather recipe is not a file");

  const imported = beverages.createCustomBeverage({ name: "Imported pale" }).beverage.id;
  beverages.importRecipeFile(imported, BEERXML);
  assert.equal(beverages.countImportedRecipes(), 1);

  const admin = await adminApp(context, database);
  const html = await admin.get("/admin/integrations");
  assert.deepEqual(sourceRow(html, "Recipe files").counts, { "Imported recipes": "1" });
  assert.deepEqual(sourceRow(html, "Brewfather").counts, { "Linked beverages": "0" });
});
