// #195: Integrations lists every beverage source with its own status, not Brewfather alone.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { saveRecipeSnapshot } from "../src/features/beverages/repository.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { brewfatherRefreshNotice } from "../src/features/web/admin/integrations.ts";
import { adminApp } from "./fixtures/admin-app.ts";

const NOW = "2026-12-01T00:00:00.000Z";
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
  beverages.setBrewfatherAccount({ userId: "brewer" });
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

void test("the Brewfather page says how many linked beverages are refreshed, waiting and failed", async (context) => {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  beverages.setBrewfatherAccount({ userId: "brewer" });
  const states = ["synced", "synced", "pending", "error", "stale"];
  for (const [index, state] of states.entries()) {
    const batch = `batch-${index}`;
    database
      .prepare(
        `INSERT INTO brewfather_candidate_cache
         (id, account_id, source_batch_id, batch_name, status, raw_summary_json,
          summary_fingerprint, synced_at)
         VALUES (?, 'default', ?, ?, 'Completed', ?, ?, ?)`,
      )
      .run(randomUUID(), batch, batch, '{"beverageType":"beer"}', "c".repeat(64), NOW);
    beverages.linkBrewfatherCandidate({ sourceBatchId: batch });
    database
      .prepare(
        `UPDATE brewfather_beverage_links SET sync_state = ?, last_synced_at = ?
         WHERE source_batch_id = ?`,
      )
      .run(state, `2026-12-0${index + 1}T15:00:00.000Z`, batch);
  }
  const html = await (await adminApp(context, database)).get("/admin/integrations/brewfather");
  const shown = Object.fromEntries(
    [...html.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]*)<\/dd>/gu)].map((match): [string, string] => [
      match[1] ?? "",
      match[2] ?? "",
    ]),
  );
  assert.equal(shown["Linked beverages"], "5");
  assert.equal(shown["Refreshed"], "2");
  assert.equal(shown["Waiting for a refresh"], "1");
  assert.equal(shown["Failed"], "2");
  assert.match(shown["Oldest refresh"] ?? "", /^Dec 1, 2026/u);
});

void test("a manual refresh reports what it did and what is left", () => {
  const result = {
    accountId: "default",
    linkedErrors: 0,
    candidatesFound: 0,
    durationMs: 1,
    connectionVerified: true,
  };
  const notice = (
    linkedSynced: number,
    linkedWaiting: number,
    total: number,
    requestLimitReached = false,
  ) =>
    brewfatherRefreshNotice({ ...result, linkedSynced, linkedWaiting, requestLimitReached }, total);
  assert.equal(notice(0, 0, 0), "Brewfather refresh completed.");
  assert.equal(
    notice(12, 0, 12),
    "Brewfather refresh completed. Refreshed 12 of 12 linked beverages.",
  );
  assert.equal(
    notice(28, 0, 150),
    "Brewfather refresh completed. Refreshed 28 of 150 linked beverages. The others follow in later syncs.",
  );
  assert.equal(
    notice(15, 0, 150, true),
    "Tapboard reached its hourly request limit for Brewfather. Refreshed 15 of 150 linked beverages. The others follow in later syncs.",
  );
  assert.equal(
    notice(0, 70, 150, true),
    "Tapboard reached its hourly request limit for Brewfather. Refreshed 0 of 150 linked beverages. 70 due for a refresh are waiting for a later sync.",
  );
});
