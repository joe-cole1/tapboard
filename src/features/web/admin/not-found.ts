import type { ServerResponse } from "node:http";
import { isOldForm } from "../../../infrastructure/http/form.ts";
import { redirect, wantsPage } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { adminContext, signInLocation } from "./context.ts";
import { sendAdminShell, type AdminShellDependencies } from "./shell.ts";
import { showPartyPage } from "../party-routes.ts";
import { sendNotFound, sendOldForm } from "../shell.ts";
import type { RegisterAdminNotFoundDependencies } from "../contracts.ts";

export function renderAdminNotFound(
  dependencies: AdminShellDependencies,
  response: ServerResponse,
): void {
  sendAdminShell(dependencies, response, 404, { kind: "not-found" });
}

export function registerAdminNotFound(dependencies: RegisterAdminNotFoundDependencies): void {
  dependencies.router.setNotFoundHandler((request, response, pathname) => {
    if (isOldForm(request, pathname)) {
      sendOldForm(dependencies, response);
      return;
    }
    if (pathname.startsWith("/party/")) {
      showPartyPage(dependencies, response, 404, "Party link not found");
      return;
    }
    // Only a page leads to the sign-in page. A save that did would look accepted to its sender.
    if (!pathname.startsWith("/admin/") || request.method === "POST") {
      if (wantsPage(request, pathname)) {
        sendNotFound(dependencies, response);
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
