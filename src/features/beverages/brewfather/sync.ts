import { ApplicationError } from "../../../shared/errors.ts";
import {
  assertSynchronousCompletion,
  type DatabaseExecutor,
} from "../../../infrastructure/database/connection.ts";
import type { SecretsService } from "../../secrets/service.ts";
import { appendActivity } from "../../activity/operations.ts";
import {
  deleteCandidate,
  listBeverageIdsInKegs,
  listBeverageLinks,
  listCandidates,
  readBeverage,
  readBeverageLink,
  markBeverageLinkChanged,
  readBrewfatherAccount,
  readBeverageSettings,
  readBeverageUsage,
  readCandidate,
  readCurrentRecipeSnapshot,
  readPresentationOverrides,
  readSourceProfile,
  saveRecipeSnapshot,
  updateBeverageLinkState,
  upsertCandidate,
  upsertSourceProfile,
} from "../repository.ts";
import { listBrewingBatchIds, readBrewing, saveBrewingStatus } from "../repositories/brewing.ts";
import { resolveBeverageDensity } from "../density.ts";
import { resolveLinkedPresentation } from "../presentation.ts";
import { BrewfatherAdapter, BrewfatherError } from "./adapter.ts";
import { readBatchSchedule } from "./schedule.ts";
import {
  STATUS_SET,
  sanitizeBatchSummary,
  sanitizeBatchToSourceProfile,
  sanitizeRecipeSnapshot,
} from "./sanitizer.ts";
import {
  DEFAULT_BREWFATHER_ACCOUNT_ID,
  type BeverageDensityExtensionPort,
  type BrewfatherAccount,
  type BrewfatherBeverageLink,
  type DensityResolution,
} from "../types.ts";

import { describeBrewfatherFailure, type BrewfatherFailure } from "./diagnostics.ts";

export interface SyncResult {
  readonly failures?: readonly BrewfatherFailure[];
  readonly accountId: string;
  readonly linkedSynced: number;
  readonly linkedErrors: number;
  /** Links in a keg, new, changed or failed that this run did not reach; a later run reads them. */
  readonly linkedWaiting: number;
  readonly candidatesFound: number;
  readonly durationMs: number;
  readonly error?: string;
  readonly authenticationFailed?: boolean;
  /** True only when this run received a successful response from Brewfather. */
  readonly connectionVerified?: boolean;
  /** The run stopped at Tapboard's own hourly request limit. That is not a failure. */
  readonly requestLimitReached?: boolean;
}

/** Beers in kegs, then batches on their way there, then new, changed and failed links. */
const PRIORITY_LINKS_PER_SYNC = 60;
/** The links tried longest ago, so every link gets a turn whatever else is due. */
const ROUTINE_LINKS_PER_SYNC = 20;
/** Requests a sync leaves unused each hour, so finishing a keg can still complete its batch. */
const REQUESTS_LEFT_BY_SYNC = 5;

/** The stored recipe predates the current snapshot format. A batch may also have no recipe. */
function hasOutdatedRecipe(database: DatabaseExecutor, link: BrewfatherBeverageLink): boolean {
  const snapshot = readCurrentRecipeSnapshot(database, link.beverageId);
  if (!snapshot) return false;
  try {
    return (
      (JSON.parse(snapshot.recipeJson) as { snapshotSchemaVersion?: unknown })
        .snapshotSchemaVersion !== 2
    );
  } catch {
    return true;
  }
}

/**
 * Order this run's reads. `wanted` holds every link that should not wait for its turn, also the
 * ones that did not fit. Stored state decides the order, so a restart continues where it stopped.
 */
function planLinkReads(database: DatabaseExecutor): {
  readonly links: readonly BrewfatherBeverageLink[];
  readonly wanted: readonly BrewfatherBeverageLink[];
} {
  const inKegs = listBeverageIdsInKegs(database);
  // Changed fermentation steps don't show in the batch list, so these are read every time.
  const brewing = listBrewingBatchIds(database);
  const oldestFirst = listBeverageLinks(database)
    .filter((link) => link.accountId === DEFAULT_BREWFATHER_ACCOUNT_ID)
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  const wanted = [
    ...oldestFirst.filter((link) => inKegs.has(link.beverageId)),
    ...oldestFirst.filter((link) => !inKegs.has(link.beverageId) && brewing.has(link.beverageId)),
    ...oldestFirst.filter(
      (link) =>
        !inKegs.has(link.beverageId) &&
        !brewing.has(link.beverageId) &&
        (link.syncState !== "synced" || hasOutdatedRecipe(database, link)),
    ),
  ];
  const priority = new Set(wanted.slice(0, PRIORITY_LINKS_PER_SYNC));
  const routine = oldestFirst
    .filter((link) => !priority.has(link))
    .slice(0, ROUTINE_LINKS_PER_SYNC);
  return { links: [...priority, ...routine], wanted };
}

function isRequestLimit(error: unknown): boolean {
  return error instanceof BrewfatherError && error.requestLimitReached;
}

function isAuthenticationFailure(error: unknown): boolean {
  return (
    error instanceof BrewfatherError &&
    (error.category === "auth" || error.category === "forbidden")
  );
}

/** Brewfather itself refused further requests (429). */
function isRateLimit(error: unknown): boolean {
  return error instanceof BrewfatherError && error.category === "rate_limited";
}

/** Recheck within the persistence transaction after external I/O has completed. */
function isCurrentBeverageLink(
  database: DatabaseExecutor,
  expected: BrewfatherBeverageLink,
  expectedAccount?: BrewfatherAccount,
): boolean {
  const beverage = readBeverage(database, expected.beverageId);
  const current = readBeverageLink(database, expected.beverageId);
  const account = expectedAccount ? readBrewfatherAccount(database) : undefined;
  return (
    (!expectedAccount ||
      (account?.enabled === true &&
        account.userId === expectedAccount.userId &&
        account.updatedAt === expectedAccount.updatedAt)) &&
    beverage?.ownershipType === "brewfather" &&
    current?.accountId === DEFAULT_BREWFATHER_ACCOUNT_ID &&
    current.sourceBatchId === expected.sourceBatchId &&
    current.createdAt === expected.createdAt
  );
}

/**
 * Recheck completion eligibility after the batch read and immediately before the
 * PATCH; there is no await between this check and request dispatch.
 */
function completionStillEligible(
  database: DatabaseExecutor,
  secretsService: SecretsService,
  link: BrewfatherBeverageLink,
  account: BrewfatherAccount,
  apiKey: string,
): boolean {
  if (!isCurrentBeverageLink(database, link, account)) return false;
  if (readBeverageUsage(database, link.beverageId).current > 0) return false;
  try {
    return secretsService.revealPrivileged("brewfather", account.id, "api_key") === apiKey;
  } catch {
    return false;
  }
}

export interface SyncOptions {
  readonly now?: () => Date;
  readonly fetchFn?: typeof fetch;
  readonly origin?: string;
  /** Internal Beverage-owned synchronous extension seam; not exposed by HTTP. */
  readonly densityExtensionPort?: BeverageDensityExtensionPort;
}

export class BrewfatherSyncCoordinator {
  #inFlightSync: Promise<readonly SyncResult[]> | null = null;
  #disposed = false;
  readonly #activeAdapters = new Map<BrewfatherAdapter, number>();
  readonly #fetchFn?: typeof fetch | undefined;
  readonly #origin?: string | undefined;
  #adapter:
    | {
        adapter: BrewfatherAdapter;
        userId: string;
        apiKey: string;
        origin?: string;
        fetchFn?: typeof fetch;
      }
    | undefined;

  constructor(options: { readonly fetchFn?: typeof fetch; readonly origin?: string } = {}) {
    this.#fetchFn = options.fetchFn;
    this.#origin = options.origin;
  }

  /** Cancel cached and in-flight adapters before their owning database is closed. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#adapter?.adapter.dispose();
    for (const adapter of this.#activeAdapters.keys()) adapter.dispose();
    this.#adapter = undefined;
    this.#activeAdapters.clear();
  }

  #assertActive(): void {
    if (this.#disposed) {
      throw new BrewfatherError("disposed", "Brewfather integration is shut down.");
    }
  }

  #retainAdapter(adapter: BrewfatherAdapter): void {
    this.#activeAdapters.set(adapter, (this.#activeAdapters.get(adapter) ?? 0) + 1);
  }

  #releaseAdapter(adapter: BrewfatherAdapter): void {
    const remaining = (this.#activeAdapters.get(adapter) ?? 1) - 1;
    if (remaining > 0) this.#activeAdapters.set(adapter, remaining);
    else {
      this.#activeAdapters.delete(adapter);
      if (this.#adapter?.adapter !== adapter) adapter.dispose();
    }
  }

  #getOrCreateAdapter(
    account: BrewfatherAccount,
    apiKey: string,
    options: SyncOptions,
  ): BrewfatherAdapter {
    this.#assertActive();
    const origin = options.origin ?? this.#origin;
    const fetchFn = options.fetchFn ?? this.#fetchFn;
    const cached = this.#adapter;
    if (
      cached &&
      cached.userId === account.userId &&
      cached.apiKey === apiKey &&
      cached.origin === origin &&
      cached.fetchFn === fetchFn
    ) {
      return cached.adapter;
    }
    const adapter = new BrewfatherAdapter({
      userId: account.userId,
      apiKey,
      ...(origin !== undefined ? { origin } : {}),
      ...(fetchFn !== undefined ? { fetchFn } : {}),
    });
    this.#adapter = {
      adapter,
      userId: account.userId,
      apiKey,
      ...(origin !== undefined ? { origin } : {}),
      ...(fetchFn !== undefined ? { fetchFn } : {}),
    };
    if (cached && !this.#activeAdapters.has(cached.adapter)) cached.adapter.dispose();
    return adapter;
  }

  /**
   * Triggers a Brewfather synchronization.
   * If a sync is already running in this process, coalesces and returns the existing in-flight promise.
   */
  async sync(
    database: DatabaseExecutor,
    secretsService: SecretsService,
    options: SyncOptions = {},
  ): Promise<readonly SyncResult[]> {
    this.#assertActive();
    if (this.#inFlightSync !== null) {
      return this.#inFlightSync;
    }

    this.#inFlightSync = this.#executeSync(database, secretsService, options).finally(() => {
      this.#inFlightSync = null;
    });

    return this.#inFlightSync;
  }

  async #executeSync(
    database: DatabaseExecutor,
    secretsService: SecretsService,
    options: SyncOptions,
  ): Promise<readonly SyncResult[]> {
    this.#assertActive();
    const nowIso = (options.now ?? (() => new Date()))().toISOString();

    const account = readBrewfatherAccount(database);
    if (!account || !account.enabled) {
      return [];
    }

    const accountResult = await this.#syncAccount(
      database,
      secretsService,
      account,
      nowIso,
      options,
    );
    this.#assertActive();
    return [accountResult];
  }

  async #syncAccount(
    database: DatabaseExecutor,
    secretsService: SecretsService,
    account: BrewfatherAccount,
    nowIso: string,
    options: SyncOptions,
  ): Promise<SyncResult> {
    this.#assertActive();
    const start = Date.now();

    // 1. Get decrypted API key
    let apiKey: string;
    try {
      apiKey = secretsService.revealPrivileged("brewfather", account.id, "api_key");
    } catch (error: unknown) {
      const failure = describeBrewfatherFailure(error);
      return {
        failures: [failure],
        accountId: account.id,
        linkedSynced: 0,
        linkedErrors: 0,
        linkedWaiting: 0,
        candidatesFound: 0,
        durationMs: Date.now() - start,
        connectionVerified: false,
        error: failure.message,
      };
    }

    const adapter = this.#getOrCreateAdapter(account, apiKey, options);
    this.#retainAdapter(adapter);
    try {
      return await this.#syncAccountWithAdapter(
        database,
        account,
        nowIso,
        options,
        adapter,
        start,
        apiKey,
        secretsService,
      );
    } finally {
      this.#releaseAdapter(adapter);
    }
  }

  async #syncAccountWithAdapter(
    database: DatabaseExecutor,
    account: BrewfatherAccount,
    nowIso: string,
    options: SyncOptions,
    adapter: BrewfatherAdapter,
    start: number,
    apiKey: string,
    secretsService: SecretsService,
  ): Promise<SyncResult> {
    const safeFailures: BrewfatherFailure[] = [];
    const captureFailure = (error: unknown): BrewfatherFailure => {
      const failure = describeBrewfatherFailure(error);
      if (
        safeFailures.length < 12 &&
        !safeFailures.some(
          (entry) => entry.code === failure.code && entry.providerStatus === failure.providerStatus,
        )
      )
        safeFailures.push(failure);
      return failure;
    };
    let linkedSynced = 0;
    let linkedErrors = 0;
    let authenticationFailed = false;
    let connectionVerified = false;

    const currentAccount = (): boolean => {
      const current = readBrewfatherAccount(database);
      if (
        !current?.enabled ||
        current.userId !== account.userId ||
        current.updatedAt !== account.updatedAt
      )
        return false;
      try {
        return secretsService.revealPrivileged("brewfather", account.id, "api_key") === apiKey;
      } catch {
        return false;
      }
    };
    const currentLink = (link: BrewfatherBeverageLink): boolean =>
      isCurrentBeverageLink(database, link, account) && currentAccount();

    // 2. CANDIDATE DISCOVERY: one summary per batch, which also shows what changed
    let candidatesFound = 0;
    let accountError: string | undefined;
    let rateLimited = false;
    let requestLimitReached = false;
    try {
      const {
        batches,
        failures: stopped,
        complete,
      } = await adapter.listBatchesByStatuses(account.discoveryStatuses, {
        leaveRequests: REQUESTS_LEFT_BY_SYNC,
      });
      this.#assertActive();
      const failures = stopped.filter((failure) => !isRequestLimit(failure.error));
      requestLimitReached = failures.length < stopped.length;
      if (failures.length > 0) {
        authenticationFailed = failures.some((failure) => isAuthenticationFailure(failure.error));
        rateLimited = failures.some((failure) => isRateLimit(failure.error));
        accountError = failures
          .map((failure) => captureFailure(failure.error).message)
          .filter((message, index, messages) => messages.indexOf(message) === index)
          .join("; ");
      }
      const summaries = batches
        .map((batch) => sanitizeBatchSummary(batch))
        .filter((summary) => summary !== null);
      const stored = database.withTransaction(() => {
        if (!currentAccount()) return false;
        const links = new Map(
          listBeverageLinks(database)
            .filter((link) => link.accountId === account.id)
            .map((link) => [link.sourceBatchId, link]),
        );
        for (const summary of summaries) {
          const link = links.get(summary.batchId);
          const previous = link && readCandidate(database, summary.batchId);
          if (link && previous && previous.summaryFingerprint !== summary.summaryFingerprint)
            markBeverageLinkChanged(database, link.beverageId);
          upsertCandidate(database, {
            accountId: account.id,
            sourceBatchId: summary.batchId,
            batchName: summary.batchName,
            batchNumber: summary.batchNumber,
            status: summary.status,
            brewer: summary.brewer,
            recipeName: summary.recipeName,
            style: summary.style,
            brewDate: summary.brewDate,
            estimatedOg: summary.estimatedOg,
            estimatedFg: summary.estimatedFg,
            estimatedAbv: summary.estimatedAbv,
            estimatedIbu: summary.estimatedIbu,
            estimatedSrm: summary.estimatedSrm,
            rawSummaryJson: summary.rawSummaryJson,
            summaryFingerprint: summary.summaryFingerprint,
            syncedAt: nowIso,
          });
        }
        // Prune only after known-complete discovery; a linked batch keeps its summary.
        if (complete) {
          const discovered = new Set(
            batches.map((batch) => batch._id ?? batch.id).filter((id) => Boolean(id)),
          );
          for (const candidate of listCandidates(database)) {
            if (!discovered.has(candidate.sourceBatchId) && !links.has(candidate.sourceBatchId))
              deleteCandidate(database, candidate.sourceBatchId);
          }
        }
        return true;
      });
      if (!stored)
        return {
          accountId: account.id,
          linkedSynced: 0,
          linkedErrors: 0,
          linkedWaiting: 0,
          candidatesFound: 0,
          durationMs: Date.now() - start,
          connectionVerified: false,
        };
      candidatesFound = summaries.length;
      connectionVerified = account.discoveryStatuses.length > 0 && stopped.length === 0;
    } catch (error: unknown) {
      this.#assertActive();
      accountError = captureFailure(error).message;
    }

    // 3. LINKED BATCHES: beers in kegs, then what is new, changed or failed, then a turn for others
    const plan = planLinkReads(database);
    const attempted = new Set<BrewfatherBeverageLink>();
    // After a rejected key or a rate limit, every further request would fail the same way.
    const links = authenticationFailed || rateLimited ? [] : plan.links;
    for (const link of links) {
      this.#assertActive();
      // Unlinked, or the account changed, during an earlier request: don't ask for it any more.
      if (!currentLink(link)) {
        attempted.add(link);
        continue;
      }
      try {
        const batchData = await adapter.getBatch(link.sourceBatchId, {
          leaveRequests: REQUESTS_LEFT_BY_SYNC,
        });
        this.#assertActive();
        attempted.add(link);
        if (batchData === null) {
          // Source batch not found / 404
          const applied = database.withTransaction(() => {
            if (!currentLink(link)) return false;
            updateBeverageLinkState(
              database,
              link.beverageId,
              "stale",
              "Batch not found on Brewfather (404).",
              nowIso,
            );
            return true;
          });
          if (applied) linkedErrors += 1;
          continue;
        }
        connectionVerified = true;

        // Sanitize source profile outside transaction
        const sanitizedProfile = sanitizeBatchToSourceProfile(batchData);
        const schedule = readBatchSchedule(batchData, new Date(nowIso));

        // Sanitize recipe snapshot outside transaction
        const recipeData = (batchData.recipe as Record<string, unknown> | undefined) ?? null;
        const sanitizedRecipe =
          recipeData !== null ? sanitizeRecipeSnapshot(recipeData, batchData) : null;

        if (recipeData !== null && sanitizedRecipe === null) {
          throw new BrewfatherError(
            "invalid_response",
            "Brewfather recipe snapshot could not be safely normalized within its size limit.",
          );
        }

        // Synchronously persist coherent local state for this ONE linked beverage in a transaction
        const applied = database.withTransaction(() => {
          if (!currentLink(link)) return false;
          const settings = readBeverageSettings(database);
          const previousSourceProfile = readSourceProfile(database, link.beverageId);
          const previousDensity = previousSourceProfile
            ? resolveBeverageDensity(
                resolveLinkedPresentation(
                  previousSourceProfile,
                  readPresentationOverrides(database, link.beverageId),
                ),
                settings.fallbackFg,
              )
            : undefined;
          if (sanitizedProfile !== null) {
            const nextSourceProfile = {
              beverageId: link.beverageId,
              name: sanitizedProfile.name,
              beverageType: sanitizedProfile.beverageType,
              style: sanitizedProfile.style,
              abv: sanitizedProfile.abv,
              ibu: sanitizedProfile.ibu,
              og: sanitizedProfile.og,
              fg: sanitizedProfile.fg,
              srm: sanitizedProfile.srm,
              displayColor: sanitizedProfile.displayColor,
              description: sanitizedProfile.description,
              rawSourceJson: sanitizedProfile.rawSourceJson,
              sourceFingerprint: sanitizedProfile.sourceFingerprint,
              updatedAt: nowIso,
            } as const;
            upsertSourceProfile(database, nextSourceProfile);
            if (previousDensity !== undefined) {
              const nextDensity = resolveBeverageDensity(
                resolveLinkedPresentation(
                  nextSourceProfile,
                  readPresentationOverrides(database, link.beverageId),
                ),
                settings.fallbackFg,
              );
              this.#notifyDensityChanged(
                database,
                options.densityExtensionPort,
                link.beverageId,
                previousDensity,
                nextDensity,
                nowIso,
              );
              this.#assertActive();
            }
          }

          if (sanitizedRecipe !== null) {
            saveRecipeSnapshot(database, {
              beverageId: link.beverageId,
              accountId: account.id,
              sourceBatchId: link.sourceBatchId,
              sourceRecipeId: sanitizedRecipe.sourceRecipeId,
              state: "linked_current",
              recipeJson: sanitizedRecipe.recipeJson,
              recipeFingerprint: sanitizedRecipe.recipeFingerprint,
              createdAt: nowIso,
            });
          }

          if (schedule !== null) {
            const previous = readBrewing(database, link.beverageId);
            // A batch that doesn't say when keeps the moment Tapboard first saw the status.
            const seen = previous?.status === schedule.status ? previous.since : null;
            saveBrewingStatus(
              database,
              link.beverageId,
              { ...schedule, since: schedule.since ?? seen ?? nowIso },
              nowIso,
            );
          }
          updateBeverageLinkState(database, link.beverageId, "synced", null, nowIso);
          return true;
        });

        if (applied) linkedSynced += 1;
      } catch (error: unknown) {
        this.#assertActive();
        if (isRequestLimit(error)) {
          requestLimitReached = true;
          break;
        }
        if (isRateLimit(error)) {
          accountError = captureFailure(error).message;
          break;
        }
        attempted.add(link);
        // Authentication is account evidence even when the requested link became obsolete.
        authenticationFailed ||= isAuthenticationFailure(error);
        const errorMessage = captureFailure(error).message;
        const applied = database.withTransaction(() => {
          if (!currentLink(link)) return false;
          // A failed request doesn't bring back a batch that Brewfather said is gone.
          const state = link.syncState === "stale" ? "stale" : "error";
          updateBeverageLinkState(database, link.beverageId, state, errorMessage, nowIso);
          return true;
        });
        if (applied) linkedErrors += 1;
        // A rejected key fails every request; a refusal (403) may concern one batch only.
        if (error instanceof BrewfatherError && error.category === "auth") break;
      }
    }
    const linkedWaiting = plan.wanted.filter((link) => !attempted.has(link)).length;

    const safeAccountError = accountError?.slice(0, 255);

    this.#assertActive();
    appendActivity(database, {
      category: "admin",
      action: "configuration_changed",
      actorType: "system",
      entityType: "brewfather_account",
      entityId: account.id,
      details: {
        change: "synced",
        linked_synced: linkedSynced,
        linked_errors: linkedErrors,
        linked_waiting: linkedWaiting,
        candidates_found: candidatesFound,
        ...(requestLimitReached ? { request_limit_reached: true } : {}),
        ...(safeAccountError ? { error: safeAccountError } : {}),
      },
      occurredAt: nowIso,
    });

    return {
      failures: safeFailures,
      accountId: account.id,
      linkedSynced,
      linkedErrors,
      linkedWaiting,
      candidatesFound,
      durationMs: Date.now() - start,
      connectionVerified,
      ...(safeAccountError !== undefined ? { error: safeAccountError } : {}),
      ...(authenticationFailed ? { authenticationFailed: true } : {}),
      ...(requestLimitReached ? { requestLimitReached: true } : {}),
    };
  }

  #notifyDensityChanged(
    database: DatabaseExecutor,
    port: BeverageDensityExtensionPort | undefined,
    beverageId: string,
    previousDensity: DensityResolution,
    newDensity: DensityResolution,
    changedAt: string,
  ): void {
    if (previousDensity.densityGPerMl === newDensity.densityGPerMl) return;
    assertSynchronousCompletion(
      (port ?? { onEffectiveDensityChanged: () => undefined }).onEffectiveDensityChanged(database, {
        beverageId,
        previousDensity,
        newDensity,
        changedAt,
      }),
      "Beverage density extensions",
    );
  }

  /**
   * The Test button: one request with the saved account, on or off. `changed` when the account or
   * its key was replaced meanwhile, so the answer is about credentials no longer in use.
   */
  async test(
    database: DatabaseExecutor,
    secretsService: SecretsService,
    options: SyncOptions = {},
  ): Promise<{ readonly failure: BrewfatherFailure | null } | "changed"> {
    this.#assertActive();
    const account = readBrewfatherAccount(database);
    let apiKey: string | undefined;
    let failure: BrewfatherFailure | null = null;
    try {
      apiKey = secretsService.revealPrivileged(
        "brewfather",
        DEFAULT_BREWFATHER_ACCOUNT_ID,
        "api_key",
      );
    } catch (error) {
      failure = describeBrewfatherFailure(error);
    }
    if (account === undefined || apiKey === undefined) return { failure };
    const adapter = this.#getOrCreateAdapter(account, apiKey, options);
    this.#retainAdapter(adapter);
    try {
      await adapter.checkAccess();
    } catch (error) {
      // Tapboard's own hourly limit: nothing was sent, so nothing was learned.
      if (isRequestLimit(error))
        throw new ApplicationError({
          category: "conflict",
          code: "brewfather.request_limit",
          clientMessage:
            "Tapboard already sent Brewfather all the requests it allows itself this hour. Try again later.",
        });
      failure = describeBrewfatherFailure(error);
    } finally {
      this.#releaseAdapter(adapter);
    }
    this.#assertActive();
    if (readBrewfatherAccount(database)?.userId !== account.userId) return "changed";
    try {
      const current = secretsService.revealPrivileged("brewfather", account.id, "api_key");
      return current === apiKey ? { failure } : "changed";
    } catch {
      return "changed";
    }
  }

  async completeBatch(
    database: DatabaseExecutor,
    secretsService: SecretsService,
    beverageId: string,
    options: SyncOptions = {},
  ): Promise<{
    readonly outcome: "not_applicable" | "already_terminal" | "completed" | "failed";
    readonly message?: string;
  }> {
    if (this.#disposed) {
      return { outcome: "failed", message: "Brewfather integration is shut down." };
    }
    const link = listBeverageLinks(database).find((l) => l.beverageId === beverageId);
    if (!link || link.accountId !== DEFAULT_BREWFATHER_ACCOUNT_ID) {
      return {
        outcome: "not_applicable",
        message: "Beverage is not linked to Brewfather",
      };
    }

    const account = readBrewfatherAccount(database);
    if (!account || !account.enabled) {
      return {
        outcome: "not_applicable",
        message: "Brewfather account is not configured or disabled",
      };
    }

    let apiKey: string;
    try {
      apiKey = secretsService.revealPrivileged("brewfather", account.id, "api_key");
    } catch (error: unknown) {
      return {
        outcome: "failed",
        message: describeBrewfatherFailure(error, "complete").message,
      };
    }

    const adapter = this.#getOrCreateAdapter(account, apiKey, options);
    this.#retainAdapter(adapter);

    try {
      // Step 1: Pre-check batch status
      const batch = await adapter.getBatch(link.sourceBatchId);
      this.#assertActive();
      if (!batch) {
        return { outcome: "failed", message: "Batch not found on Brewfather" };
      }

      const status = typeof batch.status === "string" ? batch.status : "";
      if (!STATUS_SET.has(status)) {
        return {
          outcome: "failed",
          message: "Batch status was not recognized",
        };
      }

      if (status === "Completed" || status === "Archived") {
        return {
          outcome: "already_terminal",
          message: `Batch is already in terminal status: ${status}`,
        };
      }

      // Step 2: the link, account, key, or active Fills may have changed during the read.
      if (!completionStillEligible(database, secretsService, link, account, apiKey)) {
        return {
          outcome: "not_applicable",
          message:
            "Brewfather completion was skipped because the Beverage link, account, or active Fills changed.",
        };
      }

      // Step 3: PATCH batch status -> "Completed"
      await adapter.updateBatchStatus(link.sourceBatchId, "Completed");
      this.#assertActive();
      return {
        outcome: "completed",
        message: "Batch status updated to Completed",
      };
    } catch (error: unknown) {
      return { outcome: "failed", message: describeBrewfatherFailure(error, "complete").message };
    } finally {
      this.#releaseAdapter(adapter);
    }
  }
}
