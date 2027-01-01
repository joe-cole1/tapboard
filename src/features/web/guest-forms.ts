import type { IncomingMessage } from "node:http";
import { readFormBody } from "../../infrastructure/http/form.ts";
import { readJsonBody } from "../../infrastructure/http/security/body.ts";
import { validationError } from "../../shared/validation.ts";
import { actionForm } from "./admin/views.ts";

/** Whether the guest page sent its form itself. Older open pages still post theirs. */
export const sendsJson = (request: IncomingMessage): boolean =>
  /^application\/json(?:;|$)/iu.test(request.headers["content-type"] ?? "");

export async function readGuestForm(
  request: IncomingMessage,
  limits: { readonly maxBytes: number; readonly maxFields: number },
): Promise<Readonly<Record<string, string>>> {
  if (!sendsJson(request)) return readFormBody(request, limits);
  const { maxBytes, maxFields } = limits;
  const form = actionForm(await readJsonBody(request, { maxBytes, maxBytesCeiling: maxBytes }));
  if (Object.keys(form).length > maxFields)
    throw validationError("_form", "The form has too many fields.");
  return form;
}
