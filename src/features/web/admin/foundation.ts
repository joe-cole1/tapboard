import type { IncomingMessage } from "node:http";
import { readJsonBody } from "../../../infrastructure/http/security/body.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { clientAddress } from "../../../infrastructure/http/security/client-address.ts";
import {
  CLEAR_OLD_BROWSER_COOKIE,
  parseBrowserCookie,
  parseCsrfCookie,
  parseSessionCookie,
  serializeCsrfCookie,
} from "../../../infrastructure/http/security/cookie.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import type { AdminSession } from "../../../shared/web/admin.ts";
import {
  requireAdminMutation,
  requireAdminOrigin,
  requireWorkspace,
} from "../../admin-api/guards.ts";
import type { AuthenticatedSession } from "../../auth/service.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { createPublicShell } from "../shell.ts";
import { cookieValue } from "./context.ts";
import { registerAdminGet } from "./http.ts";
import { sendAdminShell } from "./shell.ts";

export const ADMIN_SECTIONS = ["events", "hardware"] as const;

export function registerAdminFoundation(dependencies: WebRouteDependencies): void {
  const { router, authService, canonicalOrigin } = dependencies;
  const shell = dependencies.publicShell ?? createPublicShell(undefined, false, false);
  const secure = canonicalOrigin?.startsWith("https://") === true;

  const sessionBody = (csrfToken: string): AdminSession => ({
    authenticated: true,
    csrfToken,
    workspace: shell.workspace,
    buildId: shell.buildId,
  });
  const csrfCookie = (token: string, absoluteExpiresAt: string) =>
    serializeCsrfCookie(token, absoluteExpiresAt, { secure });

  router.get("/api/admin/session", (request, response) => {
    // An ambient probe must never extend the inactivity deadline.
    const token = cookieValue(request, parseSessionCookie);
    const session: AuthenticatedSession | undefined = authService.validateSession(token);
    if (session === undefined) {
      throw new ApplicationError({
        category: "unauthorized",
        code: "auth.unauthorized",
        clientMessage: "Sign in to continue.",
      });
    }
    const cookie = cookieValue(request, parseCsrfCookie);
    const csrf = authService.csrfForSession(session.id, cookie);
    if (csrf !== cookie)
      response.setHeader("set-cookie", csrfCookie(csrf, session.absoluteExpiresAt));
    sendJson(response, 200, { ...sessionBody(csrf) });
  });

  // Moving around Admin counts as use. The authorized mutation extends the inactivity deadline.
  router.post("/api/admin/session", (request, response) => {
    requireAdminMutation(request, authService, canonicalOrigin, shell.workspace);
    sendJson(response, 200, {});
  });

  router.post("/api/admin/unlock", async (request: IncomingMessage, response) => {
    requireAdminOrigin(request, canonicalOrigin);
    requireWorkspace(request, shell.workspace);
    const input = await readJsonBody(request, { maxBytes: 128 });
    const pin =
      input !== null && typeof input === "object" && "pin" in input ? input.pin : undefined;
    const from = {
      address: clientAddress(request, dependencies.trustedProxies),
      browser: cookieValue(request, parseBrowserCookie),
      session: cookieValue(request, parseSessionCookie),
    };
    const result = await authService.authenticate(pin, from);
    if (result.throttled) {
      throw new ApplicationError({
        category: "rate_limited",
        code: "auth.throttled",
        clientMessage: "Too many wrong PINs. Try again later.",
      });
    }
    if (
      !result.authenticated ||
      !result.cookie ||
      !result.browserCookie ||
      !result.csrfToken ||
      !result.absoluteExpiresAt
    ) {
      throw new ApplicationError({
        category: "unauthorized",
        code: "auth.invalid_pin",
        clientMessage: "Sign-in failed.",
      });
    }
    response.setHeader("set-cookie", [
      result.cookie,
      result.browserCookie,
      CLEAR_OLD_BROWSER_COOKIE,
      csrfCookie(result.csrfToken, result.absoluteExpiresAt),
    ]);
    sendJson(response, 200, { ...sessionBody(result.csrfToken) });
  });

  // These sections were pages of links before their menu items led to the pages themselves.
  for (const [section, page] of [
    ["taps", "/admin/taps"],
    ["beers", "/admin/beverages"],
    ["display", "/admin/display"],
    ["sandbox", "/admin/simulator"],
  ] as const) {
    registerAdminGet(dependencies, `/admin/sections/${section}`, (_request, response) => {
      redirect(response, page);
    });
  }
  for (const page of [
    ...ADMIN_SECTIONS.map((section) => `/admin/sections/${section}`),
    // The workspace answers this page's own requests, in Live and in Simulation.
    "/admin/simulator",
  ]) {
    registerAdminGet(dependencies, page, (_request, response) => {
      sendAdminShell(dependencies, response);
    });
  }
}
