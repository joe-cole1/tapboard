import type { ServerResponse } from "node:http";

import { isApplicationError, redactSafeErrorDetails } from "../../shared/errors.ts";
import { reportFailure } from "../diagnostics.ts";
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
): void {
  const report = reportFailure(error, { operation: "http.request", logger });
  if (canonical || !isApplicationError(error)) {
    const details = isApplicationError(error) ? error.details : undefined;
    const field = details?.field;
    const retryAfterSeconds = details?.retryAfterSeconds;
    const revision = details?.revision;
    const payload: ApiError = {
      code: report.code,
      message: report.message,
      ...(typeof field === "string" ? { fields: { [field]: report.message } } : {}),
      ...(typeof retryAfterSeconds === "number" ? { retryAfterSeconds } : {}),
      ...(typeof revision === "number" ? { revision } : {}),
      ...(details?.workspace === "live" || details?.workspace === "simulation"
        ? { current: { workspace: details.workspace } }
        : {}),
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
