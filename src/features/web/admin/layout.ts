import type { IncomingMessage, ServerResponse } from "node:http";
import { sendHtml } from "../../../infrastructure/http/html.ts";
import { ADMIN_THEME_COLORS, displayStylesheetHref } from "../../display/palette.ts";
import { type AdminContext, pageMessage, requestUrl } from "./context.ts";
import type { RenderAdminDependencies } from "../contracts.ts";
import type { RefusedForm } from "./http.ts";

export const ADMIN_NAV = [
  {
    key: "overview",
    label: "Overview",
    href: "/admin/overview",
    group: "Overview",
    activePaths: ["/admin/overview"],
  },
  {
    key: "keg-room",
    label: "Keg Room",
    href: "/admin/keg-room",
    group: "Manage",
    activePaths: ["/admin/fills", "/admin/kegs", "/admin/keg-room"],
  },
  {
    key: "taps",
    label: "Taps",
    href: "/admin/taps",
    group: "Manage",
    activePaths: ["/admin/taps"],
  },
  {
    key: "equipment",
    label: "Equipment",
    href: "/admin/equipment",
    group: "Manage",
    activePaths: ["/admin/equipment"],
  },
  {
    key: "beverages",
    label: "Beverages",
    href: "/admin/beverages",
    group: "Manage",
    activePaths: ["/admin/beverages"],
  },
  {
    key: "tastings",
    label: "Tastings",
    href: "/admin/tastings",
    group: "Events",
    activePaths: ["/admin/tastings", "/admin/tasting-parties"],
  },
  {
    key: "judging",
    label: "BJCP Judging",
    href: "/admin/judging",
    group: "Events",
    activePaths: ["/admin/judging"],
  },
  {
    key: "tap-wars",
    label: "Tap Wars",
    href: "/admin/tap-wars",
    group: "Events",
    activePaths: ["/admin/tap-wars"],
  },
  {
    key: "mystery-taps",
    label: "Mystery Taps",
    href: "/admin/mystery-taps",
    group: "Events",
    activePaths: ["/admin/mystery-taps"],
  },
  {
    key: "connections",
    label: "Connections",
    href: "/admin/connections",
    group: "Configure",
    activePaths: ["/admin/connections"],
  },
  {
    key: "display",
    label: "Display",
    href: "/admin/display",
    group: "Configure",
    activePaths: ["/admin/display"],
  },
  {
    key: "system",
    label: "System",
    href: "/admin/system",
    group: "Configure",
    activePaths: ["/admin/system"],
  },
  {
    key: "logs",
    label: "Logs",
    href: "/admin/logs",
    group: "Configure",
    activePaths: ["/admin/logs"],
  },
  {
    key: "simulation",
    label: "Simulation",
    href: "/admin/simulator",
    group: "Configure",
    activePaths: ["/admin/simulator"],
  },
] as const;

const ADMIN_NAV_GROUPS = ["Overview", "Manage", "Events", "Configure"] as const;

/** The Admin menu and the breadcrumb's back link, rendered by `views/partials/admin-nav.eta`. */
export interface AdminNav {
  readonly groups: readonly {
    readonly id: string;
    readonly label: string;
    readonly items: readonly {
      readonly label: string;
      readonly href: string;
      readonly current: boolean;
    }[];
  }[];
  readonly back: Required<AdminBreadcrumb> | null;
}

/**
 * The menu for a page at navigation path `path` (the item whose section contains it is
 * current), and a back link to the breadcrumb's parent level.
 */
export function adminNav(path: string, breadcrumbs: readonly AdminBreadcrumb[]): AdminNav {
  const parent = breadcrumbs.at(-2);
  return {
    groups: ADMIN_NAV_GROUPS.map((group) => ({
      id: `admin-nav-${group.toLocaleLowerCase()}`,
      label: group,
      items: ADMIN_NAV.filter((item) => item.group === group).map((item) => ({
        label: item.label,
        href: item.href,
        current: item.activePaths.some(
          (active) => path === active || path.startsWith(`${active}/`),
        ),
      })),
    })),
    back:
      parent?.href === undefined || path === "/admin/overview"
        ? null
        : { label: parent.label, href: parent.href },
  };
}

/** One breadcrumb level; the current page is the last one and has no link. */
export interface AdminBreadcrumb {
  readonly label: string;
  readonly href?: string;
}

/** The menu section that contains navigation path `path`. */
function adminSection(path: string): (typeof ADMIN_NAV)[number] | undefined {
  return ADMIN_NAV.find((item) =>
    item.activePaths.some((active) => path === active || path.startsWith(`${active}/`)),
  );
}

/**
 * The full trail for an Admin page: Admin / Section / parents / this page. `path` is the
 * page's navigation path (the same one that marks the current menu item) and `pathname` the
 * URL path it was served at. A section's own page (served at the section's URL) ends at itself.
 */
export function adminBreadcrumbs(
  path: string,
  pathname: string,
  title: string,
  parents: readonly Required<AdminBreadcrumb>[] = [],
): readonly AdminBreadcrumb[] {
  const trail: AdminBreadcrumb[] = [{ label: "Admin", href: "/admin/overview" }];
  const section = adminSection(path);
  if (section !== undefined && section.href !== pathname) {
    trail.push({ label: section.label, href: section.href });
  }
  trail.push(...parents, { label: title });
  return trail;
}

const ADMIN_TABS = {
  tastings: {
    label: "Tastings",
    items: [
      { label: "Parties", href: "/admin/tastings" },
      { label: "History", href: "/admin/tastings/history" },
    ],
  },
  judging: {
    label: "BJCP Judging",
    items: [
      { label: "Sessions", href: "/admin/judging" },
      { label: "Solo", href: "/admin/judging/solo" },
      { label: "History", href: "/admin/judging/history" },
    ],
  },
  "keg-room": {
    label: "Keg Room",
    items: [
      { label: "Filled Kegs", href: "/admin/keg-room" },
      { label: "History", href: "/admin/keg-room?state=ended" },
    ],
  },
  equipment: {
    label: "Equipment",
    items: [
      { label: "Kegs", href: "/admin/keg-room/kegs" },
      { label: "Other equipment", href: "/admin/equipment" },
    ],
  },
  display: {
    label: "Display",
    items: [
      { label: "Overview", href: "/admin/display" },
      { label: "Default theme", href: "/admin/display/shared" },
      { label: "This display", href: "/admin/display/this-display" },
    ],
  },
  logs: {
    label: "Logs",
    items: [
      { label: "Activity log", href: "/admin/logs" },
      { label: "Admin sessions", href: "/admin/logs/sessions" },
      { label: "Retention", href: "/admin/logs/retention" },
    ],
  },
} as const;

export interface AdminTabs {
  readonly label: string;
  readonly items: readonly {
    readonly label: string;
    readonly href: string;
    readonly current: boolean;
  }[];
}

/** Link tabs for a section with sibling pages; `currentHref` is one of that section's tab hrefs. */
export function adminTabs(section: keyof typeof ADMIN_TABS, currentHref: string): AdminTabs {
  const tabs = ADMIN_TABS[section];
  return {
    label: tabs.label,
    items: tabs.items.map((item) => ({ ...item, current: item.href === currentHref })),
  };
}

/** "Add Tap · Taps": a page's title, then its section; a section's own page is just its name. */
function sectionTitle(path: string, title: string): string {
  const section = adminSection(path);
  return section === undefined || section.label === title ? title : `${title} · ${section.label}`;
}

export function renderAdmin(
  dependencies: RenderAdminDependencies,
  response: ServerResponse,
  request: IncomingMessage,
  context: AdminContext,
  view: string,
  title: string,
  path: string,
  data: Readonly<Record<string, unknown>> & {
    /** Breadcrumb levels between the section and this page. */
    readonly breadcrumbParents?: readonly Required<AdminBreadcrumb>[];
    /** The browser title for a record's page; other pages use their title and section. */
    readonly documentTitle?: string;
    /** The form this page shows again after refusing it; its view fills it in from `typed`. */
    readonly refused?: RefusedForm | undefined;
    readonly httpStatus?: number;
  } = {},
): void {
  const message = pageMessage(request);
  const display = dependencies.displayService.getSettings();
  const {
    includeDashboardStyles: requestedDashboardStyles,
    displayStylesheetHref: requestedDisplayStylesheetHref,
    breadcrumbParents,
    documentTitle,
    refused,
    httpStatus,
    ...viewData
  } = data;
  const breadcrumbs = adminBreadcrumbs(
    path,
    requestUrl(request).pathname,
    title,
    breadcrumbParents,
  );
  const page = {
    title,
    documentTitle: documentTitle ?? sectionTitle(path, title),
    path,
    breadcrumbs,
    csrfToken: context.csrfToken,
    siteName: display.tapboardName,
    themeColors: ADMIN_THEME_COLORS,
    ...(requestedDashboardStyles === true ? { includeDashboardStyles: true } : {}),
    // Every authenticated Admin page receives the configured external display
    // stylesheet. Dedicated preview pages may explicitly request a different
    // font set (the shared preview uses `all`); ordinary pages never do.
    displayStylesheetHref:
      requestedDisplayStylesheetHref ??
      displayStylesheetHref(display.theme, display.accent, display.font),
    ...message,
    ...(refused === undefined ? {} : { error: refused.message }),
  };
  sendHtml(
    response,
    refused?.status ?? httpStatus ?? 200,
    dependencies.renderer.render(view, {
      page,
      nav: adminNav(path, breadcrumbs),
      typed: refused?.form ?? {},
      ...viewData,
    }),
  );
}
