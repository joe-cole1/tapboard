// #195: Brewfather's page says how far its refreshes are, in numbers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { brewfatherRefreshNotice } from "../src/features/web/admin/connections.ts";
import { adminApp } from "./fixtures/admin-app.ts";

const NOW = "2026-12-01T00:00:00.000Z";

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
  const html = await (await adminApp(context, database)).get("/admin/connections/default");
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
