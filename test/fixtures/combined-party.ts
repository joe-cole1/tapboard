import type { DatabaseExecutor } from "../../src/infrastructure/database/connection.ts";

/**
 * Gives a BJCP judging session the open casual voting that a party had before tastings and judging
 * were separate. Such parties keep both sections, so their rules still need tests.
 */
export function combineWithCasual(database: DatabaseExecutor, partyId: string): void {
  database
    .prepare(
      `UPDATE tasting_parties SET ended_at = NULL, end_reason = NULL, casual_frozen_totals = NULL
       WHERE id = ?`,
    )
    .run(partyId);
}
