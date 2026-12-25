import { reportFailure } from "../../shared/diagnostics.ts";
import type { Logger } from "../../shared/logging.ts";
import { describeBrewfatherFailure } from "./brewfather/diagnostics.ts";
import { createHash, randomUUID } from "node:crypto";
import { readBrewingInputs } from "./brewing-inputs.ts";
import {
  OFFLINE_RECIPE_ACCOUNT_ID,
  parseRecipeFile,
  type RecipeFileFormat,
} from "./recipe-files/import.ts";
import {
  assertSynchronousCompletion,
  type DatabaseExecutor,
} from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import { insertConnection, recordConnectionResult } from "../connectors/repository.ts";
import type { ConnectionTestResult } from "../connectors/types.ts";
import type { SecretDescriptor, SecretsService } from "../secrets/service.ts";
import { resolveBeverageDensity } from "./density.ts";
import { saveBrewingStatus, saveBrewingVisibility } from "./repositories/brewing.ts";
import { resolveCustomPresentation, resolveLinkedPresentation } from "./presentation.ts";
import {
  calculateBeverageDeletionImpact,
  countBeverages,
  deleteBeverageWithAudit,
  deleteCustomRecipe,
  hasFailedBrewfatherLinks,
  insertBeverage,
  insertBeverageLink,
  listBeverageLinks,
  insertCustomProfile,
  listBeveragePage,
  listBeverages,
  listCandidates,
  readBeverage,
  readBeverageLink,
  readBeverageLinkByBatch,
  readBeverageUsage,
  readCurrentBeverageFills,
  readBeverageSettings,
  readBrewfatherAccount,
  readBrewfatherStatusStats,
  readCandidate,
  readCurrentRecipeSnapshot,
  readCustomProfile,
  readCustomRecipe,
  readPresentationOverrides,
  readRecipeSnapshots,
  readSensoryOverrides,
  readSourceProfile,
  saveCustomRecipe,
  saveRecipeSnapshot,
  touchBeverage,
  touchBeverageIfUpdatedAt,
  unlinkBeverageTransaction,
  updateBeverageSettings,
  updateBrewfatherAccountDiscoveryStatuses,
  updateBrewfatherAccountEnabled,
  updateCustomProfile,
  upsertBrewfatherAccountIdentity,
  upsertPresentationOverrides,
  upsertSensoryOverrides,
  upsertSourceProfile,
} from "./repository.ts";
import {
  BREWFATHER_BATCH_STATUSES,
  sourceProfileFromCandidate,
  STATUS_SET,
} from "./brewfather/sanitizer.ts";
import { BrewfatherSyncCoordinator, type SyncOptions, type SyncResult } from "./brewfather/sync.ts";
import { BrewfatherError } from "./brewfather/adapter.ts";
import {
  BEVERAGE_SENSORY_AXES,
  DEFAULT_BREWFATHER_ACCOUNT_ID,
  type Beverage,
  type BeverageActorOptions,
  type BeverageDensityExtensionPort,
  type BeverageDeletionImpact,
  type BeverageListPage,
  type BeverageListQuery,
  type BeverageUsage,
  type BeverageCurrentFill,
  type DeleteBeverageInput,
  type BeverageSensoryOverrides,
  type BeverageSettings,
  type BeverageSourceRecipeSnapshot,
  type BrewfatherAccount,
  type BrewfatherBeverageLink,
  type BrewfatherCandidate,
  type BrewfatherLinkCounts,
  type BrewfatherPresentationOverrides,
  type BrewfatherSourceProfile,
  type CreateCustomBeverageInput,
  type CustomBeverageProfile,
  type CustomRecipe,
  type DensityResolution,
  type EffectiveBeveragePresentation,
  type LinkBrewfatherCandidateInput,
  type SetBrewfatherAccountInput,
  type UpdateBeverageSensoryOverridesInput,
  type UpdateBeverageSensoryOverridesResult,
  type UpdateBeverageSettingsInput,
  type UpdateCustomBeverageInput,
  type UpdatePresentationOverridesInput,
} from "./types.ts";

export interface BeverageDetailResult {
  readonly beverage: Beverage;
  readonly effectivePresentation: EffectiveBeveragePresentation;
  readonly density: DensityResolution;
  readonly customProfile?: CustomBeverageProfile | undefined;
  readonly customRecipe?: CustomRecipe | undefined;
  readonly brewfatherLink?: BrewfatherBeverageLink | undefined;
  readonly brewfatherSourceProfile?: BrewfatherSourceProfile | undefined;
  readonly presentationOverrides?: BrewfatherPresentationOverrides | undefined;
  readonly recipeSnapshot?: BeverageSourceRecipeSnapshot | undefined;
  readonly sensoryOverrides?: BeverageSensoryOverrides | undefined;
  /** Admin diagnostic only; independent of provider connection health. */
  readonly brewingEnrichmentPending?: boolean;
}

export interface BeverageSummaryResult {
  readonly beverage: Beverage;
  readonly effectivePresentation: EffectiveBeveragePresentation;
  readonly density: DensityResolution;
}

export interface BeverageServiceOptions {
  readonly logger?: Logger;
  readonly now?: () => Date;
  readonly idFactory?: () => string;
  readonly secretsService?: SecretsService;
  readonly syncCoordinator?: BrewfatherSyncCoordinator;
  readonly densityExtensionPort?: BeverageDensityExtensionPort;
  /** Runs after a Brewfather synchronization has completed all database work. */
  readonly onSyncCompleted?: (results: readonly SyncResult[]) => void;
}

export type BrewfatherConnectionState =
  "disabled" | "unknown" | "healthy" | "partial" | "disconnected";

export interface BrewfatherStatus {
  readonly credentialStorage?: {
    readonly configured: boolean;
    readonly available: boolean;
    readonly count: number;
  };
  readonly configured: boolean;
  readonly account?: BrewfatherAccount;
  readonly apiKeyConfigured: boolean;
  readonly connectionState: BrewfatherConnectionState;
  readonly hasFailedLinks: boolean;
  readonly links: BrewfatherLinkCounts;
  readonly totalCandidates: number;
  readonly totalLinkedBeverages: number;
  readonly lastDataUpdateAt: string | null;
}

interface BrewfatherConnectionEvidence {
  readonly configurationFingerprint: string;
  readonly apiKeyConfigured: boolean;
  readonly apiKeyAvailable: boolean;
  result?: {
    readonly partial: boolean;
    readonly authenticationFailed: boolean;
    readonly failureSince: number | null;
  };
}

const BREWFATHER_FAILURE_GRACE_MS = 5 * 60_000;

function mergeOverrideField<T>(
  fieldInput:
    | {
        readonly inherit?: boolean;
        readonly clear?: boolean;
        readonly value?: T | null;
      }
    | undefined,
  currentPresent: boolean | undefined,
  currentValue: T | null | undefined,
): { readonly present: boolean; readonly value: T | null } {
  if (fieldInput === undefined) {
    return {
      present: currentPresent ?? false,
      value: currentValue ?? null,
    };
  }
  if (fieldInput.inherit) {
    return { present: false, value: null };
  }
  return {
    present: true,
    value: fieldInput.value ?? null,
  };
}

function sameSensoryOverrides(
  left: BeverageSensoryOverrides,
  right: BeverageSensoryOverrides,
): boolean {
  return BEVERAGE_SENSORY_AXES.every((axis) => left[axis] === right[axis]);
}

function sameCustomRecipe(
  current: CustomRecipe | undefined,
  incoming: NonNullable<UpdateCustomBeverageInput["recipe"]> | null,
): boolean {
  if (incoming === null) return current === undefined;
  if (current === undefined) return false;
  if ((incoming.notes ?? null) !== current.notes) return false;
  const ingredients = incoming.ingredients ?? [];
  if (ingredients.length !== current.ingredients.length) return false;
  for (let i = 0; i < ingredients.length; i += 1) {
    const a = ingredients[i]!;
    const b = current.ingredients[i]!;
    if (
      a.name !== b.name ||
      (a.amount ?? null) !== b.amount ||
      (a.unit ?? null) !== b.unit ||
      (a.note ?? null) !== b.note
    ) {
      return false;
    }
  }
  const steps = incoming.steps ?? [];
  if (steps.length !== current.steps.length) return false;
  for (let i = 0; i < steps.length; i += 1) {
    const a = steps[i]!;
    const b = current.steps[i]!;
    if (
      a.name !== b.name ||
      (a.temperatureC ?? null) !== b.temperatureC ||
      (a.timeMinutes ?? null) !== b.timeMinutes ||
      (a.note ?? null) !== b.note
    ) {
      return false;
    }
  }
  return true;
}

function sameSensoryInput(
  current: BeverageSensoryOverrides | undefined,
  incoming: NonNullable<UpdateCustomBeverageInput["sensoryOverrides"]> | null,
): boolean {
  return BEVERAGE_SENSORY_AXES.every(
    (axis) => (incoming === null ? null : (incoming[axis] ?? null)) === (current?.[axis] ?? null),
  );
}

export class BeverageService {
  readonly #database: DatabaseExecutor;
  readonly #secretsService?: SecretsService | undefined;
  readonly #syncCoordinator: BrewfatherSyncCoordinator;
  readonly #densityExtensionPort: BeverageDensityExtensionPort;
  readonly #now: () => Date;
  readonly #idFactory: () => string;
  readonly #onSyncCompleted?: ((results: readonly SyncResult[]) => void) | undefined;
  // Rebuilt from completed syncs; retains only one result for the current account configuration.
  #brewfatherConnection?: BrewfatherConnectionEvidence | undefined;
  #inFlightBrewfatherSync?: Promise<readonly SyncResult[]> | undefined;
  #startupTimer?: NodeJS.Timeout | undefined;
  #periodicTimer?: NodeJS.Timeout | undefined;
  #disposed = false;
  readonly #logger: Logger | undefined;
  #periodicFailureFingerprint: string | undefined;
  #periodicGeneration = 0;

  #testingBrewfather = false;

  constructor(database: DatabaseExecutor, options: BeverageServiceOptions = {}) {
    this.#database = database;
    this.#logger = options.logger;
    this.#secretsService = options.secretsService;
    this.#syncCoordinator = options.syncCoordinator ?? new BrewfatherSyncCoordinator();
    this.#densityExtensionPort = options.densityExtensionPort ?? {
      onEffectiveDensityChanged: () => undefined,
    };
    this.#now = options.now ?? (() => new Date());
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#onSyncCompleted = options.onSyncCompleted;
  }

  startPeriodicSync(
    options: {
      readonly intervalMs?: number;
      readonly initialDelayMs?: number;
    } = {},
  ): void {
    this.stopPeriodicSync();
    if (this.#disposed) return;
    const initialDelay = options.initialDelayMs ?? 1_000;
    const interval = options.intervalMs ?? 3_600_000;

    this.#startupTimer = setTimeout(() => {
      this.#startupTimer = undefined;
      void this.#runPeriodicSync(this.#periodicGeneration);
    }, initialDelay);

    this.#periodicTimer = setInterval(() => {
      void this.#runPeriodicSync(this.#periodicGeneration);
    }, interval);
  }

  /** One extra run between the hourly ones, unless none run or one is about to start. */
  #syncSoon(): void {
    if (this.#periodicTimer === undefined || this.#startupTimer !== undefined) return;
    this.#startupTimer = setTimeout(() => {
      this.#startupTimer = undefined;
      void this.#runPeriodicSync(this.#periodicGeneration);
    }, 1_000);
  }

  async #runPeriodicSync(generation: number): Promise<void> {
    try {
      const results = await this.syncBrewfather();
      if (this.#disposed || generation !== this.#periodicGeneration) return;
      const failures = results.flatMap(
        (result) =>
          (result.failures?.length ? result.failures : undefined) ??
          (result.error !== undefined ||
          result.linkedErrors > 0 ||
          result.authenticationFailed === true
            ? [describeBrewfatherFailure(undefined)]
            : []),
      );
      const unique = failures
        .filter(
          (failure, index) =>
            failures.findIndex(
              (entry) =>
                entry.code === failure.code && entry.providerStatus === failure.providerStatus,
            ) === index,
        )
        .slice(0, 12);
      const fingerprint = JSON.stringify(
        unique.map((failure) => [failure.code, failure.providerStatus]).sort(),
      );
      if (unique.length === 0) {
        if (
          results.length > 0 &&
          results.every(
            (result) =>
              result.connectionVerified === true &&
              result.linkedErrors === 0 &&
              result.error === undefined,
          )
        )
          this.#periodicFailureFingerprint = undefined;
        return;
      }
      if (fingerprint === this.#periodicFailureFingerprint) return;
      this.#periodicFailureFingerprint = fingerprint;
      const failure = unique[0]!;
      reportFailure(
        new ApplicationError({
          category: failure.category === "internal" ? "internal" : "unavailable",
          code: failure.code,
          clientMessage: failure.message,
          details: { providerStatus: failure.providerStatus, retryAfterMs: failure.retryAfterMs },
        }),
        {
          operation: "brewfather.periodic_sync",
          ...(this.#logger ? { logger: this.#logger } : {}),
        },
      );
    } catch (error: unknown) {
      if (this.#disposed || generation !== this.#periodicGeneration) return;
      const failure = describeBrewfatherFailure(error);
      const fingerprint = JSON.stringify([[failure.code, failure.providerStatus]]);
      if (fingerprint === this.#periodicFailureFingerprint) return;
      this.#periodicFailureFingerprint = fingerprint;
      reportFailure(error, {
        operation: "brewfather.periodic_sync",
        ...(this.#logger ? { logger: this.#logger } : {}),
      });
    }
  }

  stopPeriodicSync(): void {
    this.#periodicGeneration += 1;
    if (this.#startupTimer !== undefined) {
      clearTimeout(this.#startupTimer);
      this.#startupTimer = undefined;
    }
    if (this.#periodicTimer !== undefined) {
      clearInterval(this.#periodicTimer);
      this.#periodicTimer = undefined;
    }
  }

  /** Permanently stop outbound work before Application closes its database. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.stopPeriodicSync();
    this.#syncCoordinator.dispose();
  }

  getSettings(): BeverageSettings {
    return readBeverageSettings(this.#database);
  }

  updateSettings(
    input: UpdateBeverageSettingsInput,
    actorOptions: BeverageActorOptions = {},
  ): BeverageSettings {
    const now = (actorOptions.now ?? this.#now)().toISOString();

    return this.#database.withTransaction(() => {
      const previousSettings = readBeverageSettings(this.#database);
      const previousDensities = this.#effectiveDensities(previousSettings.fallbackFg);
      const updated = updateBeverageSettings(this.#database, input, now);

      appendActivity(this.#database, {
        category: "admin",
        action: "configuration_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "beverage_settings",
        entityId: "1",
        details: {
          change: "updated",
          fallback_fg: updated.fallbackFg,
          brewfather_completion_policy: updated.brewfatherCompletionPolicy,
        },
        occurredAt: now,
      });

      for (const [beverageId, previousDensity] of previousDensities) {
        const nextDensity = this.#resolveDensityForBeverage(beverageId, updated.fallbackFg);
        if (nextDensity !== undefined)
          this.#notifyDensityChanged(beverageId, previousDensity, nextDensity, now);
      }

      return updated;
    });
  }

  createCustomBeverage(
    input: CreateCustomBeverageInput,
    actorOptions: BeverageActorOptions = {},
  ): BeverageDetailResult {
    const id = input.id ?? this.#idFactory();
    const now = (actorOptions.now ?? this.#now)().toISOString();

    return this.#database.withTransaction(() => {
      const beverage: Beverage = {
        id,
        ownershipType: "custom",
        createdAt: now,
        updatedAt: now,
      };
      insertBeverage(this.#database, beverage);

      const customProfile: CustomBeverageProfile = {
        beverageId: id,
        name: input.name,
        beverageType: input.beverageType ?? "beer",
        style: input.style ?? null,
        abv: input.abv ?? null,
        ibu: input.ibu ?? null,
        og: input.og ?? null,
        fg: input.fg ?? null,
        srm: input.srm ?? null,
        displayColor: input.displayColor ?? null,
        description: input.description ?? null,
        fillGlass: input.fillGlass ?? null,
        manualDensityOverride: input.manualDensityOverride ?? null,
        createdAt: now,
        updatedAt: now,
      };
      insertCustomProfile(this.#database, customProfile);

      let customRecipe: CustomRecipe | undefined;
      if (input.recipe) {
        customRecipe = saveCustomRecipe(this.#database, id, input.recipe, now, this.#idFactory);
      }

      let sensoryOverrides: BeverageSensoryOverrides | undefined;
      if (input.sensoryOverrides) {
        sensoryOverrides = upsertSensoryOverrides(this.#database, id, input.sensoryOverrides, now);
      }

      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "beverage",
        entityId: id,
        details: {
          change: "created",
          name: customProfile.name,
          ownershipType: "custom",
        },
        occurredAt: now,
      });

      const settings = readBeverageSettings(this.#database);
      const effectivePresentation = resolveCustomPresentation(customProfile);
      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);

      return {
        beverage,
        effectivePresentation,
        density,
        customProfile,
        ...(customRecipe ? { customRecipe } : {}),
        ...(sensoryOverrides ? { sensoryOverrides } : {}),
      };
    });
  }

  updateCustomBeverage(
    id: string,
    expectedUpdatedAt: string,
    input: UpdateCustomBeverageInput,
    actorOptions: BeverageActorOptions = {},
  ): BeverageDetailResult {
    const now = (actorOptions.now ?? this.#now)().toISOString();

    return this.#database.withTransaction(() => {
      const beverage = readBeverage(this.#database, id);
      if (beverage === undefined) {
        throw new ApplicationError({
          category: "not_found",
          code: "beverage.not_found",
          clientMessage: "Beverage was not found.",
        });
      }

      if (beverage.ownershipType !== "custom") {
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.not_custom",
          clientMessage: "Cannot modify custom profile on a Brewfather-linked beverage.",
        });
      }

      if (beverage.updatedAt !== expectedUpdatedAt) {
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.settings_changed",
          clientMessage: "This Beverage changed elsewhere. Reload before saving again.",
        });
      }

      const settings = readBeverageSettings(this.#database);
      const current = readCustomProfile(this.#database, id);
      if (current === undefined) {
        throw new ApplicationError({
          category: "internal",
          code: "beverage.corrupted",
          clientMessage: "Custom beverage profile is missing.",
        });
      }

      const desired = {
        name: input.name ?? current.name,
        beverageType: input.beverageType ?? current.beverageType,
        style: input.style !== undefined ? input.style : current.style,
        abv: input.abv !== undefined ? input.abv : current.abv,
        ibu: input.ibu !== undefined ? input.ibu : current.ibu,
        og: input.og !== undefined ? input.og : current.og,
        fg: input.fg !== undefined ? input.fg : current.fg,
        srm: input.srm !== undefined ? input.srm : current.srm,
        displayColor: input.displayColor !== undefined ? input.displayColor : current.displayColor,
        description: input.description !== undefined ? input.description : current.description,
        fillGlass: input.fillGlass !== undefined ? input.fillGlass : current.fillGlass,
        manualDensityOverride:
          input.manualDensityOverride !== undefined
            ? input.manualDensityOverride
            : current.manualDensityOverride,
      };
      const profileChanged = (
        [
          "name",
          "beverageType",
          "style",
          "abv",
          "ibu",
          "og",
          "fg",
          "srm",
          "displayColor",
          "description",
          "fillGlass",
          "manualDensityOverride",
        ] as const
      ).some((field) => desired[field] !== current[field]);
      const currentRecipe = readCustomRecipe(this.#database, id);
      const recipeChanged =
        input.recipe !== undefined && !sameCustomRecipe(currentRecipe, input.recipe);
      const currentSensory = readSensoryOverrides(this.#database, id);
      const sensoryChanged =
        input.sensoryOverrides !== undefined &&
        !sameSensoryInput(currentSensory, input.sensoryOverrides);

      if (!profileChanged && !recipeChanged && !sensoryChanged) {
        return this.getBeverage(id);
      }

      if (!touchBeverageIfUpdatedAt(this.#database, id, expectedUpdatedAt, now)) {
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.settings_changed",
          clientMessage: "This Beverage changed elsewhere. Reload before saving again.",
        });
      }

      const previousDensity = resolveBeverageDensity(
        resolveCustomPresentation(current),
        settings.fallbackFg,
      );
      const customProfile = profileChanged
        ? updateCustomProfile(this.#database, id, desired, now)
        : current;

      let customRecipe: CustomRecipe | undefined = currentRecipe;
      if (recipeChanged) {
        if (input.recipe === null) {
          deleteCustomRecipe(this.#database, id);
          customRecipe = undefined;
        } else if (input.recipe !== undefined) {
          customRecipe = saveCustomRecipe(this.#database, id, input.recipe, now, this.#idFactory);
        }
      }

      let sensoryOverrides: BeverageSensoryOverrides | undefined = currentSensory;
      if (sensoryChanged) {
        if (input.sensoryOverrides === null) {
          sensoryOverrides = upsertSensoryOverrides(
            this.#database,
            id,
            {
              malt: null,
              hops: null,
              bitterness: null,
              sweetness: null,
              body: null,
              roast: null,
              tartness: null,
              alcohol: null,
            },
            now,
          );
        } else if (input.sensoryOverrides !== undefined) {
          sensoryOverrides = upsertSensoryOverrides(
            this.#database,
            id,
            input.sensoryOverrides,
            now,
          );
        }
      }

      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "beverage",
        entityId: id,
        details: { change: "updated", name: customProfile.name },
        occurredAt: now,
      });

      const effectivePresentation = resolveCustomPresentation(customProfile);
      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);

      this.#notifyDensityChanged(id, previousDensity, density, now);

      const recipeSnapshot = readCurrentRecipeSnapshot(this.#database, id);
      return {
        beverage: { ...beverage, updatedAt: now },
        effectivePresentation,
        density,
        customProfile,
        ...(customRecipe ? { customRecipe } : {}),
        ...(recipeSnapshot ? { recipeSnapshot } : {}),
        ...(sensoryOverrides ? { sensoryOverrides } : {}),
      };
    });
  }

  updateSensoryOverrides(
    beverageId: string,
    input: UpdateBeverageSensoryOverridesInput,
    actorOptions: BeverageActorOptions = {},
  ): UpdateBeverageSensoryOverridesResult {
    const now = (actorOptions.now ?? this.#now)().toISOString();

    return this.#database.withTransaction(() => {
      const beverage = readBeverage(this.#database, beverageId);
      if (beverage === undefined) {
        throw new ApplicationError({
          category: "not_found",
          code: "beverage.not_found",
          clientMessage: "Beverage was not found.",
        });
      }

      const current =
        readSensoryOverrides(this.#database, beverageId) ??
        ({
          beverageId,
          malt: null,
          hops: null,
          bitterness: null,
          sweetness: null,
          body: null,
          roast: null,
          tartness: null,
          alcohol: null,
          updatedAt: beverage.updatedAt,
        } satisfies BeverageSensoryOverrides);
      const desired: BeverageSensoryOverrides = {
        ...current,
        ...input,
      };

      if (sameSensoryOverrides(current, desired)) {
        return { sensoryOverrides: current, changed: false };
      }

      const sensoryOverrides = upsertSensoryOverrides(this.#database, beverageId, input, now);
      touchBeverage(this.#database, beverageId, now);
      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "beverage",
        entityId: beverageId,
        details: { change: "sensory_overrides_updated" },
        occurredAt: now,
      });

      return { sensoryOverrides, changed: true };
    });
  }

  linkBrewfatherCandidate(
    input: LinkBrewfatherCandidateInput,
    actorOptions: BeverageActorOptions = {},
  ): BeverageDetailResult {
    const accountId = DEFAULT_BREWFATHER_ACCOUNT_ID;
    const id = input.id ?? this.#idFactory();
    const now = (actorOptions.now ?? this.#now)().toISOString();

    return this.#database.withTransaction(() => {
      // 1. Verify candidate exists in cache
      const candidate = readCandidate(this.#database, input.sourceBatchId);
      if (candidate === undefined) {
        throw new ApplicationError({
          category: "not_found",
          code: "brewfather.candidate_not_found",
          clientMessage:
            "Brewfather candidate batch was not found in cache. Refresh candidates first.",
        });
      }

      // 2. Verify sourceBatchId is not already linked to another beverage
      const existingLink = readBeverageLinkByBatch(this.#database, input.sourceBatchId);
      if (existingLink !== undefined) {
        throw new ApplicationError({
          category: "conflict",
          code: "brewfather.already_linked",
          clientMessage: `Brewfather batch '${input.sourceBatchId}' is already linked to another beverage.`,
        });
      }

      // 3. Create core Beverage row
      const beverage: Beverage = {
        id,
        ownershipType: "brewfather",
        createdAt: now,
        updatedAt: now,
      };
      insertBeverage(this.#database, beverage);

      // 4. Create link with pending state and null lastSyncedAt
      const link: BrewfatherBeverageLink = {
        beverageId: id,
        accountId,
        sourceBatchId: input.sourceBatchId,
        syncState: "pending",
        lastSyncedAt: null,
        lastErrorMessage: null,
        createdAt: now,
        updatedAt: now,
      };
      insertBeverageLink(this.#database, link);
      // Enough for the bottom line until the first sync brings the dates.
      saveBrewingVisibility(
        this.#database,
        id,
        { hidden: false, mystery: input.mystery === true },
        now,
      );
      if (STATUS_SET.has(candidate.status))
        saveBrewingStatus(
          this.#database,
          id,
          { status: candidate.status, since: null, steps: [] },
          now,
        );

      // 5. Populate initial source profile using the same mapping as batch sync
      const mapped = sourceProfileFromCandidate(candidate);
      const sourceProfile: BrewfatherSourceProfile = {
        beverageId: id,
        name: mapped.name,
        beverageType: mapped.beverageType,
        style: mapped.style,
        abv: mapped.abv,
        ibu: mapped.ibu,
        og: mapped.og,
        fg: mapped.fg,
        srm: mapped.srm,
        displayColor: mapped.displayColor,
        description: mapped.description,
        rawSourceJson: mapped.rawSourceJson,
        sourceFingerprint: mapped.sourceFingerprint,
        updatedAt: now,
      };
      upsertSourceProfile(this.#database, sourceProfile);

      // 6. Handle optional initial presentation overrides
      let presentationOverrides: BrewfatherPresentationOverrides | undefined;
      if (input.overrides) {
        presentationOverrides = this.#applyOverridesToDatabase(id, input.overrides, now);
      }

      // 7. Handle optional sensory overrides
      let sensoryOverrides: BeverageSensoryOverrides | undefined;
      if (input.sensoryOverrides) {
        sensoryOverrides = upsertSensoryOverrides(this.#database, id, input.sensoryOverrides, now);
      }

      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "beverage",
        entityId: id,
        details: {
          change: "linked",
          name: sourceProfile.name,
          ownershipType: "brewfather",
          source_batch_id: input.sourceBatchId,
        },
        occurredAt: now,
      });

      const settings = readBeverageSettings(this.#database);
      const effectivePresentation = resolveLinkedPresentation(sourceProfile, presentationOverrides);
      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);

      return {
        beverage,
        effectivePresentation,
        density,
        brewfatherLink: link,
        brewfatherSourceProfile: sourceProfile,
        ...(presentationOverrides ? { presentationOverrides } : {}),
        ...(sensoryOverrides ? { sensoryOverrides } : {}),
      };
    });
  }

  /** Adds several batches at once, all of them or none, and soon asks for their dates. */
  linkBrewfatherCandidates(
    batches: readonly Pick<LinkBrewfatherCandidateInput, "sourceBatchId" | "mystery">[],
    actorOptions: BeverageActorOptions = {},
  ): readonly BeverageDetailResult[] {
    if (batches.length === 0)
      throw new ApplicationError({
        category: "validation",
        code: "brewfather.nothing_chosen",
        clientMessage: "Choose at least one batch to add.",
      });
    const added = this.#database.withTransaction(() =>
      batches.map((batch) => this.linkBrewfatherCandidate(batch, actorOptions)),
    );
    this.#syncSoon();
    return added;
  }

  /** Updates Brewfather presentation overrides with a parent revision CAS check. */
  updatePresentation(
    beverageId: string,
    expectedUpdatedAt: string,
    input: UpdatePresentationOverridesInput,
    actorOptions: BeverageActorOptions = {},
  ): BeverageDetailResult {
    const now = (actorOptions.now ?? this.#now)().toISOString();
    return this.#database.withTransaction(() => {
      const beverage = readBeverage(this.#database, beverageId);
      const sourceProfile = readSourceProfile(this.#database, beverageId);
      if (beverage === undefined || sourceProfile === undefined) {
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
          clientMessage: "Cannot modify presentation overrides on a Custom beverage.",
        });
      }
      if (beverage.updatedAt !== expectedUpdatedAt) {
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.settings_changed",
          clientMessage: "This Beverage changed elsewhere. Reload before saving again.",
        });
      }
      const current = readPresentationOverrides(this.#database, beverageId);
      const settings = readBeverageSettings(this.#database);
      const previousDensity = resolveBeverageDensity(
        resolveLinkedPresentation(sourceProfile, current),
        settings.fallbackFg,
      );
      const fieldNames = [
        "name",
        "beverageType",
        "style",
        "abv",
        "ibu",
        "og",
        "fg",
        "srm",
        "displayColor",
        "description",
        "fillGlass",
        "manualDensityOverride",
      ] as const;
      const desiredFields = Object.fromEntries(
        fieldNames.map((field) => [
          field,
          mergeOverrideField(
            input[field],
            current?.[
              `override${field[0]!.toUpperCase()}${field.slice(1)}Present` as keyof typeof current
            ] as boolean | undefined,
            current?.[field as keyof typeof current] as string | number | null | undefined,
          ),
        ]),
      ) as Record<(typeof fieldNames)[number], { present: boolean; value: string | number | null }>;
      const changed = fieldNames.some((field) => {
        const presentKey =
          `override${field[0]!.toUpperCase()}${field.slice(1)}Present` as keyof typeof current;
        return (
          desiredFields[field].present !== Boolean(current?.[presentKey]) ||
          desiredFields[field].value !== (current?.[field as keyof typeof current] ?? null)
        );
      });
      if (!changed) return this.getBeverage(beverageId);
      if (!touchBeverageIfUpdatedAt(this.#database, beverageId, expectedUpdatedAt, now)) {
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.settings_changed",
          clientMessage: "This Beverage changed elsewhere. Reload before saving again.",
        });
      }
      const overrides = this.#applyOverridesToDatabase(beverageId, input, now);
      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId === undefined ? {} : { actorId: actorOptions.actorId }),
        ...(actorOptions.sessionId === undefined ? {} : { sessionId: actorOptions.sessionId }),
        entityType: "beverage",
        entityId: beverageId,
        details: { change: "overrides_updated", beverage_id: beverageId },
        occurredAt: now,
      });
      const effectivePresentation = resolveLinkedPresentation(sourceProfile, overrides);
      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);
      this.#notifyDensityChanged(beverageId, previousDensity, density, now);
      const recipeSnapshot = readCurrentRecipeSnapshot(this.#database, beverageId);
      const sensoryOverrides = readSensoryOverrides(this.#database, beverageId);
      return {
        beverage: { ...beverage, updatedAt: now },
        effectivePresentation,
        density,
        brewfatherLink: readBeverageLink(this.#database, beverageId),
        brewfatherSourceProfile: sourceProfile,
        presentationOverrides: overrides,
        ...(recipeSnapshot ? { recipeSnapshot } : {}),
        ...(sensoryOverrides ? { sensoryOverrides } : {}),
      };
    });
  }

  #applyOverridesToDatabase(
    beverageId: string,
    input: UpdatePresentationOverridesInput,
    now: string,
  ): BrewfatherPresentationOverrides {
    const current = readPresentationOverrides(this.#database, beverageId);

    const nameField = mergeOverrideField(input.name, current?.overrideNamePresent, current?.name);
    const beverageTypeField = mergeOverrideField(
      input.beverageType,
      current?.overrideBeverageTypePresent,
      current?.beverageType,
    );
    const styleField = mergeOverrideField(
      input.style,
      current?.overrideStylePresent,
      current?.style,
    );
    const abvField = mergeOverrideField(input.abv, current?.overrideAbvPresent, current?.abv);
    const ibuField = mergeOverrideField(input.ibu, current?.overrideIbuPresent, current?.ibu);
    const ogField = mergeOverrideField(input.og, current?.overrideOgPresent, current?.og);
    const fgField = mergeOverrideField(input.fg, current?.overrideFgPresent, current?.fg);
    const srmField = mergeOverrideField(input.srm, current?.overrideSrmPresent, current?.srm);
    const displayColorField = mergeOverrideField(
      input.displayColor,
      current?.overrideDisplayColorPresent,
      current?.displayColor,
    );
    const descriptionField = mergeOverrideField(
      input.description,
      current?.overrideDescriptionPresent,
      current?.description,
    );
    const fillGlassField = mergeOverrideField(
      input.fillGlass,
      current?.overrideFillGlassPresent,
      current?.fillGlass,
    );
    const manualDensityOverrideField = mergeOverrideField(
      input.manualDensityOverride,
      current?.overrideManualDensityOverridePresent,
      current?.manualDensityOverride,
    );

    const overrides: BrewfatherPresentationOverrides = {
      beverageId,
      overrideNamePresent: nameField.present,
      name: nameField.value,
      overrideBeverageTypePresent: beverageTypeField.present,
      beverageType: beverageTypeField.value,
      overrideStylePresent: styleField.present,
      style: styleField.value,
      overrideAbvPresent: abvField.present,
      abv: abvField.value,
      overrideIbuPresent: ibuField.present,
      ibu: ibuField.value,
      overrideOgPresent: ogField.present,
      og: ogField.value,
      overrideFgPresent: fgField.present,
      fg: fgField.value,
      overrideSrmPresent: srmField.present,
      srm: srmField.value,
      overrideDisplayColorPresent: displayColorField.present,
      displayColor: displayColorField.value,
      overrideDescriptionPresent: descriptionField.present,
      description: descriptionField.value,
      overrideFillGlassPresent: fillGlassField.present,
      fillGlass: fillGlassField.value,
      overrideManualDensityOverridePresent: manualDensityOverrideField.present,
      manualDensityOverride: manualDensityOverrideField.value,
      updatedAt: now,
    };

    upsertPresentationOverrides(this.#database, overrides);
    return overrides;
  }

  #notifyDensityChanged(
    beverageId: string,
    previousDensity: DensityResolution,
    newDensity: DensityResolution,
    changedAt: string,
  ): void {
    if (previousDensity.densityGPerMl === newDensity.densityGPerMl) return;
    assertSynchronousCompletion(
      this.#densityExtensionPort.onEffectiveDensityChanged(this.#database, {
        beverageId,
        previousDensity,
        newDensity,
        changedAt,
      }),
      "Beverage density extensions",
    );
  }

  #resolveDensityForBeverage(
    beverageId: string,
    fallbackFg: number,
  ): DensityResolution | undefined {
    const beverage = readBeverage(this.#database, beverageId);
    if (beverage?.ownershipType === "custom") {
      const profile = readCustomProfile(this.#database, beverageId);
      return profile
        ? resolveBeverageDensity(resolveCustomPresentation(profile), fallbackFg)
        : undefined;
    }
    if (beverage?.ownershipType === "brewfather") {
      const source = readSourceProfile(this.#database, beverageId);
      return source
        ? resolveBeverageDensity(
            resolveLinkedPresentation(
              source,
              readPresentationOverrides(this.#database, beverageId),
            ),
            fallbackFg,
          )
        : undefined;
    }
    return undefined;
  }

  #effectiveDensities(fallbackFg: number): ReadonlyMap<string, DensityResolution> {
    const densities = new Map<string, DensityResolution>();
    for (const beverage of listBeverages(this.#database)) {
      const density = this.#resolveDensityForBeverage(beverage.id, fallbackFg);
      if (density !== undefined) densities.set(beverage.id, density);
    }
    return densities;
  }

  unlinkBeverage(
    beverageId: string,
    actorOptions: BeverageActorOptions = {},
  ): BeverageDetailResult {
    const now = (actorOptions.now ?? this.#now)().toISOString();

    return this.#database.withTransaction(() => {
      const beverage = readBeverage(this.#database, beverageId);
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

      const sourceProfile = readSourceProfile(this.#database, beverageId);
      if (sourceProfile === undefined) {
        throw new ApplicationError({
          category: "internal",
          code: "beverage.corrupted",
          clientMessage: "Linked source profile is missing.",
        });
      }

      const overrides = readPresentationOverrides(this.#database, beverageId);
      const effectivePresentation = resolveLinkedPresentation(sourceProfile, overrides);

      // Perform atomic unlink transaction
      const customProfile = unlinkBeverageTransaction(
        this.#database,
        beverageId,
        effectivePresentation,
        now,
        actorOptions,
      );

      const settings = readBeverageSettings(this.#database);
      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);
      const updatedBeverage = readBeverage(this.#database, beverageId)!;
      const detachedSnapshot = readCurrentRecipeSnapshot(this.#database, beverageId);
      const sensoryOverrides = readSensoryOverrides(this.#database, beverageId);

      return {
        beverage: updatedBeverage,
        effectivePresentation,
        density,
        customProfile,
        ...(detachedSnapshot ? { recipeSnapshot: detachedSnapshot } : {}),
        ...(sensoryOverrides ? { sensoryOverrides } : {}),
      };
    });
  }

  /** Admin recipe file import: parse and sanitize outside the transaction, then attach once. */
  importRecipeFile(
    beverageId: string,
    fileText: string,
    actorOptions: BeverageActorOptions = {},
  ): { readonly format: RecipeFileFormat; readonly snapshot: BeverageSourceRecipeSnapshot } {
    const parsed = parseRecipeFile(fileText);
    const snapshot = this.attachOfflineRecipeSnapshot(
      beverageId,
      { sourceKey: parsed.sourceKey, recipeJson: parsed.recipeJson },
      actorOptions,
    );
    return { format: parsed.format, snapshot };
  }

  /** Offline recipe import (Admin files and Simulation history); detached evidence stays immutable. */
  attachOfflineRecipeSnapshot(
    beverageId: string,
    input: { readonly sourceKey: string; readonly recipeJson: string },
    actorOptions: BeverageActorOptions = {},
  ): BeverageSourceRecipeSnapshot {
    const invalid = () =>
      new ApplicationError({
        category: "validation",
        code: "beverage.invalid_offline_snapshot",
        clientMessage: "Offline recipe snapshot is invalid.",
      });
    // Same source JSON cap as public recipe projection, owned here to avoid a Story dependency.
    const MAX_SOURCE_JSON_BYTES = 256 * 1024;
    if (
      typeof input.sourceKey !== "string" ||
      !input.sourceKey.trim() ||
      Buffer.byteLength(input.sourceKey, "utf8") > 256 ||
      typeof input.recipeJson !== "string" ||
      Buffer.byteLength(input.recipeJson, "utf8") > MAX_SOURCE_JSON_BYTES
    )
      throw invalid();
    let envelope: unknown;
    try {
      envelope = JSON.parse(input.recipeJson);
    } catch {
      throw invalid();
    }
    const inputs = readBrewingInputs(envelope);
    if (
      !envelope ||
      typeof envelope !== "object" ||
      Array.isArray(envelope) ||
      (envelope as { snapshotSchemaVersion?: unknown }).snapshotSchemaVersion !== 2 ||
      inputs === null ||
      inputs.format === "custom" ||
      inputs.format === "legacy"
    )
      throw invalid();
    const recipeFingerprint = createHash("sha256").update(input.recipeJson).digest("hex");
    return this.#database.withTransaction(() => {
      const beverage = readBeverage(this.#database, beverageId);
      if (!beverage)
        throw new ApplicationError({
          category: "not_found",
          code: "beverage.not_found",
          clientMessage: "Beverage was not found.",
        });
      const conflict = () =>
        new ApplicationError({
          category: "conflict",
          code: "beverage.offline_snapshot_conflict",
          clientMessage:
            "A recipe can be imported only into a Custom beverage with no editable recipe and no earlier import.",
        });
      if (
        beverage.ownershipType !== "custom" ||
        readCustomRecipe(this.#database, beverageId) ||
        readBeverageLink(this.#database, beverageId)
      )
        throw conflict();
      const current = readCurrentRecipeSnapshot(this.#database, beverageId);
      if (current) {
        if (
          current.state === "detached" &&
          current.recipeFingerprint === recipeFingerprint &&
          current.sourceBatchId === input.sourceKey
        )
          return current;
        throw conflict();
      }
      const now = (actorOptions.now ?? this.#now)().toISOString();
      const saved = saveRecipeSnapshot(
        this.#database,
        {
          beverageId,
          accountId: OFFLINE_RECIPE_ACCOUNT_ID,
          sourceBatchId: input.sourceKey,
          sourceRecipeId: null,
          state: "detached",
          recipeJson: input.recipeJson,
          recipeFingerprint,
          createdAt: now,
        },
        this.#idFactory,
      );
      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId === undefined ? {} : { actorId: actorOptions.actorId }),
        ...(actorOptions.sessionId === undefined ? {} : { sessionId: actorOptions.sessionId }),
        entityType: "beverage",
        entityId: beverageId,
        details: { change: "recipe_imported" },
        occurredAt: now,
      });
      return saved;
    });
  }

  getBeverage(id: string): BeverageDetailResult {
    const beverage = readBeverage(this.#database, id);
    if (beverage === undefined) {
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
    }

    const settings = readBeverageSettings(this.#database);
    const sensoryOverrides = readSensoryOverrides(this.#database, id);

    if (beverage.ownershipType === "custom") {
      const customProfile = readCustomProfile(this.#database, id);
      if (customProfile === undefined) {
        throw new ApplicationError({
          category: "internal",
          code: "beverage.corrupted",
          clientMessage: "Custom beverage profile is missing.",
        });
      }
      const customRecipe = readCustomRecipe(this.#database, id);
      const recipeSnapshot = readCurrentRecipeSnapshot(this.#database, id);
      const effectivePresentation = resolveCustomPresentation(customProfile);
      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);

      return {
        beverage,
        effectivePresentation,
        density,
        customProfile,
        ...(customRecipe ? { customRecipe } : {}),
        ...(recipeSnapshot ? { recipeSnapshot } : {}),
        ...(sensoryOverrides ? { sensoryOverrides } : {}),
      };
    }

    // Brewfather-linked beverage
    const brewfatherLink = readBeverageLink(this.#database, id);
    const brewfatherSourceProfile = readSourceProfile(this.#database, id);
    if (brewfatherSourceProfile === undefined) {
      throw new ApplicationError({
        category: "internal",
        code: "beverage.corrupted",
        clientMessage: "Brewfather source profile is missing.",
      });
    }
    const presentationOverrides = readPresentationOverrides(this.#database, id);
    const recipeSnapshot = readCurrentRecipeSnapshot(this.#database, id);
    let brewingEnrichmentPending = true;
    if (recipeSnapshot) {
      try {
        brewingEnrichmentPending =
          (JSON.parse(recipeSnapshot.recipeJson) as { snapshotSchemaVersion?: unknown })
            .snapshotSchemaVersion !== 2;
      } catch {
        /* Legacy malformed data stays pending until scheduled refresh. */
      }
    }
    const effectivePresentation = resolveLinkedPresentation(
      brewfatherSourceProfile,
      presentationOverrides,
    );
    const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);

    return {
      beverage,
      effectivePresentation,
      density,
      ...(brewfatherLink ? { brewfatherLink } : {}),
      brewfatherSourceProfile,
      brewingEnrichmentPending,
      ...(presentationOverrides ? { presentationOverrides } : {}),
      ...(recipeSnapshot ? { recipeSnapshot } : {}),
      ...(sensoryOverrides ? { sensoryOverrides } : {}),
    };
  }

  getRecipeSnapshots(beverageId: string): readonly BeverageSourceRecipeSnapshot[] {
    const beverage = readBeverage(this.#database, beverageId);
    if (beverage === undefined) {
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
    }
    return readRecipeSnapshots(this.#database, beverage.id);
  }

  listBeverages(): readonly BeverageSummaryResult[] {
    const beverages = listBeverages(this.#database);
    const settings = readBeverageSettings(this.#database);

    return beverages.map((beverage) => {
      let effectivePresentation: EffectiveBeveragePresentation;
      if (beverage.ownershipType === "custom") {
        const cp = readCustomProfile(this.#database, beverage.id);
        effectivePresentation = cp
          ? resolveCustomPresentation(cp)
          : {
              name: "Unknown",
              beverageType: "beer",
              style: null,
              abv: null,
              ibu: null,
              og: null,
              fg: null,
              srm: null,
              displayColor: null,
              description: null,
              fillGlass: null,
              manualDensityOverride: null,
            };
      } else {
        const sp = readSourceProfile(this.#database, beverage.id);
        const po = readPresentationOverrides(this.#database, beverage.id);
        effectivePresentation = sp
          ? resolveLinkedPresentation(sp, po)
          : {
              name: "Unknown",
              beverageType: "beer",
              style: null,
              abv: null,
              ibu: null,
              og: null,
              fg: null,
              srm: null,
              displayColor: null,
              description: null,
              fillGlass: null,
              manualDensityOverride: null,
            };
      }

      const density = resolveBeverageDensity(effectivePresentation, settings.fallbackFg);

      return {
        beverage,
        effectivePresentation,
        density,
      };
    });
  }

  /**
   * Return the bounded, deterministic authenticated index projection. The
   * repository performs the effective-value joins and usage count in SQL;
   * this method normalizes the bounded query and page window.
   */
  listBeveragePage(query: BeverageListQuery = {}): BeverageListPage {
    const requestedQuery =
      query !== null && typeof query === "object" ? query : ({} as BeverageListQuery);
    const rawQuery = typeof requestedQuery.q === "string" ? requestedQuery.q.trim() : "";
    const normalizedQuery = rawQuery.slice(0, 80);
    const rawPage = requestedQuery.page;
    const requestedPage =
      typeof rawPage === "number" && Number.isInteger(rawPage) && Number.isFinite(rawPage)
        ? Math.max(1, Math.min(10_000, rawPage))
        : 1;
    const total = countBeverages(this.#database, { q: normalizedQuery });
    const pageSize = 25;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, pageCount);
    const records = listBeveragePage(this.#database, {
      q: normalizedQuery,
      page,
    });

    return {
      items: records,
      total,
      page,
      pageSize,
      pageCount,
      query: normalizedQuery,
    };
  }

  getBeverageUsage(beverageId: string): BeverageUsage {
    const beverage = readBeverage(this.#database, beverageId);
    if (beverage === undefined) {
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
    }
    return readBeverageUsage(this.#database, beverageId);
  }

  listCurrentFills(beverageId: string, limit = 25): readonly BeverageCurrentFill[] {
    const beverage = readBeverage(this.#database, beverageId);
    if (beverage === undefined) {
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
    }
    return readCurrentBeverageFills(this.#database, beverage.id, limit);
  }

  getDeletionImpact(id: string): BeverageDeletionImpact {
    return calculateBeverageDeletionImpact(this.#database, id);
  }

  deleteBeverage(
    id: string,
    input: DeleteBeverageInput = {},
    actorOptions: BeverageActorOptions = {},
  ): BeverageDeletionImpact {
    return deleteBeverageWithAudit(this.#database, id, input, actorOptions);
  }

  setBrewfatherAccount(
    input: SetBrewfatherAccountInput,
    actorOptions: BeverageActorOptions = {},
  ): BrewfatherAccount {
    const accountId = DEFAULT_BREWFATHER_ACCOUNT_ID;
    const now = (actorOptions.now ?? this.#now)().toISOString();

    const account = this.#database.withTransaction(() => {
      const saved = upsertBrewfatherAccountIdentity(this.#database, input.userId, now);
      insertConnection(this.#database, accountId, "brewfather", now);

      if (input.apiKey !== undefined) {
        if (!this.#secretsService) {
          throw new ApplicationError({
            category: "unavailable",
            code: "secrets.unavailable",
            clientMessage: "Secret storage is unavailable.",
          });
        }
        this.#secretsService.upsert("brewfather", accountId, "api_key", input.apiKey, {
          ...(actorOptions.now ? { now: actorOptions.now } : {}),
        });
      }
      // Earlier results in the history say nothing about these credentials.
      recordConnectionResult(this.#database, {
        connectionId: accountId,
        kind: "connect",
        outcome: "ok",
        code: "account_saved",
        at: now,
      });

      appendActivity(this.#database, {
        category: "admin",
        action: "configuration_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "brewfather_account",
        entityId: accountId,
        details: {
          change: "configured",
          account_id: accountId,
          user_id: saved.userId,
          enabled: saved.enabled,
        },
        occurredAt: now,
      });

      return saved;
    });
    this.#brewfatherConnection = undefined;
    return account;
  }

  setBrewfatherSyncEnabled(
    enabled: boolean,
    actorOptions: BeverageActorOptions = {},
  ): BrewfatherAccount {
    const now = (actorOptions.now ?? this.#now)().toISOString();
    const account = this.#database.withTransaction(() => {
      const current = readBrewfatherAccount(this.#database);
      if (current === undefined) {
        throw new ApplicationError({
          category: "conflict",
          code: "brewfather.not_configured",
          clientMessage: "Save the Brewfather account first.",
        });
      }
      if (current.enabled === enabled) {
        return current;
      }
      const updated = updateBrewfatherAccountEnabled(this.#database, enabled, now)!;
      appendActivity(this.#database, {
        category: "admin",
        action: "configuration_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "brewfather_account",
        entityId: DEFAULT_BREWFATHER_ACCOUNT_ID,
        details: {
          change: "sync_enabled_changed",
          enabled: updated.enabled,
        },
        occurredAt: now,
      });
      return updated;
    });
    this.#brewfatherConnection = undefined;
    return account;
  }

  setBrewfatherDiscoveryStatuses(
    statuses: readonly string[],
    actorOptions: BeverageActorOptions = {},
  ): BrewfatherAccount {
    const canonical = BREWFATHER_BATCH_STATUSES.filter((status) => statuses.includes(status));
    const now = (actorOptions.now ?? this.#now)().toISOString();
    const account = this.#database.withTransaction(() => {
      const current = readBrewfatherAccount(this.#database);
      if (current === undefined) {
        throw new ApplicationError({
          category: "conflict",
          code: "brewfather.not_configured",
          clientMessage: "Save the Brewfather account first.",
        });
      }
      if (
        current.discoveryStatuses.length === canonical.length &&
        current.discoveryStatuses.every((value, index) => value === canonical[index])
      ) {
        return current;
      }
      const updated = updateBrewfatherAccountDiscoveryStatuses(this.#database, canonical, now)!;
      appendActivity(this.#database, {
        category: "admin",
        action: "configuration_changed",
        actorType: actorOptions.actorType ?? "admin",
        ...(actorOptions.actorId !== undefined ? { actorId: actorOptions.actorId } : {}),
        ...(actorOptions.sessionId !== undefined ? { sessionId: actorOptions.sessionId } : {}),
        entityType: "brewfather_account",
        entityId: DEFAULT_BREWFATHER_ACCOUNT_ID,
        details: {
          change: "discovery_statuses_changed",
          discovery_statuses: updated.discoveryStatuses.join(","),
        },
        occurredAt: now,
      });
      return updated;
    });
    this.#brewfatherConnection = undefined;
    return account;
  }

  removeBrewfatherApiKey(actorOptions: BeverageActorOptions = {}): boolean {
    if (!this.#secretsService) {
      throw new ApplicationError({
        category: "unavailable",
        code: "secrets.unavailable",
        clientMessage: "Secret storage is unavailable.",
      });
    }
    const removed = this.#secretsService.remove(
      "brewfather",
      DEFAULT_BREWFATHER_ACCOUNT_ID,
      "api_key",
      {
        ...(actorOptions.now ? { now: actorOptions.now } : {}),
      },
    );
    this.#brewfatherConnection = undefined;
    return removed;
  }

  getBrewfatherStatus(): BrewfatherStatus {
    const account = readBrewfatherAccount(this.#database);
    const stats = readBrewfatherStatusStats(this.#database);

    const secrets = this.#refreshBrewfatherConnection(account);
    return {
      ...(typeof this.#secretsService?.status === "function"
        ? { credentialStorage: this.#secretsService.status() }
        : {}),
      configured: account !== undefined,
      ...(account ? { account } : {}),
      ...this.#brewfatherConnectionStatus(account, secrets),
      hasFailedLinks: account?.enabled === true && hasFailedBrewfatherLinks(this.#database),
      links: stats.links,
      totalCandidates: stats.totalCandidates,
      totalLinkedBeverages: stats.totalLinkedBeverages,
      lastDataUpdateAt: stats.lastDataUpdateAt,
    };
  }

  #brewfatherConnectionStatus(
    account: BrewfatherAccount | undefined,
    secrets: readonly SecretDescriptor[],
  ): Pick<BrewfatherStatus, "apiKeyConfigured" | "connectionState"> {
    const evidence = this.#brewfatherConnection;
    const apiKeyConfigured =
      evidence?.apiKeyConfigured ??
      secrets.some(
        (secret) =>
          secret.integrationType === "brewfather" &&
          secret.recordId === DEFAULT_BREWFATHER_ACCOUNT_ID &&
          secret.fieldName === "api_key" &&
          secret.configured,
      );
    let connectionState: BrewfatherConnectionState;
    if (!account?.enabled) connectionState = "disabled";
    else if (!evidence?.apiKeyAvailable) connectionState = "disconnected";
    else if (evidence.result === undefined) connectionState = "unknown";
    else if (
      evidence.result.authenticationFailed ||
      (evidence.result.failureSince !== null &&
        this.#now().getTime() - evidence.result.failureSince >= BREWFATHER_FAILURE_GRACE_MS)
    ) {
      connectionState = "disconnected";
    } else connectionState = evidence.result.partial ? "partial" : "healthy";

    return { apiKeyConfigured, connectionState };
  }

  listCandidates(): readonly BrewfatherCandidate[] {
    return listCandidates(this.#database);
  }

  /** Batches that can still be added: chosen for import, and not a beverage yet. */
  listAddableCandidates(): readonly BrewfatherCandidate[] {
    const statuses = readBrewfatherAccount(this.#database)?.discoveryStatuses;
    const added = new Set(listBeverageLinks(this.#database).map((link) => link.sourceBatchId));
    return listCandidates(this.#database).filter(
      (candidate) =>
        !added.has(candidate.sourceBatchId) &&
        (statuses === undefined || statuses.some((status) => status === candidate.status)),
    );
  }

  async syncBrewfather(options: SyncOptions = {}): Promise<readonly SyncResult[]> {
    if (this.#disposed) {
      throw new BrewfatherError("disposed", "Brewfather integration is shut down.");
    }
    if (!this.#secretsService) {
      throw new ApplicationError({
        category: "internal",
        code: "secrets.unavailable",
        clientMessage: "Secrets service is unavailable for Brewfather integration.",
      });
    }

    // Match coordinator coalescing so a caller with new credentials cannot adopt an older run.
    if (this.#inFlightBrewfatherSync !== undefined) return this.#inFlightBrewfatherSync;
    this.#inFlightBrewfatherSync = this.#executeBrewfatherSync(options).finally(() => {
      this.#inFlightBrewfatherSync = undefined;
    });
    return this.#inFlightBrewfatherSync;
  }

  #refreshBrewfatherConnection(
    account = readBrewfatherAccount(this.#database),
  ): readonly SecretDescriptor[] {
    let secrets: readonly SecretDescriptor[] = [];
    try {
      secrets = this.#secretsService?.list() ?? [];
    } catch {
      // Unavailable credentials cannot establish a working connection.
    }
    if (account === undefined) {
      this.#brewfatherConnection = undefined;
      return secrets;
    }
    const apiKey = secrets.find(
      (secret) =>
        secret.integrationType === "brewfather" &&
        secret.recordId === DEFAULT_BREWFATHER_ACCOUNT_ID &&
        secret.fieldName === "api_key",
    );
    const configurationFingerprint = JSON.stringify([
      account.userId,
      account.enabled,
      account.discoveryStatuses,
      account.updatedAt,
      apiKey?.id,
      apiKey?.revision,
      apiKey?.configured,
      apiKey?.available,
    ]);
    if (this.#brewfatherConnection?.configurationFingerprint !== configurationFingerprint) {
      this.#brewfatherConnection = {
        configurationFingerprint,
        apiKeyConfigured: apiKey?.configured === true,
        apiKeyAvailable: apiKey?.available === true,
      };
    }
    return secrets;
  }

  async #executeBrewfatherSync(options: SyncOptions): Promise<readonly SyncResult[]> {
    const account = readBrewfatherAccount(this.#database);
    this.#refreshBrewfatherConnection(account);
    const startedWith = account?.enabled ? this.#brewfatherConnection : undefined;
    let results: readonly SyncResult[];
    try {
      results = await this.#syncCoordinator.sync(this.#database, this.#secretsService!, {
        now: this.#now,
        ...options,
        densityExtensionPort: this.#densityExtensionPort,
      });
    } catch (error) {
      if (!this.#disposed) this.#recordBrewfatherSyncEvidence(startedWith);
      throw error;
    }
    if (this.#disposed) {
      throw new BrewfatherError("disposed", "Brewfather integration is shut down.");
    }
    this.#recordBrewfatherSyncEvidence(startedWith, results);
    this.#onSyncCompleted?.(results);
    return results;
  }

  #recordBrewfatherSyncEvidence(
    startedWith: BrewfatherConnectionEvidence | undefined,
    results?: readonly SyncResult[],
  ): void {
    if (this.#disposed) return;
    this.#refreshBrewfatherConnection();
    const now = this.#now().getTime();
    if (
      startedWith === undefined ||
      this.#brewfatherConnection !== startedWith ||
      !startedWith.apiKeyAvailable
    ) {
      return;
    }
    const result = results?.find((entry) => entry.accountId === DEFAULT_BREWFATHER_ACCOUNT_ID);
    if (results !== undefined && result === undefined) return;
    const accountFailed =
      result === undefined || result.error !== undefined || result.authenticationFailed === true;
    if (!accountFailed && result.linkedErrors === 0 && result.connectionVerified !== true) {
      // Tapboard sent nothing because of its own request limit, so the last evidence still stands.
      if (result.requestLimitReached) return;
      // A run without a successful request proves neither connectivity nor recovery.
      if (startedWith.result?.partial !== true) delete startedWith.result;
      return;
    }
    const failed = accountFailed || result.linkedErrors > 0;
    this.#recordBrewfatherResult(
      "sync",
      failed ? (result?.failures?.[0]?.code ?? "brewfather.unexpected") : null,
    );
    startedWith.result = {
      partial: failed,
      authenticationFailed:
        (accountFailed || result.connectionVerified !== true) &&
        (result?.authenticationFailed === true ||
          startedWith.result?.authenticationFailed === true),
      failureSince: accountFailed
        ? (startedWith.result?.failureSince ?? now)
        : result.connectionVerified === true
          ? null
          : (startedWith.result?.failureSince ?? null),
    };
  }

  /** The Test button: one small request with the saved account. It never turns sync on. */
  async testBrewfather(): Promise<ConnectionTestResult> {
    if (this.#disposed || this.#secretsService === undefined)
      throw new BrewfatherError("disposed", "Brewfather integration is shut down.");
    if (this.#testingBrewfather)
      throw new ApplicationError({
        category: "conflict",
        code: "connections.test_running",
        clientMessage: "A test is already running. Wait for its result.",
      });
    this.#testingBrewfather = true;
    try {
      const result = await this.#syncCoordinator.test(this.#database, this.#secretsService, {
        now: this.#now,
      });
      if (this.#disposed || result === "changed") return { outcome: "changed" };
      const code = result.failure?.code ?? null;
      this.#recordBrewfatherResult("test", code);
      this.#refreshBrewfatherConnection();
      const evidence = this.#brewfatherConnection;
      if (evidence !== undefined) {
        const authenticationFailed = code === "brewfather.auth" || code === "brewfather.forbidden";
        evidence.result = {
          partial: code !== null,
          authenticationFailed,
          failureSince:
            code === null ? null : (evidence.result?.failureSince ?? this.#now().getTime()),
        };
      }
      return code === null ? { outcome: "ok" } : { outcome: "problem", code };
    } finally {
      this.#testingBrewfather = false;
    }
  }

  #recordBrewfatherResult(kind: "sync" | "test", failureCode: string | null): void {
    recordConnectionResult(this.#database, {
      connectionId: DEFAULT_BREWFATHER_ACCOUNT_ID,
      kind,
      outcome: failureCode === null ? "ok" : "problem",
      code: failureCode ?? (kind === "sync" ? "synced" : "tested"),
      at: this.#now().toISOString(),
    });
  }

  async completeBrewfatherBatch(
    beverageId: string,
    options: SyncOptions = {},
  ): Promise<{
    readonly outcome: "not_applicable" | "already_terminal" | "completed" | "failed";
    readonly message?: string;
  }> {
    if (this.#disposed) {
      return { outcome: "failed", message: "Brewfather integration is shut down." };
    }
    if (!this.#secretsService) {
      return {
        outcome: "failed",
        message: "Secrets service is unavailable for Brewfather integration.",
      };
    }

    return this.#syncCoordinator.completeBatch(this.#database, this.#secretsService, beverageId, {
      now: this.#now,
      ...options,
    });
  }
}

export function createBeverageService(
  database: DatabaseExecutor,
  options: BeverageServiceOptions = {},
): BeverageService {
  return new BeverageService(database, options);
}
