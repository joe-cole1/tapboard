import type { ServerResponse } from "node:http";
import { requestPathname } from "../request-path.ts";

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  vary: "Origin",
};

export function securityResponseHeaders(
  target = "/",
  viteDev = false,
): Readonly<Record<string, string>> {
  // The router's own reading of the address, so the headers belong to the page that it serves.
  const route = "/" + (requestPathname(target) ?? "").split("/").filter(Boolean).join("/");
  const preview = route === "/admin/display/preview";
  const display = !preview && (route === "/admin/display" || route.startsWith("/admin/display/"));
  return {
    ...SECURITY_HEADERS,
    "x-frame-options": preview ? "SAMEORIGIN" : "DENY",
    "content-security-policy": [
      "default-src 'self'",
      "base-uri 'self'",
      preview ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
      "object-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      viteDev ? "connect-src 'self' ws://127.0.0.1:5173" : "connect-src 'self'",
      display ? "frame-src 'self'" : "frame-src 'none'",
      "form-action 'self'",
    ].join("; "),
  };
}

export function applySecurityHeaders(
  response: ServerResponse,
  target?: string,
  viteDev?: boolean,
): void {
  if (response.headersSent || response.destroyed) return;
  for (const [name, value] of Object.entries(securityResponseHeaders(target, viteDev)))
    response.setHeader(name, value);
}
