import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteHandler } from "../../../infrastructure/http/router.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { adminFailureMessage, reportFailure } from "../../../infrastructure/diagnostics.ts";
import { type AdminContext, adminContext, signInLocation } from "./context.ts";
import { renderAdminNotFound } from "./not-found.ts";
import { sendAdminShell } from "./shell.ts";
import type { RegisterAdminGetDependencies } from "../contracts.ts";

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
        renderAdminNotFound(dependencies, response);
        return;
      }
      const failure = reportFailure(error, {
        operation: `admin.get:${path}`,
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      sendAdminShell(dependencies, response, failure.status, {
        kind: "unavailable",
        message: adminFailureMessage(failure, "The Admin page could not be loaded."),
      });
    }
  });
}

export type AutosaveValidationFields = (
  error: ApplicationError,
) => Readonly<Record<string, string>>;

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
