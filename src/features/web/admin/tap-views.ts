import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { readJsonBody } from "../../../infrastructure/http/security/body.ts";
import { requireAdminMutation, requireWorkspace } from "../../admin-api/guards.ts";
import { sendMutation } from "../../admin-api/idempotency.ts";
import { requireSession } from "../../auth/http.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { adminContext, type AdminContext } from "./context.ts";
import {
  autosaveBodyRecord,
  autosaveFieldStrings,
  registerAdminAction,
  type AdminActionResult,
} from "./http.ts";

import { sendAdminShell } from "./shell.ts";

export type TapViewDependencies = Pick<
  WebRouteDependencies,
  "authService" | "router" | "publicShell" | "canonicalOrigin" | "logger" | "idempotency"
>;

type Params = Readonly<Record<string, string>>;

export function registerTapView(
  dependencies: TapViewDependencies,
  path: string,
  view: (params: Params, request: IncomingMessage) => object,
): void {
  dependencies.router.get(path, (request, response, params) => {
    requireTapViewSession(dependencies, request);
    sendJson(response, 200, { ...view(params, request) });
  });
}

export function requireTapViewSession(dependencies: TapViewDependencies, request: IncomingMessage) {
  const session = requireSession(request, dependencies.authService, false);
  if (request.headers["x-tapboard-workspace"] !== undefined) {
    requireWorkspace(request, dependencies.publicShell?.workspace ?? "live");
  }
  return session;
}

export function tapActionForm(input: unknown): Params {
  const body = autosaveBodyRecord(input);
  return autosaveFieldStrings(body, Object.keys(body));
}

export function registerTapFormAction(
  dependencies: TapViewDependencies,
  path: string,
  returnPath: Parameters<typeof registerAdminAction>[2],
  handler: (form: Params, context: AdminContext, params: Params) => AdminActionResult | void,
  options: {
    notice?: string;
    idempotent?: boolean;
    autosave?: Parameters<typeof registerAdminAction>[6];
    showAgain?: Parameters<typeof registerAdminAction>[7];
    validate?: (form: Params, params: Params) => void;
  } = {},
): void {
  registerAdminAction(
    dependencies,
    path,
    returnPath,
    handler,
    options.notice,
    {},
    options.autosave,
    options.showAgain,
  );
  const apiPath = path.startsWith("/admin/taps/:id/scale/")
    ? "/api" + path
    : "/api" + path.replace(/\/([^/]+)$/u, "/actions/$1");
  dependencies.router.post(apiPath, async (request, response, params) => {
    const context = await readTapAction(dependencies, request);
    const form = tapActionForm(context.input);
    const reply = (result: AdminActionResult | void) => ({
      status: 200,
      body: {
        path:
          result?.path ??
          (typeof returnPath === "function" ? returnPath(params, form) : returnPath),
        ...(result ?? { notice: options.notice ?? "Saved." }),
      },
    });
    if (options.autosave !== undefined) {
      options.validate?.(form, params);
      const result = await options.autosave.handle(form, context, params);
      sendJson(response, 200, {
        ...reply({ notice: result.message ?? "Saved" }).body,
        ...(result.revision === undefined ? {} : { revision: result.revision }),
      });
      return;
    }
    sendMutation(
      response,
      options.idempotent ? dependencies.idempotency : undefined,
      request,
      form,
      () => {
        options.validate?.(form, params);
        return reply(handler(form, context, params));
      },
    );
  });
}

export async function readTapAction(
  dependencies: TapViewDependencies,
  request: IncomingMessage,
): Promise<AdminContext & { input: unknown }> {
  const authorize = () =>
    requireAdminMutation(
      request,
      dependencies.authService,
      dependencies.canonicalOrigin,
      dependencies.publicShell?.workspace ?? "live",
    );
  authorize();
  const input = await readJsonBody(request);
  authorize();
  return { input, ...adminContext(request, dependencies.authService)! };
}

export function serveTapShell(
  dependencies: Pick<WebRouteDependencies, "displayService" | "publicShell" | "legacyTapPages"> &
    Partial<Pick<WebRouteDependencies, "liveUpdates">>,
  response: ServerResponse,
): boolean {
  if (dependencies.legacyTapPages || dependencies.publicShell === undefined) return false;
  sendAdminShell(dependencies, response);
  return true;
}
