import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { registerAdminGet } from "./http.ts";
import type { StatTile, StatusBadge } from "./presentation.ts";
import { tapHealth, tapStatusBadge } from "./tap-presentation.ts";
import { renderAdmin } from "./layout.ts";
import { adminContext, requestUrl } from "./context.ts";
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
    const header = dependencies.dashboardService.getHeader();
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
        connectivity: {
          label: header.connectivityLabel,
          tone:
            header.connectivity === "disconnected"
              ? "critical"
              : header.connectivity === "healthy"
                ? "healthy"
                : "degraded",
        } satisfies StatusBadge,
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
    const context = adminContext(request, dependencies.authService);
    if (context === undefined) {
      sendJson(response, 401, {
        error: { code: "auth.unauthorized", message: "Authentication is required." },
      });
      return;
    }
    dependencies.liveUpdates.connectAdmin(
      response,
      context.sessionToken,
      requestUrl(request).searchParams.get("since"),
    );
  });
}
