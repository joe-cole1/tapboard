import type { ServerResponse } from "node:http";
import { redirect, sendHtml, wantsPage } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { displayStylesheetHref, displayThemeColors } from "../../display/palette.ts";
import { adminContext, signInLocation } from "./context.ts";
import { sendAdminShell, type AdminShellDependencies } from "./shell.ts";
import { showPartyPage } from "../party-routes.ts";
import { renderNotFound } from "../shell.ts";
import type { RegisterAdminNotFoundDependencies } from "../contracts.ts";

export function renderAdminNotFound(
  dependencies: AdminShellDependencies,
  response: ServerResponse,
): void {
  sendAdminShell(dependencies, response, 404, { kind: "not-found" });
}

export function registerAdminNotFound(dependencies: RegisterAdminNotFoundDependencies): void {
  dependencies.router.setNotFoundHandler((request, response, pathname) => {
    if (pathname.startsWith("/party/")) {
      showPartyPage(dependencies, response, 404, "Party link not found");
      return;
    }
    if (!pathname.startsWith("/admin/")) {
      if (wantsPage(request, pathname)) {
        const display = dependencies.dashboardService.getDisplayDefaults();
        const { theme, accent, font } = display;
        sendHtml(
          response,
          404,
          renderNotFound({
            siteName: dependencies.dashboardService.getHeader().tapboardName,
            display,
            themeColors: displayThemeColors(theme),
            stylesheet: displayStylesheetHref(theme, accent, font),
            simulation: dependencies.publicShell?.workspace === "simulation",
          }),
        );
        return;
      }
      throw new ApplicationError({
        category: "not_found",
        code: "http.not_found",
        clientMessage: "Resource not found.",
      });
    }

    const context = adminContext(request, dependencies.authService);
    if (context === undefined) {
      redirect(response, signInLocation(request.url));
      return;
    }

    renderAdminNotFound(dependencies, response);
  });
}
