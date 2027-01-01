/** The Admin pages this app shows. Every other address loads its own document. */
const PAGES = [
  /^\/admin(?:\/overview)?$/u,
  /^\/admin\/sections\/(?:events|insights|hardware)$/u,
  /^\/admin\/taps(?:\/[^/]+(?:\/(?:identity|sensors|maintenance|history|swap|scale))?)?$/u,
  /^\/admin\/beverages(?:\/[^/]+(?:\/(?:presentation|usage|recipe|flavor|delete|taste|tastings\/[^/]+))?)?$/u,
  /^\/admin\/keg-room(?:\/fills\/[^/]+|\/kegs(?:\/[^/]+(?:\/weigh)?)?)?$/u,
  /^\/admin\/(?:tap-wars|mystery-taps)$/u,
  /^\/admin\/display(?:\/(?:shared|this-display))?$/u,
  /^\/admin\/connections(?:\/new(?:\/[^/]+)?|\/[^/]+(?:\/(?:mapping|filter|format|live-state))?)?$/u,
  /^\/admin\/equipment(?:\/[^/]+)?$/u,
  /^\/admin\/(?:system|simulator)$/u,
  /^\/admin\/logs(?:\/(?:sessions|retention))?$/u,
  /^\/admin\/(?:tastings|judging)(?:\/(?:solo|history))?$/u,
  /^\/admin\/tastings\/solo\/[^/]+$/u,
  /^\/admin\/tasting-parties(?:\/[^/]+(?:\/presentation|\/judging(?:\/(?:exclude|restore|sheet)\/[^/]+)?)?)?$/u,
];

export const isAdminPage = (path: string): boolean => PAGES.some((page) => page.test(path));

const isDisplayStudio = (path: string): boolean => /^\/admin\/display(?:\/|$)/u.test(path);

/**
 * Whether this document may show the preview's frame. The server allows frames only in a document
 * that was loaded at Display Studio, and opening another page of the console keeps the document.
 */
export const canFrame = isDisplayStudio(location.pathname);

/** Whether this document can open the page itself. */
export const opensHere = (path: string): boolean =>
  isAdminPage(path) && (canFrame || !isDisplayStudio(path));

/** Judging sessions share their addresses with the tasting parties that they came from. */
export function isJudgingAddress(href: string): boolean {
  const { pathname, searchParams } = new URL(href, location.origin);
  return (
    /^\/admin\/tasting-parties\/[^/]+\/judging(?:\/|$)/u.test(pathname) ||
    (pathname === "/admin/tasting-parties" && searchParams.get("structured") === "1")
  );
}

/** A page for a screen that guests can see, without the console around it. */
export const isPresentation = (path: string): boolean =>
  /^\/admin\/tasting-parties\/[^/]+\/presentation$/u.test(path);

export function linkTarget(href: string): "_top" | undefined {
  return opensHere(href.split(/[?#]/u, 1)[0]!) ? undefined : "_top";
}

/** An address without the message that the last action left in it. */
export function withoutMessage(href: string): string {
  const { pathname, search } = new URL(href, location.origin);
  const query = search
    .slice(1)
    .split("&")
    .filter((pair) => pair !== "" && !/^(?:notice|error)(?:=|$)/u.test(pair));
  return query.length === 0 ? pathname : `${pathname}?${query.join("&")}`;
}
