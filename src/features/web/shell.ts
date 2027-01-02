import { displayStylesheetHref, displayThemeColors, type ThemeColor } from "../display/palette.ts";
import type { ServerResponse } from "node:http";
import { sendHtml } from "../../infrastructure/http/html.ts";
import { CLIENT_ENTRIES, type ClientBuild } from "../../infrastructure/http/vite-manifest.ts";
import type { AdminPage } from "../../shared/web/admin.ts";
import type { Bootstrap, PublicPage } from "../../shared/web/bootstrap.ts";
import type { PublicDisplayDefaultsView } from "../../shared/web/dashboard.ts";
import type { WebRouteDependencies } from "./contracts.ts";

export type PlainPageDependencies = Pick<WebRouteDependencies, "dashboardService" | "publicShell">;

/** The preview frame of Display Studio. It draws what the page around it sends. */
type ShellPage = PublicPage | AdminPage | { readonly page: "preview" };

export interface ShellAssets {
  readonly scripts: readonly string[];
  readonly styles: readonly string[];
}

export function shellAssets(
  build: ClientBuild | undefined,
  dev: boolean,
  area: keyof typeof CLIENT_ENTRIES = "public",
): ShellAssets {
  if (dev) return { scripts: ["/@vite/client", "/" + CLIENT_ENTRIES[area]], styles: [] };
  if (!build) return { scripts: [], styles: [] };

  const styles = new Set<string>();
  const visited = new Set<string>();
  function visit(key: string): void {
    if (visited.has(key)) return;
    visited.add(key);
    const chunk = build!.chunks.get(key)!;
    for (const dependency of chunk.imports) visit(dependency);
    for (const stylesheet of chunk.css) styles.add("/assets/app/" + stylesheet);
  }
  visit(CLIENT_ENTRIES[area]);
  return {
    scripts: ["/assets/app/" + build.chunks.get(CLIENT_ENTRIES[area])!.file],
    styles: [...styles],
  };
}

const jsonEscapes: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};
export function bootstrapJson(value: Bootstrap<ShellPage>): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/gu,
    (character) => jsonEscapes[character]!,
  );
}

function html(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The shared display choices, where the stylesheets and `preference-bootstrap.js` read them. */
function displayAttributes(defaults: PublicDisplayDefaultsView): string {
  return (
    [
      ["theme", defaults.theme],
      ["font", defaults.font],
      ["accent", defaults.accent],
      ["unit-system", defaults.unitSystem],
      ["show-serving-temperature", defaults.showServingTemperature],
      ["layout-mode", defaults.layoutMode],
      ["remaining-mode", defaults.remainingMode],
    ]
      .map(
        ([key, value]) =>
          ` data-${key}="${html(String(value))}" data-shared-${key}="${html(String(value))}"`,
      )
      .join("") + ` data-display-revision="${defaults.revision}"`
  );
}

function head(
  title: string,
  styles: readonly string[],
  stylesheet: string,
  themeColors: readonly ThemeColor[] = [],
): string {
  return `<meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${html(title)}</title>
  <link rel="icon" href="/assets/svg/favicon.svg" type="image/svg+xml" />
  ${themeColors.map(({ color, media }) => `<meta name="theme-color" content="${html(color)}"${media ? ` media="${html(media)}"` : ""}>`).join("\n  ")}
  ${styles.map((href) => `<link rel="stylesheet" href="${html(href)}">`).join("\n  ")}
  <link rel="stylesheet" data-display-stylesheet id="display-stylesheet" href="${html(stylesheet)}">`;
}

/** A page that only says one thing. It is complete as it is, without a script. */
export function renderPlainPage({
  title,
  text,
  siteName,
  display,
  stylesheet,
  themeColors,
  simulation,
}: {
  readonly title: string;
  readonly text: string;
  readonly siteName: string;
  readonly display: PublicDisplayDefaultsView;
  readonly stylesheet: string;
  readonly themeColors: readonly ThemeColor[];
  readonly simulation: boolean;
}): string {
  const styles = [
    "/assets/css/tokens.css",
    "/assets/css/components.css",
    "/assets/css/dashboard.css",
  ];
  return `<!doctype html>
<html lang="en" data-workspace-enabled="${simulation}"${displayAttributes(display)}>
<head>
  ${head(title + " · " + siteName, styles, stylesheet, themeColors)}
</head>
<body data-workspace-enabled="${simulation}">
  <a class="skip-link" href="#main-content">Skip to content</a>
  <div data-area="public">
  ${
    simulation
      ? '<div class="workspace-banner" role="note" aria-label="Simulation mode"><strong>Simulation</strong><span>Sample workspace · saved separately</span><a href="/admin/simulator">Simulation controls</a></div>'
      : ""
  }
  <header class="public-header">
    <p class="public-header__brand"><a class="public-brand" href="/">${html(siteName)}</a></p>
    <div class="public-header-actions"><a class="button button--secondary button--touch" href="/admin/system">Settings</a></div>
  </header>
  <main id="main-content" class="story-page" tabindex="-1">
    <p><a class="story-back" href="/">← See what's on tap</a></p>
    <h1>${html(title)}</h1>
    <p>${html(text)}</p>
  </main>
  </div>
</body>
</html>`;
}

function sendPlainPage(
  { dashboardService, publicShell }: PlainPageDependencies,
  response: ServerResponse,
  status: number,
  title: string,
  text: string,
): void {
  const display = dashboardService.getDisplayDefaults();
  const { theme, accent, font } = display;
  const page = renderPlainPage({
    title,
    text,
    siteName: dashboardService.getHeader().tapboardName,
    display,
    themeColors: displayThemeColors(theme),
    stylesheet: displayStylesheetHref(theme, accent, font),
    simulation: publicShell?.workspace === "simulation",
  });
  sendHtml(response, status, page);
}

/** For an address that leads nowhere. */
export function sendNotFound(d: PlainPageDependencies, response: ServerResponse): void {
  sendPlainPage(d, response, 404, "Page not found", "There is nothing at this address.");
}

/** For a form of a page that was open since before an update. */
export function sendOldForm(d: PlainPageDependencies, response: ServerResponse): void {
  const text = "This page is from before an update. Go back to what's on tap, or open it again.";
  sendPlainPage(d, response, 410, "Open this page again", text);
}

const BODY_ATTRIBUTES: { readonly [page in ShellPage["page"]]?: string } = {
  login: ' class="admin-shell admin-palette"',
  admin: ' class="admin-palette"',
  print: ' class="judging-print"',
};

interface PageOptions {
  readonly title: string;
  readonly stylesheet: string;
  readonly themeColors?: readonly ThemeColor[];
  readonly bootstrap: Bootstrap<ShellPage>;
}

export function renderShell(
  assets: ShellAssets,
  { title, stylesheet, bootstrap, themeColors }: PageOptions,
): string {
  const { page } = bootstrap.data;
  const admin = page === "admin";
  const area = admin ? "admin" : "public";
  const party = page === "party" || page === "judging" || page === "recovery" || page === "print";
  const prefs = page === "dashboard" || page === "story";
  const guest = prefs || page === "preview";
  const styles = [
    "/assets/css/tokens.css",
    "/assets/css/components.css",
    ...(guest || admin ? ["/assets/css/dashboard.css"] : []),
    ...(admin || page === "login" ? ["/assets/css/admin.css"] : []),
    ...(admin ? ["/assets/css/admin-console.css"] : []),
    ...(page === "judging" || page === "print" || admin ? ["/assets/css/judging.css"] : []),
    ...assets.styles,
  ];
  const simulation = bootstrap.workspace === "simulation";
  const defaults =
    bootstrap.data.page === "dashboard"
      ? bootstrap.data.dashboard.sharedDisplay
      : bootstrap.data.page === "story"
        ? bootstrap.data.sharedDisplay
        : undefined;
  return `<!doctype html>
<html lang="en" data-workspace-enabled="${simulation}"${defaults ? displayAttributes(defaults) : ""}>
<head>
  ${head(title, styles, stylesheet, themeColors)}
  ${party ? '<meta name="robots" content="noindex, nofollow">' : ""}
  ${prefs ? '<script src="/assets/js/preference-bootstrap.js"></script>' : ""}
  <script src="/assets/js/public-reload.js"></script>
  ${assets.scripts.map((src) => `<script type="module" data-${area}-entry src="${html(src)}"></script>`).join("\n  ")}
</head>
<body${BODY_ATTRIBUTES[page] ?? ""} data-workspace-enabled="${simulation}">
  <a class="skip-link" href="#main-content">Skip to content</a>
  <div id="tapboard-root" data-area="${area}"><main id="main-content" tabindex="-1"><p>Enable JavaScript to use Tapboard.</p></main></div>
  <script type="application/json" id="tapboard-bootstrap">${bootstrapJson(bootstrap)}</script>
</body>
</html>`;
}

export interface PublicShell {
  readonly buildId: string;
  readonly workspace: Bootstrap<ShellPage>["workspace"];
  send(
    response: ServerResponse,
    status: number,
    options: Omit<PageOptions, "bootstrap"> & {
      readonly data: PublicPage;
      readonly livePosition: string;
    },
  ): void;
  sendAdmin(
    response: ServerResponse,
    status: number,
    options: Omit<PageOptions, "bootstrap"> & {
      readonly data: AdminPage;
      readonly livePosition: string;
    },
  ): void;
  sendPreview(response: ServerResponse, stylesheet: string): void;
}

export function createPublicShell(
  build: ClientBuild | undefined,
  dev: boolean,
  simulation: boolean,
): PublicShell {
  const assets = shellAssets(build, dev);
  const adminAssets = shellAssets(build, dev, "admin");
  const previewAssets = shellAssets(build, dev, "preview");
  const buildId = dev ? "development" : (build?.buildId ?? "unbuilt");
  const workspace = simulation ? "simulation" : "live";
  return {
    buildId,
    workspace,
    send(response, status, { data, livePosition, ...options }) {
      sendHtml(
        response,
        status,
        renderShell(assets, { ...options, bootstrap: { buildId, livePosition, workspace, data } }),
      );
    },
    sendAdmin(response, status, { data, livePosition, ...options }) {
      sendHtml(
        response,
        status,
        renderShell(adminAssets, {
          ...options,
          bootstrap: { buildId, livePosition, workspace, data },
        }),
      );
    },
    sendPreview(response, stylesheet) {
      sendHtml(
        response,
        200,
        renderShell(previewAssets, {
          title: "Preview",
          stylesheet,
          bootstrap: { buildId, livePosition: "", workspace, data: { page: "preview" } },
        }),
      );
    },
  };
}
