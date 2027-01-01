const MAX_REQUEST_TARGET_LENGTH = 8192;

/** The path of a request, with its dot segments resolved. Undefined when it isn't an address. */
export function requestPathname(target: string | undefined): string | undefined {
  if (!target || target.length > MAX_REQUEST_TARGET_LENGTH) return undefined;
  const base = "http://tapboard.local";
  return URL.canParse(target, base) ? new URL(target, base).pathname : undefined;
}
