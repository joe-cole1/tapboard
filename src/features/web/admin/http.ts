import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { readFormBody, type ReadFormOptions } from "../../../infrastructure/http/form.ts";
import { readJsonBody } from "../../../infrastructure/http/security/body.ts";
import type { RouteHandler } from "../../../infrastructure/http/router.ts";
import { redirect, sendHtml } from "../../../infrastructure/http/html.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { adminFailureMessage, reportFailure } from "../../../infrastructure/diagnostics.ts";
import {
  type AdminContext,
  adminContext,
  messageLocation,
  requestUrl,
  signInLocation,
} from "./context.ts";
import { renderAdminNotFound } from "./not-found.ts";
import { adminBreadcrumbs, adminNav } from "./layout.ts";
import { ADMIN_THEME_COLORS } from "../../display/palette.ts";
import type {
  RegisterAdminFormPageDependencies,
  RegisterAdminGetDependencies,
  RunAdminAutosaveDependencies,
  RegisterAdminActionDependencies,
} from "../contracts.ts";

export function registerAdminGet(
  dependencies: RegisterAdminGetDependencies,
  path: string,
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
    context: AdminContext,
    params: Readonly<Record<string, string>>,
  ) => void | Promise<void>,
  /** What someone who isn't signed in gets instead of the sign-in page. */
  guest?: RouteHandler,
): void {
  dependencies.router.get(path, async (request, response, params) => {
    const context = adminContext(request, dependencies.authService);
    if (context === undefined) {
      if (guest !== undefined) return guest(request, response, params);
      if (path.startsWith("/api/admin/")) {
        throw new ApplicationError({
          category: "unauthorized",
          code: "auth.unauthorized",
          clientMessage: "Sign in to continue.",
        });
      }
      redirect(response, signInLocation(request.url));
      return;
    }
    try {
      await handler(request, response, context, params);
    } catch (error) {
      if (response.headersSent) throw error;
      if (isApplicationError(error) && error.category === "not_found") {
        renderAdminNotFound(dependencies, response, request, context, requestUrl(request).pathname);
        return;
      }
      const failure = reportFailure(error, {
        operation: `admin.get:${path}`,
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      const breadcrumbs = adminBreadcrumbs(path, path, "Admin page unavailable");
      sendHtml(
        response,
        failure.status,
        dependencies.renderer.render("/admin/error", {
          page: {
            title: "Admin page unavailable",
            path,
            breadcrumbs,
            csrfToken: context.csrfToken,
            themeColors: ADMIN_THEME_COLORS,
            error: adminFailureMessage(failure, "The Admin page could not be loaded."),
          },
          nav: adminNav(path, breadcrumbs),
        }),
      );
    }
  });
}

export interface AdminAutosaveResult {
  /** Safe, server-authoritative values for the marked form controls. */
  readonly resource: Readonly<Record<string, unknown>>;
  /** Absent for settings that keep no revision (Calculation defaults, Retention). */
  readonly revision?: string | number;
  /** Shown instead of "Saved." when a save has something to tell, such as a needed rebaseline. */
  readonly message?: string;
}

export type AutosaveValidationFields = (
  error: ApplicationError,
) => Readonly<Record<string, string>>;

export interface AdminAutosaveSpec {
  readonly handle: (
    body: Readonly<Record<string, unknown>>,
    context: AdminContext,
    params: Readonly<Record<string, string>>,
  ) => AdminAutosaveResult | Promise<AdminAutosaveResult>;
  readonly current: (params: Readonly<Record<string, string>>) => {
    readonly current: unknown;
    readonly revision?: string | number;
  };
  /** Maps service validation failures to safe, form-linked field names. */
  readonly validationFields?: AutosaveValidationFields;
  /** A larger JSON body limit for a form that holds a document, such as a custom recipe. */
  readonly maxBytes?: number;
}

export function oneRequestHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? (value.length === 1 ? value[0] : undefined) : value;
}

export function acceptsJson(value: string | undefined): boolean {
  if (value === undefined) return false;
  return value.split(",").some((part) => {
    const [mediaType, ...parameters] = part.trim().toLowerCase().split(";");
    if (mediaType !== "application/json") return false;
    const quality = parameters.find((parameter) => /^q=/u.test(parameter.trim()));
    if (quality === undefined) return true;
    const parsed = Number(quality.trim().slice(2));
    return Number.isFinite(parsed) && parsed > 0;
  });
}

export function isAutosaveRequest(request: IncomingMessage): boolean {
  return (
    oneRequestHeader(request.headers["x-tapboard-enhancement"]) === "autosave" &&
    acceptsJson(oneRequestHeader(request.headers.accept)) &&
    ["application/json", "application/json; charset=utf-8"].includes(
      oneRequestHeader(request.headers["content-type"])?.trim().toLowerCase() ?? "",
    )
  );
}

export function autosaveBodyRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ApplicationError({
      category: "validation",
      code: "http.invalid_json",
      clientMessage: "The request body must be a JSON object.",
    });
  }
  return value as Readonly<Record<string, unknown>>;
}

export function autosaveFieldStrings(
  body: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const field of fields) {
    const value = body[field];
    if (value !== undefined) {
      if (typeof value !== "string") {
        throw new ApplicationError({
          category: "validation",
          code: "validation.invalid_value",
          clientMessage: "Autosave fields must be strings.",
          details: { field, reason: "must be a string" },
        });
      }
      result[field] = value;
    }
  }
  return result;
}

export function requiredAutosaveField(
  fields: Readonly<Record<string, string>>,
  field: string,
): string {
  const value = fields[field];
  if (value === undefined || value.length === 0) {
    throw new ApplicationError({
      category: "validation",
      code: "validation.invalid_value",
      clientMessage: `${field} is required before saving.`,
      details: { field, reason: "required" },
    });
  }
  return value;
}

export function validationFieldsFor(allowedFields: readonly string[]): AutosaveValidationFields {
  return (error) => {
    const field = error.details?.field;
    if (typeof field === "string" && allowedFields.includes(field)) {
      return { [field]: error.clientMessage };
    }
    const message = error.clientMessage.toLocaleLowerCase();
    const inferred = [...allowedFields]
      .sort((left, right) => right.length - left.length)
      .find(
        (candidate) =>
          message.includes(candidate.toLocaleLowerCase()) ||
          (candidate.endsWith("Mode") &&
            message.includes(candidate.slice(0, -"Mode".length).toLocaleLowerCase())),
      );
    return inferred === undefined
      ? { _form: error.clientMessage }
      : { [inferred]: error.clientMessage };
  };
}

export async function runAdminAutosave(
  dependencies: RunAdminAutosaveDependencies,
  request: IncomingMessage,
  response: ServerResponse,
  params: Readonly<Record<string, string>>,
  spec: AdminAutosaveSpec,
): Promise<void> {
  const context = adminContext(request, dependencies.authService);
  if (context === undefined) {
    sendJson(response, 403, { message: "The autosave request could not be authorized." });
    return;
  }
  try {
    const body = autosaveBodyRecord(
      await readJsonBody(request, spec.maxBytes === undefined ? {} : { maxBytes: spec.maxBytes }),
    );
    const authorized = dependencies.authService.authorizeCookieMutation({
      cookieHeader: request.headers.cookie,
      originHeader: request.headers.origin,
      csrfHeader: request.headers["x-csrf-token"],
      canonicalOrigin: dependencies.canonicalOrigin,
    });
    if (context === undefined || authorized?.id !== context.session.id) {
      sendJson(response, 403, { message: "The autosave request could not be authorized." });
      return;
    }
    const result = await spec.handle(body, context, params);
    sendJson(response, 200, { message: "Saved.", ...result });
  } catch (error) {
    if (response.headersSent) throw error;
    const failure = reportFailure(error, {
      operation: "admin.autosave",
      ...(dependencies.logger ? { logger: dependencies.logger } : {}),
    });
    if (isApplicationError(error)) {
      if (error.category === "conflict") {
        let current: ReturnType<AdminAutosaveSpec["current"]> | undefined;
        try {
          current = spec.current(params);
        } catch {
          current = undefined;
        }
        sendJson(response, 409, {
          message: error.clientMessage,
          current: current?.current ?? null,
          revision: current?.revision ?? null,
        });
        return;
      }
      if (error.category === "validation") {
        const fields = spec.validationFields?.(error) ?? validationFieldsFor([])(error);
        sendJson(response, 422, {
          message: error.clientMessage,
          fields,
        });
        return;
      }
    }
    sendJson(response, failure.status, {
      message: adminFailureMessage(failure, "The autosave could not be completed."),
      code: failure.code,
      ...(failure.reference ? { reference: failure.reference } : {}),
    });
  }
}

/** Where a form post lands, if not at its usual place, and what it says there. */
export type AdminActionResult = {
  readonly path?: string;
  readonly cookie?: string;
} & (
  | { readonly notice: string }
  /** It was saved, but something about it needs attention. */
  | { readonly error: string }
);

/** A form that was refused, for its page to show again with what was typed. */
export interface RefusedForm {
  readonly form: Readonly<Record<string, string>>;
  readonly message: string;
  readonly status: number;
}

export function registerAdminAction(
  dependencies: RegisterAdminActionDependencies,
  path: string,
  /** Where the form post lands; a function may pick a tab from the posted fields. */
  returnPath:
    | string
    | ((
        params: Readonly<Record<string, string>>,
        form: Readonly<Record<string, string>>,
      ) => string),
  handler: (
    form: Readonly<Record<string, string>>,
    context: AdminContext,
    params: Readonly<Record<string, string>>,
  ) => void | string | AdminActionResult | Promise<void | string | AdminActionResult>,
  successMessage = "Saved.",
  readFormOptions: ReadFormOptions = {},
  autosave?: AdminAutosaveSpec,
  /** Shows the form again when it is refused, instead of going to `returnPath` without it. */
  showAgain?: (page: AdminPageRequest, refused: RefusedForm) => void,
): void {
  dependencies.router.post(path, async (request, response, params) => {
    const context = adminContext(request, dependencies.authService);
    // Only a form that this session sent itself is shown again.
    let accepted = false;
    // Empty until the body is read, so an unreadable form returns to the default place.
    let form: Readonly<Record<string, string>> = {};
    const destinationFor = () =>
      typeof returnPath === "function" ? returnPath(params, form) : returnPath;
    try {
      if (autosave !== undefined && isAutosaveRequest(request)) {
        await runAdminAutosave(dependencies, request, response, params, autosave);
        return;
      }
      if (context === undefined)
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: "The form could not be authorized. Reload and try again.",
        });
      form = await readFormBody(request, readFormOptions);
      const authorized = dependencies.authService.authorizeCookieMutation({
        cookieHeader: request.headers.cookie,
        originHeader: request.headers.origin,
        csrfHeader: form._csrf,
        canonicalOrigin: dependencies.canonicalOrigin,
      });
      if (
        context === undefined ||
        authorized === undefined ||
        authorized.id !== context.session.id
      ) {
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: "The form could not be authorized. Reload and try again.",
        });
      }
      accepted = true;
      const handlerResult = await handler(form, context, params);
      const result: AdminActionResult =
        typeof handlerResult === "object"
          ? handlerResult
          : {
              notice: successMessage,
              ...(typeof handlerResult === "string" ? { path: handlerResult } : {}),
            };
      const destination = result.path ?? destinationFor();
      if (result.cookie !== undefined) response.setHeader("set-cookie", result.cookie);
      redirect(
        response,
        "error" in result
          ? messageLocation(destination, "error", result.error)
          : messageLocation(destination, "notice", result.notice),
      );
    } catch (error) {
      if (response.headersSent) throw error;
      const failure = reportFailure(error, {
        operation: `admin.action:${path}`,
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      const message =
        context === undefined
          ? "The form could not be authorized. Reload and try again."
          : adminFailureMessage(failure, "The change could not be completed.");
      if (showAgain !== undefined && accepted && context !== undefined) {
        showAgain(
          { request, response, context, params },
          { form, message, status: failure.status },
        );
        return;
      }
      const destination = destinationFor();
      redirect(
        response,
        messageLocation(
          // The page itself may show a guest something else, without a word about the form.
          context === undefined ? signInLocation(destination) : destination,
          "error",
          message,
        ),
      );
    }
  });
}

export interface AdminPageRequest {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly context: AdminContext;
  readonly params: Readonly<Record<string, string>>;
}

/**
 * A form post that answers with a page instead of a redirect: a key shown once, or a form that
 * comes back with what was typed. `act` does the work and `page` shows it.
 */
export function registerAdminFormPage<Result>(
  dependencies: RegisterAdminFormPageDependencies,
  path: string,
  options: {
    readonly returnPath: (params: Readonly<Record<string, string>>) => string;
    /** Said when the work failed for a reason that has no message of its own. */
    readonly failure: string;
    /** Where to go and what to say when the work was done but its page can't be shown. */
    readonly done?: {
      readonly path: (params: Readonly<Record<string, string>>) => string;
      readonly message: string;
    };
    readonly readFormOptions?: ReadFormOptions;
    readonly notFound?: (page: AdminPageRequest) => void;
    readonly act: (
      form: Readonly<Record<string, string>>,
      context: AdminContext,
      params: Readonly<Record<string, string>>,
    ) => Result;
    readonly page: (result: Result, page: AdminPageRequest) => void | Promise<void>;
  },
): void {
  const forbidden = "The form could not be authorized. Reload and try again.";
  dependencies.router.post(path, async (request, response, params) => {
    const context = adminContext(request, dependencies.authService);
    let done: typeof options.done;
    try {
      if (context === undefined)
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: forbidden,
        });
      const form = await readFormBody(request, options.readFormOptions);
      const authorized = dependencies.authService.authorizeCookieMutation({
        cookieHeader: request.headers.cookie,
        originHeader: request.headers.origin,
        csrfHeader: form._csrf,
        canonicalOrigin: dependencies.canonicalOrigin,
      });
      if (authorized?.id !== context.session.id)
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: forbidden,
        });
      const result = options.act(form, context, params);
      done = options.done;
      await options.page(result, { request, response, context, params });
    } catch (error) {
      if (response.headersSent) throw error;
      if (
        context &&
        options.notFound &&
        isApplicationError(error) &&
        error.category === "not_found"
      ) {
        options.notFound({ request, response, params, context });
        return;
      }
      const failure = reportFailure(error, {
        operation: `admin.action:${path}`,
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      const message =
        context === undefined
          ? forbidden
          : done === undefined
            ? adminFailureMessage(failure, options.failure)
            : adminFailureMessage({ ...failure, expected: true, message: done.message }, "");
      redirect(
        response,
        messageLocation((done?.path ?? options.returnPath)(params), "error", message),
      );
    }
  });
}
