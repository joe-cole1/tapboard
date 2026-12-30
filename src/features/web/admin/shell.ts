import type { ServerResponse } from "node:http";
import type { AdminPageIssue } from "../../../shared/web/admin.ts";
import { ADMIN_THEME_COLORS, displayStylesheetHref } from "../../display/palette.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { createPublicShell } from "../shell.ts";

export type AdminShellDependencies = Pick<WebRouteDependencies, "publicShell" | "displayService"> &
  Partial<Pick<WebRouteDependencies, "liveUpdates">>;

export function sendAdminShell(
  dependencies: AdminShellDependencies,
  response: ServerResponse,
  status = 200,
  issue?: AdminPageIssue,
): void {
  const shell = dependencies.publicShell ?? createPublicShell(undefined, false, false);
  const livePosition = dependencies.liveUpdates?.position() ?? "";
  let siteName = "Tapboard";
  let stylesheet = displayStylesheetHref("auto", "theme", "system");
  try {
    const display = dependencies.displayService.getSettings();
    siteName = display.tapboardName;
    stylesheet = displayStylesheetHref(display.theme, display.accent, display.font);
  } catch (error) {
    // Recovery pages still render when the display settings cannot be loaded.
    if (issue === undefined) throw error;
  }
  const title =
    issue?.kind === "not-found" ? "Page not found" : issue ? "Admin page unavailable" : "Admin";
  shell.sendAdmin(response, status, {
    title: `${title} · ${siteName}`,
    themeColors: ADMIN_THEME_COLORS,
    stylesheet,
    livePosition,
    data: { page: "admin", siteName, ...(issue === undefined ? {} : { issue }) },
  });
}
