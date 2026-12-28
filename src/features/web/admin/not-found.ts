import type { IncomingMessage, ServerResponse } from "node:http";
import { redirect, sendHtml, wantsPage } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import {
  ADMIN_THEME_COLORS,
  displayStylesheetHref,
  displayThemeColors,
} from "../../display/palette.ts";
import { type AdminContext, adminContext, pageMessage, signInLocation } from "./context.ts";
import { adminBreadcrumbs, adminNav } from "./layout.ts";
import { showPartyPage } from "../party-routes.ts";
import type {
  RenderAdminNotFoundDependencies,
  RegisterAdminNotFoundDependencies,
} from "../contracts.ts";

export function renderAdminNotFound(
  dependencies: RenderAdminNotFoundDependencies,
  response: ServerResponse,
  request: IncomingMessage,
  context: AdminContext,
  pathname: string,
): void {
  const display = dependencies.displayService.getSettings();
  const breadcrumbs = adminBreadcrumbs(pathname, pathname, "Page not found");
  sendHtml(
    response,
    404,
    dependencies.renderer.render("/admin/not-found", {
      page: {
        title: "Page not found",
        path: pathname,
        breadcrumbs,
        csrfToken: context.csrfToken,
        siteName: display.tapboardName,
        themeColors: ADMIN_THEME_COLORS,
        displayStylesheetHref: displayStylesheetHref(display.theme, display.accent, display.font),
      },
      nav: adminNav(pathname, breadcrumbs),
      ...pageMessage(request),
    }),
  );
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

    renderAdminNotFound(dependencies, response, request, context, pathname);
  });
}
