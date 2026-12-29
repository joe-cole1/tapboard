import { normalizeBrewfatherBrewingInputs } from "./brewing.ts";
import type { BrewingInputFormat } from "../../../shared/beverages/brewing-types.ts";
import { createHash } from "node:crypto";
import { BREWFATHER_BATCH_STATUSES, type BrewfatherCandidate } from "../types.ts";
import { BEVERAGE_TYPES, type BeverageType } from "../../../shared/beverages/types.ts";

export { BREWFATHER_BATCH_STATUSES };

export const STATUS_SET = new Set<string>(BREWFATHER_BATCH_STATUSES);

export function inferBeverageType(rawType: string | null | undefined): BeverageType {
  const normalized = rawType?.toLowerCase();
  if (normalized && BEVERAGE_TYPES.includes(normalized as BeverageType)) {
    return normalized as BeverageType;
  }
  if (normalized === "cider") return "cider";
  if (normalized === "mead") return "mead";
  return "beer";
}

export interface SanitizedBatchSummary {
  readonly batchId: string;
  readonly batchName: string | null;
  readonly batchNumber: string | null;
  readonly beverageType: BeverageType;
  readonly status: string;
  readonly brewer: string | null;
  readonly recipeId: string | null;
  readonly recipeName: string | null;
  readonly styleId: string | null;
  readonly style: string | null;
  readonly description: string | null;
  readonly brewDate: string | null;
  readonly estimatedOg: number | null;
  readonly estimatedFg: number | null;
  readonly measuredOg: number | null;
  readonly measuredFg: number | null;
  readonly estimatedAbv: number | null;
  readonly measuredAbv: number | null;
  readonly estimatedIbu: number | null;
  readonly estimatedSrm: number | null;
  readonly rawSummaryJson: string;
  readonly summaryFingerprint: string;
}

export interface SanitizedSourceProfile {
  readonly name: string;
  readonly beverageType: BeverageType;
  readonly style: string | null;
  readonly abv: number | null;
  readonly ibu: number | null;
  readonly og: number | null;
  readonly fg: number | null;
  readonly srm: number | null;
  readonly displayColor: string | null;
  readonly description: string | null;
  readonly rawSourceJson: string;
  readonly sourceFingerprint: string;
}

export interface SanitizedRecipeSnapshot {
  readonly sourceRecipeId: string | null;
  readonly recipeJson: string;
  readonly recipeFingerprint: string;
}

export function cleanText(
  value: unknown,
  maxBytes: number,
  allowNumber: boolean = false,
): string | null {
  if (allowNumber && (typeof value === "number" || typeof value === "bigint")) {
    value = String(value);
  }
  if (typeof value !== "string") return null;
  const normalized = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127 ? " " : character;
  })
    .join("")
    .trim();
  if (!normalized) return null;
  // Bound once in bytes, then remove a partial trailing UTF-8 code point.
  const bytes = Buffer.from(normalized, "utf8");
  let end = Math.min(bytes.length, maxBytes);
  if (end < bytes.length) while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8").trim() || null;
}

export function finiteNumber(
  value: unknown,
  min: number = -1_000_000,
  max: number = 1_000_000,
): number | null {
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    typeof value === "boolean" ||
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))
  )
    return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function isoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const numeric = typeof value === "number" ? value : Number.NaN;
  const str = typeof value === "string" ? value : "";
  const epoch = Number.isFinite(numeric)
    ? numeric < 10_000_000_000
      ? numeric * 1000
      : numeric
    : str
      ? Date.parse(str)
      : Number.NaN;
  return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null;
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function buildSourceProfile(fields: {
  readonly name: string;
  readonly beverageType: BeverageType;
  readonly style: string | null;
  readonly abv: number | null;
  readonly ibu: number | null;
  readonly og: number | null;
  readonly fg: number | null;
  readonly srm: number | null;
  readonly displayColor: string | null;
  readonly description: string | null;
}): SanitizedSourceProfile {
  const profileRecord = {
    name: fields.name,
    beverageType: fields.beverageType,
    style: fields.style,
    abv: fields.abv,
    ibu: fields.ibu,
    og: fields.og,
    fg: fields.fg,
    srm: fields.srm,
    displayColor: fields.displayColor,
    description: fields.description,
  };
  const rawSourceJson = JSON.stringify(profileRecord);
  const sourceFingerprint = sha256Hex(rawSourceJson);

  return {
    ...profileRecord,
    rawSourceJson,
    sourceFingerprint,
  };
}

export function sanitizeBatchSummary(
  source: unknown,
  fallbackStatus?: string,
): SanitizedBatchSummary | null {
  if (typeof source !== "object" || source === null || Array.isArray(source)) return null;
  const s = source as Record<string, unknown>;
  const recipe = asObject(s.recipe);
  const style = asObject(recipe.style ?? s.style);

  const batchId = cleanText(s._id ?? s.id ?? s.batch_id, 256);
  const rawStatus = cleanText(s.status ?? fallbackStatus, 32);
  if (!batchId || !rawStatus) return null;

  const status = STATUS_SET.has(rawStatus) ? rawStatus : "Planning";

  const batchName = cleanText(s.name, 160);
  const batchNumber = cleanText(s.batchNo ?? s.batch_number, 64, true);
  const brewer = cleanText((s.brewer as Record<string, unknown>)?.name ?? s.brewer, 120);
  const recipeId = cleanText(recipe._id ?? recipe.id, 256);
  const recipeName = cleanText(recipe.name ?? s.name, 160);
  const styleId = cleanText(style._id ?? style.id, 256);
  const styleName = cleanText(style.name ?? recipe.style ?? s.style, 120);
  // Brewfather's drinker-facing recipe text is `teaser`; batch tasting notes stay private.
  const description = cleanText(recipe.teaser, 2000);

  const brewDate = isoDate(s.brewDate ?? s.brew_date);
  const estimatedOg = finiteNumber(s.estimatedOg, 0.5, 2.0);
  const estimatedFg = finiteNumber(s.estimatedFg, 0.5, 2.0);
  const measuredOg = finiteNumber(s.measuredOg, 0.5, 2.0);
  const measuredFg = finiteNumber(s.measuredFg, 0.5, 2.0);
  const estimatedAbv = finiteNumber(s.estimatedAbv, 0, 100);
  const measuredAbv = finiteNumber(s.measuredAbv, 0, 100);
  const estimatedIbu = finiteNumber(s.estimatedIbu, 0, 2000) ?? finiteNumber(recipe.ibu, 0, 2000);
  const estimatedSrm =
    finiteNumber(s.estimatedColor, 0, 100) ??
    finiteNumber(recipe.color, 0, 100) ??
    finiteNumber(recipe.srm, 0, 100);

  const beverageType = inferBeverageType(cleanText(recipe.type ?? s.type, 32));
  const sourceProfile = sanitizeBatchToSourceProfile(source)!;

  const summaryRecord = {
    batchId,
    batchName,
    batchNumber,
    beverageType,
    status,
    brewer,
    recipeId,
    recipeName,
    styleId,
    style: styleName,
    description,
    brewDate,
    estimatedOg,
    estimatedFg,
    measuredOg,
    measuredFg,
    estimatedAbv,
    measuredAbv,
    estimatedIbu,
    estimatedSrm,
  };

  const rawSummaryJson = JSON.stringify({
    ...summaryRecord,
    sourceProfile: {
      name: sourceProfile.name,
      beverageType: sourceProfile.beverageType,
      style: sourceProfile.style,
      abv: sourceProfile.abv,
      ibu: sourceProfile.ibu,
      og: sourceProfile.og,
      fg: sourceProfile.fg,
      srm: sourceProfile.srm,
      displayColor: sourceProfile.displayColor,
      description: sourceProfile.description,
    },
  });
  const summaryFingerprint = sha256Hex(rawSummaryJson);

  return {
    ...summaryRecord,
    rawSummaryJson,
    summaryFingerprint,
  };
}

export function sanitizeBatchToSourceProfile(batchData: unknown): SanitizedSourceProfile | null {
  if (typeof batchData !== "object" || batchData === null || Array.isArray(batchData)) return null;
  const s = batchData as Record<string, unknown>;
  const recipe = asObject(s.recipe);
  const style = asObject(recipe.style ?? s.style);

  const name = cleanText(recipe.name ?? s.name, 160) ?? "Brewfather Batch";
  const styleName = cleanText(style.name ?? recipe.style ?? s.style, 120);
  const description = cleanText(recipe.teaser, 4000);

  // Preference for measured values over estimated values for actual presentation
  const abv =
    finiteNumber(s.measuredAbv, 0, 100) ??
    finiteNumber(s.estimatedAbv, 0, 100) ??
    finiteNumber(recipe.abv, 0, 100);
  const ibu = finiteNumber(s.estimatedIbu, 0, 2000) ?? finiteNumber(recipe.ibu, 0, 2000);
  const og =
    finiteNumber(s.measuredOg, 0.5, 2.0) ??
    finiteNumber(s.estimatedOg, 0.5, 2.0) ??
    finiteNumber(recipe.og, 0.5, 2.0);
  const fg =
    finiteNumber(s.measuredFg, 0.5, 2.0) ??
    finiteNumber(s.estimatedFg, 0.5, 2.0) ??
    finiteNumber(recipe.fg, 0.5, 2.0);
  const srm =
    finiteNumber(s.estimatedColor, 0, 100) ??
    finiteNumber(recipe.color, 0, 100) ??
    finiteNumber(recipe.srm, 0, 100);

  const beverageType = inferBeverageType(cleanText(recipe.type ?? s.type, 32));

  return buildSourceProfile({
    name,
    beverageType,
    style: styleName,
    abv,
    ibu,
    og,
    fg,
    srm,
    displayColor: null,
    description,
  });
}

/**
 * Derive the initial Brewfather source profile from a cached candidate using the
 * exact same mapping and measured-over-estimated preference as batch sync.
 */
export function sourceProfileFromCandidate(candidate: BrewfatherCandidate): SanitizedSourceProfile {
  let parsedSummary: Record<string, unknown> = {};
  if (candidate.rawSummaryJson) {
    try {
      const parsed: unknown = JSON.parse(candidate.rawSummaryJson);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsedSummary = parsed as Record<string, unknown>;
      }
    } catch {
      parsedSummary = {};
    }
  }

  const embedded = parsedSummary.sourceProfile;
  if (embedded !== null && typeof embedded === "object" && !Array.isArray(embedded)) {
    const p = embedded as Record<string, unknown>;
    return buildSourceProfile({
      name: cleanText(p.name, 160) ?? "Brewfather Batch",
      beverageType: inferBeverageType(typeof p.beverageType === "string" ? p.beverageType : null),
      style: cleanText(p.style, 120),
      abv: finiteNumber(p.abv, 0, 100),
      ibu: finiteNumber(p.ibu, 0, 2000),
      og: finiteNumber(p.og, 0.5, 2.0),
      fg: finiteNumber(p.fg, 0.5, 2.0),
      srm: finiteNumber(p.srm, 0, 100),
      displayColor: cleanText(p.displayColor, 32),
      description: cleanText(p.description, 4000),
    });
  }

  return buildSourceProfile({
    name: cleanText(candidate.recipeName ?? candidate.batchName, 160) ?? "Brewfather Batch",
    beverageType: inferBeverageType(
      typeof parsedSummary.beverageType === "string" ? parsedSummary.beverageType : null,
    ),
    style: cleanText(candidate.style, 120),
    abv:
      finiteNumber(parsedSummary.measuredAbv, 0, 100) ??
      finiteNumber(parsedSummary.estimatedAbv, 0, 100) ??
      candidate.estimatedAbv,
    ibu: finiteNumber(parsedSummary.estimatedIbu, 0, 2000) ?? candidate.estimatedIbu,
    og:
      finiteNumber(parsedSummary.measuredOg, 0.5, 2.0) ??
      finiteNumber(parsedSummary.estimatedOg, 0.5, 2.0) ??
      candidate.estimatedOg,
    fg:
      finiteNumber(parsedSummary.measuredFg, 0.5, 2.0) ??
      finiteNumber(parsedSummary.estimatedFg, 0.5, 2.0) ??
      candidate.estimatedFg,
    srm: finiteNumber(parsedSummary.estimatedSrm, 0, 100) ?? candidate.estimatedSrm,
    displayColor: null,
    description: cleanText(parsedSummary.description, 4000),
  });
}

function sanitizeRecipeIngredients(recipe: Record<string, unknown>) {
  const sanitizeList = (list: unknown) => {
    if (!Array.isArray(list)) return [];
    return list
      .slice(0, 100)
      .map((item) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
        const i = item as Record<string, unknown>;
        return {
          id: cleanText(i._id ?? i.id, 256),
          name: cleanText(i.name, 160),
          supplier: cleanText(i.supplier, 120),
          origin: cleanText(i.origin, 120),
          type: cleanText(i.type, 80),
          use: cleanText(i.use, 80),
          amount: finiteNumber(i.amount, 0, 1_000_000),
          unit: cleanText(i.unit, 32),
          percentage: finiteNumber(i.percentage ?? i.percent, 0, 100),
          alpha: finiteNumber(i.alpha, 0, 100),
          color: finiteNumber(i.color, 0, 1000),
          time: finiteNumber(i.time, 0, 1_000_000),
          temperatureC: finiteNumber(i.temp ?? i.temperature, -100, 200),
        };
      })
      .filter(Boolean);
  };

  return {
    fermentables: sanitizeList(recipe.fermentables),
    hops: sanitizeList(recipe.hops),
    miscs: sanitizeList(recipe.miscs),
    yeasts: sanitizeList(recipe.yeasts),
  };
}

function sanitizeRecipeSteps(recipe: Record<string, unknown>) {
  const mash = asObject(recipe.mash);
  const steps = Array.isArray(mash.steps)
    ? mash.steps
    : Array.isArray(recipe.steps)
      ? recipe.steps
      : [];
  return steps
    .slice(0, 50)
    .map((step) => {
      if (typeof step !== "object" || step === null || Array.isArray(step)) return null;
      const s = step as Record<string, unknown>;
      return {
        name: cleanText(s.name, 120),
        type: cleanText(s.type, 64),
        temperatureC: finiteNumber(s.stepTemp ?? s.temp ?? s.temperature, -50, 150),
        timeMinutes: finiteNumber(s.stepTime ?? s.time, 0, 100_000),
        rampMinutes: finiteNumber(s.rampTime, 0, 100_000),
      };
    })
    .filter(Boolean);
}

export function sanitizeRecipeSnapshot(
  recipeData: unknown,
  batchData?: unknown,
  options: { readonly format?: BrewingInputFormat } = {},
): SanitizedRecipeSnapshot | null {
  if (typeof recipeData !== "object" || recipeData === null || Array.isArray(recipeData))
    return null;
  const r = recipeData as Record<string, unknown>;

  const sourceRecipeId = cleanText(r._id ?? r.id, 256);
  const name = cleanText(r.name, 160) ?? "Recipe";
  const style = asObject(r.style);
  const styleName = cleanText(style.name ?? r.style, 120);

  const sanitized = {
    snapshotSchemaVersion: 2,
    brewingInputs: normalizeBrewfatherBrewingInputs(r, batchData, options),
    name,
    style: styleName,
    type: cleanText(r.type, 64),
    author: cleanText(r.author, 120),
    description: cleanText(r.description, 4000),
    og: finiteNumber(r.og, 0.5, 2.0),
    fg: finiteNumber(r.fg, 0.5, 2.0),
    abv: finiteNumber(r.abv, 0, 100),
    ibu: finiteNumber(r.ibu, 0, 2000),
    color: finiteNumber(r.color, 0, 100),
    batchSize: finiteNumber(r.batchSize, 0, 100_000),
    boilTime: finiteNumber(r.boilTime, 0, 1000),
    ingredients: sanitizeRecipeIngredients(r),
    steps: sanitizeRecipeSteps(r),
  };

  const recipeJson = JSON.stringify(sanitized);
  if (Buffer.byteLength(recipeJson, "utf8") > 262144) return null;
  const recipeFingerprint = sha256Hex(recipeJson);

  return {
    sourceRecipeId,
    recipeJson,
    recipeFingerprint,
  };
}
