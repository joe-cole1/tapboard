import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { resolveEffectivePresentationFromDb } from "../beverages/presentation.ts";
import type {
  ActiveAssignmentDetails,
  AdminTapPageAssignment,
  AdminTapPageItem,
  AdminTapPageState,
  AdminTapView,
  PublicTapView,
  Tap,
  TapAssignmentLifecycle,
  TapAssignmentMysteryConfig,
  TapFillHistoryEntry,
} from "./types.ts";

interface TapRow {
  readonly id: string;
  readonly tap_number: number;
  readonly name: string | null;
  readonly enabled: number;
  readonly first_used_at: string | null;
  readonly retired_at: string | null;
  readonly gas_type: string | null;
  readonly serving_pressure_kpa: number | null;
  readonly line_length_mm: number | null;
  readonly line_diameter_mm: number | null;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly level_paused_at: string | null;
}

interface LifecycleRow {
  readonly id: string;
  readonly tap_id: string;
  readonly fill_id: string;
  readonly assigned_at: string;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
  readonly created_at: string;
}

interface AdminTapJoinedRow extends TapRow {
  readonly assignment_id: string | null;
  readonly assignment_fill_id: string | null;
  readonly assignment_assigned_at: string | null;
  readonly beverage_id: string | null;
  readonly keg_id: string | null;
  readonly keg_number: number | null;
  readonly keg_label: string | null;
}

interface PublicTapJoinedRow {
  readonly tap_number: number;
  readonly name: string | null;
  readonly fill_id: string | null;
  readonly beverage_id: string | null;
}

interface CountRow {
  readonly count: number;
}

interface AdminTapPageRow {
  readonly id: string;
  readonly tap_number: number;
  readonly name: string | null;
  readonly enabled: number;
  readonly first_used_at: string | null;
  readonly retired_at: string | null;
  readonly assignment_id: string | null;
  readonly assignment_fill_id: string | null;
  readonly assignment_assigned_at: string | null;
  readonly beverage_id: string | null;
  readonly beverage_name: string | null;
  readonly keg_id: string | null;
  readonly keg_number: number | null;
  readonly keg_label: string | null;
  readonly level_paused_at: string | null;
  readonly updated_at: string;
}

interface MysteryRow {
  readonly reveal_beverage_type: number;
  readonly reveal_style: number;
  readonly reveal_abv: number;
  readonly reveal_ibu: number;
  readonly reveal_og: number;
  readonly reveal_fg: number;
  readonly reveal_srm: number;
  readonly reveal_description: number;
  readonly reveal_recipe: number;
  readonly reveal_sensory: number;
  readonly reveal_history: number;
}

export const DEFAULT_MYSTERY_CONFIG: TapAssignmentMysteryConfig = {
  enabled: false,
  revealBeverageType: false,
  revealStyle: false,
  revealAbv: false,
  revealIbu: false,
  revealOg: false,
  revealFg: false,
  revealSrm: false,
  revealDescription: false,
  revealRecipe: false,
  revealSensory: false,
  revealHistory: false,
};

/** Mystery belongs to a Fill: a row means it is on, with the fields guests may still see. */
export function findFillMysteryConfig(
  database: DatabaseExecutor,
  fillId: string,
): TapAssignmentMysteryConfig {
  const row = database
    .prepare<[string], MysteryRow>(
      `SELECT reveal_beverage_type, reveal_style, reveal_abv, reveal_ibu, reveal_og, reveal_fg, reveal_srm, reveal_description, reveal_recipe, reveal_sensory, reveal_history FROM fill_mystery WHERE fill_id = ?`,
    )
    .get(fillId);
  if (!row) return DEFAULT_MYSTERY_CONFIG;
  return {
    enabled: true,
    revealBeverageType: row.reveal_beverage_type === 1,
    revealStyle: row.reveal_style === 1,
    revealAbv: row.reveal_abv === 1,
    revealIbu: row.reveal_ibu === 1,
    revealOg: row.reveal_og === 1,
    revealFg: row.reveal_fg === 1,
    revealSrm: row.reveal_srm === 1,
    revealDescription: row.reveal_description === 1,
    revealRecipe: row.reveal_recipe === 1,
    revealSensory: row.reveal_sensory === 1,
    revealHistory: row.reveal_history === 1,
  };
}

export function upsertFillMysteryConfig(
  database: DatabaseExecutor,
  fillId: string,
  config: TapAssignmentMysteryConfig,
  updatedAt: string,
): void {
  database
    .prepare<
      [
        string,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        string,
      ]
    >(
      `INSERT INTO fill_mystery (fill_id, reveal_beverage_type, reveal_style, reveal_abv, reveal_ibu, reveal_og, reveal_fg, reveal_srm, reveal_description, reveal_recipe, reveal_sensory, reveal_history, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(fill_id) DO UPDATE SET reveal_beverage_type=excluded.reveal_beverage_type, reveal_style=excluded.reveal_style, reveal_abv=excluded.reveal_abv, reveal_ibu=excluded.reveal_ibu, reveal_og=excluded.reveal_og, reveal_fg=excluded.reveal_fg, reveal_srm=excluded.reveal_srm, reveal_description=excluded.reveal_description, reveal_recipe=excluded.reveal_recipe, reveal_sensory=excluded.reveal_sensory, reveal_history=excluded.reveal_history, updated_at=excluded.updated_at`,
    )
    .run(
      fillId,
      +config.revealBeverageType,
      +config.revealStyle,
      +config.revealAbv,
      +config.revealIbu,
      +config.revealOg,
      +config.revealFg,
      +config.revealSrm,
      +config.revealDescription,
      +config.revealRecipe,
      +config.revealSensory,
      +config.revealHistory,
      updatedAt,
    );
}

export function deleteFillMysteryConfig(database: DatabaseExecutor, fillId: string): void {
  database.prepare<[string]>(`DELETE FROM fill_mystery WHERE fill_id = ?`).run(fillId);
}

function mapTapRow(row: TapRow): Tap {
  return {
    id: row.id,
    tapNumber: row.tap_number,
    name: row.name,
    enabled: row.enabled === 1,
    firstUsedAt: row.first_used_at,
    retiredAt: row.retired_at,
    gasType: row.gas_type,
    servingPressureKpa: row.serving_pressure_kpa,
    lineLengthMm: row.line_length_mm,
    lineDiameterMm: row.line_diameter_mm,
    notes: row.notes,
    levelPausedAt: row.level_paused_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapLifecycleRow(row: LifecycleRow): TapAssignmentLifecycle {
  return {
    id: row.id,
    tapId: row.tap_id,
    fillId: row.fill_id,
    assignedAt: row.assigned_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    createdAt: row.created_at,
  };
}

function mapAdminTapJoinedRow(database: DatabaseExecutor, row: AdminTapJoinedRow): AdminTapView {
  const isRetired = row.retired_at !== null;
  const isOccupied = row.assignment_id !== null;

  let activeAssignment: ActiveAssignmentDetails | null = null;
  if (
    row.assignment_id !== null &&
    row.assignment_fill_id !== null &&
    row.assignment_assigned_at !== null &&
    row.beverage_id !== null &&
    row.keg_id !== null &&
    row.keg_number !== null
  ) {
    const pres = resolveEffectivePresentationFromDb(database, row.beverage_id);
    if (pres !== undefined) {
      activeAssignment = {
        id: row.assignment_id,
        fillId: row.assignment_fill_id,
        beverageId: row.beverage_id,
        beverageName: pres.name,
        beverageType: pres.beverageType,
        beverageStyle: pres.style,
        beverageAbv: pres.abv,
        kegId: row.keg_id,
        kegNumber: row.keg_number,
        kegLabel: row.keg_label,
        assignedAt: row.assignment_assigned_at,
      };
    }
  }

  return {
    id: row.id,
    tapNumber: row.tap_number,
    name: row.name,
    enabled: row.enabled === 1,
    isRetired,
    isOccupied,
    firstUsedAt: row.first_used_at,
    retiredAt: row.retired_at,
    gasType: row.gas_type,
    servingPressureKpa: row.serving_pressure_kpa,
    lineLengthMm: row.line_length_mm,
    lineDiameterMm: row.line_diameter_mm,
    notes: row.notes,
    levelPausedAt: row.level_paused_at,
    activeAssignment,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function insertTap(database: DatabaseExecutor, tap: Tap): void {
  database
    .prepare<
      [
        string,
        number,
        string | null,
        number,
        string | null,
        string | null,
        string | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string,
        string,
      ]
    >(
      `INSERT INTO taps (
        id,
        tap_number,
        name,
        enabled,
        first_used_at,
        retired_at,
        gas_type,
        serving_pressure_kpa,
        line_length_mm,
        line_diameter_mm,
        notes,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      tap.id,
      tap.tapNumber,
      tap.name,
      tap.enabled ? 1 : 0,
      tap.firstUsedAt,
      tap.retiredAt,
      tap.gasType,
      tap.servingPressureKpa,
      tap.lineLengthMm,
      tap.lineDiameterMm,
      tap.notes,
      tap.createdAt,
      tap.updatedAt,
    );
}

export function updateTap(database: DatabaseExecutor, tap: Tap): boolean {
  const result = database
    .prepare<
      [
        number,
        string | null,
        number,
        string | null,
        string | null,
        string | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string,
        string,
      ]
    >(
      `UPDATE taps
       SET tap_number = ?,
           name = ?,
           enabled = ?,
           first_used_at = ?,
           retired_at = ?,
           gas_type = ?,
           serving_pressure_kpa = ?,
           line_length_mm = ?,
           line_diameter_mm = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .run(
      tap.tapNumber,
      tap.name,
      tap.enabled ? 1 : 0,
      tap.firstUsedAt,
      tap.retiredAt,
      tap.gasType,
      tap.servingPressureKpa,
      tap.lineLengthMm,
      tap.lineDiameterMm,
      tap.notes,
      tap.updatedAt,
      tap.id,
    );

  return result.changes > 0;
}

/** Every saved Tap setting moves the Tap's revision, so a form rendered before it is refused. */
export function touchTap(database: DatabaseExecutor, tapId: string, updatedAt: string): void {
  database
    .prepare<[string, string]>("UPDATE taps SET updated_at = ? WHERE id = ?")
    .run(updatedAt, tapId);
}

export function touchTapIfUpdatedAt(
  database: DatabaseExecutor,
  tapId: string,
  expectedUpdatedAt: string,
  updatedAt: string,
): boolean {
  return (
    database
      .prepare<[string, string, string]>(
        `UPDATE taps SET updated_at = ?
         WHERE id = ? AND updated_at = ?`,
      )
      .run(updatedAt, tapId, expectedUpdatedAt).changes === 1
  );
}

/** `since` is null once the scale's weight counts again. Returns whether that changed anything. */
export function setLevelPausedAt(
  database: DatabaseExecutor,
  tapId: string,
  since: string | null,
): boolean {
  return (
    database
      .prepare<[string | null, string, number]>(
        "UPDATE taps SET level_paused_at = ? WHERE id = ? AND (level_paused_at IS NULL) = ?",
      )
      .run(since, tapId, since === null ? 0 : 1).changes === 1
  );
}

export function updateTapName(
  database: DatabaseExecutor,
  tapId: string,
  name: string | null,
): boolean {
  return (
    database
      .prepare<[string | null, string]>("UPDATE taps SET name = ? WHERE id = ?")
      .run(name, tapId).changes > 0
  );
}

export function findTapById(database: DatabaseExecutor, id: string): Tap | undefined {
  const row = database
    .prepare<[string], TapRow>(
      `SELECT
        id,
        tap_number,
        name,
        enabled,
        first_used_at,
        retired_at,
        gas_type,
        serving_pressure_kpa,
        line_length_mm,
        line_diameter_mm,
        notes,
        created_at,
        updated_at,
        level_paused_at
       FROM taps
       WHERE id = ?`,
    )
    .get(id);

  return row === undefined ? undefined : mapTapRow(row);
}

export function findTapByNumber(database: DatabaseExecutor, tapNumber: number): Tap | undefined {
  const row = database
    .prepare<[number], TapRow>(
      `SELECT
        id,
        tap_number,
        name,
        enabled,
        first_used_at,
        retired_at,
        gas_type,
        serving_pressure_kpa,
        line_length_mm,
        line_diameter_mm,
        notes,
        created_at,
        updated_at,
        level_paused_at
       FROM taps
       WHERE tap_number = ?`,
    )
    .get(tapNumber);

  return row === undefined ? undefined : mapTapRow(row);
}

export function listTaps(database: DatabaseExecutor): Tap[] {
  const rows = database
    .prepare<[], TapRow>(
      `SELECT
        id,
        tap_number,
        name,
        enabled,
        first_used_at,
        retired_at,
        gas_type,
        serving_pressure_kpa,
        line_length_mm,
        line_diameter_mm,
        notes,
        created_at,
        updated_at,
        level_paused_at
       FROM taps
       ORDER BY tap_number ASC`,
    )
    .all();

  return rows.map(mapTapRow);
}

/** Every Tap that isn't retired, in the order that guests see them, also the hidden ones. */
export function listTapDisplayOrder(
  database: DatabaseExecutor,
): { readonly id: string; readonly display_order: number | null }[] {
  return database
    .prepare<[], { id: string; display_order: number | null }>(
      `SELECT id, display_order FROM taps WHERE retired_at IS NULL
       ORDER BY display_order IS NULL, display_order, tap_number`,
    )
    .all();
}

/** Gives the listed Taps their places. Every other Tap loses its own. */
export function writeTapDisplayOrder(database: DatabaseExecutor, tapIds: readonly string[]): void {
  database.prepare("UPDATE taps SET display_order = NULL").run();
  const place = database.prepare<[number, string]>(
    "UPDATE taps SET display_order = ? WHERE id = ?",
  );
  for (const [index, id] of tapIds.entries()) place.run(index + 1, id);
}

export function deleteTapById(database: DatabaseExecutor, id: string): boolean {
  const result = database.prepare<[string]>(`DELETE FROM taps WHERE id = ?`).run(id);
  return result.changes > 0;
}

export function registerTapFirstUse(
  database: DatabaseExecutor,
  tapId: string,
  occurredAt: string,
): void {
  database
    .prepare<[string, string, string]>(
      `UPDATE taps
       SET first_used_at = ?,
           updated_at = ?
       WHERE id = ? AND first_used_at IS NULL`,
    )
    .run(occurredAt, occurredAt, tapId);
}

export function insertAssignmentLifecycle(
  database: DatabaseExecutor,
  lifecycle: TapAssignmentLifecycle,
): void {
  database
    .prepare<[string, string, string, string, string | null, string | null, string]>(
      `INSERT INTO tap_assignment_lifecycles (
        id,
        tap_id,
        fill_id,
        assigned_at,
        ended_at,
        end_reason,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      lifecycle.id,
      lifecycle.tapId,
      lifecycle.fillId,
      lifecycle.assignedAt,
      lifecycle.endedAt,
      lifecycle.endReason,
      lifecycle.createdAt,
    );
}

export function closeAssignmentLifecycle(
  database: DatabaseExecutor,
  assignmentId: string,
  endedAt: string,
  endReason: string,
): boolean {
  const result = database
    .prepare<[string, string, string]>(
      `UPDATE tap_assignment_lifecycles
       SET ended_at = ?,
           end_reason = ?
       WHERE id = ? AND ended_at IS NULL`,
    )
    .run(endedAt, endReason, assignmentId);

  return result.changes > 0;
}

export function findActiveAssignmentByTapId(
  database: DatabaseExecutor,
  tapId: string,
): TapAssignmentLifecycle | undefined {
  const row = database
    .prepare<[string], LifecycleRow>(
      `SELECT id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at
       FROM tap_assignment_lifecycles
       WHERE tap_id = ? AND ended_at IS NULL`,
    )
    .get(tapId);

  return row === undefined ? undefined : mapLifecycleRow(row);
}

export function listActiveAssignments(database: DatabaseExecutor): TapAssignmentLifecycle[] {
  return database
    .prepare<[], LifecycleRow>(
      `SELECT id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at
       FROM tap_assignment_lifecycles
       WHERE ended_at IS NULL
       ORDER BY assigned_at, id`,
    )
    .all()
    .map(mapLifecycleRow);
}

export function findActiveAssignmentByFillId(
  database: DatabaseExecutor,
  fillId: string,
): TapAssignmentLifecycle | undefined {
  const row = database
    .prepare<[string], LifecycleRow>(
      `SELECT id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at
       FROM tap_assignment_lifecycles
       WHERE fill_id = ? AND ended_at IS NULL`,
    )
    .get(fillId);

  return row === undefined ? undefined : mapLifecycleRow(row);
}

/** Every stay of a Fill on a Tap, oldest first. */
export function listAssignmentsByFillId(
  database: DatabaseExecutor,
  fillId: string,
): readonly TapAssignmentLifecycle[] {
  return database
    .prepare<[string], LifecycleRow>(
      `SELECT id, tap_id, fill_id, assigned_at, ended_at, end_reason, created_at
       FROM tap_assignment_lifecycles
       WHERE fill_id = ?
       ORDER BY assigned_at ASC, id ASC`,
    )
    .all(fillId)
    .map(mapLifecycleRow);
}

export function countActiveAssignmentsByTapId(database: DatabaseExecutor, tapId: string): number {
  const row = database
    .prepare<[string], CountRow>(
      `SELECT COUNT(*) AS count
       FROM tap_assignment_lifecycles
       WHERE tap_id = ? AND ended_at IS NULL`,
    )
    .get(tapId);

  return row?.count ?? 0;
}

export function countHistoricalAssignmentsByTapId(
  database: DatabaseExecutor,
  tapId: string,
): number {
  const row = database
    .prepare<[string], CountRow>(
      `SELECT COUNT(*) AS count
       FROM tap_assignment_lifecycles
       WHERE tap_id = ? AND ended_at IS NOT NULL`,
    )
    .get(tapId);

  return row?.count ?? 0;
}

const ADMIN_TAP_SELECT = `
  SELECT
    t.id,
    t.tap_number,
    t.name,
    t.enabled,
    t.first_used_at,
    t.retired_at,
    t.gas_type,
    t.serving_pressure_kpa,
    t.line_length_mm,
    t.line_diameter_mm,
    t.notes,
    t.created_at,
    t.updated_at,
    t.level_paused_at,
    a.id AS assignment_id,
    a.fill_id AS assignment_fill_id,
    a.assigned_at AS assignment_assigned_at,
    f.beverage_id,
    k.id AS keg_id,
    k.keg_number AS keg_number,
    k.label AS keg_label
  FROM taps t
  LEFT JOIN tap_assignment_lifecycles a ON a.tap_id = t.id AND a.ended_at IS NULL
  LEFT JOIN fills f ON f.id = a.fill_id
  LEFT JOIN kegs k ON k.id = f.keg_id
`;

export function findAdminTapViewById(
  database: DatabaseExecutor,
  tapId: string,
): AdminTapView | undefined {
  const row = database
    .prepare<[string], AdminTapJoinedRow>(`${ADMIN_TAP_SELECT} WHERE t.id = ?`)
    .get(tapId);

  return row === undefined ? undefined : mapAdminTapJoinedRow(database, row);
}

export function listAdminTapViews(database: DatabaseExecutor): AdminTapView[] {
  const rows = database
    .prepare<[], AdminTapJoinedRow>(`${ADMIN_TAP_SELECT} ORDER BY t.tap_number ASC`)
    .all();

  return rows.map((row) => mapAdminTapJoinedRow(database, row));
}

/**
 * The Admin list deliberately has a smaller SQL projection than the legacy
 * unpaged AdminTapView/API projection.  It contains only identity, lifecycle,
 * active assignment, beverage, and physical keg summary fields.  Public card
 * and health data are enriched by the web route through their authoritative
 * services after this bounded query returns.
 */
/** A Beverage's Admin name: its own for custom ones, else the Brewfather override or source. */
const BEVERAGE_NAME_CTE = `
  WITH beverage_projection AS (
    SELECT
      b.id AS beverage_id,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.name
        WHEN po.override_name_present = 1 AND po.name IS NOT NULL THEN po.name
        ELSE sp.name
      END AS beverage_name
    FROM beverages b
    LEFT JOIN custom_beverage_profiles cp ON cp.beverage_id = b.id
    LEFT JOIN brewfather_source_profiles sp ON sp.beverage_id = b.id
    LEFT JOIN brewfather_presentation_overrides po ON po.beverage_id = b.id
  )`;

const ADMIN_TAP_PAGE_FROM = `${BEVERAGE_NAME_CTE}
  SELECT
    t.id,
    t.tap_number,
    t.name,
    t.enabled,
    t.first_used_at,
    t.retired_at,
    a.id AS assignment_id,
    a.fill_id AS assignment_fill_id,
    a.assigned_at AS assignment_assigned_at,
    f.beverage_id,
    bp.beverage_name,
    k.id AS keg_id,
    k.keg_number,
    k.label AS keg_label,
    t.level_paused_at,
    t.updated_at
  FROM taps t
  LEFT JOIN tap_assignment_lifecycles a ON a.tap_id = t.id AND a.ended_at IS NULL
  LEFT JOIN fills f ON f.id = a.fill_id
  LEFT JOIN beverage_projection bp ON bp.beverage_id = f.beverage_id
  LEFT JOIN kegs k ON k.id = f.keg_id
`;

function adminTapPageWhere(query: { readonly q: string; readonly state: AdminTapPageState }): {
  readonly sql: string;
  readonly params: unknown[];
} {
  const clauses: string[] = [];
  const params: unknown[] = [];

  switch (query.state) {
    case "assigned":
      clauses.push("a.id IS NOT NULL");
      break;
    case "unassigned":
      clauses.push("a.id IS NULL");
      break;
    case "disabled":
      clauses.push("t.enabled = 0");
      break;
    case "retired":
      clauses.push("t.retired_at IS NOT NULL");
      break;
    case "all":
      break;
  }

  if (query.q.length > 0) {
    const escaped = query.q.replace(/[\\%_]/gu, (value) => `\\${value}`);
    const pattern = `%${escaped}%`;
    clauses.push(`(
      LOWER(COALESCE(t.name, '')) LIKE LOWER(?) ESCAPE '\\'
      OR CAST(t.tap_number AS TEXT) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(bp.beverage_name, '')) LIKE LOWER(?) ESCAPE '\\'
      OR CAST(COALESCE(k.keg_number, '') AS TEXT) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(k.label, '')) LIKE LOWER(?) ESCAPE '\\'
      OR LOWER(CASE WHEN a.id IS NOT NULL THEN 'assigned' ELSE 'unassigned' END) LIKE LOWER(?) ESCAPE '\\'
      OR LOWER(CASE WHEN t.retired_at IS NOT NULL THEN 'retired' WHEN t.enabled = 0 THEN 'disabled' ELSE 'enabled' END) LIKE LOWER(?) ESCAPE '\\'
    )`);
    params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }

  return {
    sql: clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`,
    params,
  };
}

function mapAdminTapPageRow(row: AdminTapPageRow): AdminTapPageItem {
  let assignment: AdminTapPageAssignment | null = null;
  if (
    row.assignment_id !== null &&
    row.assignment_fill_id !== null &&
    row.assignment_assigned_at !== null
  ) {
    assignment = {
      id: row.assignment_id,
      fillId: row.assignment_fill_id,
      beverageId: row.beverage_id,
      beverageName: row.beverage_name,
      kegId: row.keg_id,
      kegNumber: row.keg_number,
      kegLabel: row.keg_label,
      assignedAt: row.assignment_assigned_at,
    };
  }
  return {
    id: row.id,
    tapNumber: row.tap_number,
    name: row.name,
    enabled: row.enabled === 1,
    isRetired: row.retired_at !== null,
    firstUsedAt: row.first_used_at,
    retiredAt: row.retired_at,
    levelPausedAt: row.level_paused_at,
    assignment,
    updatedAt: row.updated_at,
  };
}

export function countAdminTapPage(
  database: DatabaseExecutor,
  query: { readonly q: string; readonly state: AdminTapPageState },
): number {
  const where = adminTapPageWhere(query);
  const row = database
    .prepare<unknown[], CountRow>(
      `WITH beverage_projection AS (
         SELECT
           b.id AS beverage_id,
           CASE
             WHEN b.ownership_type = 'custom' THEN cp.name
             WHEN po.override_name_present = 1 AND po.name IS NOT NULL THEN po.name
             ELSE sp.name
           END AS beverage_name
         FROM beverages b
         LEFT JOIN custom_beverage_profiles cp ON cp.beverage_id = b.id
         LEFT JOIN brewfather_source_profiles sp ON sp.beverage_id = b.id
         LEFT JOIN brewfather_presentation_overrides po ON po.beverage_id = b.id
       )
       SELECT COUNT(*) AS count
       FROM taps t
       LEFT JOIN tap_assignment_lifecycles a ON a.tap_id = t.id AND a.ended_at IS NULL
       LEFT JOIN fills f ON f.id = a.fill_id
       LEFT JOIN beverage_projection bp ON bp.beverage_id = f.beverage_id
       LEFT JOIN kegs k ON k.id = f.keg_id
       ${where.sql}`,
    )
    .get(...where.params);
  return row?.count ?? 0;
}

/** Return one deterministic 25-row Tap page directly from SQLite. */
export function listAdminTapPage(
  database: DatabaseExecutor,
  query: { readonly q: string; readonly state: AdminTapPageState; readonly page: number },
): AdminTapPageItem[] {
  const where = adminTapPageWhere(query);
  const offset = (query.page - 1) * 25;
  const rows = database
    .prepare<unknown[], AdminTapPageRow>(
      `${ADMIN_TAP_PAGE_FROM}
       ${where.sql}
       ORDER BY t.tap_number ASC, t.id ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...where.params, 25, offset);
  return rows.map(mapAdminTapPageRow);
}

interface TapFillHistoryRow {
  readonly assignment_id: string;
  readonly fill_id: string;
  readonly beverage_name: string | null;
  readonly keg_id: string | null;
  readonly keg_number: number | null;
  readonly keg_label: string | null;
  readonly assigned_at: string;
  readonly ended_at: string | null;
  readonly end_reason: string | null;
}

/** The newest `limit` Fills assigned to a Tap, current one included. */
export function listTapFillHistory(
  database: DatabaseExecutor,
  tapId: string,
  limit: number,
): TapFillHistoryEntry[] {
  return database
    .prepare<[string, number], TapFillHistoryRow>(
      `${BEVERAGE_NAME_CTE}
      SELECT
        a.id AS assignment_id,
        a.fill_id,
        bp.beverage_name,
        k.id AS keg_id,
        k.keg_number,
        k.label AS keg_label,
        a.assigned_at,
        a.ended_at,
        a.end_reason
      FROM tap_assignment_lifecycles a
      LEFT JOIN fills f ON f.id = a.fill_id
      LEFT JOIN beverage_projection bp ON bp.beverage_id = f.beverage_id
      LEFT JOIN kegs k ON k.id = f.keg_id
      WHERE a.tap_id = ?
      ORDER BY a.assigned_at DESC, a.id DESC
      LIMIT ?`,
    )
    .all(tapId, limit)
    .map((row) => ({
      assignmentId: row.assignment_id,
      fillId: row.fill_id,
      beverageName: row.beverage_name,
      kegId: row.keg_id,
      kegNumber: row.keg_number,
      kegLabel: row.keg_label,
      assignedAt: row.assigned_at,
      endedAt: row.ended_at,
      endReason: row.end_reason,
    }));
}

export function listPublicTapViews(database: DatabaseExecutor): PublicTapView[] {
  const rows = database
    .prepare<[], PublicTapJoinedRow>(
      `SELECT
        t.tap_number,
        t.name,
        a.fill_id,
        f.beverage_id
       FROM taps t
       LEFT JOIN tap_assignment_lifecycles a ON a.tap_id = t.id AND a.ended_at IS NULL
       LEFT JOIN fills f ON f.id = a.fill_id
       WHERE t.enabled = 1 AND t.retired_at IS NULL
       ORDER BY t.tap_number ASC`,
    )
    .all();

  return rows.map((row) => {
    let activeFill: PublicTapView["activeFill"] = null;
    if (row.fill_id !== null && row.beverage_id !== null) {
      const pres = resolveEffectivePresentationFromDb(database, row.beverage_id);
      if (pres !== undefined) {
        activeFill = {
          fillId: row.fill_id,
          beverageName: pres.name,
          beverageType: pres.beverageType,
          beverageStyle: pres.style,
          beverageAbv: pres.abv,
        };
      }
    }
    return {
      tapNumber: row.tap_number,
      name: row.name,
      activeFill,
    };
  });
}
