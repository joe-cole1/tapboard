import type { IncomingMessage } from "node:http";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import type { ReadFormOptions } from "../../../infrastructure/http/form.ts";
import { readJsonBody } from "../../../infrastructure/http/security/body.ts";
import { ApplicationError, isApplicationError, type StaleRecord } from "../../../shared/errors.ts";
import { validationError } from "../../../shared/validation.ts";
import { requireAdminMutation, requireWorkspace } from "../../admin-api/guards.ts";
import { sendMutation } from "../../admin-api/idempotency.ts";
import { requireSession } from "../../auth/http.ts";
import type { IssuedKey } from "../../../shared/web/admin-connections.ts";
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
  view: (params: Params, request: IncomingMessage, sessionId: string) => object | Promise<object>,
): void {
  dependencies.router.get(path, async (request, response, params) => {
    const { id } = requireViewSession(dependencies, request);
    const result = view(params, request, id);
    const data = result instanceof Promise ? await result : result;
    // The session can end while the view waits for another program.
    if (data !== result) requireViewSession(dependencies, request);
    sendJson(response, 200, { ...data });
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
  form.updatedAt ?? form.revision ?? form.expectedRevision ?? form.expectedVersion;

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
  secrets?: readonly string[] | ((field: string) => boolean);
  /** The largest JSON body, when it is not an autosave's own. */
  maxBytes?: number;
}

const actionPath = (path: string): string => "/api" + path.replace(/\/([^/]+)$/u, "/actions/$1");

function carriesSecret(form: Params, secrets: FormActionOptions["secrets"]): boolean {
  if (secrets === undefined) return false;
  const isSecret =
    typeof secrets === "function" ? secrets : (field: string) => secrets.includes(field);
  return Object.entries(form).some(([field, value]) => value !== "" && isSecret(field));
}

async function readActionForm(
  dependencies: ViewDependencies,
  request: IncomingMessage,
  { form: limits, maxBytes }: Pick<FormActionOptions, "form" | "maxBytes">,
  isActivity = true,
): Promise<{ readonly form: Params; readonly context: AdminContext }> {
  const context = await readAction(dependencies, request, maxBytes, isActivity);
  const form = actionForm(context.input);
  if (Object.keys(form).length > (limits?.maxFields ?? Infinity))
    throw validationError("_form", "The form has too many fields.");
  return { form, context };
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
  dependencies.router.post(
    options.apiPath ?? actionPath(path),
    async (request, response, params) => {
      const { form, context } = await readActionForm(dependencies, request, {
        ...options,
        ...(options.autosave?.maxBytes === undefined
          ? {}
          : { maxBytes: options.autosave.maxBytes }),
      });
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
        const hasSecret = carriesSecret(form, options.secrets);
        sendMutation(response, dependencies.idempotency, request, form, work, hasSecret);
      } catch (error) {
        throw explainRefusal(error, form, params, options);
      }
    },
  );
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
  options: Pick<FormActionOptions, "apiPath" | "form" | "maxBytes" | "secrets" | "record"> = {},
): void {
  registerAdminAction(
    dependencies,
    path,
    returnPath,
    (form, context, params) => handler(form, context, params, () => undefined),
    undefined,
    options.form,
  );
  dependencies.router.post(
    options.apiPath ?? actionPath(path),
    async (request, response, params) => {
      const { form, context } = await readActionForm(dependencies, request, options);
      const reply = (body: AdminActionResult) => ({
        status: 200,
        body: {
          path: typeof returnPath === "function" ? returnPath(params, form) : returnPath,
          ...body,
        },
      });
      const { idempotency } = dependencies;
      try {
        const result =
          idempotency === undefined
            ? reply(await handler(form, context, params, () => undefined))
            : await idempotency.runWithFollowUp(
                request,
                form,
                async (record) =>
                  reply(await handler(form, context, params, (body) => record(reply(body)))),
                carriesSecret(form, options.secrets),
              );
        sendJson(response, result.status, result.body);
      } catch (error) {
        throw explainRefusal(error, form, params, options);
      }
    },
  );
}

/**
 * An action that makes a key. Only the reply to the request that made it carries the key. What is
 * stored for a retry says that there is one, so a lost reply never makes a second.
 */
export function registerKeyAction(
  dependencies: ViewDependencies,
  path: string,
  issue: (form: Params, context: AdminContext, params: Params) => IssuedKey,
  options: Pick<FormActionOptions, "form" | "maxBytes"> = {},
): void {
  dependencies.router.post(actionPath(path), async (request, response, params) => {
    const { form, context } = await readActionForm(dependencies, request, options);
    let key: IssuedKey | undefined;
    const work = () => {
      key = issue(form, context, params);
      return {
        status: 200,
        body: {
          path: key.href,
          error: "The key was created but can't be shown again. Replace it to get a new one.",
        },
      };
    };
    const { status, body } = dependencies.idempotency?.run(request, form, work) ?? work();
    sendJson(response, status, key === undefined ? body : { path: key.href, key });
  });
}

/**
 * A question a page asks with its form, such as a preview. It changes nothing, so a retry asks
 * again. A page also asks by itself when a message arrives, so it never extends the session.
 */
export function registerQuestion(
  dependencies: ViewDependencies,
  path: string,
  answer: (form: Params, params: Params) => object | Promise<object>,
  options: Pick<FormActionOptions, "form" | "maxBytes"> = {},
): void {
  dependencies.router.post(path, async (request, response, params) => {
    const { form } = await readActionForm(dependencies, request, options, false);
    const result = await answer(form, params);
    requireViewSession(dependencies, request);
    sendJson(response, 200, { ...result });
  });
}

export async function readAction(
  dependencies: ViewDependencies,
  request: IncomingMessage,
  maxBytes?: number,
  isActivity = true,
): Promise<AdminContext & { input: unknown }> {
  const authorize = () =>
    requireAdminMutation(
      request,
      dependencies.authService,
      dependencies.canonicalOrigin,
      dependencies.publicShell?.workspace ?? "live",
      isActivity,
    );
  authorize();
  const input = await readJsonBody(
    request,
    maxBytes === undefined ? {} : { maxBytes, maxBytesCeiling: maxBytes },
  );
  authorize();
  return { input, ...adminContext(request, dependencies.authService, isActivity)! };
}
