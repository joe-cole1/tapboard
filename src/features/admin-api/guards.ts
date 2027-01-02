import type { IncomingMessage } from "node:http";
import { validateMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { Workspace } from "../../shared/web/admin.ts";
import { requireSession } from "../auth/http.ts";
import type { AuthService } from "../auth/service.ts";

export function requireAdminOrigin(
  request: IncomingMessage,
  canonicalOrigin: string | undefined,
): void {
  if (!validateMutationOrigin(request.headers.origin, canonicalOrigin)) {
    throw new ApplicationError({
      category: "forbidden",
      code: "http.origin_forbidden",
      clientMessage: "This request must come from Tapboard.",
    });
  }
}

export function requireWorkspace(request: IncomingMessage, workspace: Workspace): void {
  assertWorkspace(request.headers["x-tapboard-workspace"], workspace);
}

export function assertWorkspace(supplied: unknown, workspace: Workspace): void {
  if (supplied !== workspace) {
    throw new ApplicationError({
      category: "conflict",
      code: "workspace.mismatch",
      clientMessage: "The workspace changed. Reload its data before trying again.",
      details: { workspace },
    });
  }
}

export function requireAdminMutation(
  request: IncomingMessage,
  authService: AuthService,
  canonicalOrigin: string | undefined,
  workspace: Workspace,
  /** Whether the request extends the session, as an operator's own save does. */
  isActivity = true,
): void {
  const supplied = request.headers["x-tapboard-workspace"];
  if ((supplied === "live" || supplied === "simulation") && supplied !== workspace) {
    requireAdminOrigin(request, canonicalOrigin);
    requireWorkspace(request, workspace);
  }
  requireSession(request, authService, false);
  requireAdminOrigin(request, canonicalOrigin);
  requireWorkspace(request, workspace);
  const session = authService.authorizeCookieMutation(
    {
      cookieHeader: request.headers.cookie,
      originHeader: request.headers.origin,
      csrfHeader: request.headers["x-csrf-token"],
      canonicalOrigin,
    },
    { isActivity },
  );
  if (session === undefined) {
    throw new ApplicationError({
      category: "forbidden",
      code: "csrf.invalid",
      clientMessage: "The request token expired. Refresh and try again.",
    });
  }
}
