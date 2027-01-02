import { reportFailure } from "../../../infrastructure/diagnostics.ts";
import type { Logger } from "../../../infrastructure/logging.ts";
import type { DashboardService } from "../../dashboard/service.ts";
import type { PublicTapCardView } from "../../dashboard/types.ts";
import type { HealthService } from "../../health/service.ts";
import type { PublicTapCardMetricSettings } from "../../story/service.ts";
import { getVesselDescriptor } from "../../story/vessels.ts";
import { type TapService } from "../../taps/service.ts";
import type { AdminTapPage, AdminTapPageItem, AdminTapPageState } from "../../taps/types.ts";
import { healthCheckPresentation } from "./detector-presentation.ts";
import { healthReasonLabel } from "./health-presentation.ts";
import type { StatusBadge } from "./presentation.ts";

export function fallbackAdminTapPage(
  tapService: TapService,
  query: Readonly<{ readonly q: string; readonly state: AdminTapPageState; readonly page: number }>,
): AdminTapPage {
  const candidate = tapService as TapService & {
    readonly listAdminPage?: (input?: unknown) => AdminTapPage;
  };
  if (typeof candidate.listAdminPage === "function") return candidate.listAdminPage(query);

  const all = tapService.listTaps();
  const filtered = all
    .filter((tap) => {
      switch (query.state) {
        case "assigned":
          return tap.activeAssignment !== null && tap.activeAssignment !== undefined;
        case "unassigned":
          return tap.activeAssignment === null || tap.activeAssignment === undefined;
        case "disabled":
          return !tap.enabled;
        case "retired":
          return tap.isRetired;
        case "all":
          return true;
      }
    })
    .sort((left, right) => left.tapNumber - right.tapNumber || left.id.localeCompare(right.id));
  const needle = query.q.toLocaleLowerCase();
  const searched =
    needle.length === 0
      ? filtered
      : filtered.filter((tap) => {
          const assignment = tap.activeAssignment;
          const lifecycle = tap.isRetired ? "retired" : tap.enabled ? "enabled" : "disabled";
          const assignmentState =
            assignment === undefined || assignment === null ? "unassigned" : "assigned";
          return `${tap.tapNumber} ${tap.name ?? ""} ${assignment?.beverageName ?? ""} ${assignment?.kegNumber ?? ""} ${assignment?.kegLabel ?? ""} ${lifecycle} ${assignmentState}`
            .toLocaleLowerCase()
            .includes(needle);
        });
  const total = searched.length;
  const pageCount = Math.max(1, Math.ceil(total / 25));
  const page = Math.min(query.page, pageCount);
  const items: AdminTapPageItem[] = searched.slice((page - 1) * 25, page * 25).map((tap) => ({
    id: tap.id,
    tapNumber: tap.tapNumber,
    name: tap.name,
    enabled: tap.enabled,
    isRetired: tap.isRetired,
    firstUsedAt: tap.firstUsedAt,
    levelPausedAt: tap.levelPausedAt,
    retiredAt: tap.retiredAt,
    assignment:
      tap.activeAssignment === null || tap.activeAssignment === undefined
        ? null
        : {
            id: tap.activeAssignment.id,
            fillId: tap.activeAssignment.fillId,
            beverageId: tap.activeAssignment.beverageId,
            beverageName: tap.activeAssignment.beverageName,
            kegId: tap.activeAssignment.kegId,
            kegNumber: tap.activeAssignment.kegNumber,
            kegLabel: tap.activeAssignment.kegLabel,
            assignedAt: tap.activeAssignment.assignedAt,
          },
    updatedAt: tap.updatedAt,
  }));
  return { items, total, page, pageSize: 25, pageCount, query: query.q, state: query.state };
}

export function safeDashboardTap(
  dashboardService: DashboardService,
  tapId: string,
  logger?: Logger,
): PublicTapCardView | null {
  const candidate = dashboardService as DashboardService & {
    readonly getTap?: (id: string) => PublicTapCardView | undefined;
  };
  if (typeof candidate.getTap !== "function") return null;
  try {
    const card = candidate.getTap(tapId);
    return card === undefined ? null : card;
  } catch (error) {
    reportFailure(error, {
      operation: "admin.projection.dashboard_tap",
      ...(logger ? { logger } : {}),
    });
    return null;
  }
}

export function previewSampleCard(metricSettings: PublicTapCardMetricSettings): PublicTapCardView {
  const metrics = [
    ["abv", "ABV", "5.0%"],
    ["ibu", "IBU", "42"],
    ["og", "OG", "1.054"],
    ["fg", "FG", "1.012"],
    ["srm", "SRM", "4.0"],
  ] as const;
  const visibility = {
    abv: metricSettings.showAbv,
    ibu: metricSettings.showIbu,
    og: metricSettings.showOg,
    fg: metricSettings.showFg,
    srm: metricSettings.showSrm,
  } as const;
  return {
    id: "preview-tap",
    tapNumber: 1,
    tapName: "Preview Tap",
    graphicId: "pint_glass",
    graphic: getVesselDescriptor("pint_glass"),
    displayColor: "#D97706",
    beverageName: "Northbound Pale Ale",
    style: "American Pale Ale",
    abv: 5,
    metrics: metrics
      .filter(([key]) => visibility[key])
      .map(([key, label, value]) => ({ key, label, value })),
    description: "Citrus peel, soft pine, and a crisp finish.",
    title: "Northbound Pale Ale",
    accessibleLabel: "Tap 1, Northbound Pale Ale",
    storyPath: null,
    fillId: null,
    fillPercent: 62,
    remainingVolumeMl: 12000,
    capacityMl: 19400,
    servingsRemaining: 25,
    daysRemaining: 4,
    estimate: "About 4 days",
    temperatureC: 4,
    waitingForMeasurement: false,
    pouring: false,
    statusMessage: null,
    health: "healthy",
    badges: [],
  };
}

/** A Tap's health as every Admin page shows it. */
export interface TapHealth {
  readonly badge: StatusBadge;
  /** Something about this Tap needs a look. */
  readonly needsAttention: boolean;
  /** False until a check has something to report. */
  readonly reported: boolean;
  readonly available: boolean;
  readonly checks: readonly {
    readonly label: string;
    readonly stateLabel: string;
    readonly reasonLabel: string | null;
    readonly needsAttention: boolean;
    /** The check found what it looks for, rather than being unable to tell. */
    readonly warning: boolean;
  }[];
}

const UNKNOWN_TAP_HEALTH: TapHealth = {
  badge: { label: "Unknown", tone: "muted" },
  needsAttention: false,
  reported: false,
  available: false,
  checks: [],
};

/** Whether guests see a Tap: "On display", "Hidden" or "Retired". */
export function tapStatusBadge(tap: {
  readonly enabled: boolean;
  readonly isRetired: boolean;
}): StatusBadge {
  if (tap.isRetired) return { label: "Retired", tone: "muted" };
  return tap.enabled
    ? { label: "On display", tone: "healthy" }
    : { label: "Hidden", tone: "muted" };
}

/** One word and tone for a health state, worst first. */
function healthBadge(state: string, severity: string): StatusBadge {
  if (severity === "critical") return { label: "Critical", tone: "critical" };
  if (severity === "warning") return { label: "Warning", tone: "warning" };
  if (state === "degraded" || state === "active")
    return { label: "Needs attention", tone: "warning" };
  if (state === "healthy") return { label: "Healthy", tone: "healthy" };
  if (state === "not_configured") return { label: "Not set up", tone: "muted" };
  return UNKNOWN_TAP_HEALTH.badge;
}

function needsAttention(state: string, severity: string): boolean {
  return ["degraded", "active"].includes(state) || ["warning", "critical"].includes(severity);
}

/** The one source of Tap health for Overview, the Taps list and the Tap page. */
/** What the Taps list, Overview and the Tap page say about a Tap's health. */
export function tapHealth(
  healthService: HealthService,
  tap: { readonly id: string; readonly levelPausedAt: string | null },
  logger?: Logger,
): TapHealth {
  const health = reportedTapHealth(healthService, tap.id, logger);
  if (tap.levelPausedAt === null) return health;
  return {
    ...health,
    badge: health.needsAttention ? health.badge : healthBadge("unhealthy", "warning"),
    needsAttention: true,
  };
}

function reportedTapHealth(
  healthService: HealthService,
  tapId: string,
  logger?: Logger,
): TapHealth {
  try {
    const { aggregate, checks } = healthService.getAdminOverview(tapId);
    return {
      badge: healthBadge(aggregate.state, aggregate.severity),
      needsAttention: needsAttention(aggregate.state, aggregate.severity),
      reported: aggregate.state !== "not_configured",
      available: true,
      checks: checks.map((check) => ({
        label: healthCheckPresentation(check.checkId).title,
        stateLabel: healthBadge(check.state, check.severity).label,
        reasonLabel: healthReasonLabel(check.reason),
        needsAttention: needsAttention(check.state, check.severity),
        warning: ["warning", "critical"].includes(check.severity),
      })),
    };
  } catch (error) {
    reportFailure(error, {
      operation: "admin.projection.health_overview",
      ...(logger ? { logger } : {}),
    });
    return UNKNOWN_TAP_HEALTH;
  }
}

export function tapRemainingLabel(card: PublicTapCardView | null, assigned: boolean): string {
  if (card?.waitingForMeasurement === true) return "Waiting for a reading";
  if (typeof card?.fillPercent === "number" && Number.isFinite(card.fillPercent)) {
    return `${Math.round(Math.min(100, Math.max(0, card.fillPercent)))}% remaining`;
  }
  if (assigned) return "No reading";
  return "Not assigned";
}

export function safeMysteryPreview(
  card: PublicTapCardView | null,
  isMystery: boolean,
): PublicTapCardView | null {
  if (card === null) return null;
  if (!isMystery) return card;
  // The public projection is authoritative, but its normal dashboard identity
  // attributes are not appropriate inside the privileged page's Mystery
  // preview. Preserve only the public Mystery-safe content and exemptions.
  return {
    ...card,
    id: "",
    tapName: null,
    beverageName: null,
    fillId: null,
    storyPath: null,
    title: "Mystery Tap",
    accessibleLabel: `Tap ${card.tapNumber}, Mystery Tap`,
  };
}

export function safePublicTapCards(
  dashboardService: DashboardService,
  logger?: Logger,
): readonly PublicTapCardView[] {
  const candidate = dashboardService as DashboardService & {
    readonly listTaps?: () => readonly PublicTapCardView[];
  };
  if (typeof candidate.listTaps !== "function") return [];
  try {
    const cards = candidate.listTaps();
    return [...cards].slice(0, 1_000);
  } catch (error) {
    reportFailure(error, {
      operation: "admin.projection.public_cards",
      ...(logger ? { logger } : {}),
    });
    // The privileged Admin projection remains usable if a public preview is
    // unavailable. Public card data is enhancement-only here.
    return [];
  }
}
