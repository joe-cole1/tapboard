import type { IncomingMessage, ServerResponse } from "node:http";
import { TextDecoder } from "node:util";

import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import { discardRequestBody, readRequestBody } from "../../infrastructure/http/security/body.ts";
import { ApplicationError, isApplicationError } from "../../shared/errors.ts";
import { requireBearerToken } from "../telemetry/routes.ts";
import type { TelemetrySource } from "../telemetry/types.ts";
import type { ReceivedMessage, SignalProblem, SignalService } from "./service.ts";

export const WEBHOOK_PATH = "/api/v1/webhooks";

const PROBLEMS: Readonly<Record<SignalProblem, readonly [status: number, message: string]>> = {
  "signal.message_unreadable": [400, "The message must be a JSON object or list."],
  "signal.message_too_large": [
    413,
    "The message is too large. The limits are 16 KiB, 8 levels and 200 fields.",
  ],
  "signal.time_unreadable": [
    422,
    "The time field must be ISO time with an offset, or Unix seconds or milliseconds.",
  ],
  "signal.no_match": [422, "The message has none of the mapped fields."],
};

/** One answer for every message, so a device's log says what happened to each reading. */
function sendResult(response: ServerResponse, result: ReceivedMessage): void {
  if (result.outcome === "problem") {
    const [status, message] = PROBLEMS[result.code];
    sendJson(response, status, { error: { code: result.code, message } });
    return;
  }
  if (result.outcome === "unmapped") {
    sendJson(response, 202, {
      status: "unmapped",
      message: "Received. Choose what its fields mean in Tapboard's Admin.",
    });
    return;
  }
  const { taps, equipment, skipped } = result;
  const targets = [...taps, ...equipment];
  const status = targets.some((target) => target.outcome === "accepted")
    ? 200
    : targets.some((target) => target.code === "telemetry.rate_limited")
      ? 429
      : targets.length > 0
        ? 409
        : skipped.some((field) => field.reason === "out_of_bounds")
          ? 422
          : 200;
  sendJson(response, status, {
    status: "read",
    taps: taps.map((tap) => ({
      tap_number: tap.tapNumber,
      outcome: tap.outcome,
      code: tap.code,
      metrics: tap.metrics,
    })),
    // Only when the mapping has any, so a device made for the older answer sees no change.
    ...(equipment.length === 0 ? {} : { equipment }),
    skipped: skipped.map((field) => ({
      field: field.field,
      ...("equipment" in field ? { equipment: field.equipment } : { tap_number: field.tapNumber }),
      reason: field.reason,
    })),
  });
}

/**
 * Where a device posts its own JSON. The key comes in a header or, only when the connection was
 * set up that way, in the address; either way it opens this one connection and nothing else.
 */
export function registerSignalRoutes(dependencies: {
  readonly router: Router;
  readonly signalService: SignalService;
}): void {
  const { router, signalService } = dependencies;

  const receive = async (
    request: IncomingMessage,
    response: ServerResponse,
    authenticate: () => TelemetrySource | undefined,
  ): Promise<void> => {
    const authenticated = (): TelemetrySource => {
      const source = authenticate();
      if (source !== undefined) return source;
      discardRequestBody(request);
      throw new ApplicationError({
        category: "unauthorized",
        code: "auth.unauthorized",
        clientMessage: "This key doesn't work at this address.",
      });
    };
    const { id } = authenticated();
    if (!signalService.admit(id)) {
      discardRequestBody(request);
      sendJson(response, 429, {
        error: { code: "signal.rate_limited", message: "Too many messages. Send them less often." },
      });
      return;
    }
    let body: Buffer;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      if (!isApplicationError(error) || error.category !== "too_large") throw error;
      sendResult(response, signalService.refuse(id, "signal.message_too_large"));
      return;
    }
    // The key may have been replaced or the connection removed while the body arrived.
    sendResult(response, signalService.receive(authenticated(), new TextDecoder().decode(body)));
  };

  router.post(`${WEBHOOK_PATH}/:id`, (request, response, params) => {
    const token = requireBearerToken(request);
    return receive(request, response, () =>
      signalService.authenticate(params.id ?? "", token, "header"),
    );
  });
  router.post(`${WEBHOOK_PATH}/:id/:key`, (request, response, params) =>
    receive(request, response, () =>
      signalService.authenticate(params.id ?? "", params.key ?? "", "address"),
    ),
  );
}
