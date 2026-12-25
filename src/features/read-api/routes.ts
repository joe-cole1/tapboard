import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { LiveStateReader } from "../outbound/live-state.ts";
import { requireBearerToken } from "../telemetry/routes.ts";
import { currentState, type ClientKeyService } from "./service.ts";

export const STATE_PATH = "/api/v1/state";

/**
 * Where a program asks for the current state. The key goes in a header only: an address ends up in
 * logs. There are no CORS headers, because a key in a web page is a key for everyone who opens it.
 */
export function registerReadApiRoutes(dependencies: {
  readonly router: Router;
  readonly readKeyService: ClientKeyService;
  readonly liveState: LiveStateReader;
}): void {
  const { router, readKeyService, liveState } = dependencies;
  router.get(STATE_PATH, (request, response) => {
    const client = readKeyService.authenticate(requireBearerToken(request));
    if (client === undefined)
      throw new ApplicationError({
        category: "unauthorized",
        code: "auth.unauthorized",
        clientMessage: "This key doesn't work at this address.",
      });
    if (!readKeyService.admit(client.id)) {
      sendJson(
        response,
        429,
        {
          error: { code: "state.rate_limited", message: "Too many requests. Ask less often." },
        },
        { "retry-after": "1" },
      );
      return;
    }
    sendJson(response, 200, { ...currentState(liveState, client.scope, new Date()) });
  });
}
