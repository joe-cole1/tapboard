export function isTapPage(path: string): boolean {
  return /^\/admin\/taps(?:\/[^/]+(?:\/(?:identity|sensors|maintenance|history|swap|scale))?)?$/u.test(
    path,
  );
}

export function tapLinkTarget(href: string): "_top" | undefined {
  const path = href.split(/[?#]/u, 1)[0]!;
  return isTapPage(path) || path === "/admin" || path === "/admin/overview" ? undefined : "_top";
}
