import { PartyRepository } from "../tasting-parties/repository.ts";
import { tastingCount } from "../tasting/repository.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import { clearBrewingStatus } from "./repositories/brewing.ts";
import { appendDeletionAudit } from "../activity/deletion-audit.ts";
import {
  DEFAULT_BREWFATHER_ACCOUNT_ID,
  DEFAULT_BREWFATHER_DISCOVERY_STATUSES,
  type Beverage,
  type BeverageActorOptions,
  type BeverageDeletionImpact,
  type DeleteBeverageInput,
  type BeverageListQuery,
  type BeverageListRecord,
  type BeverageUsage,
  type BeverageCurrentFill,
  type BeverageOwnershipType,
  type BeverageSettings,
  type BeverageSourceRecipeSnapshot,
  type BrewfatherAccount,
  type BrewfatherBeverageLink,
  type BrewfatherLinkCounts,
  type BrewfatherCandidate,
  type BrewfatherCompletionPolicy,
  type BrewfatherPresentationOverrides,
  type BrewfatherSourceProfile,
  type BrewfatherSyncState,
  type CustomBeverageProfile,
  type CustomRecipe,
  type CustomRecipeIngredient,
  type CustomRecipeStep,
  type EffectiveBeveragePresentation,
  type RecipeSnapshotState,
} from "./types.ts";
import { type BeverageSensoryOverrides, type BeverageType } from "../../shared/beverages/types.ts";

interface BeverageRow {
  readonly id: string;
  readonly ownership_type: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BeverageListRow {
  readonly id: string;
  readonly ownership_type: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly name: string;
  readonly beverage_type: string;
  readonly style: string | null;
  readonly abv: number | null;
  readonly ibu: number | null;
  readonly og: number | null;
  readonly fg: number | null;
  readonly srm: number | null;
  readonly display_color: string | null;
  readonly description: string | null;
  readonly fill_glass: string | null;
  readonly manual_density_override: number | null;
  readonly current_usage: number;
}

interface BeverageSettingsRow {
  readonly id: number;
  readonly fallback_fg: number;
  readonly brewfather_completion_policy: string;
  readonly updated_at: string;
}

interface CustomProfileRow {
  readonly beverage_id: string;
  readonly name: string;
  readonly beverage_type: string;
  readonly style: string | null;
  readonly abv: number | null;
  readonly ibu: number | null;
  readonly og: number | null;
  readonly fg: number | null;
  readonly srm: number | null;
  readonly display_color: string | null;
  readonly description: string | null;
  readonly fill_glass: string | null;
  readonly manual_density_override: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CustomRecipeRow {
  readonly id: string;
  readonly beverage_id: string;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CustomRecipeIngredientRow {
  readonly id: string;
  readonly recipe_id: string;
  readonly sort_order: number;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly note: string | null;
}

interface CustomRecipeStepRow {
  readonly id: string;
  readonly recipe_id: string;
  readonly sort_order: number;
  readonly name: string;
  readonly temperature_c: number | null;
  readonly time_minutes: number | null;
  readonly note: string | null;
}

interface SensoryOverridesRow {
  readonly beverage_id: string;
  readonly malt: number | null;
  readonly hops: number | null;
  readonly bitterness: number | null;
  readonly sweetness: number | null;
  readonly body: number | null;
  readonly roast: number | null;
  readonly tartness: number | null;
  readonly alcohol: number | null;
  readonly updated_at: string;
}

interface BrewfatherAccountRow {
  readonly id: string;
  readonly user_id: string;
  readonly enabled: number;
  readonly discovery_statuses_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BrewfatherCandidateRow {
  readonly id: string;
  readonly account_id: string;
  readonly source_batch_id: string;
  readonly batch_name: string | null;
  readonly batch_number: string | null;
  readonly status: string;
  readonly brewer: string | null;
  readonly recipe_name: string | null;
  readonly style: string | null;
  readonly brew_date: string | null;
  readonly estimated_og: number | null;
  readonly estimated_fg: number | null;
  readonly estimated_abv: number | null;
  readonly estimated_ibu: number | null;
  readonly estimated_srm: number | null;
  readonly raw_summary_json: string | null;
  readonly summary_fingerprint: string;
  readonly synced_at: string;
}

interface BrewfatherLinkRow {
  readonly beverage_id: string;
  readonly account_id: string;
  readonly source_batch_id: string;
  readonly sync_state: string;
  readonly last_synced_at: string | null;
  readonly last_error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BrewfatherSourceProfileRow {
  readonly beverage_id: string;
  readonly name: string;
  readonly beverage_type: string;
  readonly style: string | null;
  readonly abv: number | null;
  readonly ibu: number | null;
  readonly og: number | null;
  readonly fg: number | null;
  readonly srm: number | null;
  readonly display_color: string | null;
  readonly description: string | null;
  readonly raw_source_json: string | null;
  readonly source_fingerprint: string;
  readonly updated_at: string;
}

interface PresentationOverridesRow {
  readonly beverage_id: string;
  readonly override_name_present: number;
  readonly name: string | null;
  readonly override_beverage_type_present: number;
  readonly beverage_type: string | null;
  readonly override_style_present: number;
  readonly style: string | null;
  readonly override_abv_present: number;
  readonly abv: number | null;
  readonly override_ibu_present: number;
  readonly ibu: number | null;
  readonly override_og_present: number;
  readonly og: number | null;
  readonly override_fg_present: number;
  readonly fg: number | null;
  readonly override_srm_present: number;
  readonly srm: number | null;
  readonly override_display_color_present: number;
  readonly display_color: string | null;
  readonly override_description_present: number;
  readonly description: string | null;
  readonly override_fill_glass_present: number;
  readonly fill_glass: string | null;
  readonly override_manual_density_override_present: number;
  readonly manual_density_override: number | null;
  readonly updated_at: string;
}

interface RecipeSnapshotRow {
  readonly id: string;
  readonly beverage_id: string;
  readonly account_id: string;
  readonly source_batch_id: string;
  readonly source_recipe_id: string | null;
  readonly state: string;
  readonly version: number;
  readonly recipe_json: string;
  readonly recipe_fingerprint: string;
  readonly created_at: string;
}

function mapBeverage(row: BeverageRow): Beverage {
  return {
    id: row.id,
    ownershipType: row.ownership_type as BeverageOwnershipType,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCustomProfile(row: CustomProfileRow): CustomBeverageProfile {
  return {
    beverageId: row.beverage_id,
    name: row.name,
    beverageType: row.beverage_type as BeverageType,
    style: row.style,
    abv: row.abv,
    ibu: row.ibu,
    og: row.og,
    fg: row.fg,
    srm: row.srm,
    displayColor: row.display_color,
    description: row.description,
    fillGlass: row.fill_glass,
    manualDensityOverride: row.manual_density_override,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSensoryOverrides(row: SensoryOverridesRow): BeverageSensoryOverrides {
  return {
    beverageId: row.beverage_id,
    malt: row.malt,
    hops: row.hops,
    bitterness: row.bitterness,
    sweetness: row.sweetness,
    body: row.body,
    roast: row.roast,
    tartness: row.tartness,
    alcohol: row.alcohol,
    updatedAt: row.updated_at,
  };
}

function mapBrewfatherAccount(row: BrewfatherAccountRow): BrewfatherAccount {
  let discoveryStatuses: readonly string[] = [
    "Planning",
    "Brewing",
    "Fermenting",
    "Conditioning",
    "Completed",
  ];
  try {
    const parsed: unknown = JSON.parse(row.discovery_statuses_json);
    if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === "string")) {
      discoveryStatuses = parsed;
    }
  } catch {
    // fallback
  }
  return {
    id: row.id,
    userId: row.user_id,
    enabled: row.enabled === 1,
    discoveryStatuses,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCandidate(row: BrewfatherCandidateRow): BrewfatherCandidate {
  return {
    id: row.id,
    accountId: row.account_id,
    sourceBatchId: row.source_batch_id,
    batchName: row.batch_name,
    batchNumber: row.batch_number,
    status: row.status,
    brewer: row.brewer,
    recipeName: row.recipe_name,
    style: row.style,
    brewDate: row.brew_date,
    estimatedOg: row.estimated_og,
    estimatedFg: row.estimated_fg,
    estimatedAbv: row.estimated_abv,
    estimatedIbu: row.estimated_ibu,
    estimatedSrm: row.estimated_srm,
    rawSummaryJson: row.raw_summary_json,
    summaryFingerprint: row.summary_fingerprint,
    syncedAt: row.synced_at,
  };
}

function mapBrewfatherLink(row: BrewfatherLinkRow): BrewfatherBeverageLink {
  return {
    beverageId: row.beverage_id,
    accountId: row.account_id,
    sourceBatchId: row.source_batch_id,
    syncState: row.sync_state as BrewfatherSyncState,
    lastSyncedAt: row.last_synced_at,
    lastErrorMessage: row.last_error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSourceProfile(row: BrewfatherSourceProfileRow): BrewfatherSourceProfile {
  return {
    beverageId: row.beverage_id,
    name: row.name,
    beverageType: row.beverage_type as BeverageType,
    style: row.style,
    abv: row.abv,
    ibu: row.ibu,
    og: row.og,
    fg: row.fg,
    srm: row.srm,
    displayColor: row.display_color,
    description: row.description,
    rawSourceJson: row.raw_source_json,
    sourceFingerprint: row.source_fingerprint,
    updatedAt: row.updated_at,
  };
}

function mapPresentationOverrides(row: PresentationOverridesRow): BrewfatherPresentationOverrides {
  return {
    beverageId: row.beverage_id,
    overrideNamePresent: row.override_name_present === 1,
    name: row.name,
    overrideBeverageTypePresent: row.override_beverage_type_present === 1,
    beverageType: row.beverage_type as BeverageType | null,
    overrideStylePresent: row.override_style_present === 1,
    style: row.style,
    overrideAbvPresent: row.override_abv_present === 1,
    abv: row.abv,
    overrideIbuPresent: row.override_ibu_present === 1,
    ibu: row.ibu,
    overrideOgPresent: row.override_og_present === 1,
    og: row.og,
    overrideFgPresent: row.override_fg_present === 1,
    fg: row.fg,
    overrideSrmPresent: row.override_srm_present === 1,
    srm: row.srm,
    overrideDisplayColorPresent: row.override_display_color_present === 1,
    displayColor: row.display_color,
    overrideDescriptionPresent: row.override_description_present === 1,
    description: row.description,
    overrideFillGlassPresent: row.override_fill_glass_present === 1,
    fillGlass: row.fill_glass,
    overrideManualDensityOverridePresent: row.override_manual_density_override_present === 1,
    manualDensityOverride: row.manual_density_override,
    updatedAt: row.updated_at,
  };
}

function mapRecipeSnapshot(row: RecipeSnapshotRow): BeverageSourceRecipeSnapshot {
  return {
    id: row.id,
    beverageId: row.beverage_id,
    accountId: row.account_id,
    sourceBatchId: row.source_batch_id,
    sourceRecipeId: row.source_recipe_id,
    state: row.state as RecipeSnapshotState,
    version: row.version,
    recipeJson: row.recipe_json,
    recipeFingerprint: row.recipe_fingerprint,
    createdAt: row.created_at,
  };
}

export function readBeverageSettings(database: DatabaseExecutor): BeverageSettings {
  const row = database
    .prepare<[], BeverageSettingsRow>(
      `SELECT id, fallback_fg, brewfather_completion_policy, updated_at
       FROM beverage_settings
       WHERE id = 1`,
    )
    .get();

  if (row === undefined) {
    throw new Error("Beverage settings are missing from database");
  }

  return {
    fallbackFg: row.fallback_fg,
    brewfatherCompletionPolicy: row.brewfather_completion_policy as BrewfatherCompletionPolicy,
    updatedAt: row.updated_at,
  };
}

export function updateBeverageSettings(
  database: DatabaseExecutor,
  settings: Partial<Pick<BeverageSettings, "fallbackFg" | "brewfatherCompletionPolicy">>,
  now: string,
): BeverageSettings {
  const current = readBeverageSettings(database);
  const fallbackFg = settings.fallbackFg ?? current.fallbackFg;
  const brewfatherCompletionPolicy =
    settings.brewfatherCompletionPolicy ?? current.brewfatherCompletionPolicy;

  database
    .prepare<[number, string, string]>(
      `UPDATE beverage_settings
       SET fallback_fg = ?, brewfather_completion_policy = ?, updated_at = ?
       WHERE id = 1`,
    )
    .run(fallbackFg, brewfatherCompletionPolicy, now);

  return {
    fallbackFg,
    brewfatherCompletionPolicy,
    updatedAt: now,
  };
}

export function insertBeverage(database: DatabaseExecutor, beverage: Beverage): void {
  database
    .prepare<[string, string, string, string]>(
      `INSERT INTO beverages (id, ownership_type, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(beverage.id, beverage.ownershipType, beverage.createdAt, beverage.updatedAt);
}

export function readBeverage(database: DatabaseExecutor, beverageId: string): Beverage | undefined {
  const row = database
    .prepare<[string], BeverageRow>(
      `SELECT id, ownership_type, created_at, updated_at
       FROM beverages
       WHERE id = ?`,
    )
    .get(beverageId);
  return row ? mapBeverage(row) : undefined;
}

export function listBeverages(database: DatabaseExecutor): readonly Beverage[] {
  const rows = database
    .prepare<[], BeverageRow>(
      `SELECT id, ownership_type, created_at, updated_at
       FROM beverages
       ORDER BY created_at DESC`,
    )
    .all();
  return rows.map(mapBeverage);
}

const BEVERAGE_LIST_PAGE_SIZE = 25;
const MAX_BEVERAGE_LIST_PAGE = 10_000;
const MAX_BEVERAGE_LIST_QUERY_BYTES = 80;

/**
 * The index projection is intentionally assembled in SQL. This keeps the
 * authenticated list to one bounded query plus one count query and avoids
 * turning each row into a detail read.
 */
const BEVERAGE_LIST_CTE = `
  WITH beverage_projection AS (
    SELECT
      b.id,
      b.ownership_type,
      b.created_at,
      b.updated_at,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.name
        WHEN po.override_name_present = 1 THEN po.name
        ELSE sp.name
      END AS name,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.beverage_type
        WHEN po.override_beverage_type_present = 1 THEN po.beverage_type
        ELSE sp.beverage_type
      END AS beverage_type,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.style
        WHEN po.override_style_present = 1 THEN po.style
        ELSE sp.style
      END AS style,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.abv
        WHEN po.override_abv_present = 1 THEN po.abv
        ELSE sp.abv
      END AS abv,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.ibu
        WHEN po.override_ibu_present = 1 THEN po.ibu
        ELSE sp.ibu
      END AS ibu,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.og
        WHEN po.override_og_present = 1 THEN po.og
        ELSE sp.og
      END AS og,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.fg
        WHEN po.override_fg_present = 1 THEN po.fg
        ELSE sp.fg
      END AS fg,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.srm
        WHEN po.override_srm_present = 1 THEN po.srm
        ELSE sp.srm
      END AS srm,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.display_color
        WHEN po.override_display_color_present = 1 THEN po.display_color
        ELSE sp.display_color
      END AS display_color,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.description
        WHEN po.override_description_present = 1 THEN po.description
        ELSE sp.description
      END AS description,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.fill_glass
        WHEN po.override_fill_glass_present = 1 THEN po.fill_glass
        ELSE NULL
      END AS fill_glass,
      CASE
        WHEN b.ownership_type = 'custom' THEN cp.manual_density_override
        WHEN po.override_manual_density_override_present = 1 THEN po.manual_density_override
        ELSE NULL
      END AS manual_density_override,
      (
        SELECT COUNT(*)
        FROM fills f
        WHERE f.beverage_id = b.id AND f.ended_at IS NULL
      ) AS current_usage
    FROM beverages b
    LEFT JOIN custom_beverage_profiles cp
      ON cp.beverage_id = b.id AND b.ownership_type = 'custom'
    LEFT JOIN brewfather_source_profiles sp
      ON sp.beverage_id = b.id AND b.ownership_type = 'brewfather'
    LEFT JOIN brewfather_presentation_overrides po
      ON po.beverage_id = b.id AND b.ownership_type = 'brewfather'
  )`;

function normalizedListQuery(query: BeverageListQuery = {}): {
  readonly q: string;
  readonly page: number;
} {
  const rawQuery = typeof query.q === "string" ? query.q.trim() : "";
  const q = rawQuery.slice(0, MAX_BEVERAGE_LIST_QUERY_BYTES);
  const rawPage = query.page;
  const page =
    typeof rawPage === "number" && Number.isFinite(rawPage) && Number.isInteger(rawPage)
      ? Math.min(MAX_BEVERAGE_LIST_PAGE, Math.max(1, rawPage))
      : 1;
  return { q, page };
}

function listSearchClause(query: string): { readonly sql: string; readonly params: unknown[] } {
  if (query.length === 0) return { sql: "", params: [] };
  // Search text is literal: wildcard characters supplied by an operator do
  // not turn into an unbounded SQL pattern.
  const escaped = query.replace(/[\\%_]/gu, (value) => `\\${value}`);
  const pattern = `%${escaped}%`;
  return {
    sql: `WHERE LOWER(name) LIKE LOWER(?) ESCAPE '\\'
       OR LOWER(style) LIKE LOWER(?) ESCAPE '\\'
       OR LOWER(beverage_type) LIKE LOWER(?) ESCAPE '\\'
       OR LOWER(ownership_type) LIKE LOWER(?) ESCAPE '\\'`,
    params: [pattern, pattern, pattern, pattern],
  };
}

function mapBeverageListRow(row: BeverageListRow): BeverageListRecord {
  return {
    beverage: {
      id: row.id,
      ownershipType: row.ownership_type as Beverage["ownershipType"],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    effectivePresentation: {
      name: row.name || "Unknown Beverage",
      beverageType: row.beverage_type as BeverageType,
      style: row.style,
      abv: row.abv,
      ibu: row.ibu,
      og: row.og,
      fg: row.fg,
      srm: row.srm,
      displayColor: row.display_color,
      description: row.description,
      fillGlass: row.fill_glass,
      manualDensityOverride: row.manual_density_override,
    },
    currentUsage: Number.isFinite(row.current_usage) ? row.current_usage : 0,
  };
}

export function countBeverages(database: DatabaseExecutor, query: BeverageListQuery = {}): number {
  const normalized = normalizedListQuery(query);
  const search = listSearchClause(normalized.q);
  const row = database
    .prepare<unknown[], { readonly count: number }>(
      `${BEVERAGE_LIST_CTE}
       SELECT COUNT(*) AS count
       FROM beverage_projection
       ${search.sql}`,
    )
    .get(...search.params);
  return row?.count ?? 0;
}

export function listBeveragePage(
  database: DatabaseExecutor,
  query: BeverageListQuery = {},
): readonly BeverageListRecord[] {
  const normalized = normalizedListQuery(query);
  const search = listSearchClause(normalized.q);
  const offset = (normalized.page - 1) * BEVERAGE_LIST_PAGE_SIZE;
  const rows = database
    .prepare<unknown[], BeverageListRow>(
      `${BEVERAGE_LIST_CTE}
       SELECT id, ownership_type, created_at, updated_at,
              name, beverage_type, style, abv, ibu, og, fg, srm,
              display_color, description, fill_glass, manual_density_override,
              current_usage
       FROM beverage_projection
       ${search.sql}
       ORDER BY name COLLATE NOCASE ASC, id ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...search.params, BEVERAGE_LIST_PAGE_SIZE, offset);
  return rows.map(mapBeverageListRow);
}

export function readBeverageUsage(database: DatabaseExecutor, beverageId: string): BeverageUsage {
  const row = database
    .prepare<[string], { readonly current: number; readonly total: number }>(
      `SELECT
         COALESCE(SUM(CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END), 0) AS current,
         COUNT(*) AS total
       FROM fills
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return {
    current: row?.current ?? 0,
    total: row?.total ?? 0,
  };
}

/** Beverages in a keg now, on a Tap or On Deck. */
export function listBeverageIdsInKegs(database: DatabaseExecutor): ReadonlySet<string> {
  const rows = database
    .prepare<[], { readonly beverage_id: string }>(
      "SELECT DISTINCT beverage_id FROM fills WHERE ended_at IS NULL",
    )
    .all();
  return new Set(rows.map((row) => row.beverage_id));
}

interface CurrentBeverageFillRow {
  readonly id: string;
  readonly keg_id: string;
  readonly keg_number: number;
  readonly keg_label: string | null;
  readonly fill_date: string;
  readonly on_deck_order: number | null;
  readonly tap_id: string | null;
  readonly tap_number: number | null;
}

/** Return only the current, bounded Filled Keg projection used by Admin detail. */
export function readCurrentBeverageFills(
  database: DatabaseExecutor,
  beverageId: string,
  limit = 25,
): readonly BeverageCurrentFill[] {
  const boundedLimit = Math.max(1, Math.min(25, Math.trunc(limit)));
  const rows = database
    .prepare<[string, number], CurrentBeverageFillRow>(
      `SELECT f.id, f.keg_id, k.keg_number, k.label AS keg_label, f.fill_date,
              f.on_deck_order, active.tap_id, active.tap_number
       FROM fills f
       INNER JOIN kegs k ON k.id = f.keg_id
       LEFT JOIN (
         SELECT a.fill_id, a.tap_id, t.tap_number
         FROM tap_assignment_lifecycles a
         INNER JOIN taps t ON t.id = a.tap_id
         WHERE a.ended_at IS NULL
       ) active ON active.fill_id = f.id
       WHERE f.beverage_id = ? AND f.ended_at IS NULL
       ORDER BY CASE WHEN active.fill_id IS NOT NULL THEN 0
                     WHEN f.on_deck_order IS NOT NULL THEN 1 ELSE 2 END ASC,
                f.on_deck_order ASC, f.fill_date ASC, f.id ASC
       LIMIT ?`,
    )
    .all(beverageId, boundedLimit);
  return rows.map((row) => ({
    id: row.id,
    kegId: row.keg_id,
    kegNumber: row.keg_number,
    kegLabel: row.keg_label,
    fillDate: row.fill_date,
    state: row.tap_id !== null ? "on_tap" : row.on_deck_order !== null ? "on_deck" : "available",
    tapId: row.tap_id,
    tapNumber: row.tap_number,
  }));
}

export function touchBeverage(
  database: DatabaseExecutor,
  beverageId: string,
  updatedAt: string,
): void {
  database
    .prepare<[string, string]>(`UPDATE beverages SET updated_at = ? WHERE id = ?`)
    .run(updatedAt, beverageId);
}

/**
 * Advance a beverage revision only when the caller still owns the revision it
 * read.  Autosave uses this narrow compare-and-swap primitive before touching
 * the related presentation row.
 */
export function touchBeverageIfUpdatedAt(
  database: DatabaseExecutor,
  beverageId: string,
  expectedUpdatedAt: string,
  updatedAt: string,
): boolean {
  return (
    database
      .prepare<[string, string, string]>(
        `UPDATE beverages SET updated_at = ?
         WHERE id = ? AND updated_at = ?`,
      )
      .run(updatedAt, beverageId, expectedUpdatedAt).changes === 1
  );
}

export function insertCustomProfile(
  database: DatabaseExecutor,
  profile: CustomBeverageProfile,
): void {
  database
    .prepare<
      [
        string,
        string,
        string,
        string | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string | null,
        string | null,
        number | null,
        string,
        string,
      ]
    >(
      `INSERT INTO custom_beverage_profiles
       (beverage_id, name, beverage_type, style, abv, ibu, og, fg, srm,
        display_color, description, fill_glass, manual_density_override,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      profile.beverageId,
      profile.name,
      profile.beverageType,
      profile.style,
      profile.abv,
      profile.ibu,
      profile.og,
      profile.fg,
      profile.srm,
      profile.displayColor,
      profile.description,
      profile.fillGlass,
      profile.manualDensityOverride,
      profile.createdAt,
      profile.updatedAt,
    );
}

export function readCustomProfile(
  database: DatabaseExecutor,
  beverageId: string,
): CustomBeverageProfile | undefined {
  const row = database
    .prepare<[string], CustomProfileRow>(
      `SELECT beverage_id, name, beverage_type, style, abv, ibu, og, fg, srm,
              display_color, description, fill_glass, manual_density_override,
              created_at, updated_at
       FROM custom_beverage_profiles
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return row ? mapCustomProfile(row) : undefined;
}

export function updateCustomProfile(
  database: DatabaseExecutor,
  beverageId: string,
  updates: Partial<Omit<CustomBeverageProfile, "beverageId" | "createdAt" | "updatedAt">>,
  now: string,
): CustomBeverageProfile {
  const current = readCustomProfile(database, beverageId);
  if (current === undefined) {
    throw new ApplicationError({
      category: "not_found",
      code: "beverage.not_found",
      clientMessage: "Custom beverage profile was not found.",
    });
  }

  const updated: CustomBeverageProfile = {
    beverageId,
    name: updates.name ?? current.name,
    beverageType: updates.beverageType ?? current.beverageType,
    style: updates.style !== undefined ? updates.style : current.style,
    abv: updates.abv !== undefined ? updates.abv : current.abv,
    ibu: updates.ibu !== undefined ? updates.ibu : current.ibu,
    og: updates.og !== undefined ? updates.og : current.og,
    fg: updates.fg !== undefined ? updates.fg : current.fg,
    srm: updates.srm !== undefined ? updates.srm : current.srm,
    displayColor: updates.displayColor !== undefined ? updates.displayColor : current.displayColor,
    description: updates.description !== undefined ? updates.description : current.description,
    fillGlass: updates.fillGlass !== undefined ? updates.fillGlass : current.fillGlass,
    manualDensityOverride:
      updates.manualDensityOverride !== undefined
        ? updates.manualDensityOverride
        : current.manualDensityOverride,
    createdAt: current.createdAt,
    updatedAt: now,
  };

  database
    .prepare<
      [
        string,
        string,
        string | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string | null,
        string | null,
        number | null,
        string,
        string,
      ]
    >(
      `UPDATE custom_beverage_profiles
       SET name = ?, beverage_type = ?, style = ?, abv = ?, ibu = ?,
           og = ?, fg = ?, srm = ?, display_color = ?, description = ?,
           fill_glass = ?, manual_density_override = ?, updated_at = ?
       WHERE beverage_id = ?`,
    )
    .run(
      updated.name,
      updated.beverageType,
      updated.style,
      updated.abv,
      updated.ibu,
      updated.og,
      updated.fg,
      updated.srm,
      updated.displayColor,
      updated.description,
      updated.fillGlass,
      updated.manualDensityOverride,
      updated.updatedAt,
      beverageId,
    );

  database
    .prepare<[string, string]>(`UPDATE beverages SET updated_at = ? WHERE id = ?`)
    .run(now, beverageId);

  return updated;
}

export function saveCustomRecipe(
  database: DatabaseExecutor,
  beverageId: string,
  recipeInput: {
    readonly notes?: string | null;
    readonly ingredients?: readonly {
      readonly name: string;
      readonly amount?: number | null;
      readonly unit?: string | null;
      readonly note?: string | null;
    }[];
    readonly steps?: readonly {
      readonly name: string;
      readonly temperatureC?: number | null;
      readonly timeMinutes?: number | null;
      readonly note?: string | null;
    }[];
  },
  now: string,
  idFactory: () => string = randomUUID,
): CustomRecipe {
  // Delete existing recipe for this beverage if any (cascading ingredients and steps)
  database.prepare<[string]>(`DELETE FROM custom_recipes WHERE beverage_id = ?`).run(beverageId);

  const recipeId = idFactory();
  database
    .prepare<[string, string, string | null, string, string]>(
      `INSERT INTO custom_recipes (id, beverage_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(recipeId, beverageId, recipeInput.notes ?? null, now, now);

  const ingredients: CustomRecipeIngredient[] = [];
  if (recipeInput.ingredients !== undefined) {
    for (let index = 0; index < recipeInput.ingredients.length; index += 1) {
      const ing = recipeInput.ingredients[index]!;
      const ingId = idFactory();
      database
        .prepare<[string, string, number, string, number | null, string | null, string | null]>(
          `INSERT INTO custom_recipe_ingredients
           (id, recipe_id, sort_order, name, amount, unit, note)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ingId,
          recipeId,
          index,
          ing.name,
          ing.amount ?? null,
          ing.unit ?? null,
          ing.note ?? null,
        );
      ingredients.push({
        id: ingId,
        recipeId,
        sortOrder: index,
        name: ing.name,
        amount: ing.amount ?? null,
        unit: ing.unit ?? null,
        note: ing.note ?? null,
      });
    }
  }

  const steps: CustomRecipeStep[] = [];
  if (recipeInput.steps !== undefined) {
    for (let index = 0; index < recipeInput.steps.length; index += 1) {
      const step = recipeInput.steps[index]!;
      const stepId = idFactory();
      database
        .prepare<[string, string, number, string, number | null, number | null, string | null]>(
          `INSERT INTO custom_recipe_steps
           (id, recipe_id, sort_order, name, temperature_c, time_minutes, note)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          stepId,
          recipeId,
          index,
          step.name,
          step.temperatureC ?? null,
          step.timeMinutes ?? null,
          step.note ?? null,
        );
      steps.push({
        id: stepId,
        recipeId,
        sortOrder: index,
        name: step.name,
        temperatureC: step.temperatureC ?? null,
        timeMinutes: step.timeMinutes ?? null,
        note: step.note ?? null,
      });
    }
  }

  // If a detached recipe snapshot existed for this beverage, mark it superseded
  database
    .prepare<[string]>(
      `UPDATE beverage_source_recipe_snapshots
       SET state = 'superseded'
       WHERE beverage_id = ? AND state = 'detached'`,
    )
    .run(beverageId);

  return {
    id: recipeId,
    beverageId,
    notes: recipeInput.notes ?? null,
    ingredients,
    steps,
    createdAt: now,
    updatedAt: now,
  };
}

export function readCustomRecipe(
  database: DatabaseExecutor,
  beverageId: string,
): CustomRecipe | undefined {
  const row = database
    .prepare<[string], CustomRecipeRow>(
      `SELECT id, beverage_id, notes, created_at, updated_at
       FROM custom_recipes
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  if (row === undefined) return undefined;

  const ingredientRows = database
    .prepare<[string], CustomRecipeIngredientRow>(
      `SELECT id, recipe_id, sort_order, name, amount, unit, note
       FROM custom_recipe_ingredients
       WHERE recipe_id = ?
       ORDER BY sort_order ASC`,
    )
    .all(row.id);

  const stepRows = database
    .prepare<[string], CustomRecipeStepRow>(
      `SELECT id, recipe_id, sort_order, name, temperature_c, time_minutes, note
       FROM custom_recipe_steps
       WHERE recipe_id = ?
       ORDER BY sort_order ASC`,
    )
    .all(row.id);

  return {
    id: row.id,
    beverageId: row.beverage_id,
    notes: row.notes,
    ingredients: ingredientRows.map((r) => ({
      id: r.id,
      recipeId: r.recipe_id,
      sortOrder: r.sort_order,
      name: r.name,
      amount: r.amount,
      unit: r.unit,
      note: r.note,
    })),
    steps: stepRows.map((r) => ({
      id: r.id,
      recipeId: r.recipe_id,
      sortOrder: r.sort_order,
      name: r.name,
      temperatureC: r.temperature_c,
      timeMinutes: r.time_minutes,
      note: r.note,
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function deleteCustomRecipe(database: DatabaseExecutor, beverageId: string): boolean {
  const result = database
    .prepare<[string]>(`DELETE FROM custom_recipes WHERE beverage_id = ?`)
    .run(beverageId);
  return result.changes > 0;
}

export function upsertSensoryOverrides(
  database: DatabaseExecutor,
  beverageId: string,
  overrides: Partial<Omit<BeverageSensoryOverrides, "beverageId" | "updatedAt">>,
  now: string,
): BeverageSensoryOverrides {
  const current = readSensoryOverrides(database, beverageId);
  const updated: BeverageSensoryOverrides = {
    beverageId,
    malt: overrides.malt !== undefined ? overrides.malt : (current?.malt ?? null),
    hops: overrides.hops !== undefined ? overrides.hops : (current?.hops ?? null),
    bitterness:
      overrides.bitterness !== undefined ? overrides.bitterness : (current?.bitterness ?? null),
    sweetness:
      overrides.sweetness !== undefined ? overrides.sweetness : (current?.sweetness ?? null),
    body: overrides.body !== undefined ? overrides.body : (current?.body ?? null),
    roast: overrides.roast !== undefined ? overrides.roast : (current?.roast ?? null),
    tartness: overrides.tartness !== undefined ? overrides.tartness : (current?.tartness ?? null),
    alcohol: overrides.alcohol !== undefined ? overrides.alcohol : (current?.alcohol ?? null),
    updatedAt: now,
  };

  database
    .prepare<
      [
        string,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string,
      ]
    >(
      `INSERT INTO beverage_sensory_overrides
       (beverage_id, malt, hops, bitterness, sweetness, body, roast, tartness, alcohol, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (beverage_id) DO UPDATE SET
         malt = excluded.malt,
         hops = excluded.hops,
         bitterness = excluded.bitterness,
         sweetness = excluded.sweetness,
         body = excluded.body,
         roast = excluded.roast,
         tartness = excluded.tartness,
         alcohol = excluded.alcohol,
         updated_at = excluded.updated_at`,
    )
    .run(
      updated.beverageId,
      updated.malt,
      updated.hops,
      updated.bitterness,
      updated.sweetness,
      updated.body,
      updated.roast,
      updated.tartness,
      updated.alcohol,
      updated.updatedAt,
    );

  return updated;
}

export function readSensoryOverrides(
  database: DatabaseExecutor,
  beverageId: string,
): BeverageSensoryOverrides | undefined {
  const row = database
    .prepare<[string], SensoryOverridesRow>(
      `SELECT beverage_id, malt, hops, bitterness, sweetness, body, roast, tartness, alcohol, updated_at
       FROM beverage_sensory_overrides
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return row ? mapSensoryOverrides(row) : undefined;
}

export function upsertBrewfatherAccountIdentity(
  database: DatabaseExecutor,
  userId: string,
  now: string,
): BrewfatherAccount {
  database
    .prepare<[string, string, number, string, string, string]>(
      `INSERT INTO brewfather_accounts
       (id, user_id, enabled, discovery_statuses_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         user_id = excluded.user_id,
         updated_at = excluded.updated_at`,
    )
    .run(
      DEFAULT_BREWFATHER_ACCOUNT_ID,
      userId,
      1,
      JSON.stringify(DEFAULT_BREWFATHER_DISCOVERY_STATUSES),
      now,
      now,
    );

  return readBrewfatherAccount(database)!;
}

export function updateBrewfatherAccountEnabled(
  database: DatabaseExecutor,
  enabled: boolean,
  now: string,
): BrewfatherAccount | undefined {
  const result = database
    .prepare<[number, string, string]>(
      `UPDATE brewfather_accounts
       SET enabled = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(enabled ? 1 : 0, now, DEFAULT_BREWFATHER_ACCOUNT_ID);

  return result.changes > 0 ? readBrewfatherAccount(database) : undefined;
}

export function updateBrewfatherAccountDiscoveryStatuses(
  database: DatabaseExecutor,
  discoveryStatuses: readonly string[],
  now: string,
): BrewfatherAccount | undefined {
  const result = database
    .prepare<[string, string, string]>(
      `UPDATE brewfather_accounts
       SET discovery_statuses_json = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(JSON.stringify(discoveryStatuses), now, DEFAULT_BREWFATHER_ACCOUNT_ID);

  return result.changes > 0 ? readBrewfatherAccount(database) : undefined;
}

export function readBrewfatherStatusStats(database: DatabaseExecutor): {
  readonly totalCandidates: number;
  readonly totalLinkedBeverages: number;
  readonly links: BrewfatherLinkCounts;
  readonly lastDataUpdateAt: string | null;
} {
  const candidates = database
    .prepare<[string], { readonly count: number; readonly latest_synced_at: string | null }>(
      `SELECT COUNT(*) AS count, MAX(synced_at) AS latest_synced_at
       FROM brewfather_candidate_cache
       WHERE account_id = ?`,
    )
    .get(DEFAULT_BREWFATHER_ACCOUNT_ID)!;

  const links = database
    .prepare<
      [string],
      {
        readonly count: number;
        readonly refreshed: number;
        readonly waiting: number;
        readonly oldest_synced_at: string | null;
        readonly latest_synced_at: string | null;
      }
    >(
      `SELECT COUNT(*) AS count,
              COUNT(*) FILTER (WHERE sync_state = 'synced') AS refreshed,
              COUNT(*) FILTER (WHERE sync_state = 'pending') AS waiting,
              MIN(last_synced_at) AS oldest_synced_at,
              MAX(last_synced_at) AS latest_synced_at
       FROM brewfather_beverage_links
       WHERE account_id = ?`,
    )
    .get(DEFAULT_BREWFATHER_ACCOUNT_ID)!;

  let lastDataUpdateAt: string | null = null;
  if (candidates.latest_synced_at !== null && links.latest_synced_at !== null) {
    lastDataUpdateAt =
      Date.parse(candidates.latest_synced_at) >= Date.parse(links.latest_synced_at)
        ? candidates.latest_synced_at
        : links.latest_synced_at;
  } else {
    lastDataUpdateAt = candidates.latest_synced_at ?? links.latest_synced_at;
  }

  return {
    totalCandidates: candidates.count,
    totalLinkedBeverages: links.count,
    links: {
      refreshed: links.refreshed,
      waiting: links.waiting,
      failed: links.count - links.refreshed - links.waiting,
      oldestRefreshAt: links.oldest_synced_at,
    },
    lastDataUpdateAt,
  };
}

export function readBrewfatherAccount(database: DatabaseExecutor): BrewfatherAccount | undefined {
  const row = database
    .prepare<[string], BrewfatherAccountRow>(
      `SELECT id, user_id, enabled, discovery_statuses_json, created_at, updated_at
       FROM brewfather_accounts
       WHERE id = ?`,
    )
    .get(DEFAULT_BREWFATHER_ACCOUNT_ID);
  return row ? mapBrewfatherAccount(row) : undefined;
}

export function upsertCandidate(
  database: DatabaseExecutor,
  candidate: Omit<BrewfatherCandidate, "id">,
  idFactory: () => string = randomUUID,
): BrewfatherCandidate {
  const existing = database
    .prepare<[string, string], { readonly id: string }>(
      `SELECT id FROM brewfather_candidate_cache WHERE account_id = ? AND source_batch_id = ?`,
    )
    .get(candidate.accountId, candidate.sourceBatchId);

  const id = existing?.id ?? idFactory();

  database
    .prepare<
      [
        string,
        string,
        string,
        string | null,
        string | null,
        string,
        string | null,
        string | null,
        string | null,
        string | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string,
        string,
      ]
    >(
      `INSERT INTO brewfather_candidate_cache
       (id, account_id, source_batch_id, batch_name, batch_number, status,
        brewer, recipe_name, style, brew_date, estimated_og, estimated_fg,
        estimated_abv, estimated_ibu, estimated_srm, raw_summary_json,
        summary_fingerprint, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, source_batch_id) DO UPDATE SET
         batch_name = excluded.batch_name,
         batch_number = excluded.batch_number,
         status = excluded.status,
         brewer = excluded.brewer,
         recipe_name = excluded.recipe_name,
         style = excluded.style,
         brew_date = excluded.brew_date,
         estimated_og = excluded.estimated_og,
         estimated_fg = excluded.estimated_fg,
         estimated_abv = excluded.estimated_abv,
         estimated_ibu = excluded.estimated_ibu,
         estimated_srm = excluded.estimated_srm,
         raw_summary_json = excluded.raw_summary_json,
         summary_fingerprint = excluded.summary_fingerprint,
         synced_at = excluded.synced_at`,
    )
    .run(
      id,
      candidate.accountId,
      candidate.sourceBatchId,
      candidate.batchName,
      candidate.batchNumber,
      candidate.status,
      candidate.brewer,
      candidate.recipeName,
      candidate.style,
      candidate.brewDate,
      candidate.estimatedOg,
      candidate.estimatedFg,
      candidate.estimatedAbv,
      candidate.estimatedIbu,
      candidate.estimatedSrm,
      candidate.rawSummaryJson,
      candidate.summaryFingerprint,
      candidate.syncedAt,
    );

  return { ...candidate, id };
}

export function readCandidate(
  database: DatabaseExecutor,
  sourceBatchId: string,
): BrewfatherCandidate | undefined {
  const row = database
    .prepare<[string, string], BrewfatherCandidateRow>(
      `SELECT id, account_id, source_batch_id, batch_name, batch_number, status,
              brewer, recipe_name, style, brew_date, estimated_og, estimated_fg,
              estimated_abv, estimated_ibu, estimated_srm, raw_summary_json,
              summary_fingerprint, synced_at
       FROM brewfather_candidate_cache
       WHERE account_id = ? AND source_batch_id = ?`,
    )
    .get(DEFAULT_BREWFATHER_ACCOUNT_ID, sourceBatchId);
  return row ? mapCandidate(row) : undefined;
}

export function listCandidates(database: DatabaseExecutor): readonly BrewfatherCandidate[] {
  const rows = database
    .prepare<[string], BrewfatherCandidateRow>(
      `SELECT id, account_id, source_batch_id, batch_name, batch_number, status,
              brewer, recipe_name, style, brew_date, estimated_og, estimated_fg,
              estimated_abv, estimated_ibu, estimated_srm, raw_summary_json,
              summary_fingerprint, synced_at
       FROM brewfather_candidate_cache
       WHERE account_id = ?
       ORDER BY synced_at DESC`,
    )
    .all(DEFAULT_BREWFATHER_ACCOUNT_ID);
  return rows.map(mapCandidate);
}

export function deleteCandidate(database: DatabaseExecutor, sourceBatchId: string): void {
  database
    .prepare<[string, string]>(
      `DELETE FROM brewfather_candidate_cache WHERE account_id = ? AND source_batch_id = ?`,
    )
    .run(DEFAULT_BREWFATHER_ACCOUNT_ID, sourceBatchId);
}

export function insertBeverageLink(database: DatabaseExecutor, link: BrewfatherBeverageLink): void {
  database
    .prepare<[string, string, string, string, string | null, string | null, string, string]>(
      `INSERT INTO brewfather_beverage_links
       (beverage_id, account_id, source_batch_id, sync_state, last_synced_at,
        last_error_message, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      link.beverageId,
      link.accountId,
      link.sourceBatchId,
      link.syncState,
      link.lastSyncedAt,
      link.lastErrorMessage,
      link.createdAt,
      link.updatedAt,
    );
}

export function readBeverageLink(
  database: DatabaseExecutor,
  beverageId: string,
): BrewfatherBeverageLink | undefined {
  const row = database
    .prepare<[string], BrewfatherLinkRow>(
      `SELECT beverage_id, account_id, source_batch_id, sync_state,
              last_synced_at, last_error_message, created_at, updated_at
       FROM brewfather_beverage_links
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return row ? mapBrewfatherLink(row) : undefined;
}

export function readBeverageLinkByBatch(
  database: DatabaseExecutor,
  sourceBatchId: string,
): BrewfatherBeverageLink | undefined {
  const row = database
    .prepare<[string, string], BrewfatherLinkRow>(
      `SELECT beverage_id, account_id, source_batch_id, sync_state,
              last_synced_at, last_error_message, created_at, updated_at
       FROM brewfather_beverage_links
       WHERE account_id = ? AND source_batch_id = ?`,
    )
    .get(DEFAULT_BREWFATHER_ACCOUNT_ID, sourceBatchId);
  return row ? mapBrewfatherLink(row) : undefined;
}

export function listBeverageLinks(database: DatabaseExecutor): readonly BrewfatherBeverageLink[] {
  const rows = database
    .prepare<[], BrewfatherLinkRow>(
      `SELECT beverage_id, account_id, source_batch_id, sync_state,
              last_synced_at, last_error_message, created_at, updated_at
       FROM brewfather_beverage_links`,
    )
    .all();
  return rows.map(mapBrewfatherLink);
}

/**
 * Link health only: the public header must not hydrate beverage profiles or recipes. A link that is
 * waiting for its turn is healthy.
 */
export function hasFailedBrewfatherLinks(database: DatabaseExecutor): boolean {
  return (
    database
      .prepare<[string], { unhealthy: number }>(
        `SELECT 1 AS unhealthy
         FROM beverages AS beverage
         LEFT JOIN brewfather_beverage_links AS link ON link.beverage_id = beverage.id
         LEFT JOIN brewfather_accounts AS account ON account.id = link.account_id
         WHERE beverage.ownership_type = 'brewfather'
           AND (
             link.beverage_id IS NULL OR
             (link.account_id = ? AND account.enabled = 1 AND link.sync_state IN ('error', 'stale'))
           )
         LIMIT 1`,
      )
      .get(DEFAULT_BREWFATHER_ACCOUNT_ID) !== undefined
  );
}

/**
 * Queue a refreshed link again because its batch changed. `updated_at` stays the time of the last
 * attempt, which decides whose turn it is; a failed link is already queued.
 */
/** The beverage that uses each recipe now, by the recipe's fingerprint. */
export function listRecipeOwners(database: DatabaseExecutor): ReadonlyMap<string, string> {
  return new Map(
    database
      .prepare<[], { readonly recipe_fingerprint: string; readonly beverage_id: string }>(
        `SELECT recipe_fingerprint, beverage_id FROM beverage_source_recipe_snapshots
         WHERE state IN ('linked_current', 'detached') ORDER BY created_at DESC, beverage_id`,
      )
      .all()
      .map((row) => [row.recipe_fingerprint, row.beverage_id]),
  );
}

export function markBeverageLinkChanged(database: DatabaseExecutor, beverageId: string): void {
  database
    .prepare<[string]>(
      `UPDATE brewfather_beverage_links SET sync_state = 'pending'
       WHERE beverage_id = ? AND sync_state = 'synced'`,
    )
    .run(beverageId);
}

export function updateBeverageLinkState(
  database: DatabaseExecutor,
  beverageId: string,
  syncState: BrewfatherSyncState,
  lastErrorMessage: string | null,
  now: string,
): void {
  database
    .prepare<[string, string, string, string | null, string, string]>(
      `UPDATE brewfather_beverage_links
       SET sync_state = ?,
           last_synced_at = CASE WHEN ? = 'synced' THEN ? ELSE last_synced_at END,
           last_error_message = ?,
           updated_at = ?
       WHERE beverage_id = ?`,
    )
    .run(syncState, syncState, now, lastErrorMessage, now, beverageId);
}

export function upsertSourceProfile(
  database: DatabaseExecutor,
  profile: BrewfatherSourceProfile,
): void {
  database
    .prepare<
      [
        string,
        string,
        string,
        string | null,
        number | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string | null,
        string | null,
        string,
        string,
      ]
    >(
      `INSERT INTO brewfather_source_profiles
       (beverage_id, name, beverage_type, style, abv, ibu, og, fg, srm,
        display_color, description, raw_source_json, source_fingerprint, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (beverage_id) DO UPDATE SET
         name = excluded.name,
         beverage_type = excluded.beverage_type,
         style = excluded.style,
         abv = excluded.abv,
         ibu = excluded.ibu,
         og = excluded.og,
         fg = excluded.fg,
         srm = excluded.srm,
         display_color = excluded.display_color,
         description = excluded.description,
         raw_source_json = excluded.raw_source_json,
         source_fingerprint = excluded.source_fingerprint,
         updated_at = excluded.updated_at`,
    )
    .run(
      profile.beverageId,
      profile.name,
      profile.beverageType,
      profile.style,
      profile.abv,
      profile.ibu,
      profile.og,
      profile.fg,
      profile.srm,
      profile.displayColor,
      profile.description,
      profile.rawSourceJson,
      profile.sourceFingerprint,
      profile.updatedAt,
    );
}

export function readSourceProfile(
  database: DatabaseExecutor,
  beverageId: string,
): BrewfatherSourceProfile | undefined {
  const row = database
    .prepare<[string], BrewfatherSourceProfileRow>(
      `SELECT beverage_id, name, beverage_type, style, abv, ibu, og, fg, srm,
              display_color, description, raw_source_json, source_fingerprint, updated_at
       FROM brewfather_source_profiles
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return row ? mapSourceProfile(row) : undefined;
}

export function upsertPresentationOverrides(
  database: DatabaseExecutor,
  overrides: BrewfatherPresentationOverrides,
): void {
  database
    .prepare<
      [
        string,
        number,
        string | null,
        number,
        string | null,
        number,
        string | null,
        number,
        number | null,
        number,
        number | null,
        number,
        number | null,
        number,
        number | null,
        number,
        number | null,
        number,
        string | null,
        number,
        string | null,
        number,
        string | null,
        number,
        number | null,
        string,
      ]
    >(
      `INSERT INTO brewfather_presentation_overrides
       (beverage_id,
        override_name_present, name,
        override_beverage_type_present, beverage_type,
        override_style_present, style,
        override_abv_present, abv,
        override_ibu_present, ibu,
        override_og_present, og,
        override_fg_present, fg,
        override_srm_present, srm,
        override_display_color_present, display_color,
        override_description_present, description,
        override_fill_glass_present, fill_glass,
        override_manual_density_override_present, manual_density_override,
        updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (beverage_id) DO UPDATE SET
         override_name_present = excluded.override_name_present,
         name = excluded.name,
         override_beverage_type_present = excluded.override_beverage_type_present,
         beverage_type = excluded.beverage_type,
         override_style_present = excluded.override_style_present,
         style = excluded.style,
         override_abv_present = excluded.override_abv_present,
         abv = excluded.abv,
         override_ibu_present = excluded.override_ibu_present,
         ibu = excluded.ibu,
         override_og_present = excluded.override_og_present,
         og = excluded.og,
         override_fg_present = excluded.override_fg_present,
         fg = excluded.fg,
         override_srm_present = excluded.override_srm_present,
         srm = excluded.srm,
         override_display_color_present = excluded.override_display_color_present,
         display_color = excluded.display_color,
         override_description_present = excluded.override_description_present,
         description = excluded.description,
         override_fill_glass_present = excluded.override_fill_glass_present,
         fill_glass = excluded.fill_glass,
         override_manual_density_override_present = excluded.override_manual_density_override_present,
         manual_density_override = excluded.manual_density_override,
         updated_at = excluded.updated_at`,
    )
    .run(
      overrides.beverageId,
      overrides.overrideNamePresent ? 1 : 0,
      overrides.name,
      overrides.overrideBeverageTypePresent ? 1 : 0,
      overrides.beverageType,
      overrides.overrideStylePresent ? 1 : 0,
      overrides.style,
      overrides.overrideAbvPresent ? 1 : 0,
      overrides.abv,
      overrides.overrideIbuPresent ? 1 : 0,
      overrides.ibu,
      overrides.overrideOgPresent ? 1 : 0,
      overrides.og,
      overrides.overrideFgPresent ? 1 : 0,
      overrides.fg,
      overrides.overrideSrmPresent ? 1 : 0,
      overrides.srm,
      overrides.overrideDisplayColorPresent ? 1 : 0,
      overrides.displayColor,
      overrides.overrideDescriptionPresent ? 1 : 0,
      overrides.description,
      overrides.overrideFillGlassPresent ? 1 : 0,
      overrides.fillGlass,
      overrides.overrideManualDensityOverridePresent ? 1 : 0,
      overrides.manualDensityOverride,
      overrides.updatedAt,
    );
}

export function readPresentationOverrides(
  database: DatabaseExecutor,
  beverageId: string,
): BrewfatherPresentationOverrides | undefined {
  const row = database
    .prepare<[string], PresentationOverridesRow>(
      `SELECT beverage_id,
              override_name_present, name,
              override_beverage_type_present, beverage_type,
              override_style_present, style,
              override_abv_present, abv,
              override_ibu_present, ibu,
              override_og_present, og,
              override_fg_present, fg,
              override_srm_present, srm,
              override_display_color_present, display_color,
              override_description_present, description,
              override_fill_glass_present, fill_glass,
              override_manual_density_override_present, manual_density_override,
              updated_at
       FROM brewfather_presentation_overrides
       WHERE beverage_id = ?`,
    )
    .get(beverageId);
  return row ? mapPresentationOverrides(row) : undefined;
}

export function saveRecipeSnapshot(
  database: DatabaseExecutor,
  snapshot: Omit<BeverageSourceRecipeSnapshot, "id" | "version">,
  idFactory: () => string = randomUUID,
): BeverageSourceRecipeSnapshot {
  const current = database
    .prepare<[string], { readonly version: number; readonly recipe_fingerprint: string }>(
      `SELECT version, recipe_fingerprint
       FROM beverage_source_recipe_snapshots
       WHERE beverage_id = ? AND state = 'linked_current'`,
    )
    .get(snapshot.beverageId);

  // If identical fingerprint already current, return it without duplicate insertion
  if (current !== undefined && current.recipe_fingerprint === snapshot.recipeFingerprint) {
    const existing = database
      .prepare<[string], RecipeSnapshotRow>(
        `SELECT id, beverage_id, account_id, source_batch_id, source_recipe_id,
                state, version, recipe_json, recipe_fingerprint, created_at
         FROM beverage_source_recipe_snapshots
         WHERE beverage_id = ? AND state = 'linked_current'`,
      )
      .get(snapshot.beverageId)!;
    return mapRecipeSnapshot(existing);
  }

  // If there's an existing linked_current snapshot, transition it to superseded
  if (current !== undefined) {
    database
      .prepare<[string]>(
        `UPDATE beverage_source_recipe_snapshots
         SET state = 'superseded'
         WHERE beverage_id = ? AND state = 'linked_current'`,
      )
      .run(snapshot.beverageId);
  }

  const nextVersion = (current?.version ?? 0) + 1;
  const id = idFactory();

  database
    .prepare<
      [string, string, string, string, string | null, string, number, string, string, string]
    >(
      `INSERT INTO beverage_source_recipe_snapshots
       (id, beverage_id, account_id, source_batch_id, source_recipe_id,
        state, version, recipe_json, recipe_fingerprint, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      snapshot.beverageId,
      snapshot.accountId,
      snapshot.sourceBatchId,
      snapshot.sourceRecipeId,
      snapshot.state,
      nextVersion,
      snapshot.recipeJson,
      snapshot.recipeFingerprint,
      snapshot.createdAt,
    );

  return {
    id,
    beverageId: snapshot.beverageId,
    accountId: snapshot.accountId,
    sourceBatchId: snapshot.sourceBatchId,
    sourceRecipeId: snapshot.sourceRecipeId,
    state: snapshot.state,
    version: nextVersion,
    recipeJson: snapshot.recipeJson,
    recipeFingerprint: snapshot.recipeFingerprint,
    createdAt: snapshot.createdAt,
  };
}

export function readRecipeSnapshots(
  database: DatabaseExecutor,
  beverageId: string,
): readonly BeverageSourceRecipeSnapshot[] {
  const rows = database
    .prepare<[string], RecipeSnapshotRow>(
      `SELECT id, beverage_id, account_id, source_batch_id, source_recipe_id,
              state, version, recipe_json, recipe_fingerprint, created_at
       FROM beverage_source_recipe_snapshots
       WHERE beverage_id = ?
       ORDER BY version DESC`,
    )
    .all(beverageId);
  return rows.map(mapRecipeSnapshot);
}

export function readCurrentRecipeSnapshot(
  database: DatabaseExecutor,
  beverageId: string,
): BeverageSourceRecipeSnapshot | undefined {
  const row = database
    .prepare<[string], RecipeSnapshotRow>(
      `SELECT id, beverage_id, account_id, source_batch_id, source_recipe_id,
              state, version, recipe_json, recipe_fingerprint, created_at
       FROM beverage_source_recipe_snapshots
       WHERE beverage_id = ? AND state IN ('linked_current', 'detached')
       ORDER BY version DESC
       LIMIT 1`,
    )
    .get(beverageId);
  return row ? mapRecipeSnapshot(row) : undefined;
}

/**
 * Executes the critical atomic Unlink-to-Custom transaction:
 * 1. Materializes current effective presentation values as Custom profile
 * 2. Updates beverage ownership_type to 'custom'
 * 3. Marks linked_current recipe snapshot as 'detached' and immutable
 * 4. Preserves manual sensory overrides (remains on beverage_sensory_overrides)
 * 5. Deletes active link, source profile, and presentation overrides
 * 6. Emits Activity Log entry
 *
 * All in ONE synchronous SQLite transaction.
 */
export function unlinkBeverageTransaction(
  database: DatabaseExecutor,
  beverageId: string,
  effectivePresentation: EffectiveBeveragePresentation,
  now: string,
  actorOptions: BeverageActorOptions = {},
): CustomBeverageProfile {
  return database.withTransaction(() => {
    const beverage = readBeverage(database, beverageId);
    if (beverage === undefined) {
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
    }

    if (beverage.ownershipType !== "brewfather") {
      throw new ApplicationError({
        category: "conflict",
        code: "beverage.not_linked",
        clientMessage: "Beverage is not currently linked to Brewfather.",
      });
    }

    // 1. Insert custom beverage profile with materialized effective values
    const customProfile: CustomBeverageProfile = {
      beverageId,
      name: effectivePresentation.name,
      beverageType: effectivePresentation.beverageType,
      style: effectivePresentation.style,
      abv: effectivePresentation.abv,
      ibu: effectivePresentation.ibu,
      og: effectivePresentation.og,
      fg: effectivePresentation.fg,
      srm: effectivePresentation.srm,
      displayColor: effectivePresentation.displayColor,
      description: effectivePresentation.description,
      fillGlass: effectivePresentation.fillGlass,
      manualDensityOverride: effectivePresentation.manualDensityOverride,
      createdAt: now,
      updatedAt: now,
    };
    insertCustomProfile(database, customProfile);

    // 2. Update beverage ownership type
    database
      .prepare<[string, string]>(
        `UPDATE beverages SET ownership_type = 'custom', updated_at = ? WHERE id = ?`,
      )
      .run(now, beverageId);

    // 3. Mark current recipe snapshot as detached
    database
      .prepare<[string]>(
        `UPDATE beverage_source_recipe_snapshots
         SET state = 'detached'
         WHERE beverage_id = ? AND state = 'linked_current'`,
      )
      .run(beverageId);

    // 4. Delete presentation overrides, source profile, and link
    database
      .prepare<[string]>(`DELETE FROM brewfather_presentation_overrides WHERE beverage_id = ?`)
      .run(beverageId);
    database
      .prepare<[string]>(`DELETE FROM brewfather_source_profiles WHERE beverage_id = ?`)
      .run(beverageId);
    database
      .prepare<[string]>(`DELETE FROM brewfather_beverage_links WHERE beverage_id = ?`)
      .run(beverageId);

    // 5. Forget where the batch was; hiding it and keeping it a mystery were the operator's choice
    clearBrewingStatus(database, beverageId, now);

    // 6. Append activity log
    appendActivity(database, {
      category: "domain",
      action: "transition",
      actorType: actorOptions.actorType ?? "admin",
      ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
      ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
      entityType: "beverage",
      entityId: beverageId,
      details: {
        transition: "unlinked",
        from_ownership: "brewfather",
        to_ownership: "custom",
        name: customProfile.name,
      },
      occurredAt: now,
    });

    return customProfile;
  });
}

export function calculateBeverageDeletionImpact(
  database: DatabaseExecutor,
  beverageId: string,
): BeverageDeletionImpact {
  const beverage = readBeverage(database, beverageId);
  if (beverage === undefined) {
    throw new ApplicationError({
      category: "not_found",
      code: "beverage.not_found",
      clientMessage: "Beverage was not found.",
    });
  }

  const name = readEffectiveBeverageName(database, beverage);
  /* The remaining counts are deliberately limited to tables with a
   * beverage_id foreign key and a stable, reliable row count. */
  const recipeCount =
    database
      .prepare<[string], { readonly count: number }>(
        `SELECT COUNT(*) as count FROM custom_recipes WHERE beverage_id = ?`,
      )
      .get(beverageId)?.count ?? 0;

  const sensoryCount =
    database
      .prepare<[string], { readonly count: number }>(
        `SELECT COUNT(*) as count FROM beverage_sensory_overrides WHERE beverage_id = ?`,
      )
      .get(beverageId)?.count ?? 0;

  const snapshotCount =
    database
      .prepare<[string], { readonly count: number }>(
        `SELECT COUNT(*) as count FROM beverage_source_recipe_snapshots WHERE beverage_id = ?`,
      )
      .get(beverageId)?.count ?? 0;

  let fillCount = 0;
  try {
    fillCount =
      database
        .prepare<[string], { readonly count: number }>(
          `SELECT COUNT(*) as count FROM fills WHERE beverage_id = ?`,
        )
        .get(beverageId)?.count ?? 0;
  } catch {
    fillCount = 0;
  }

  const impacts: { readonly code: string; readonly count: number }[] = [
    { code: "beverages", count: 1 },
  ];

  if (fillCount > 0) impacts.push({ code: "fills", count: fillCount });
  if (recipeCount > 0) impacts.push({ code: "custom_recipes", count: recipeCount });
  const tastings = tastingCount(database, beverageId);
  if (tastings) impacts.push({ code: "beverage_tastings", count: tastings });
  if (sensoryCount > 0) impacts.push({ code: "beverage_sensory_overrides", count: sensoryCount });
  if (snapshotCount > 0)
    impacts.push({ code: "beverage_source_recipe_snapshots", count: snapshotCount });

  const tastingPartyCount = new PartyRepository(database).countForBeverage(beverageId);
  return {
    ...(tastingPartyCount ? { tastingPartyCount } : {}),
    beverageId,
    name,
    ownershipType: beverage.ownershipType,
    impacts,
  };
}

function readEffectiveBeverageName(database: DatabaseExecutor, beverage: Beverage): string {
  const beverageId = beverage.id;
  let name = "Unnamed Beverage";
  if (beverage.ownershipType === "custom") {
    const cp = readCustomProfile(database, beverageId);
    if (cp) name = cp.name;
  } else {
    const sp = readSourceProfile(database, beverageId);
    const po = readPresentationOverrides(database, beverageId);
    if (po?.overrideNamePresent && po.name) {
      name = po.name;
    } else if (sp) {
      name = sp.name;
    }
  }

  return name;
}

const LAST_FILL_AUTO_DELETE_REASON = "Auto-deleted on permanent last fill deletion";

function deleteBeverageWithAuditInternal(
  database: DatabaseExecutor,
  beverageId: string,
  input: DeleteBeverageInput = {},
  actorOptions: BeverageActorOptions = {},
  requireConfirmation: boolean,
): BeverageDeletionImpact {
  const now = (actorOptions.now ?? (() => new Date()))().toISOString();

  return database.withTransaction(() => {
    const impact = calculateBeverageDeletionImpact(database, beverageId);
    if (requireConfirmation) {
      const confirmationName = input.confirmationName;
      if (confirmationName === undefined || confirmationName !== impact.name) {
        throw new ApplicationError({
          category: "validation",
          code: "beverage.delete_confirmation_required",
          clientMessage: "Type the exact current beverage name to confirm permanent deletion.",
        });
      }
    } else {
      const remainingFillCount =
        database
          .prepare<[string], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM fills WHERE beverage_id = ?`,
          )
          .get(beverageId)?.count ?? 0;
      if (remainingFillCount !== 0) {
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.auto_delete_requires_last_fill",
          clientMessage: "A beverage can only be auto-deleted after its last Fill is deleted.",
        });
      }
    }

    // Insert deletion audit
    appendDeletionAudit(database, {
      entityType: "beverage",
      entityId: beverageId,
      actorType: actorOptions.actorType ?? "admin",
      ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
      reason: input.reason ?? "Administrative deletion",
      impacts: impact.impacts,
      deletedAt: now,
    });

    // Delete beverage (FK cascading deletes custom profile, recipes, sensory, link, source profile, overrides, snapshots)
    database.prepare<[string]>(`DELETE FROM beverages WHERE id = ?`).run(beverageId);

    // Append activity
    appendActivity(database, {
      category: "domain",
      action: "deletion",
      actorType: actorOptions.actorType ?? "admin",
      ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
      ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
      entityType: "beverage",
      entityId: beverageId,
      details: { name: impact.name, ownershipType: impact.ownershipType },
      occurredAt: now,
    });

    return impact;
  });
}

/**
 * Lifecycle-only cascade used after FillService has atomically deleted the
 * last Fill and already authorized the optional auto-delete policy. It does
 * not accept client confirmation; all HTTP/Admin/API deletion paths must use
 * deleteBeverageWithAudit instead.
 */
export function deleteBeverageForLastFillCascade(
  database: DatabaseExecutor,
  beverageId: string,
  actorOptions: BeverageActorOptions = {},
): BeverageDeletionImpact {
  return deleteBeverageWithAuditInternal(
    database,
    beverageId,
    { reason: LAST_FILL_AUTO_DELETE_REASON },
    actorOptions,
    false,
  );
}

export function deleteBeverageWithAudit(
  database: DatabaseExecutor,
  beverageId: string,
  input: DeleteBeverageInput = {},
  actorOptions: BeverageActorOptions = {},
): BeverageDeletionImpact {
  return deleteBeverageWithAuditInternal(database, beverageId, input, actorOptions, true);
}
