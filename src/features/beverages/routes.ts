import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import { readJsonBody, readRequestBody } from "../../infrastructure/http/security/body.ts";
import { type AdminIdempotency, sendMutation } from "../admin-api/idempotency.ts";
import { requireMutationAuth, requireSession } from "../auth/http.ts";
import type { AuthService } from "../auth/service.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { reportFailure } from "../../infrastructure/diagnostics.ts";
import type { Logger } from "../../infrastructure/logging.ts";
import {
  splitExpectedUpdatedAt,
  validateBrewfatherConfigRouteInput,
  validateCreateCustomBeverageInput,
  validateDeleteBeverageInput,
  validateLinkBrewfatherCandidateInput,
  validateUpdateBeverageSettingsInput,
  validateUpdateCustomBeverageInput,
  validateUpdatePresentationOverridesInput,
} from "./beverage-validation.ts";
import type { BeverageService, BeverageDetailResult, BeverageSummaryResult } from "./service.ts";
import type { BrewfatherAccount, BrewfatherCandidate } from "./types.ts";

export interface BeverageRouteDependencies {
  readonly logger?: Logger;
  readonly router: Router;
  readonly beverageService: BeverageService;
  readonly idempotency?: AdminIdempotency;
  readonly authService: AuthService;
}

function toBeverageSummaryDto(summary: BeverageSummaryResult) {
  return {
    id: summary.beverage.id,
    ownershipType: summary.beverage.ownershipType,
    name: summary.effectivePresentation.name,
    beverageType: summary.effectivePresentation.beverageType,
    style: summary.effectivePresentation.style,
    abv: summary.effectivePresentation.abv,
    ibu: summary.effectivePresentation.ibu,
    og: summary.effectivePresentation.og,
    fg: summary.effectivePresentation.fg,
    srm: summary.effectivePresentation.srm,
    displayColor: summary.effectivePresentation.displayColor,
    description: summary.effectivePresentation.description,
    fillGlass: summary.effectivePresentation.fillGlass,
    density: {
      densityGPerMl: summary.density.densityGPerMl,
      specificGravity: summary.density.specificGravity,
      source: summary.density.source,
    },
    createdAt: summary.beverage.createdAt,
    updatedAt: summary.beverage.updatedAt,
  };
}

function toCandidateDto(candidate: BrewfatherCandidate) {
  return {
    accountId: candidate.accountId,
    sourceBatchId: candidate.sourceBatchId,
    batchName: candidate.batchName,
    batchNumber: candidate.batchNumber,
    status: candidate.status,
    brewer: candidate.brewer,
    recipeName: candidate.recipeName,
    style: candidate.style,
    brewDate: candidate.brewDate,
    estimatedOg: candidate.estimatedOg,
    estimatedFg: candidate.estimatedFg,
    estimatedAbv: candidate.estimatedAbv,
    estimatedIbu: candidate.estimatedIbu,
    estimatedSrm: candidate.estimatedSrm,
    syncedAt: candidate.syncedAt,
  };
}

function toAccountDto(account: BrewfatherAccount) {
  return {
    id: account.id,
    userId: account.userId,
    enabled: account.enabled,
    discoveryStatuses: account.discoveryStatuses,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

function toBeverageDetailDto(detail: BeverageDetailResult) {
  return {
    beverage: {
      id: detail.beverage.id,
      ownershipType: detail.beverage.ownershipType,
      createdAt: detail.beverage.createdAt,
      updatedAt: detail.beverage.updatedAt,
    },
    effectivePresentation: detail.effectivePresentation,
    density: {
      densityGPerMl: detail.density.densityGPerMl,
      specificGravity: detail.density.specificGravity,
      source: detail.density.source,
    },
    ...(detail.customProfile ? { customProfile: detail.customProfile } : {}),
    ...(detail.customRecipe ? { customRecipe: detail.customRecipe } : {}),
    ...(detail.brewfatherLink ? { brewfatherLink: detail.brewfatherLink } : {}),
    ...(detail.brewfatherSourceProfile
      ? {
          brewfatherSourceProfile: {
            beverageId: detail.brewfatherSourceProfile.beverageId,
            name: detail.brewfatherSourceProfile.name,
            beverageType: detail.brewfatherSourceProfile.beverageType,
            style: detail.brewfatherSourceProfile.style,
            abv: detail.brewfatherSourceProfile.abv,
            ibu: detail.brewfatherSourceProfile.ibu,
            og: detail.brewfatherSourceProfile.og,
            fg: detail.brewfatherSourceProfile.fg,
            srm: detail.brewfatherSourceProfile.srm,
            displayColor: detail.brewfatherSourceProfile.displayColor,
            description: detail.brewfatherSourceProfile.description,
            updatedAt: detail.brewfatherSourceProfile.updatedAt,
          },
        }
      : {}),
    ...(detail.presentationOverrides
      ? { presentationOverrides: detail.presentationOverrides }
      : {}),
    ...(detail.recipeSnapshot
      ? {
          recipeSnapshot: {
            id: detail.recipeSnapshot.id,
            sourceBatchId: detail.recipeSnapshot.sourceBatchId,
            sourceRecipeId: detail.recipeSnapshot.sourceRecipeId,
            state: detail.recipeSnapshot.state,
            version: detail.recipeSnapshot.version,
            recipe: JSON.parse(detail.recipeSnapshot.recipeJson) as unknown,
            fingerprint: detail.recipeSnapshot.recipeFingerprint,
            createdAt: detail.recipeSnapshot.createdAt,
          },
        }
      : {}),
    ...(detail.sensoryOverrides ? { sensoryOverrides: detail.sensoryOverrides } : {}),
  };
}

export function registerBeverageRoutes(dependencies: BeverageRouteDependencies): void {
  const { router, beverageService, authService } = dependencies;

  // GET /api/admin/beverages
  router.get("/api/admin/beverages", (request: IncomingMessage, response: ServerResponse) => {
    requireSession(request, authService);
    const beverages = beverageService.listBeverages();
    sendJson(response, 200, {
      beverages: beverages.map(toBeverageSummaryDto),
    });
  });

  // POST /api/admin/beverages
  router.post(
    "/api/admin/beverages",
    async (request: IncomingMessage, response: ServerResponse) => {
      requireMutationAuth(request, authService);
      const body = await readJsonBody(request);
      const session = requireMutationAuth(request, authService);
      sendMutation(response, dependencies.idempotency, request, body, () => {
        if (body && typeof body === "object" && "sensoryOverrides" in body)
          throw new ApplicationError({
            category: "validation",
            code: "beverage.retired_field",
            clientMessage: "Use Flavor to save a tasting.",
          });

        // If sourceBatchId is present, it's a Brewfather linking request; otherwise Custom creation
        let result: BeverageDetailResult;
        const actor = { actorType: "admin" as const, sessionId: session.id };
        if (
          typeof body === "object" &&
          body !== null &&
          "sourceBatchId" in body &&
          typeof body.sourceBatchId === "string"
        ) {
          result = beverageService.linkBrewfatherCandidate(
            validateLinkBrewfatherCandidateInput(body),
            actor,
          );
        } else {
          result = beverageService.createCustomBeverage(
            validateCreateCustomBeverageInput(body),
            actor,
          );
        }

        return {
          status: 201,
          body: {
            beverage: toBeverageDetailDto(result),
          },
        };
      });
    },
  );

  // GET /api/admin/beverages/settings
  router.get(
    "/api/admin/beverages/settings",
    (request: IncomingMessage, response: ServerResponse) => {
      requireSession(request, authService);
      const settings = beverageService.getSettings();
      sendJson(response, 200, { settings });
    },
  );

  // PATCH /api/admin/beverages/settings
  router.patch(
    "/api/admin/beverages/settings",
    async (request: IncomingMessage, response: ServerResponse) => {
      const session = requireMutationAuth(request, authService);
      const body = await readJsonBody(request);
      const updated = beverageService.updateSettings(validateUpdateBeverageSettingsInput(body), {
        actorType: "admin",
        sessionId: session.id,
      });
      sendJson(response, 200, { settings: updated });
    },
  );

  // GET /api/admin/beverages/brewfather/status
  router.get(
    "/api/admin/beverages/brewfather/status",
    (request: IncomingMessage, response: ServerResponse) => {
      requireSession(request, authService);
      const status = beverageService.getBrewfatherStatus();
      sendJson(response, 200, { status });
    },
  );

  // PUT /api/admin/beverages/brewfather/config
  router.put(
    "/api/admin/beverages/brewfather/config",
    async (request: IncomingMessage, response: ServerResponse) => {
      const session = requireMutationAuth(request, authService);
      const body = await readJsonBody(request);
      const config = validateBrewfatherConfigRouteInput(body);
      const actor = { actorType: "admin" as const, sessionId: session.id };
      let account = beverageService.setBrewfatherAccount(
        {
          userId: config.userId,
          ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
        },
        actor,
      );
      if (config.enabled !== undefined) {
        account = beverageService.setBrewfatherSyncEnabled(config.enabled, actor);
      }
      if (config.discoveryStatuses !== undefined) {
        account = beverageService.setBrewfatherDiscoveryStatuses(config.discoveryStatuses, actor);
      }
      sendJson(response, 200, { account: toAccountDto(account) });
    },
  );

  // GET /api/admin/beverages/brewfather/candidates
  router.get(
    "/api/admin/beverages/brewfather/candidates",
    (request: IncomingMessage, response: ServerResponse) => {
      requireSession(request, authService);
      const candidates = beverageService.listCandidates();
      sendJson(response, 200, { candidates: candidates.map(toCandidateDto) });
    },
  );

  // POST /api/admin/beverages/brewfather/sync
  router.post(
    "/api/admin/beverages/brewfather/sync",
    async (request: IncomingMessage, response: ServerResponse) => {
      requireMutationAuth(request, authService);
      const results = await beverageService.syncBrewfather();
      const failed = results.find(
        (result) =>
          result.error !== undefined ||
          result.linkedErrors > 0 ||
          result.authenticationFailed === true,
      );
      if (failed !== undefined) {
        const failure = failed.failures?.[0];
        reportFailure(
          new ApplicationError({
            category: failure?.category === "internal" ? "internal" : "unavailable",
            code: failure?.code ?? "brewfather.sync_failed",
            clientMessage: failure?.message ?? "Brewfather refresh did not complete successfully.",
            ...(failure === undefined
              ? {}
              : {
                  details: {
                    providerStatus: failure.providerStatus,
                    retryAfterMs: failure.retryAfterMs,
                  },
                }),
          }),
          {
            operation: "api.admin.brewfather.sync",
            ...(dependencies.logger ? { logger: dependencies.logger } : {}),
          },
        );
      }
      sendJson(response, 200, { results });
    },
  );

  // GET /api/admin/beverages/:id
  router.get(
    "/api/admin/beverages/:id",
    (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      requireSession(request, authService);
      const id = params.id ?? "";
      const detail = beverageService.getBeverage(id);
      sendJson(response, 200, {
        beverage: toBeverageDetailDto(detail),
      });
    },
  );

  // PATCH /api/admin/beverages/:id
  router.patch(
    "/api/admin/beverages/:id",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const id = params.id ?? "";
      const body = await readJsonBody(request);
      if (body && typeof body === "object" && "sensoryOverrides" in body)
        throw new ApplicationError({
          category: "validation",
          code: "beverage.retired_field",
          clientMessage: "Use Flavor to save a tasting.",
        });

      const { expectedUpdatedAt, payload } = splitExpectedUpdatedAt(body);
      const actor = { actorType: "admin" as const, sessionId: session.id };

      const beverage = beverageService.getBeverage(id);
      let updated: BeverageDetailResult;
      if (beverage.beverage.ownershipType === "custom") {
        updated = beverageService.updateCustomBeverage(
          id,
          expectedUpdatedAt,
          validateUpdateCustomBeverageInput(payload),
          actor,
        );
      } else {
        // Brewfather linked: apply presentation overrides
        updated = beverageService.updatePresentation(
          id,
          expectedUpdatedAt,
          validateUpdatePresentationOverridesInput(payload),
          actor,
        );
      }

      sendJson(response, 200, {
        beverage: toBeverageDetailDto(updated),
      });
    },
  );

  // POST /api/admin/beverages/:id/unlink
  router.post(
    "/api/admin/beverages/:id/unlink",
    (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const id = params.id ?? "";

      const result = beverageService.unlinkBeverage(id, {
        actorType: "admin",
        sessionId: session.id,
      });

      sendJson(response, 200, {
        beverage: toBeverageDetailDto(result),
      });
    },
  );

  // GET /api/admin/beverages/:id/deletion-impact
  router.get(
    "/api/admin/beverages/:id/deletion-impact",
    (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      requireSession(request, authService);
      const id = params.id ?? "";
      const impact = beverageService.getDeletionImpact(id);
      sendJson(response, 200, { impact });
    },
  );

  // DELETE /api/admin/beverages/:id
  router.delete(
    "/api/admin/beverages/:id",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const id = params.id ?? "";

      let body: unknown;
      const rawBody = await readRequestBody(request, { required: false });
      if (rawBody.length > 0) {
        try {
          body = JSON.parse(rawBody.toString("utf-8"));
        } catch {
          throw new ApplicationError({
            category: "validation",
            code: "http.invalid_json",
            clientMessage: "The request body is not valid JSON.",
          });
        }
      }

      const validated = validateDeleteBeverageInput(body);
      const impact = beverageService.deleteBeverage(id, validated, {
        actorType: "admin",
        sessionId: session.id,
      });

      sendJson(response, 200, {
        status: "deleted",
        impact,
      });
    },
  );
}
