import type { DatabaseExecutor } from "../../../infrastructure/database/connection.ts";
import type { BrewingProgress, BrewingScheduleStep } from "../brewing-stage.ts";

/** What Tapboard knows about a beverage before it is in a keg. */
export interface Brewing extends BrewingProgress {
  readonly beverageId: string;
  readonly hidden: boolean;
  readonly mystery: boolean;
}

/** One beverage with a status, and what its kegs say about it. */
export interface BrewingRecord extends Brewing {
  readonly linked: boolean;
  /** Brewfather no longer has the batch. */
  readonly deletedAtSource: boolean;
  /** The latest fill date of a keg that went On Deck, on a Tap or has ended. */
  readonly servedFillDate: string | null;
  readonly everFilled: boolean;
  /** A keg that isn't empty yet is a mystery. */
  readonly mysteryKeg: boolean;
}

interface BrewingRow {
  readonly beverage_id: string;
  readonly status: string | null;
  readonly since: string | null;
  readonly steps_json: string | null;
  readonly hidden: number;
  readonly mystery: number;
}

interface BrewingRecordRow extends BrewingRow {
  readonly linked: number;
  readonly deleted: number;
  readonly served_fill_date: string | null;
  readonly ever_filled: number;
  readonly mystery_keg: number;
}

function parseSteps(json: string | null): readonly BrewingScheduleStep[] {
  if (json === null) return [];
  try {
    const steps: unknown = JSON.parse(json);
    return Array.isArray(steps) ? (steps as BrewingScheduleStep[]) : [];
  } catch {
    return [];
  }
}

const mapBrewing = (row: BrewingRow): Brewing => ({
  beverageId: row.beverage_id,
  status: row.status,
  since: row.since,
  steps: parseSteps(row.steps_json),
  hidden: row.hidden === 1,
  mystery: row.mystery === 1,
});

const COLUMNS =
  "brewing.beverage_id, brewing.status, brewing.since, brewing.steps_json, brewing.hidden, brewing.mystery";

export function readBrewing(database: DatabaseExecutor, beverageId: string): Brewing | undefined {
  const row = database
    .prepare<[string], BrewingRow>(
      `SELECT ${COLUMNS} FROM beverage_brewing brewing WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return row && mapBrewing(row);
}

/** Saves where a beverage is; what guests may see of it stays as it was. */
export function saveBrewingStatus(
  database: DatabaseExecutor,
  beverageId: string,
  progress: BrewingProgress,
  now: string,
): void {
  database
    .prepare<[string, string | null, string | null, string | null, string]>(
      `INSERT INTO beverage_brewing (beverage_id, status, since, steps_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (beverage_id) DO UPDATE SET status = excluded.status, since = excluded.since,
         steps_json = excluded.steps_json, updated_at = excluded.updated_at`,
    )
    .run(
      beverageId,
      progress.status,
      progress.since,
      progress.steps.length === 0 ? null : JSON.stringify(progress.steps),
      now,
    );
}

export function clearBrewingStatus(
  database: DatabaseExecutor,
  beverageId: string,
  now: string,
): void {
  database
    .prepare<[string, string]>(
      `UPDATE beverage_brewing SET status = NULL, since = NULL, steps_json = NULL, updated_at = ?
       WHERE beverage_id = ?`,
    )
    .run(now, beverageId);
}

export function saveBrewingVisibility(
  database: DatabaseExecutor,
  beverageId: string,
  { hidden, mystery }: Pick<Brewing, "hidden" | "mystery">,
  now: string,
): void {
  database
    .prepare<[string, number, number, string]>(
      `INSERT INTO beverage_brewing (beverage_id, hidden, mystery, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (beverage_id) DO UPDATE SET hidden = excluded.hidden,
         mystery = excluded.mystery, updated_at = excluded.updated_at`,
    )
    .run(beverageId, hidden ? 1 : 0, mystery ? 1 : 0, now);
}

/** Linked batches that may be on the bottom line, or may be soon. */
export function listBrewingBatchIds(database: DatabaseExecutor): ReadonlySet<string> {
  return new Set(
    database
      .prepare<[], { readonly beverage_id: string }>(
        `SELECT brewing.beverage_id FROM beverage_brewing brewing
         JOIN brewfather_beverage_links link ON link.beverage_id = brewing.beverage_id
         WHERE brewing.status IN ('Fermenting', 'Conditioning')
           AND NOT EXISTS (SELECT 1 FROM fills WHERE fills.beverage_id = brewing.beverage_id)`,
      )
      .all()
      .map((row) => row.beverage_id),
  );
}

/** Every beverage with a status that the bottom line or Admin's Brewing list may show. */
export function listBrewingRecords(database: DatabaseExecutor): readonly BrewingRecord[] {
  return database
    .prepare<[], BrewingRecordRow>(
      `SELECT ${COLUMNS},
              link.beverage_id IS NOT NULL AS linked,
              COALESCE(link.sync_state = 'stale', 0) AS deleted,
              (SELECT MAX(fill.fill_date) FROM fills fill
               WHERE fill.beverage_id = brewing.beverage_id
                 AND (fill.ended_at IS NOT NULL OR fill.on_deck_order IS NOT NULL OR EXISTS (
                   SELECT 1 FROM tap_assignment_lifecycles tapped WHERE tapped.fill_id = fill.id
                 ))) AS served_fill_date,
              EXISTS (SELECT 1 FROM fills fill
                      WHERE fill.beverage_id = brewing.beverage_id) AS ever_filled,
              EXISTS (SELECT 1 FROM fills fill
                      JOIN fill_mystery mystery ON mystery.fill_id = fill.id
                      WHERE fill.beverage_id = brewing.beverage_id
                        AND fill.ended_at IS NULL) AS mystery_keg
       FROM beverage_brewing brewing
       LEFT JOIN brewfather_beverage_links link ON link.beverage_id = brewing.beverage_id
       WHERE brewing.status IN ('Fermenting', 'Cold crashing', 'Conditioning', 'Completed')
       ORDER BY brewing.since, brewing.beverage_id`,
    )
    .all()
    .map((row) => ({
      ...mapBrewing(row),
      linked: row.linked === 1,
      deletedAtSource: row.deleted === 1,
      servedFillDate: row.served_fill_date,
      everFilled: row.ever_filled === 1,
      mysteryKeg: row.mystery_keg === 1,
    }));
}
