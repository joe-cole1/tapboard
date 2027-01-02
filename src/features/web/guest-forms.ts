import type { IncomingMessage } from "node:http";
import { isFormPost } from "../../infrastructure/http/form.ts";
import type { RouteHandler, Router } from "../../infrastructure/http/router.ts";
import { readJsonBody } from "../../infrastructure/http/security/body.ts";
import { validationError } from "../../shared/validation.ts";
import { actionForm } from "./admin/views.ts";
import { type PlainPageDependencies, sendOldForm } from "./shell.ts";

/** Registers the address of a guest's form. The page sends it as JSON. */
export function registerGuestForm(
  d: PlainPageDependencies & { readonly router: Router },
  path: string,
  handler: RouteHandler,
): void {
  d.router.post(path, (request, response, params) =>
    isFormPost(request) ? sendOldForm(d, response) : handler(request, response, params),
  );
}

export async function readGuestForm(
  request: IncomingMessage,
  { maxBytes, maxFields }: { readonly maxBytes: number; readonly maxFields: number },
): Promise<Readonly<Record<string, string>>> {
  const form = actionForm(await readJsonBody(request, { maxBytes, maxBytesCeiling: maxBytes }));
  if (Object.keys(form).length > maxFields)
    throw validationError("_form", "The form has too many fields.");
  return form;
}
