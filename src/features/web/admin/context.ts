import type { IncomingMessage } from "node:http";
import {
  parseCsrfCookie,
  parseSessionCookie,
} from "../../../infrastructure/http/security/cookie.ts";
import type { AuthService, AuthenticatedSession } from "../../auth/service.ts";

export interface AdminContext {
  readonly session: AuthenticatedSession;
  readonly sessionToken: string;
  readonly csrfToken: string;
}

export function cookieValue(
  request: IncomingMessage,
  parser: typeof parseSessionCookie,
): string | undefined {
  try {
    return request.headers.cookie === undefined ? undefined : parser(request.headers.cookie);
  } catch {
    return undefined;
  }
}

export function adminContext(
  request: IncomingMessage,
  authService: AuthService,
  /** Whether the request extends the session. */
  isActivity = true,
): AdminContext | undefined {
  const sessionToken = cookieValue(request, parseSessionCookie);
  if (sessionToken === undefined) return undefined;
  const session = isActivity
    ? authService.authenticateSession(sessionToken)
    : authService.validateSession(sessionToken);
  if (session === undefined) return undefined;
  return {
    session,
    sessionToken,
    csrfToken: cookieValue(request, parseCsrfCookie) ?? "",
  };
}

export function requestUrl(request: IncomingMessage): URL {
  return new URL(request.url ?? "/", "http://tapboard.local");
}

export function pageMessage(request: IncomingMessage): {
  readonly notice?: string;
  readonly error?: string;
} {
  const url = requestUrl(request);
  const notice = url.searchParams.get("notice");
  const error = url.searchParams.get("error");
  return {
    ...(notice === null ? {} : { notice: notice.slice(0, 240) }),
    ...(error === null ? {} : { error: error.slice(0, 240) }),
  };
}

export function messageLocation(path: string, kind: "notice" | "error", message: string): string {
  const value = encodeURIComponent(message.slice(0, 240));
  return `${path}${path.includes("?") ? "&" : "?"}${kind}=${value}`;
}

const SIGN_IN_PATH = "/admin/login";
const AFTER_SIGN_IN = "/admin";
const MAX_RETURN_PATH = 512;
const THIS_TAPBOARD = "http://tapboard.local";

/**
 * A page to go to after signing in, if `value` is one: an Admin or tag page of this Tapboard.
 * Anything a browser could read as another site, or as anything but a page, is refused.
 */
export function safeReturnPath(value: string | null | undefined): string | undefined {
  if (!value || value.length > MAX_RETURN_PATH || /[\\\s\p{Cc}]/u.test(value)) return undefined;
  if (!/^\/(?:admin(?:[/?#]|$)|[tk]\/)/u.test(value)) return undefined;
  let url: URL;
  let path: string;
  try {
    url = new URL(value, THIS_TAPBOARD);
    path = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  // As a browser reads it, with every ".." followed: still there, and no second host.
  if (path !== "/admin" && path !== "/admin/" && !/^\/(?:admin|t|k)\/[^/]/u.test(path))
    return undefined;
  if (path.includes("//")) return undefined;
  if (path.includes("..") || path.includes("\\")) return undefined;
  if (path.startsWith(SIGN_IN_PATH) || path.startsWith("/admin/logout")) return undefined;
  // As the parser writes it: a header takes no other letters than these.
  return `${url.pathname}${url.search}`;
}

/** Where to sign in, and come back from to the page that was asked for. */
export function signInLocation(requested: string | undefined): string {
  const safe = safeReturnPath(requested);
  if (safe === undefined) return SIGN_IN_PATH;
  const url = new URL(safe, THIS_TAPBOARD);
  for (const name of ["notice", "error"]) {
    if (url.searchParams.has(name)) url.searchParams.delete(name);
  }
  const next = `${url.pathname}${url.search}`;
  return next === AFTER_SIGN_IN ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}

/** The page after signing in: the one asked for, or Home. */
export const afterSignIn = (next: string | null | undefined): string =>
  safeReturnPath(next) ?? AFTER_SIGN_IN;

export function actor(context: AdminContext): {
  readonly actorType: "admin";
  readonly sessionId: string;
} {
  return { actorType: "admin", sessionId: context.session.id };
}
