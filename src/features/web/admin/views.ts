import type { IncomingMessage } from "node:http";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { readJsonBody } from "../../../infrastructure/http/security/body.ts";
import { ApplicationError, isApplicationError, type StaleRecord } from "../../../shared/errors.ts";
import { validationError } from "../../../shared/validation.ts";
import { requireAdminMutation, requireWorkspace } from "../../admin-api/guards.ts";
import { sendMutation } from "../../admin-api/idempotency.ts";
import { requireSession } from "../../auth/http.ts";
import type { IssuedKey } from "../../../shared/web/admin-connections.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { adminContext, type AdminContext } from "./context.ts";
import { autosaveBodyRecord, autosaveFieldStrings, type AutosaveValidationFields } from "./http.ts";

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

/** What an action says, and the page to open when it isn't the action's usual one. */
export type AdminActionResult = { readonly path?: string } & (
  | { readonly notice: string }
  /** It was saved, but something about it needs attention. */
  | { readonly error: string }
);

/** The page an action leads to. A function may pick a tab from the posted fields. */
type ActionPage = string | ((params: Params, form: Params) => string);

const pageOf = (page: ActionPage, params: Params, form: Params): string =>
  typeof page === "function" ? page(params, form) : page;

interface ActionLimits {
  /** The largest JSON body, for a form with many fields or a long document. */
  maxBytes?: number;
  maxFields?: number;
}

type RecordOf = (params: Params) => StaleRecord;

interface FormActionOptions extends ActionLimits {
  notice?: string;
  validate?: (form: Params, params: Params) => void;
  /** The record the form was read from, for a save that was based on an older revision of it. */
  record?: RecordOf;
  apiPath?: string;
  /** The fields that carry a password or a key. Their hash can't be used to guess them. */
  secrets?: readonly string[] | ((field: string) => boolean);
}

/** A form that saves while it is filled in. */
export interface AutosaveSpec extends ActionLimits {
  readonly handle: (
    form: Params,
    context: AdminContext,
    params: Params,
  ) => {
    /** Absent for settings that keep no revision. */
    readonly revision?: string | number;
    /** Shown instead of "Saved" when a save has something to tell, such as a needed rebaseline. */
    readonly message?: string;
  };
  readonly current: (params: Params) => {
    readonly current: unknown;
    readonly revision?: string | number;
  };
  readonly validate?: (form: Params, params: Params) => void;
  /** Maps service validation failures to safe, form-linked field names. */
  readonly validationFields?: AutosaveValidationFields;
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
  { maxBytes, maxFields = Infinity }: ActionLimits,
  isActivity = true,
): Promise<{ readonly form: Params; readonly context: AdminContext }> {
  const context = await readAction(dependencies, request, maxBytes, isActivity);
  const form = actionForm(context.input);
  if (Object.keys(form).length > maxFields)
    throw validationError("_form", "The form has too many fields.");
  return { form, context };
}

/** Answers a save that lost to another device's with the record it lost to. */
function explainRefusal(
  error: unknown,
  form: Params,
  params: Params,
  record: RecordOf | undefined,
  validationFields?: AutosaveValidationFields,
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
  const field = Object.keys(validationFields?.(error) ?? {})[0];
  return field === undefined || field === "_form"
    ? error
    : new ApplicationError({ category, code, clientMessage, details: { field } });
}

/**
 * One Admin form. Its JSON action sits beside the views: `/admin/taps/:id/move` answers at
 * `/api/admin/taps/:id/actions/move`.
 */
export function registerFormAction(
  dependencies: ViewDependencies,
  path: string,
  page: ActionPage,
  handler: (form: Params, context: AdminContext, params: Params) => AdminActionResult | void,
  options: FormActionOptions = {},
): void {
  dependencies.router.post(
    options.apiPath ?? actionPath(path),
    async (request, response, params) => {
      const { form, context } = await readActionForm(dependencies, request, options);
      const work = () => {
        options.validate?.(form, params);
        const result = handler(form, context, params) ?? { notice: options.notice ?? "Saved." };
        return { status: 200, body: { path: pageOf(page, params, form), ...result } };
      };
      try {
        const hasSecret = carriesSecret(form, options.secrets);
        sendMutation(response, dependencies.idempotency, request, form, work, hasSecret);
      } catch (error) {
        throw explainRefusal(error, form, params, options.record);
      }
    },
  );
}

/** Like `registerFormAction`, for a form that saves while it is filled in. */
export function registerAutosave(
  dependencies: ViewDependencies,
  path: string,
  page: ActionPage,
  autosave: AutosaveSpec,
): void {
  const record: RecordOf = (params) => {
    const { revision = "", ...current } = autosave.current(params);
    return { ...current, revision };
  };
  dependencies.router.post(actionPath(path), async (request, response, params) => {
    const { form, context } = await readActionForm(dependencies, request, autosave);
    try {
      autosave.validate?.(form, params);
      const { message: notice = "Saved", revision } = autosave.handle(form, context, params);
      sendJson(response, 200, {
        path: pageOf(page, params, form),
        notice,
        ...(revision === undefined ? {} : { revision }),
      });
    } catch (error) {
      throw explainRefusal(error, form, params, record, autosave.validationFields);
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
  page: ActionPage,
  handler: (
    form: Params,
    context: AdminContext,
    params: Params,
    record: (reply: AdminActionResult) => void,
  ) => Promise<AdminActionResult>,
  options: Omit<FormActionOptions, "notice" | "validate"> = {},
): void {
  dependencies.router.post(
    options.apiPath ?? actionPath(path),
    async (request, response, params) => {
      const { form, context } = await readActionForm(dependencies, request, options);
      const reply = (body: AdminActionResult) => ({
        status: 200,
        body: { path: pageOf(page, params, form), ...body },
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
        throw explainRefusal(error, form, params, options.record);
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
  options: ActionLimits = {},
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
  options: ActionLimits = {},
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
