import { createPublicShell } from "../shell.ts";
import { cookieValue } from "./context.ts";
import { parseSessionCookie } from "../../../infrastructure/http/security/cookie.ts";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { adminFailureMessage, reportFailure } from "../../../infrastructure/diagnostics.ts";
import { requireSession } from "../../auth/http.ts";
import { requireWorkspace } from "../../admin-api/guards.ts";
import type { AdminOverview } from "../../../shared/web/admin.ts";
import { tapHealth, tapStatusBadge } from "./tap-presentation.ts";
import { requestUrl } from "./context.ts";
import { connectionsBadge } from "./connection-presentation.ts";
import { equipmentAttention } from "./equipment.ts";
import type {
  AdminOverviewDependencies,
  RegisterAdminEventRoutesDependencies,
} from "../contracts.ts";

export function registerAdminOverview(dependencies: AdminOverviewDependencies): void {
  dependencies.router.get("/api/admin/overview", (request, response) => {
    // SSE-driven reads must not keep an unattended Admin session alive.
    requireSession(request, dependencies.authService, false);
    if (request.headers["x-tapboard-workspace"] !== undefined) {
      requireWorkspace(request, dependencies.publicShell?.workspace ?? "live");
    }
    try {
      sendJson(response, 200, { ...adminOverview(dependencies) });
    } catch (error) {
      const failure = reportFailure(error, {
        operation: "admin.overview",
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      sendJson(response, failure.status, {
        error: {
          code: failure.code,
          message: adminFailureMessage(failure, "Home could not be loaded."),
        },
      });
    }
  });
}

function tapTitle(tap: { tapNumber: number; name: string | null }): string {
  return `Tap ${tap.tapNumber}${tap.name ? ` — ${tap.name}` : ""}`;
}

function overviewHealth(
  taps: readonly { health: ReturnType<typeof tapHealth> }[],
  needsAttention: boolean,
): AdminOverview["health"] {
  if (taps.some(({ health }) => !health.available)) return "unavailable";
  if (needsAttention) return "attention";
  if (taps.length === 0) return "empty";
  if (taps.every(({ health }) => health.reported)) return "healthy";
  if (taps.some(({ health }) => health.reported)) return "partial";
  return "unreported";
}

export function adminOverview(dependencies: AdminOverviewDependencies): AdminOverview {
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
  return {
    taps: taps.map((tap) => {
      return {
        title: tapTitle(tap),
        assignmentLabel: tap.activeAssignment?.beverageName || "Empty",
        badge: tapStatusBadge(tap),
        href: `/admin/taps/${encodeURIComponent(tap.id)}`,
      };
    }),
    attention: [
      ...attention.map(({ tap, health: { badge, checks } }) => ({
        title: tapTitle(tap),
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
    health: overviewHealth(health, attention.length > 0 || equipment.length > 0),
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
    ],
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
    ],
  };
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
