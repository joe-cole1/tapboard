import type { ServerResponse } from "node:http";

import { isApplicationError, redactSafeErrorDetails } from "../../shared/errors.ts";
import { adminFailureMessage, reportFailure } from "../diagnostics.ts";
import type { ApiError } from "../../shared/web/admin.ts";
import type { Logger } from "../logging.ts";

export function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: Readonly<Record<string, unknown>>,
  additionalHeaders: Readonly<Record<string, string>> = {},
): void {
  if (response.headersSent || response.destroyed) {
    response.destroy();
    return;
  }

  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload).toString(),
    "content-type": "application/json; charset=utf-8",
    ...additionalHeaders,
  });
  response.end(payload);
}

/**
 * What is wrong with the field that was refused, by its name. The shared validators give one
 * message for every field and keep the rule in the reason: "must be a string", or a sentence of
 * its own.
 */
export function fieldErrors(
  error: unknown,
  { code, message }: { readonly code: string; readonly message: string },
): Readonly<Record<string, string>> | undefined {
  const { field, reason } = (isApplicationError(error) && error.details) || {};
  if (typeof field !== "string") return undefined;
  if (code !== "validation.invalid_value" || typeof reason !== "string")
    return { [field]: message };
  return { [field]: /^[A-Z]/u.test(reason) ? reason : `This ${reason}.` };
}

export function sendHttpError(
  error: unknown,
  response: ServerResponse,
  logger: Logger,
  canonical = false,
  /** Admin answers name the log entry of an operational failure. */
  isAdmin = false,
): void {
  const report = reportFailure(error, { operation: "http.request", logger });
  if (canonical || !isApplicationError(error)) {
    const details = isApplicationError(error) ? error.details : undefined;
    const fields = fieldErrors(error, report);
    const retryAfterSeconds = details?.retryAfterSeconds;
    const revision = details?.revision;
    const payload: ApiError = {
      code: report.code,
      message: isAdmin ? adminFailureMessage(report, report.message) : report.message,
      ...(fields ? { fields } : {}),
      ...(typeof retryAfterSeconds === "number" ? { retryAfterSeconds } : {}),
      ...(typeof revision === "number" ? { revision } : {}),
      ...(details?.workspace === "live" || details?.workspace === "simulation"
        ? { current: { workspace: details.workspace } }
        : {}),
      ...(isApplicationError(error) ? error.stale : undefined),
    };
    sendJson(
      response,
      report.status,
      { error: payload },
      typeof retryAfterSeconds === "number" ? { "retry-after": String(retryAfterSeconds) } : {},
    );
    return;
  }
  sendJson(response, report.status, {
    error: {
      code: error.code,
      message: error.clientMessage,
      ...(error.details === undefined ? {} : { details: redactSafeErrorDetails(error.details) }),
    },
  });
}
