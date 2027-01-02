import { predictRecipeFlavor, resolveRecipeFeatures } from "./flavor/server-catalog.ts";
import type { PublicJudgingScore } from "../../shared/story/types.ts";
import { Buffer } from "node:buffer";

import { isApplicationError } from "../../shared/errors.ts";
import type { Logger } from "../../infrastructure/logging.ts";
import type { BeverageDetailResult, BeverageService } from "../beverages/service.ts";
import type {
  BeverageSourceRecipeSnapshot,
  EffectiveBeveragePresentation,
} from "../beverages/types.ts";
import type { BeverageType } from "../../shared/beverages/types.ts";
import type { PublicTapBadge, PublicTapCardView, PublicTapMetricView } from "../dashboard/types.ts";
import type { DisplaySettingsService } from "../display/service.ts";
import type { TapCardDisplaySettings } from "../../shared/display/types.ts";
import type { FillService } from "../fills/service.ts";
import type { AdminFillView } from "../fills/types.ts";
import { estimateWords } from "../../shared/forecasting/forecast.ts";
import type { ForecastService } from "../forecasting/service.ts";
import type { HealthService } from "../health/service.ts";
import type { BeverageNames, MessageNames, TapNames } from "../outbound/messages.ts";
import type { TapService } from "../taps/service.ts";
import type {
  ActiveAssignmentDetails,
  AdminTapView,
  PublicTapView,
  TapAssignmentMysteryConfig,
} from "../taps/types.ts";
import type { DetectorService } from "../telemetry/detector-service.ts";
import { showsNumber } from "../../shared/story/drink-numbers.ts";
import { MAX_SOURCE_JSON_BYTES, projectCustomRecipe, projectSourceRecipe } from "./recipe.ts";
import { effective } from "../../shared/story/profile.ts";

import type { Answers } from "../../shared/tasting/types.ts";
import {
  readBrewingInputs,
  normalizeCustomBrewingInputs,
  brewingInputsWithoutRecipe,
} from "../beverages/brewing-inputs.ts";
import { BEVERAGE_SENSORY_AXES } from "../../shared/beverages/types.ts";
import {
  OFFLINE_RECIPE_ACCOUNT_ID,
  RECIPE_FILE_FORMAT_NAMES,
  type RecipeFileFormat,
} from "../beverages/recipe-files/import.ts";
import type { BrewingInputs } from "../../shared/beverages/brewing-types.ts";
import type {
  PublicBeverageGuidance,
  AdminBeverageGuidance,
  SensoryPredictionMap,
  PublicStoryCurrentFillView,
  PublicStoryHistoryItem,
  PublicStoryPresentationView,
  PublicStoryRecipesView,
  PublicRecipeProjection,
  PublicStoryView,
  PublicStoryVesselView,
  MysteryVisibilityPolicy,
} from "../../shared/story/types.ts";
import { mysteryVisibilityPolicy } from "./visibility.ts";
import { beverageDisplayColor, drinkGlass, resolveVessel } from "./vessels.ts";

const MAX_SOURCE_SNAPSHOTS = 5;
const DEGRADED_WARNING_INTERVAL_MS = 15 * 60_000;
const DEFAULT_COLOR = "#D97706";
const DEFAULT_MYSTERY: TapAssignmentMysteryConfig = {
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

/** From the first drop until the level counts as steady again. */
const POURING_PHASES: readonly string[] = ["candidate", "pouring", "cooldown"];
const NOTHING_ON_TAP = "Nothing on this Tap";

export interface PublicStoryServiceDependencies {
  readonly publishedJudging?: (id: string) => PublicJudgingScore | null;
  readonly latestTasting?: (id: string) => Answers | undefined;
  readonly latestAdminTasting?: (id: string) => Answers | undefined;
  readonly tapService: TapService;
  readonly beverageService: BeverageService;
  readonly fillService: FillService;
  readonly detectorService: DetectorService;
  readonly forecastService: ForecastService;
  readonly healthService: HealthService;
  readonly displayService?: DisplaySettingsService;
  readonly logger?: Logger;
  readonly now?: () => Date;
}

type DegradedOperation =
  | "story.detector_diagnostics"
  | "story.forecast_summary"
  | "story.health"
  | "story.display_settings"
  | "story.pour_history"
  | "story.recipe_snapshots"
  | "story.reading_age"
  | "story.serving_temperature";

type DegradedSubject = { readonly tapId: string } | { readonly beverageId: string };

interface StoryContext {
  readonly tap: AdminTapView;
  readonly assignment: ActiveAssignmentDetails | null;
  readonly mystery: TapAssignmentMysteryConfig;
  readonly beverage: BeverageDetailResult | null;
  readonly fill: AdminFillView | null;
}

type HealthOverview = ReturnType<HealthService["getAdminOverview"]>;

interface RuntimeProjection {
  readonly remainingVolumeMl: number | null;
  readonly capacityMl: number | null;
  readonly temperatureC: number | null;
  readonly waitingForMeasurement: boolean;
  readonly measuredAt: string | null;
  /** False while a pour may be going on, so the level is still moving. */
  readonly settled: boolean;
  readonly pouring: boolean;
  readonly statusMessage: string | null;
  readonly servingsRemaining: number | null;
  readonly daysRemaining: number | null;
  readonly isNew: boolean;
  readonly fillPercent: number | null;
  readonly health: PublicTapCardView["health"];
}

/** What a Tap shows right now, for messages to destinations. */
export interface StoryTapState {
  readonly tap: TapNames;
  /** Null while nothing is on the Tap. */
  readonly beverage: BeverageNames | null;
  /** Tells one keg from the next. It must not go into a message. */
  readonly fillId: string | null;
  readonly settled: boolean;
  readonly fillPercent: number | null;
  readonly remainingVolumeMl: number | null;
  readonly capacityMl: number | null;
  readonly servingsRemaining: number | null;
  readonly temperatureC: number | null;
  readonly measuredAt: string | null;
  /** How old a reading may get before it no longer counts as current. */
  readonly oldAfterMs: number;
  readonly lineCleaning: { readonly cleanedAt: string | null; readonly dueAt: string | null };
}

type SafeSnapshotState = "linked_current" | "detached" | "superseded";

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Counts whole elapsed units, so it needs no time zone (which would reveal the household's). */
function lastReadingLabel(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return "Last reading under a minute ago";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1_440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1_440), "day"];
  return `Last reading ${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

function clampedPercent(volumeMl: number | null, capacityMl: number | null): number | null {
  if (
    volumeMl === null ||
    capacityMl === null ||
    !Number.isFinite(volumeMl) ||
    !Number.isFinite(capacityMl) ||
    capacityMl <= 0
  ) {
    return null;
  }
  return Math.round(Math.min(100, Math.max(0, (volumeMl / capacityMl) * 100)) * 10) / 10;
}

function isBeerLike(value: unknown): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "beer";
}

function sourceLabel(snapshot: BeverageSourceRecipeSnapshot): string {
  const state = safeSnapshotState(snapshot.state) ?? "superseded";
  if (state === "detached" && snapshot.accountId === OFFLINE_RECIPE_ACCOUNT_ID) {
    const format = readBrewingInputs(parseBoundedSourceRecipe(snapshot.recipeJson))?.format;
    return format !== undefined && Object.hasOwn(RECIPE_FILE_FORMAT_NAMES, format)
      ? `Imported ${RECIPE_FILE_FORMAT_NAMES[format as RecipeFileFormat]} recipe`
      : "Imported recipe";
  }
  if (state === "linked_current") return "Brewfather source recipe";
  if (state === "detached") return "Detached Brewfather source recipe";
  return "Superseded Brewfather source recipe";
}

function safeSnapshotState(value: unknown): SafeSnapshotState | null {
  return value === "linked_current" || value === "detached" || value === "superseded"
    ? value
    : null;
}

function safeSnapshotProvenance(snapshot: BeverageSourceRecipeSnapshot): {
  readonly label: string;
  readonly state: SafeSnapshotState;
  readonly version: number;
  readonly capturedAt: string | null;
} | null {
  const state = safeSnapshotState(snapshot.state);
  if (state === null) return null;
  return {
    label: sourceLabel(snapshot),
    state,
    version: Number.isInteger(snapshot.version) && snapshot.version >= 0 ? snapshot.version : 0,
    capturedAt: safeTimestamp(snapshot.createdAt),
  };
}

function boundedFreeze(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (Array.isArray(value)) {
    const result = value.slice(0, 200).map((item) => boundedFreeze(item, depth + 1));
    return Object.freeze(result);
  }
  if (typeof value !== "object" || value === null) return value;
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source).slice(0, 200)) {
    result[key] = boundedFreeze(source[key], depth + 1);
  }
  return Object.freeze(result);
}

function parseBoundedSourceRecipe(value: unknown): unknown {
  if (typeof value !== "string") return boundedFreeze(value);
  if (Buffer.byteLength(value, "utf8") > MAX_SOURCE_JSON_BYTES) return null;
  try {
    return boundedFreeze(JSON.parse(value));
  } catch {
    return null;
  }
}

function safeTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function safeHistoryItem(value: {
  readonly canonicalVolumeMl: number;
  readonly startedAt: string;
  readonly completedAt: string;
}): PublicStoryHistoryItem | null {
  const volumeMl = finiteNumber(value.canonicalVolumeMl);
  const startedAt = safeTimestamp(value.startedAt);
  const completedAt = safeTimestamp(value.completedAt);
  if (volumeMl === null || startedAt === null || completedAt === null) return null;
  return { volumeMl, startedAt, completedAt };
}

function visible(
  policy: MysteryVisibilityPolicy,
  key: keyof MysteryVisibilityPolicy["reveal"],
): boolean {
  return !policy.enabled || policy.reveal[key];
}

/** Mystery hides a number, or the kind of drink has no use for it. */
function visibleNumber(
  policy: MysteryVisibilityPolicy,
  beverageType: BeverageType,
  key: "ibu" | "og" | "fg",
): boolean {
  return visible(policy, key) && showsNumber(beverageType, key);
}

/** Recipe visibility never overrides the separate Mystery metric reveal flags. */
function visibleRecipe(
  recipe: PublicRecipeProjection | null,
  policy: MysteryVisibilityPolicy,
  beverageType: BeverageType,
): PublicRecipeProjection | null {
  if (recipe?.sheet == null) return recipe;
  const sheet = recipe.sheet;
  const og = visibleNumber(policy, beverageType, "og");
  const fg = visibleNumber(policy, beverageType, "fg");
  return {
    ...recipe,
    sheet: {
      ...sheet,
      summary: {
        ...sheet.summary,
        method: visible(policy, "beverage_type") ? sheet.summary.method : null,
        og: og ? sheet.summary.og : null,
        fg: fg ? sheet.summary.fg : null,
        abv: visible(policy, "abv") ? sheet.summary.abv : null,
        ibu: visibleNumber(policy, beverageType, "ibu") ? sheet.summary.ibu : null,
        colorSrm: visible(policy, "srm") ? sheet.summary.colorSrm : null,
      },
      measurements: {
        ...sheet.measurements,
        og: og ? sheet.measurements.og : null,
        fg: fg ? sheet.measurements.fg : null,
      },
    },
  };
}

/** Apply only explicit operator fields; density fallbacks never become flavor inputs. */
function effectiveBrewingInputs(detail: BeverageDetailResult, recipe: unknown): BrewingInputs {
  const presentation = detail.effectivePresentation;
  let inputs =
    detail.customRecipe != null
      ? normalizeCustomBrewingInputs(detail.customRecipe, presentation)
      : (readBrewingInputs(recipe) ?? brewingInputsWithoutRecipe(presentation));
  const scalars = { ...inputs.scalars };
  const overrides = detail.presentationOverrides;
  const fields = [
    ["og", "og", "overrideOgPresent"],
    ["fg", "fg", "overrideFgPresent"],
    ["abv", "abv", "overrideAbvPresent"],
    ["ibu", "ibu", "overrideIbuPresent"],
    ["color", "srm", "overrideSrmPresent"],
  ] as const;
  let gravityChanged = false;
  for (const [key, field, presence] of fields) {
    const explicit = overrides?.[presence] === true;
    // A detached profile is editable while its retained source snapshot is immutable.
    const detachedChange =
      detail.beverage.ownershipType === "custom" &&
      detail.customRecipe == null &&
      presentation[field] !== scalars[key].value;
    if (!explicit && !detachedChange) continue;
    scalars[key] = {
      value: presentation[field],
      unit: scalars[key].unit,
      sourcePath: `operator.${field}`,
      provenance: "operator_override",
      limitations: [],
    };
    gravityChanged ||= key === "og" || key === "fg";
  }
  if (gravityChanged) {
    const og = scalars.og.value,
      fg = scalars.fg.value;
    const value = og !== null && og > 1 && fg !== null ? (100 * (og - fg)) / (og - 1) : null;
    scalars.apparentAttenuation = {
      value: value !== null && Number.isFinite(value) ? value : null,
      unit: "percent",
      sourcePath: value === null ? null : "derived.effective_og_fg",
      provenance: value === null ? "unavailable" : "batch_calculated",
      limitations: ["simple_apparent_attenuation", "effective_operator_gravity"],
    };
  }
  inputs = {
    ...inputs,
    scalars,
    beverageType: presentation.beverageType,
    style: { ...inputs.style, name: presentation.style },
  };
  return inputs;
}

const DEFAULT_TAP_CARD_METRICS = Object.freeze({
  showAbv: true,
  showIbu: true,
  showOg: true,
  showFg: true,
  showSrm: false,
});

export type PublicTapCardMetricSettings = Pick<
  TapCardDisplaySettings,
  "showAbv" | "showIbu" | "showOg" | "showFg" | "showSrm"
>;

function metricValue(key: PublicTapMetricView["key"], value: number): PublicTapMetricView {
  const labels = { abv: "ABV", ibu: "IBU", og: "OG", fg: "FG", srm: "SRM" } as const;
  const formatted =
    key === "abv"
      ? `${value.toFixed(1)}%`
      : key === "ibu"
        ? `${Math.round(value)}`
        : key === "og" || key === "fg"
          ? value.toFixed(3)
          : value.toFixed(1);
  return { key, label: labels[key], value: formatted };
}

/** The result, or undefined when the Tap, keg or beverage no longer exists. */
function orMissing<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (isApplicationError(error) && error.category === "not_found") return undefined;
    throw error;
  }
}

export class PublicStoryService {
  readonly #dependencies: PublicStoryServiceDependencies;
  readonly #now: () => Date;
  readonly #lastDegradedWarningMs = new Map<string, number>();

  constructor(dependencies: PublicStoryServiceDependencies) {
    this.#dependencies = dependencies;
    this.#now = dependencies.now ?? (() => new Date());
  }

  /**
   * Record that a projection fell back to a safe default. One sanitized warning
   * per operation and subject per interval; exception text is never logged.
   */
  #degraded(operation: DegradedOperation, subject: DegradedSubject, error: unknown): void {
    const logger = this.#dependencies.logger;
    if (logger === undefined) return;
    try {
      const subjectId = "tapId" in subject ? subject.tapId : subject.beverageId;
      const key = `${operation}\u0000${subjectId}`;
      const nowMs = this.#now().getTime();
      const lastMs = this.#lastDegradedWarningMs.get(key);
      if (lastMs !== undefined && nowMs - lastMs < DEGRADED_WARNING_INTERVAL_MS) return;
      this.#lastDegradedWarningMs.set(key, nowMs);
      const expected = isApplicationError(error);
      logger.warn("Public story projection degraded", {
        operation,
        ...subject,
        code: expected ? error.code : "internal.unexpected",
        category: expected ? error.category : "internal",
      });
    } catch {
      // Diagnostics must never change what the public display shows.
    }
  }

  listCards(): readonly PublicTapCardView[] {
    const { tapService } = this.#dependencies;
    const shown = new Set(
      tapService
        .listTaps()
        .filter((tap) => tap.enabled)
        .map(({ id }) => id),
    );
    return tapService
      .getDisplayOrder()
      .tapIds.filter((id) => shown.has(id))
      .map((id) => this.#cardForContext(this.#contextForTap(id)));
  }

  getCard(tapId: string): PublicTapCardView | undefined {
    try {
      const context = this.#contextForTap(tapId);
      if (!context.tap.enabled || context.tap.isRetired) return undefined;
      return this.#cardForContext(context);
    } catch (error) {
      if (
        isApplicationError(error) &&
        (error.category === "validation" ||
          error.code === "tap.not_found" ||
          error.code === "fill.not_found" ||
          error.code === "beverage.not_found")
      ) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Resolve only the safe title for one exact assignment.  This intentionally
   * does not require the Tap to be enabled: Tap Wars may remain visible after
   * an original competitor is disabled, while replacement assignments must
   * never supply its title.
   */
  getTitleForAssignment(tapId: string, assignmentId: string): string | undefined {
    try {
      const tap = this.#dependencies.tapService.getTap(tapId);
      const assignment = tap.activeAssignment;
      if (tap.isRetired || assignment === null || assignment.id !== assignmentId) return undefined;

      const mystery = this.#dependencies.tapService.getAssignmentMystery(tap.id);
      const policy = mysteryVisibilityPolicy(mystery);
      if (policy.title !== null) return policy.title;
      return this.#dependencies.beverageService.getBeverage(assignment.beverageId)
        .effectivePresentation.name;
    } catch (error) {
      if (
        isApplicationError(error) &&
        (error.category === "validation" ||
          error.code === "tap.not_found" ||
          error.code === "beverage.not_found")
      ) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * What a message may call a Tap and the keg an event is about, with everything hidden that
   * Mystery hides now. Null IDs, and ones that no longer exist, have no name.
   */
  getMessageNames(
    tapId: string | null,
    fillId: string | null,
  ): Pick<MessageNames, "tap" | "beverage" | "hideIds"> {
    return this.#messageNames(tapId, fillId, false);
  }

  /**
   * The same with nothing hidden. Only for a destination where the operator turned on "Show
   * Mystery Taps' real names"; never for a public page.
   */
  getRevealedMessageNames(
    tapId: string | null,
    fillId: string | null,
  ): Pick<MessageNames, "tap" | "beverage" | "hideIds"> {
    return this.#messageNames(tapId, fillId, true);
  }

  /** What a Tap shows now; undefined for one that is off or removed. Mystery stays hidden. */
  getTapState(tapId: string): StoryTapState | undefined {
    return this.#tapState(tapId, false);
  }

  /** The same with nothing hidden, under the same rule as `getRevealedMessageNames`. */
  getRevealedTapState(tapId: string): StoryTapState | undefined {
    return this.#tapState(tapId, true);
  }

  #messageNames(
    tapId: string | null,
    fillId: string | null,
    reveal: boolean,
  ): Pick<MessageNames, "tap" | "beverage" | "hideIds"> {
    const { tapService, fillService, beverageService } = this.#dependencies;
    const tap = tapId === null ? undefined : orMissing(() => tapService.getTap(tapId));
    const fill = fillId === null ? undefined : orMissing(() => fillService.getFill(fillId));
    const beverage =
      fill && orMissing(() => beverageService.getBeverage(fill.beverageId).effectivePresentation);
    const isMystery =
      fillId !== null && mysteryVisibilityPolicy(tapService.getFillMystery(fillId)).enabled;
    // The keg on the Tap now may be another one, and its Mystery hides the Tap's name too.
    const onTapNow =
      tap !== undefined && mysteryVisibilityPolicy(tapService.getAssignmentMystery(tap.id)).enabled;
    return {
      tap: tap
        ? { number: tap.tapNumber, name: !reveal && (isMystery || onTapNow) ? null : tap.name }
        : null,
      beverage:
        beverage === undefined || fillId === null
          ? null
          : this.#beverageNames(beverage, tapService.getFillMystery(fillId), reveal),
      // Without the keg nobody knows any more whether it was a Mystery.
      hideIds: !reveal && fillId !== null && (isMystery || fill === undefined),
    };
  }

  #beverageNames(
    presentation: EffectiveBeveragePresentation,
    mystery: TapAssignmentMysteryConfig,
    reveal: boolean,
  ): BeverageNames {
    const policy = mysteryVisibilityPolicy(reveal ? DEFAULT_MYSTERY : mystery);
    const shown = this.#presentation(presentation, policy);
    return {
      name: policy.title ?? presentation.name,
      style: shown.style,
      abv: shown.abv,
      mystery: mysteryVisibilityPolicy(mystery).enabled,
    };
  }

  #tapState(tapId: string, reveal: boolean): StoryTapState | undefined {
    const context = orMissing(() => this.#contextForTap(tapId));
    if (context === undefined || !context.tap.enabled || context.tap.isRetired) return undefined;
    const { tap, beverage, mystery, assignment } = context;
    const runtime = this.#runtimeFor(context, undefined);
    const hidden = mysteryVisibilityPolicy(mystery).enabled && !reveal;
    return {
      tap: { number: tap.tapNumber, name: hidden ? null : tap.name },
      beverage: beverage && this.#beverageNames(beverage.effectivePresentation, mystery, reveal),
      fillId: assignment?.fillId ?? null,
      settled: runtime.settled,
      fillPercent: runtime.fillPercent,
      remainingVolumeMl: runtime.remainingVolumeMl,
      capacityMl: runtime.capacityMl,
      servingsRemaining: runtime.servingsRemaining,
      temperatureC: runtime.temperatureC,
      measuredAt: runtime.measuredAt,
      oldAfterMs: this.#dependencies.healthService.readingFreshnessMs(tapId),
      lineCleaning: this.#dependencies.healthService.getLineCleaning(tapId),
    };
  }

  listLegacyTaps(): readonly PublicTapView[] {
    return this.#dependencies.tapService
      .listTaps()
      .filter((tap) => tap.enabled && !tap.isRetired)
      .sort((left, right) => left.tapNumber - right.tapNumber)
      .map((tap) => this.#legacyForContext(this.#contextForTap(tap.id)));
  }

  getStory(tapId: string): PublicStoryView | undefined {
    try {
      const context = this.#contextForTap(tapId);
      if (
        !context.tap.enabled ||
        context.tap.isRetired ||
        context.assignment === null ||
        context.beverage === null ||
        context.fill === null
      ) {
        return undefined;
      }
      return this.#storyForContext(context);
    } catch (error) {
      if (
        isApplicationError(error) &&
        (error.category === "validation" ||
          error.code === "tap.not_found" ||
          error.code === "fill.not_found" ||
          error.code === "beverage.not_found")
      ) {
        return undefined;
      }
      throw error;
    }
  }

  /** The current assignment can move to another Tap while the drink remains the same. */
  getPartyDrink(identity: { tapId: string; assignmentId: string } | { beverageId: string }) {
    return orMissing(() => {
      let beverageId: string;
      if ("beverageId" in identity) beverageId = identity.beverageId;
      else {
        const tap = this.#dependencies.tapService.getTap(identity.tapId);
        if (tap.isRetired || tap.activeAssignment?.id !== identity.assignmentId) return undefined;
        if (
          mysteryVisibilityPolicy(this.#dependencies.tapService.getAssignmentMystery(tap.id))
            .enabled
        )
          return undefined;
        beverageId = tap.activeAssignment.beverageId;
      }
      const detail = this.#dependencies.beverageService.getBeverage(beverageId);
      const { beverageName, style, abv, ibu } = this.#presentation(
        detail.effectivePresentation,
        mysteryVisibilityPolicy(DEFAULT_MYSTERY),
      );
      return { beverageName, style, abv, ibu, glass: drinkGlass(detail.effectivePresentation) };
    });
  }

  /**
   * Return the same redacted guidance used by Story.  This is intentionally a
   * read-only helper for future authenticated surfaces; it does not return
   * persistence IDs, fingerprints, or source JSON.
   */
  getBeverageGuidance(beverageId: string): PublicBeverageGuidance {
    return this.#beverageGuidance(beverageId).publicGuidance;
  }

  /** Authenticated callers receive bounded input provenance and model diagnostics. */
  getAdminBeverageGuidance(beverageId: string): AdminBeverageGuidance {
    const { publicGuidance, calculation, inputs, manualOverrides, detail } = this.#beverageGuidance(
      beverageId,
      this.#dependencies.latestAdminTasting ?? this.#dependencies.latestTasting,
    );
    return {
      ...publicGuidance,
      flavorDetails: {
        scalars: inputs.scalars,
        coverage: resolveRecipeFeatures(inputs).coverage,
        recipe: calculation,
        noRecipe: inputs.format === "none",
        diagnostics: calculation.diagnostics,
        catalogGaps: calculation.catalogGaps,
        manualOverrides,
        modelVersion: calculation.modelVersion,
        catalogVersion: calculation.catalogVersion,
      },
      brewingEnrichmentPending:
        detail.beverage.ownershipType === "brewfather" && detail.brewingEnrichmentPending === true,
    };
  }

  #beverageGuidance(beverageId: string, latestTasting = this.#dependencies.latestTasting) {
    const detail = this.#dependencies.beverageService.getBeverage(beverageId);
    const snapshots = [...this.#recipeSnapshots(detail, beverageId)].sort(
      (left, right) => right.version - left.version,
    );
    const customRecipe = detail.customRecipe ? projectCustomRecipe(detail.customRecipe) : null;
    const sourceRecipes = snapshots.slice(0, MAX_SOURCE_SNAPSHOTS).map((snapshot) => {
      const provenance = safeSnapshotProvenance(snapshot);
      return projectSourceRecipe(parseBoundedSourceRecipe(snapshot.recipeJson), provenance);
    });

    const {
      activeSnapshot,
      inputs,
      flavor: calculation,
    } = this.#recipeCalculation(
      detail,
      detail.recipeSnapshot ??
        snapshots.find((snapshot) => {
          const state = safeSnapshotState(snapshot.state);
          return state === "linked_current" || state === "detached";
        }),
    );
    const manualOverrides = detail.sensoryOverrides
      ? (Object.fromEntries(
          BEVERAGE_SENSORY_AXES.map((axis) => [axis, detail.sensoryOverrides![axis]]),
        ) as SensoryPredictionMap)
      : {};
    const publicGuidance: PublicBeverageGuidance = {
      ...effective(calculation, inputs, detail.sensoryOverrides, latestTasting?.(beverageId)),
      customRecipe,
      sourceRecipes,
      activeSourceLabel:
        detail.customRecipe != null
          ? "Custom recipe"
          : activeSnapshot === undefined
            ? null
            : sourceLabel(activeSnapshot),
    };
    return { publicGuidance, calculation, inputs, manualOverrides, detail };
  }

  /** The current recipe calculation without tasting answers or a public projection. */
  getRecipeFlavor(detail: BeverageDetailResult) {
    const { flavor, recipeSavedAt } = this.#recipeCalculation(detail);
    return { flavor, recipeSavedAt };
  }

  #recipeCalculation(detail: BeverageDetailResult, activeSnapshot = detail.recipeSnapshot) {
    const predictionRecipe =
      detail.customRecipe != null
        ? boundedFreeze(detail.customRecipe)
        : activeSnapshot === undefined
          ? null
          : parseBoundedSourceRecipe(activeSnapshot.recipeJson);
    const inputs = effectiveBrewingInputs(detail, predictionRecipe);
    const recipeSavedAt =
      detail.customRecipe?.updatedAt ??
      (inputs.format === "none" ? null : (activeSnapshot?.createdAt ?? null));
    const { beverageType, scalars, ingredients, diagnostics } = inputs;
    return {
      activeSnapshot,
      inputs,
      flavor: predictRecipeFlavor({ beverageType, scalars, ingredients, diagnostics }),
      recipeSavedAt,
    };
  }

  #recipeSnapshots(
    detail: BeverageDetailResult,
    beverageId: string,
  ): readonly BeverageSourceRecipeSnapshot[] {
    try {
      return this.#dependencies.beverageService.getRecipeSnapshots(beverageId);
    } catch (error) {
      // A persisted current snapshot is sufficient for a cached Story.
      this.#degraded("story.recipe_snapshots", { beverageId }, error);
    }
    return detail.recipeSnapshot === undefined ? [] : [detail.recipeSnapshot];
  }

  #contextForTap(tapId: string): StoryContext {
    const tap = this.#dependencies.tapService.getTap(tapId);
    if (!tap.enabled || tap.isRetired) {
      return { tap, assignment: null, mystery: DEFAULT_MYSTERY, beverage: null, fill: null };
    }
    const assignment = tap.activeAssignment;
    const mystery = this.#dependencies.tapService.getAssignmentMystery(tap.id);
    if (assignment === null) return { tap, assignment: null, mystery, beverage: null, fill: null };
    return {
      tap,
      assignment,
      mystery,
      beverage: this.#dependencies.beverageService.getBeverage(assignment.beverageId),
      fill: this.#dependencies.fillService.getFill(assignment.fillId),
    };
  }

  #runtimeFor(context: StoryContext, overview: HealthOverview | undefined): RuntimeProjection {
    if (context.assignment === null) {
      return {
        remainingVolumeMl: null,
        capacityMl: null,
        temperatureC: null,
        waitingForMeasurement: false,
        measuredAt: null,
        settled: true,
        pouring: false,
        statusMessage: NOTHING_ON_TAP,
        servingsRemaining: null,
        daysRemaining: null,
        isNew: false,
        fillPercent: null,
        health: this.#health(context.tap, overview),
      };
    }

    let remainingVolumeMl: number | null = null;
    let capacityMl: number | null = null;
    let temperatureC: number | null = null;
    let waitingForMeasurement = true;
    let measuredAt: string | null = null;
    let settled = true;
    let pouring = false;
    try {
      const diagnostics = this.#dependencies.detectorService.diagnostics(context.tap.id);
      remainingVolumeMl = finiteNumber(diagnostics.measurement?.publicVolumeMl);
      capacityMl = finiteNumber(diagnostics.epoch?.snapshots.capacityMl);
      waitingForMeasurement = diagnostics.detector?.waitingForMeasurement ?? true;
      measuredAt = diagnostics.measurement?.measuredAt ?? null;
      settled = !POURING_PHASES.includes(diagnostics.detector?.phase ?? "ready");
      pouring = diagnostics.pouring;
    } catch (error) {
      // Identity remains useful when telemetry enhancement is unavailable.
      this.#degraded("story.detector_diagnostics", { tapId: context.tap.id }, error);
    }
    try {
      // Temperature may arrive without a keg-level reading, so it does not come from the
      // detector's last sample, and it disappears once the reading goes stale.
      temperatureC = finiteNumber(
        this.#dependencies.healthService.servingTemperatureC(context.tap.id, this.#now()),
      );
    } catch (error) {
      this.#degraded("story.serving_temperature", { tapId: context.tap.id }, error);
    }

    let statusMessage: string | null = null;
    if (waitingForMeasurement) statusMessage = "Waiting for measurement";
    else if (remainingVolumeMl === null || measuredAt === null)
      statusMessage = "Measurement unavailable";
    else {
      try {
        const ageMs = this.#dependencies.healthService.staleReadingAgeMs(
          context.tap.id,
          measuredAt,
          this.#now(),
        );
        if (ageMs !== null) statusMessage = lastReadingLabel(ageMs);
      } catch (error) {
        this.#degraded("story.reading_age", { tapId: context.tap.id }, error);
      }
    }

    let servingsRemaining: number | null = null;
    let daysRemaining: number | null = null;
    let isNew = false;
    try {
      const forecast = this.#dependencies.forecastService.getPublicForecastSummary(
        context.assignment.fillId,
      );
      servingsRemaining = finiteNumber(forecast.servingsRemaining);
      daysRemaining = finiteNumber(forecast.daysRemaining);
      isNew = forecast.isNew;
    } catch (error) {
      // Forecast absence must not blank Beverage/Fill identity.
      this.#degraded("story.forecast_summary", { tapId: context.tap.id }, error);
    }

    return {
      remainingVolumeMl,
      capacityMl,
      temperatureC,
      waitingForMeasurement,
      measuredAt,
      settled,
      pouring,
      statusMessage,
      servingsRemaining,
      daysRemaining,
      isNew,
      fillPercent: clampedPercent(remainingVolumeMl, capacityMl),
      health: this.#health(context.tap, overview),
    };
  }

  /** One health read per projection, shared by the aggregate and the badges. */
  #healthOverview(tapId: string): HealthOverview | undefined {
    try {
      return this.#dependencies.healthService.getAdminOverview(tapId);
    } catch (error) {
      // Health is additive; its failure must not blank the card.
      this.#degraded("story.health", { tapId }, error);
      return undefined;
    }
  }

  #health(
    { levelPausedAt }: Pick<AdminTapView, "levelPausedAt">,
    overview: HealthOverview | undefined,
  ): PublicTapCardView["health"] {
    if (levelPausedAt !== null) return "degraded";
    const aggregate = overview?.aggregate;
    if (aggregate?.state === "healthy") return "healthy";
    if (aggregate?.severity === "warning" || aggregate?.severity === "critical") return "degraded";
    return "unknown";
  }

  /** How long the keg lasts, as far as guests may know; a new keg says so instead. */
  #estimate(runtime: RuntimeProjection, policy: MysteryVisibilityPolicy): string | null {
    if (runtime.daysRemaining !== null) return estimateWords(runtime.daysRemaining);
    return runtime.isNew && visible(policy, "history") ? "New!" : null;
  }

  #badgesFor(
    context: StoryContext,
    policy: MysteryVisibilityPolicy,
    runtime: RuntimeProjection,
    overview: HealthOverview | undefined,
  ): readonly PublicTapBadge[] {
    if (context.assignment === null || context.beverage === null || context.fill === null) {
      return [];
    }

    const badges: PublicTapBadge[] = [];
    const lowKeg = overview?.checks.find((check) => check.checkId === "low_keg");
    if (
      lowKeg !== undefined &&
      (lowKeg.state === "active" || lowKeg.severity === "warning" || lowKeg.severity === "critical")
    ) {
      badges.push("low");
    }

    if (runtime.isNew && visible(policy, "history")) badges.push("new");
    if (context.fill.featured) badges.push("featured");
    return badges;
  }

  #vessel(presentation: EffectiveBeveragePresentation): PublicStoryVesselView {
    // Glass/color are explicit Mystery exemptions.  Their deterministic
    // output therefore still uses the effective style/SRM evidence even when
    // the corresponding text fields are hidden.
    const vessel = resolveVessel({
      fillGlass: presentation.fillGlass,
      style: presentation.style,
    });
    return {
      graphicId: vessel.id,
      graphic: vessel.geometry,
      displayColor: beverageDisplayColor(presentation),
    };
  }

  #presentation(
    presentation: EffectiveBeveragePresentation,
    policy: MysteryVisibilityPolicy,
  ): PublicStoryPresentationView {
    const { beverageType } = presentation;
    return {
      beverageName: policy.enabled ? null : presentation.name,
      beverageType: visible(policy, "beverage_type") ? presentation.beverageType : null,
      style: visible(policy, "style") ? presentation.style : null,
      description: visible(policy, "description") ? presentation.description : null,
      abv: visible(policy, "abv") ? presentation.abv : null,
      ibu: visibleNumber(policy, beverageType, "ibu") ? presentation.ibu : null,
      og: visibleNumber(policy, beverageType, "og") ? presentation.og : null,
      fg: visibleNumber(policy, beverageType, "fg") ? presentation.fg : null,
      srm:
        visible(policy, "srm") && isBeerLike(presentation.beverageType) ? presentation.srm : null,
    };
  }

  #metricsFor(
    tapId: string,
    presentation: PublicStoryPresentationView,
  ): readonly PublicTapMetricView[] {
    let settings: {
      readonly showAbv: boolean;
      readonly showIbu: boolean;
      readonly showOg: boolean;
      readonly showFg: boolean;
      readonly showSrm: boolean;
    } = DEFAULT_TAP_CARD_METRICS;
    if (this.#dependencies.displayService !== undefined) {
      try {
        settings = this.#dependencies.displayService.getEffectiveTapCardSettings(tapId).settings;
      } catch (error) {
        // Display preference failures must not make configured-hidden metrics visible.
        this.#degraded("story.display_settings", { tapId }, error);
        return [];
      }
    }
    const values: readonly [PublicTapMetricView["key"], boolean, number | null][] = [
      ["abv", settings.showAbv, presentation.abv],
      ["ibu", settings.showIbu, presentation.ibu],
      ["og", settings.showOg, presentation.og],
      ["fg", settings.showFg, presentation.fg],
      ["srm", settings.showSrm, presentation.srm],
    ];
    return values
      .filter(
        (entry): entry is [PublicTapMetricView["key"], true, number] =>
          entry[1] && typeof entry[2] === "number" && Number.isFinite(entry[2]),
      )
      .map(([key, _enabled, value]) => metricValue(key, value));
  }

  #cardForContext(context: StoryContext): PublicTapCardView {
    const tap = context.tap;
    const overview = this.#healthOverview(tap.id);
    if (context.assignment === null || context.beverage === null || context.fill === null) {
      const vessel = resolveVessel({ fillGlass: null, style: null });
      return {
        id: tap.id,
        tapNumber: tap.tapNumber,
        tapName: tap.name,
        graphicId: vessel.id,
        graphic: vessel.geometry,
        displayColor: DEFAULT_COLOR,
        beverageName: null,
        style: null,
        abv: null,
        metrics: [],
        description: null,
        title: "Empty Tap",
        accessibleLabel: `Tap ${tap.tapNumber}, Empty Tap`,
        storyPath: null,
        fillId: null,
        fillPercent: null,
        remainingVolumeMl: null,
        capacityMl: null,
        servingsRemaining: null,
        daysRemaining: null,
        estimate: null,
        temperatureC: null,
        waitingForMeasurement: false,
        pouring: false,
        statusMessage: NOTHING_ON_TAP,
        health: this.#health(context.tap, overview),
        badges: [],
      };
    }

    const presentation = context.beverage.effectivePresentation;
    const policy = mysteryVisibilityPolicy(context.mystery);
    const runtime = this.#runtimeFor(context, overview);
    const visiblePresentation = this.#presentation(presentation, policy);
    const vessel = this.#vessel(presentation);
    const title = policy.title ?? presentation.name;
    return {
      id: tap.id,
      tapNumber: tap.tapNumber,
      tapName: policy.enabled ? null : tap.name,
      graphicId: vessel.graphicId,
      graphic: vessel.graphic,
      displayColor: vessel.displayColor,
      beverageName: visiblePresentation.beverageName,
      style: visiblePresentation.style,
      abv: visiblePresentation.abv,
      metrics: this.#metricsFor(tap.id, visiblePresentation),
      description: visiblePresentation.description,
      title,
      accessibleLabel: policy.enabled
        ? `Tap ${tap.tapNumber}, Mystery Tap`
        : `Tap ${tap.tapNumber}, ${title}`,
      storyPath: `/taps/${encodeURIComponent(tap.id)}/story`,
      fillId: policy.enabled ? null : context.assignment.fillId,
      fillPercent: runtime.fillPercent,
      remainingVolumeMl: runtime.remainingVolumeMl,
      capacityMl: runtime.capacityMl,
      servingsRemaining: runtime.servingsRemaining,
      daysRemaining: runtime.daysRemaining,
      estimate: this.#estimate(runtime, policy),
      temperatureC: runtime.temperatureC,
      waitingForMeasurement: runtime.waitingForMeasurement,
      pouring: runtime.pouring,
      statusMessage: runtime.statusMessage,
      health: runtime.health,
      badges: this.#badgesFor(context, policy, runtime, overview),
    };
  }

  #legacyForContext(context: StoryContext): PublicTapView {
    const policy = mysteryVisibilityPolicy(context.mystery);
    if (context.assignment === null || context.beverage === null || context.fill === null) {
      return { tapNumber: context.tap.tapNumber, name: context.tap.name, activeFill: null };
    }
    const presentation = context.beverage.effectivePresentation;
    return {
      tapNumber: context.tap.tapNumber,
      name: policy.enabled ? null : context.tap.name,
      activeFill: {
        fillId: policy.enabled ? null : context.assignment.fillId,
        beverageName: policy.enabled ? null : presentation.name,
        beverageType: visible(policy, "beverage_type") ? presentation.beverageType : null,
        beverageStyle: visible(policy, "style") ? presentation.style : null,
        beverageAbv: visible(policy, "abv") ? presentation.abv : null,
      },
    };
  }

  #storyForContext(context: StoryContext): PublicStoryView {
    const assignment = context.assignment!;
    const beverage = context.beverage!;
    const fill = context.fill!;
    const policy = mysteryVisibilityPolicy(context.mystery);
    const presentation = beverage.effectivePresentation;
    const visiblePresentation = this.#presentation(presentation, policy);
    const vessel = this.#vessel(presentation);
    const runtime = this.#runtimeFor(context, this.#healthOverview(context.tap.id));
    const guidance = this.getBeverageGuidance(assignment.beverageId);
    const recipes: PublicStoryRecipesView | null = visible(policy, "recipe")
      ? {
          custom: visibleRecipe(guidance.customRecipe, policy, presentation.beverageType),
          sources: guidance.sourceRecipes.map((recipe) =>
            visibleRecipe(recipe, policy, presentation.beverageType)!,
          ),
        }
      : null;
    const history = this.#history(context.tap.id, fill.id, visible(policy, "history"));
    const title = policy.title ?? presentation.name;

    const currentFill: PublicStoryCurrentFillView = {
      fillDate: visible(policy, "history") ? fill.fillDate : null,
      assignedAt: visible(policy, "history") ? assignment.assignedAt : null,
      remainingVolumeMl: runtime.remainingVolumeMl,
      capacityMl: runtime.capacityMl,
      fillPercent: runtime.fillPercent,
      servingsRemaining: runtime.servingsRemaining,
      daysRemaining: runtime.daysRemaining,
      estimate: this.#estimate(runtime, policy),
      temperatureC: runtime.temperatureC,
      waitingForMeasurement: runtime.waitingForMeasurement,
      statusMessage: runtime.statusMessage,
    };

    const judging =
      !policy.enabled && visible(policy, "sensory")
        ? this.#dependencies.publishedJudging?.(assignment.beverageId)
        : null;
    return {
      ...(judging ? { judging } : {}),
      tapNumber: context.tap.tapNumber,
      title,
      accessibleLabel: policy.enabled
        ? `Tap ${context.tap.tapNumber}, Mystery Tap`
        : `Tap ${context.tap.tapNumber}, ${title}`,
      presentation: visiblePresentation,
      vessel,
      currentFill,
      flavorProfile:
        visible(policy, "sensory") && guidance.flavorProfile
          ? {
              ...guidance.flavorProfile,
              processTags:
                visible(policy, "recipe") || visible(policy, "description")
                  ? guidance.flavorProfile.processTags
                  : [],
            }
          : null,
      sensory: visible(policy, "sensory") ? guidance.sensory : null,
      flavor:
        visible(policy, "sensory") && guidance.flavor
          ? {
              ...guidance.flavor,
              processTags:
                visible(policy, "recipe") || visible(policy, "description")
                  ? guidance.flavor.processTags
                  : [],
            }
          : null,
      recipes,
      history,
    };
  }

  #history(
    tapId: string,
    fillId: string,
    isVisible: boolean,
  ): readonly PublicStoryHistoryItem[] | null {
    if (!isVisible) return null;
    try {
      const page = this.#dependencies.forecastService.getPourHistory(fillId, { limit: 50 });
      return page.pours
        .filter((pour) => pour.fillId === fillId)
        .slice(0, 50)
        .map(safeHistoryItem)
        .filter((item): item is PublicStoryHistoryItem => item !== null);
    } catch (error) {
      this.#degraded("story.pour_history", { tapId }, error);
      return null;
    }
  }
}

export function createPublicStoryService(
  dependencies: PublicStoryServiceDependencies,
): PublicStoryService {
  return new PublicStoryService(dependencies);
}
