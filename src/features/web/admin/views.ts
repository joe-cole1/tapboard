import type { IncomingMessage } from "node:http";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import type { ReadFormOptions } from "../../../infrastructure/http/form.ts";
import { readJsonBody } from "../../../infrastructure/http/security/body.ts";
import { ApplicationError, isApplicationError, type StaleRecord } from "../../../shared/errors.ts";
import { validationError } from "../../../shared/validation.ts";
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

export type ViewDependencies = Pick<
  WebRouteDependencies,
  "authService" | "router" | "publicShell" | "canonicalOrigin" | "logger" | "idempotency"
>;

type Params = Readonly<Record<string, string>>;

export function registerView(
  dependencies: ViewDependencies,
  path: string,
  view: (params: Params, request: IncomingMessage, sessionId: string) => object,
): void {
  dependencies.router.get(path, (request, response, params) => {
    const { id } = requireViewSession(dependencies, request);
    sendJson(response, 200, { ...view(params, request, id) });
  });
}

export function requireViewSession(dependencies: ViewDependencies, request: IncomingMessage) {
  const session = requireSession(request, dependencies.authService, false);
  if (request.headers["x-tapboard-workspace"] !== undefined) {
    requireWorkspace(request, dependencies.publicShell?.workspace ?? "live");
  }
  return session;
}

export function actionForm(input: unknown): Params {
  const body = autosaveBodyRecord(input);
  return autosaveFieldStrings(body, Object.keys(body));
}

/** A revision for settings that store none: what they are set to. */
export const revisionOfValues = (values: object): string => Object.values(values).join("|");

/** Refuses a page's save that was read before another device changed the same settings. */
export function requireRevision(form: Params, revision: string): void {
  if (form.updatedAt !== revision)
    throw new ApplicationError({
      category: "conflict",
      code: "settings.changed",
      clientMessage: "These settings changed on another device. Check them, then try again.",
    });
}

/** The revision that a form was read at, under the name its own service gives it. */
const basedOn = (form: Params): string | undefined =>
  form.updatedAt ?? form.expectedRevision ?? form.expectedVersion;

interface FormActionOptions {
  notice?: string;
  autosave?: Parameters<typeof registerAdminAction>[6];
  validate?: (form: Params, params: Params) => void;
  /** The record the form was read from, for a save that was based on an older revision of it. */
  record?: (params: Params) => StaleRecord;
  apiPath?: string;
  /** Limits of the form post, for a form with many fields or a long document. */
  form?: ReadFormOptions;
  /** The fields that carry a password or a key. Their hash can't be used to guess them. */
  secrets?: readonly string[];
  /** The largest JSON body, when it is not an autosave's own. */
  maxBytes?: number;
}

/** Answers a save that lost to another device's with the record it lost to. */
function explainRefusal(
  error: unknown,
  form: Params,
  params: Params,
  { autosave, record = autosave && savedRecord(autosave) }: FormActionOptions,
): unknown {
  if (!isApplicationError(error)) return error;
  const { category, code, clientMessage } = error;
  if (category === "conflict" && basedOn(form) !== undefined && record !== undefined) {
    let stale: StaleRecord;
    try {
      stale = record(params);
    } catch {
      return error;
    }
    return String(stale.revision) === basedOn(form)
      ? error
      : new ApplicationError({ category, code, clientMessage, stale });
  }
  if (category !== "validation" || typeof error.details?.field === "string") return error;
  const field = Object.keys(autosave?.validationFields?.(error) ?? {})[0];
  return field === undefined || field === "_form"
    ? error
    : new ApplicationError({ category, code, clientMessage, details: { field } });
}

const savedRecord =
  ({ current }: NonNullable<FormActionOptions["autosave"]>) =>
  (params: Params): StaleRecord => {
    const { revision, ...record } = current(params);
    return { ...record, revision: revision ?? "" };
  };

/**
 * One Admin form, for its page's JSON action and for the form post that older pages still send.
 * The JSON action sits beside the views: `/admin/taps/:id/move` answers at
 * `/api/admin/taps/:id/actions/move`.
 */
export function registerFormAction(
  dependencies: ViewDependencies,
  path: string,
  returnPath: Parameters<typeof registerAdminAction>[2],
  handler: (form: Params, context: AdminContext, params: Params) => AdminActionResult | void,
  options: FormActionOptions = {},
): void {
  registerAdminAction(
    dependencies,
    path,
    returnPath,
    handler,
    options.notice,
    options.form,
    options.autosave,
  );
  const apiPath = options.apiPath ?? "/api" + path.replace(/\/([^/]+)$/u, "/actions/$1");
  dependencies.router.post(apiPath, async (request, response, params) => {
    const context = await readAction(
      dependencies,
      request,
      options.autosave?.maxBytes ?? options.maxBytes,
    );
    const form = actionForm(context.input);
    if (Object.keys(form).length > (options.form?.maxFields ?? Infinity))
      throw validationError("_form", "The form has too many fields.");
    const reply = (result: AdminActionResult | void) => ({
      status: 200,
      body: {
        path:
          result?.path ??
          (typeof returnPath === "function" ? returnPath(params, form) : returnPath),
        ...(result ?? { notice: options.notice ?? "Saved." }),
      },
    });
    try {
      if (options.autosave !== undefined) {
        options.validate?.(form, params);
        const result = await options.autosave.handle(form, context, params);
        sendJson(response, 200, {
          ...reply({ notice: result.message ?? "Saved" }).body,
          ...(result.revision === undefined ? {} : { revision: result.revision }),
        });
        return;
      }
      const work = () => {
        options.validate?.(form, params);
        return reply(handler(form, context, params));
      };
      const hasSecret = options.secrets?.some((field) => form[field]);
      sendMutation(response, dependencies.idempotency, request, form, work, hasSecret);
    } catch (error) {
      throw explainRefusal(error, form, params, options);
    }
  });
}

/**
 * Like `registerFormAction`, for an action that goes on after its write, such as telling
 * Brewfather. `handler` calls `record` inside that write with the reply that a retry gets.
 */
export function registerFollowUpAction(
  dependencies: ViewDependencies,
  path: string,
  returnPath: Parameters<typeof registerAdminAction>[2],
  handler: (
    form: Params,
    context: AdminContext,
    params: Params,
    record: (reply: AdminActionResult) => void,
  ) => Promise<AdminActionResult>,
  apiPath = "/api" + path.replace(/\/([^/]+)$/u, "/actions/$1"),
): void {
  registerAdminAction(dependencies, path, returnPath, (form, context, params) =>
    handler(form, context, params, () => undefined),
  );
  dependencies.router.post(apiPath, async (request, response, params) => {
    const context = await readAction(dependencies, request);
    const form = actionForm(context.input);
    const reply = (body: AdminActionResult) => ({ status: 200, body: { ...body } });
    const { idempotency } = dependencies;
    const result =
      idempotency === undefined
        ? reply(await handler(form, context, params, () => undefined))
        : await idempotency.runWithFollowUp(request, form, async (record) =>
            reply(await handler(form, context, params, (body) => record(reply(body)))),
          );
    sendJson(response, result.status, result.body);
  });
}

export async function readAction(
  dependencies: ViewDependencies,
  request: IncomingMessage,
  maxBytes?: number,
): Promise<AdminContext & { input: unknown }> {
  const authorize = () =>
    requireAdminMutation(
      request,
      dependencies.authService,
      dependencies.canonicalOrigin,
      dependencies.publicShell?.workspace ?? "live",
    );
  authorize();
  const input = await readJsonBody(
    request,
    maxBytes === undefined ? {} : { maxBytes, maxBytesCeiling: maxBytes },
  );
  authorize();
  return { input, ...adminContext(request, dependencies.authService)! };
}
