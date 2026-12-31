/** The Admin pages this app shows. Every other address loads its own document. */
const PAGES = [
  /^\/admin(?:\/overview)?$/u,
  /^\/admin\/sections\/(?:events|insights|display|hardware|sandbox)$/u,
  /^\/admin\/taps(?:\/[^/]+(?:\/(?:identity|sensors|maintenance|history|swap|scale))?)?$/u,
  /^\/admin\/beverages(?:\/[^/]+(?:\/(?:presentation|usage|recipe|flavor|delete|taste|tastings\/[^/]+))?)?$/u,
  /^\/admin\/keg-room(?:\/fills\/[^/]+|\/kegs(?:\/[^/]+(?:\/weigh)?)?)?$/u,
  /^\/admin\/(?:tap-wars|mystery-taps)$/u,
  /^\/admin\/(?:tastings|judging)(?:\/(?:solo|history))?$/u,
  /^\/admin\/tastings\/solo\/[^/]+$/u,
];

export const isAdminPage = (path: string): boolean => PAGES.some((page) => page.test(path));

export function linkTarget(href: string): "_top" | undefined {
  return isAdminPage(href.split(/[?#]/u, 1)[0]!) ? undefined : "_top";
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
