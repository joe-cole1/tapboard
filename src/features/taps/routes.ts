import type { IncomingMessage, ServerResponse } from "node:http";
import { ApplicationError } from "../../shared/errors.ts";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import { readJsonBody, readRequestBody } from "../../infrastructure/http/security/body.ts";
import { type AdminIdempotency, sendMutation } from "../admin-api/idempotency.ts";
import { requireMutationAuth, requireSession } from "../auth/http.ts";
import type { AuthService } from "../auth/service.ts";
import type { PublicStoryService } from "../story/service.ts";
import type { TapService } from "./service.ts";

export interface TapRouteDependencies {
  readonly router: Router;
  readonly tapService: TapService;
  readonly idempotency?: AdminIdempotency;
  readonly authService: AuthService;
  readonly storyService: PublicStoryService;
}

async function readOptionalJsonBody(request: IncomingMessage): Promise<unknown> {
  const rawBody = await readRequestBody(request, { required: false });
  if (rawBody.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(rawBody.toString("utf-8"));
  } catch {
    throw new ApplicationError({
      category: "validation",
      code: "http.invalid_json",
      clientMessage: "The request body is not valid JSON.",
    });
  }
}

export function registerTapRoutes(dependencies: TapRouteDependencies): void {
  const { router, tapService, authService, storyService } = dependencies;

  // GET /api/public/taps
  router.get("/api/public/taps", (_request: IncomingMessage, response: ServerResponse) => {
    const taps = storyService.listLegacyTaps();
    sendJson(response, 200, { taps });
  });

  // GET /api/admin/taps
  router.get("/api/admin/taps", (request: IncomingMessage, response: ServerResponse) => {
    requireSession(request, authService);
    const taps = tapService.listTaps();
    sendJson(response, 200, { taps });
  });

  // POST /api/admin/taps
  router.post("/api/admin/taps", async (request: IncomingMessage, response: ServerResponse) => {
    requireMutationAuth(request, authService);
    const body = await readJsonBody(request);
    const session = requireMutationAuth(request, authService);
    sendMutation(response, dependencies.idempotency, request, body, () => {
      const tap = tapService.createTap(body, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      return { status: 201, body: { tap } };
    });
  });

  // GET /api/admin/taps/:id
  router.get(
    "/api/admin/taps/:id",
    (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      requireSession(request, authService);
      const tap = tapService.getTap(params.id);
      sendJson(response, 200, { tap });
    },
  );

  const handleUpdateTap = async (
    request: IncomingMessage,
    response: ServerResponse,
    params: Readonly<Record<string, string>>,
  ) => {
    const session = requireMutationAuth(request, authService);
    const body = await readJsonBody(request);
    const tap = tapService.updateTap(params.id, body, {
      actorType: "admin",
      actorId: session.id,
      sessionId: session.id,
    });
    sendJson(response, 200, { tap });
  };

  // PATCH /api/admin/taps/:id
  router.patch("/api/admin/taps/:id", handleUpdateTap);

  // PUT /api/admin/taps/:id
  router.put("/api/admin/taps/:id", handleUpdateTap);

  // POST /api/admin/taps/:id/assign
  router.post(
    "/api/admin/taps/:id/assign",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const body = await readJsonBody(request);
      const result = tapService.assignFill(params.id, body, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      sendJson(response, 200, { ...result });
    },
  );

  // POST /api/admin/taps/:id/unassign
  router.post(
    "/api/admin/taps/:id/unassign",
    (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const result = tapService.unassign(params.id, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      sendJson(response, 200, { ...result });
    },
  );

  // POST /api/admin/taps/:id/move
  router.post(
    "/api/admin/taps/:id/move",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const body = await readJsonBody(request);
      const result = tapService.moveFill({ tapId: params.id }, body, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      sendJson(response, 200, { ...result });
    },
  );

  // POST /api/admin/fills/:fillId/move
  router.post(
    "/api/admin/fills/:fillId/move",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const body = await readJsonBody(request);
      const result = tapService.moveFill({ fillId: params.fillId }, body, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      sendJson(response, 200, { ...result });
    },
  );

  // POST /api/admin/taps/:id/retire
  router.post(
    "/api/admin/taps/:id/retire",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const body = await readOptionalJsonBody(request);
      const tap = tapService.retireTap(params.id, body, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      sendJson(response, 200, { tap });
    },
  );

  // GET /api/admin/taps/:id/deletion-impact
  router.get(
    "/api/admin/taps/:id/deletion-impact",
    (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      requireSession(request, authService);
      const impact = tapService.getTapDeletionImpact(params.id);
      sendJson(response, 200, { impact });
    },
  );

  // DELETE /api/admin/taps/:id
  router.delete(
    "/api/admin/taps/:id",
    async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Readonly<Record<string, string>>,
    ) => {
      const session = requireMutationAuth(request, authService);
      const body = await readOptionalJsonBody(request);
      tapService.deleteTap(params.id, body, {
        actorType: "admin",
        actorId: session.id,
        sessionId: session.id,
      });
      sendJson(response, 200, { deleted: true, tapId: params.id });
    },
  );
}
