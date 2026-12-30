import type { ServerResponse } from "node:http";
import { redirect, sendHtml, wantsPage } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { displayStylesheetHref, displayThemeColors } from "../../display/palette.ts";
import { adminContext, signInLocation } from "./context.ts";
import { sendAdminShell, type AdminShellDependencies } from "./shell.ts";
import { showPartyPage } from "../party-routes.ts";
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
        const sharedDisplay = dependencies.dashboardService.getDisplayDefaults();
        const { theme, accent, font } = sharedDisplay;
        sendHtml(
          response,
          404,
          dependencies.renderer.render("/public/not-found", {
            sharedDisplay,
            header: dependencies.dashboardService.getHeader(),
            themeColors: displayThemeColors(theme),
            displayStylesheetHref: displayStylesheetHref(theme, accent, font),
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
