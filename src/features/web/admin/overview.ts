import { createPublicShell } from "../shell.ts";
import { cookieValue } from "./context.ts";
import { parseSessionCookie } from "../../../infrastructure/http/security/cookie.ts";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { registerAdminGet } from "./http.ts";
import type { StatTile } from "./presentation.ts";
import { tapHealth, tapStatusBadge } from "./tap-presentation.ts";
import { renderAdmin } from "./layout.ts";
import { requestUrl } from "./context.ts";
import { connectionsBadge } from "./connection-presentation.ts";
import { equipmentAttention } from "./equipment.ts";
import type {
  RegisterOverviewPagesDependencies,
  RegisterAdminEventRoutesDependencies,
} from "../contracts.ts";

export function registerOverviewPages(dependencies: RegisterOverviewPagesDependencies): void {
  registerAdminGet(dependencies, "/admin/overview", (request, response, context) => {
    const taps = dependencies.tapService.listTaps();
    const fills = dependencies.fillService.listFills();
    const health = taps
      .filter((tap) => !tap.isRetired)
      .map((tap) => ({
        tap,
        health: tapHealth(dependencies.healthService, tap, dependencies.logger),
      }));
    const attention = health.filter((item) => item.health.needsAttention);
    const equipment = equipmentAttention(dependencies.equipmentService.list());
    const kegs = dependencies.kegService.listKegs();
    const connections = dependencies.connectionService.list();
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/overview",
      "Overview",
      "/admin/overview",
      {
        taps: taps.map((tap) => {
          return {
            title: `Tap ${tap.tapNumber}${tap.name ? ` — ${tap.name}` : ""}`,
            assignmentLabel: tap.activeAssignment?.beverageName || "Empty",
            badge: tapStatusBadge(tap),
            href: `/admin/taps/${encodeURIComponent(tap.id)}`,
          };
        }),
        attention: [
          ...attention.map(({ tap, health: { badge, checks } }) => ({
            title: `Tap ${tap.tapNumber}${tap.name ? ` — ${tap.name}` : ""}`,
            href: `/admin/taps/${encodeURIComponent(tap.id)}/${tap.levelPausedAt === null ? "sensors" : "scale"}`,
            badge,
            // A check that can't tell says why ("the last reading is old"), not that its warning is on.
            checksLabel: [
              ...(tap.levelPausedAt === null ? [] : ["Scale is being checked"]),
              ...new Set(
                checks
                  .filter((check) => check.needsAttention)
                  .map(({ warning, reasonLabel, label }) =>
                    warning || reasonLabel === null
                      ? label
                      : reasonLabel[0]!.toUpperCase() + reasonLabel.slice(1),
                  ),
              ),
            ].join(", "),
          })),
          ...equipment,
        ],
        healthSummary:
          attention.length > 0 || health.length === 0
            ? null
            : health.every((item) => item.health.reported)
              ? "All Taps are healthy."
              : health.some((item) => item.health.reported)
                ? "No Tap needs attention."
                : "No Tap reports its health yet.",
        kegRoom: [
          {
            label: "Active Kegs",
            value: kegs.filter((keg) => keg.isActive).length,
            href: "/admin/keg-room/kegs?status=active",
          },
          {
            label: "On Tap",
            value: fills.filter((fill) => fill.state === "on_tap").length,
            href: "/admin/keg-room?state=on_tap",
          },
          {
            label: "On Deck",
            value: fills.filter((fill) => fill.state === "on_deck").length,
            href: "/admin/keg-room?state=on_deck",
          },
          {
            label: "Available Filled Kegs",
            value: fills.filter((fill) => fill.state === "available").length,
            href: "/admin/keg-room?state=available",
          },
        ] satisfies readonly StatTile[],
        connectivity: connectionsBadge(
          dependencies.dashboardService.getHeader().connectivity,
          connections,
        ),
        connections: [
          {
            label: "Working",
            value: connections.filter(({ status }) => status.word === "working").length,
            href: "/admin/connections?status=working",
          },
          {
            label: "Needs attention",
            value: connections.filter(({ status }) => status.word === "attention").length,
            href: "/admin/connections?status=attention",
          },
        ] satisfies readonly StatTile[],
      },
    );
  });
}

export function registerAdminEventRoutes(dependencies: RegisterAdminEventRoutesDependencies): void {
  dependencies.router.get("/api/admin/events", (request, response) => {
    const shell = dependencies.publicShell ?? createPublicShell(undefined, false, false);
    const token = cookieValue(request, parseSessionCookie);
    if (token === undefined || dependencies.authService.validateSession(token) === undefined) {
      sendJson(response, 401, {
        error: { code: "auth.unauthorized", message: "Authentication is required." },
      });
      return;
    }
    const connected = dependencies.liveUpdates.connectAdmin(
      response,
      token,
      (typeof request.headers["last-event-id"] === "string"
        ? request.headers["last-event-id"]
        : undefined) ?? requestUrl(request).searchParams.get("since"),
      { buildId: shell.buildId, workspace: shell.workspace },
    );
    if (!connected && !response.headersSent) {
      sendJson(response, 401, {
        error: { code: "auth.unauthorized", message: "Sign in to continue." },
      });
    }
  });
}
