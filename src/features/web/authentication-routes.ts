import { readFormBody } from "../../infrastructure/http/form.ts";
import { redirect } from "../../infrastructure/http/html.ts";
import { clientAddress } from "../../infrastructure/http/security/client-address.ts";
import {
  clearCsrfCookie,
  clearSessionCookie,
  CLEAR_OLD_BROWSER_COOKIE,
  parseBrowserCookie,
  parseSessionCookie,
  serializeCsrfCookie,
} from "../../infrastructure/http/security/cookie.ts";
import { requireMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { reportFailure } from "../../infrastructure/diagnostics.ts";
import { ADMIN_THEME_COLORS, displayStylesheetHref } from "../display/palette.ts";
import {
  adminContext,
  afterSignIn,
  cookieValue,
  messageLocation,
  pageMessage,
  requestUrl,
  safeReturnPath,
  signInLocation,
} from "./admin/context.ts";
import { registerAdminGet } from "./admin/http.ts";
import { sendAdminShell } from "./admin/shell.ts";
import { createPublicShell } from "./shell.ts";
import type { RegisterAuthenticationRoutesDependencies } from "./contracts.ts";

export function registerAuthenticationRoutes(
  dependencies: RegisterAuthenticationRoutesDependencies,
): void {
  for (const path of ["/admin", "/admin/overview"]) {
    registerAdminGet(dependencies, path, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  }
  dependencies.router.get("/admin/login", (request, response) => {
    if (adminContext(request, dependencies.authService) !== undefined) {
      redirect(response, afterSignIn(requestUrl(request).searchParams.get("next")));
      return;
    }
    const livePosition = dependencies.liveUpdates.position();
    const display = dependencies.displayService.getSettings();
    const shell = dependencies.publicShell ?? createPublicShell(undefined, false, false);
    shell.send(response, 200, {
      title: `Admin sign in · ${display.tapboardName}`,
      themeColors: ADMIN_THEME_COLORS,
      stylesheet: displayStylesheetHref(display.theme, display.accent, display.font),
      livePosition,
      data: {
        page: "login",
        siteName: display.tapboardName,
        next: safeReturnPath(requestUrl(request).searchParams.get("next")),
        ...pageMessage(request),
      },
    });
  });
  dependencies.router.post("/admin/login", async (request, response) => {
    let next: string | undefined;
    try {
      requireMutationOrigin(request.headers.origin, dependencies.canonicalOrigin);
      const form = await readFormBody(request, { maxFields: 4, maxBytes: 2_048 });
      next = safeReturnPath(form.next);
      const result = await dependencies.authService.authenticate(form.pin, {
        address: clientAddress(request, dependencies.trustedProxies),
        browser: cookieValue(request, parseBrowserCookie),
        session: cookieValue(request, parseSessionCookie),
      });
      if (
        !result.authenticated ||
        result.cookie === undefined ||
        result.browserCookie === undefined ||
        result.csrfToken === undefined ||
        result.absoluteExpiresAt === undefined
      ) {
        const message = result.throttled
          ? "Too many wrong PINs. Try again later."
          : "Sign-in failed.";
        redirect(response, messageLocation(signInLocation(next), "error", message));
        return;
      }
      const secure = dependencies.canonicalOrigin?.startsWith("https://") === true;
      response.setHeader("set-cookie", [
        result.cookie,
        result.browserCookie,
        CLEAR_OLD_BROWSER_COOKIE,
        serializeCsrfCookie(result.csrfToken, result.absoluteExpiresAt, { secure }),
      ]);
      redirect(response, afterSignIn(next));
    } catch (error) {
      if (response.headersSent) throw error;
      reportFailure(error, {
        operation: "auth.login",
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      redirect(response, messageLocation(signInLocation(next), "error", "Sign-in failed."));
    }
  });
  dependencies.router.post("/admin/logout", async (request, response) => {
    const context = adminContext(request, dependencies.authService);
    try {
      if (context === undefined)
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: "Sign-out failed.",
        });
      const form = await readFormBody(request, { maxFields: 4, maxBytes: 1_024 });
      const authorized = dependencies.authService.authorizeCookieMutation({
        cookieHeader: request.headers.cookie,
        originHeader: request.headers.origin,
        csrfHeader: form._csrf,
        canonicalOrigin: dependencies.canonicalOrigin,
      });
      if (context === undefined || authorized?.id !== context.session.id) {
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: "Sign-out failed.",
        });
      }
      dependencies.authService.revoke(context.sessionToken);
      const secure = dependencies.canonicalOrigin?.startsWith("https://") === true;
      response.setHeader("set-cookie", [
        clearSessionCookie({ secure }),
        clearCsrfCookie({ secure }),
      ]);
      redirect(response, messageLocation("/admin/login", "notice", "Signed out."));
    } catch (error) {
      if (response.headersSent) throw error;
      reportFailure(error, {
        operation: "auth.logout",
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      redirect(response, messageLocation("/admin/login", "error", "Sign-out failed."));
    }
  });
}
