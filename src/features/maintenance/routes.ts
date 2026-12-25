import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import { discardRequestBody, readJsonBody } from "../../infrastructure/http/security/body.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { HealthMaintenanceType } from "../health/types.ts";
import type { KegService } from "../kegs/service.ts";
import type { ClientKeyService } from "../read-api/service.ts";
import type { TapService } from "../taps/service.ts";
import { requireBearerToken } from "../telemetry/routes.ts";
import { KEG_CLEANED, type MaintenanceService } from "./service.ts";

export const MAINTENANCE_PATH = "/api/v1/maintenance";

const LINE_TYPES: readonly string[] = [
  "line_cleaned",
  "sanitized",
  "inspection",
  "repair",
  "other",
] satisfies readonly HealthMaintenanceType[];

type Work =
  | { readonly type: HealthMaintenanceType; readonly tap: number | "all" }
  | { readonly type: "keg_cleaned"; readonly keg: number };

const notFound = (clientMessage: string): ApplicationError =>
  new ApplicationError({ category: "not_found", code: "maintenance.not_found", clientMessage });
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** The work, or why not. A date or a note that would be ignored is refused instead. */
function parseWork(body: unknown): Work | string {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return "Send a JSON object.";
  const { type, tap, keg, ...others } = body as Record<string, unknown>;
  const extra = Object.keys(others);
  if (extra.length > 0) return "Send only type, and tap or keg.";
  if (type === "keg_cleaned") {
    if (tap !== undefined || !isNumber(keg)) return "keg must be a keg's number.";
    return { type, keg };
  }
  if (typeof type !== "string" || !LINE_TYPES.includes(type))
    return `type must be keg_cleaned or one of ${LINE_TYPES.join(", ")}.`;
  if (keg !== undefined || (tap !== "all" && !isNumber(tap)))
    return 'tap must be a Tap\'s number or "all".';
  return { type: type as HealthMaintenanceType, tap };
}

/** Where a button or a program logs a cleaning. Its key can add that, and read nothing. */
export function registerMaintenanceRoutes(dependencies: {
  readonly router: Router;
  readonly maintenanceKeyService: ClientKeyService;
  readonly maintenanceService: MaintenanceService;
  readonly tapService: Pick<TapService, "listTaps">;
  readonly kegService: Pick<KegService, "listKegs">;
}): void {
  const { router, maintenanceKeyService, maintenanceService, tapService, kegService } =
    dependencies;

  const log = (work: Work, actorId: string): boolean => {
    const by = { actorType: "machine", actorId } as const;
    if ("keg" in work) {
      const keg = kegService.listKegs().find((item) => item.kegNumber === work.keg);
      if (keg === undefined) throw notFound(`There is no Keg ${work.keg}.`);
      return maintenanceService.logKeg(keg.id, KEG_CLEANED, { skipRepeats: true }, by);
    }
    let target = "all";
    if (work.tap !== "all") {
      const tap = tapService
        .listTaps()
        .find((item) => item.tapNumber === work.tap && !item.isRetired);
      if (tap === undefined) throw notFound(`There is no Tap ${work.tap}.`);
      target = tap.id;
    }
    return (
      maintenanceService.logLines(target, work.type, { skipRepeats: true }, by).logged.length > 0
    );
  };

  router.post(MAINTENANCE_PATH, async (request, response) => {
    const token = requireBearerToken(request);
    const authenticated = (): string => {
      const client = maintenanceKeyService.authenticate(token);
      if (client !== undefined) return client.id;
      discardRequestBody(request);
      throw new ApplicationError({
        category: "unauthorized",
        code: "auth.unauthorized",
        clientMessage: "This key doesn't work at this address.",
      });
    };
    if (!maintenanceKeyService.admit(authenticated())) {
      discardRequestBody(request);
      sendJson(
        response,
        429,
        {
          error: { code: "maintenance.rate_limited", message: "Too many requests. Send fewer." },
        },
        { "retry-after": "1" },
      );
      return;
    }
    const work = parseWork(await readJsonBody(request, { maxBytes: 1_024 }));
    if (typeof work === "string") {
      sendJson(response, 422, { error: { code: "maintenance.invalid", message: work } });
      return;
    }
    // The key may have been removed while the body arrived.
    const logged = log(work, authenticated());
    sendJson(response, logged ? 201 : 200, { status: logged ? "logged" : "already_logged" });
  });
}
