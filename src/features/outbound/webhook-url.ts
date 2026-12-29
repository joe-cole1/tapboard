import { parseNetworkUrl } from "../../infrastructure/network-address.ts";

const TOKEN = /\{\{\s*(tap\.number|equipment\.id)\s*\}\}/gu;
const ENCODED_TOKEN = /%7B%7B(tap\.number|equipment\.id)%7D%7D/giu;
const BRACE = /[{}]/u;

type PathToken = "tap.number" | "equipment.id";
export type WebhookPathValues = Readonly<Partial<Record<PathToken, string | number>>>;

/** Validate before WHATWG URL parsing can normalize the input or interpret a backslash. */
export function parseWebhookUrl(text: string): { url: URL; pathTemplate?: string } {
  if (!/\{\{|\}\}/u.test(text)) return { url: parseNetworkUrl(text) };

  const path = /^https?:\/\/[^/?#{}\\]+(\/[^?#\\]*)?(?:\?[^#{}\\]*)?$/iu.exec(text)?.[1];
  if (
    path === undefined ||
    BRACE.test(path.replace(TOKEN, "")) ||
    [...path.matchAll(ENCODED_TOKEN)].length > 0
  )
    throw new TypeError("Use {{tap.number}} or {{equipment.id}} only in the URL path");

  const url = parseNetworkUrl(text.replace(TOKEN, "{{$1}}"));
  // Dot-segment normalization must not remove any of the configured tokens.
  const pathTemplate = url.pathname.replace(ENCODED_TOKEN, "{{$1}}");
  if ([...pathTemplate.matchAll(TOKEN)].length !== [...path.matchAll(TOKEN)].length)
    throw new TypeError("A URL path template must keep all of its placeholders");
  return { url, pathTemplate };
}

/** Assign only the pathname of the already validated URL. Missing values fail closed. */
export function renderWebhookUrl(text: string, values: () => WebhookPathValues): URL {
  const { url, pathTemplate } = parseWebhookUrl(text);
  if (pathTemplate === undefined) return url;
  let bindings: WebhookPathValues | undefined;
  url.pathname = pathTemplate
    .split("/")
    .map((segment) => {
      const filled = segment.replace(TOKEN, (_match, name: PathToken) => {
        const value = (bindings ??= values())[name];
        if (
          value === undefined ||
          (typeof value === "number" && !Number.isFinite(value)) ||
          String(value) === "" ||
          /[/\\%]|\.\./u.test(String(value))
        )
          throw new TypeError("A webhook path value is missing or invalid");
        return encodeURIComponent(String(value));
      });
      if (filled !== segment && /^(?:\.|%2e){1,2}$/iu.test(filled))
        throw new TypeError("A webhook path value cannot form a dot segment");
      return filled;
    })
    .join("/");
  return url;
}
