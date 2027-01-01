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
    const field = details?.field;
    // The shared validators give one message for every field and keep the rule in the reason:
    // "must be a string", or a sentence of its own.
    const fieldMessage =
      report.code === "validation.invalid_value" && typeof details?.reason === "string"
        ? /^[A-Z]/u.test(details.reason)
          ? details.reason
          : `This ${details.reason}.`
        : report.message;
    const retryAfterSeconds = details?.retryAfterSeconds;
    const revision = details?.revision;
    const payload: ApiError = {
      code: report.code,
      message: isAdmin ? adminFailureMessage(report, report.message) : report.message,
      ...(typeof field === "string" ? { fields: { [field]: fieldMessage } } : {}),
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
