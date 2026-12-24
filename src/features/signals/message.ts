import { parseRfc3339Timestamp } from "../telemetry/normalization.ts";

/** Limits on a posted message, on top of the 16 KiB body limit. */
const MAX_MESSAGE_DEPTH = 8;
const MAX_MESSAGE_FIELDS = 200;
export const MAX_FIELD_BYTES = 256;

/** What the operator sees when no field matches: a type, never the value. */
export type MessageFieldType = "number" | "text" | "time" | "true_false" | "empty";

/** One value of a message, reduced to what a mapping can use. Text itself is never kept. */
export interface MessageField {
  readonly type: MessageFieldType;
  readonly number: number | null;
  readonly timeMs: number | null;
}

export type MessageFields = ReadonlyMap<string, MessageField>;
export type MessageProblem = "signal.message_unreadable" | "signal.message_too_large";

const PLAIN_KEY = /^[\p{L}\p{N}_-]+$/u;
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;
/** Unix seconds stay below this until the year 5138; milliseconds passed it in 1973. */
const UNIX_MS_FROM = 1e11;
const YEAR_10000_MS = 253_402_300_800_000;

function keySegment(path: string, key: string): string {
  if (!PLAIN_KEY.test(key)) return `${path}[${JSON.stringify(key)}]`;
  return path === "" ? key : `${path}.${key}`;
}

/** A number, written as a number or as plain decimal text. */
export function decimalNumber(value: unknown): number | null {
  const number =
    typeof value === "string" && value.length <= 64 && DECIMAL.test(value.trim())
      ? Number(value)
      : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

/** One value on its own, such as the state of a Home Assistant entity. */
export function readField(value: unknown): MessageField {
  const number = decimalNumber(value);
  let timeMs: number | null = null;
  if (number !== null) {
    const ms = Math.round(number < UNIX_MS_FROM ? number * 1000 : number);
    if (ms >= 0 && ms < YEAR_10000_MS) timeMs = ms;
  } else if (typeof value === "string") {
    try {
      timeMs = parseRfc3339Timestamp(value.trim()).measuredAtEpochMs;
    } catch {
      // Ordinary text.
    }
  }
  const type =
    typeof value === "number"
      ? "number"
      : typeof value === "boolean"
        ? "true_false"
        : value === null
          ? "empty"
          : timeMs !== null && number === null
            ? "time"
            : "text";
  return { type, number, timeMs };
}

/**
 * Reads a device's message into its fields. Names go into a Map and are never used as object
 * keys, and anything too large or too deep is refused before it is used.
 */
export function readMessage(
  text: string,
): { readonly fields: MessageFields } | { readonly problem: MessageProblem } {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return { problem: "signal.message_unreadable" };
  }
  if (typeof message !== "object" || message === null)
    return { problem: "signal.message_unreadable" };
  const fields = new Map<string, MessageField>();
  let count = 0;
  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (typeof value !== "object" || value === null) {
      count += 1;
      if (Buffer.byteLength(path) <= MAX_FIELD_BYTES) fields.set(path, readField(value));
      return count <= MAX_MESSAGE_FIELDS;
    }
    if (depth === MAX_MESSAGE_DEPTH) return false;
    return Array.isArray(value)
      ? value.every((item, index) => walk(item, `${path}[${index}]`, depth + 1))
      : Object.entries(value).every(([key, item]) => walk(item, keySegment(path, key), depth + 1));
  };
  return walk(message, "", 0) ? { fields } : { problem: "signal.message_too_large" };
}

const PATH_PART =
  /^(?:\[(?<index>\d{1,6})\]|\[(?<quoted>"(?:[^"\\]|\\.)*")\]|(?<dot>\.?)(?<key>[^.[\]"]+))/u;

/** The first name of a field in its one spelling, without what follows it. */
export function firstKey(field: string): string | undefined {
  const { quoted, key } = PATH_PART.exec(field)?.groups ?? {};
  return quoted === undefined ? key : (JSON.parse(quoted) as string);
}

/**
 * The one spelling of a field: `weight`, `sensors.keg1.temp`, `readings[0].value` or
 * `["odd.key"]`, with an optional leading `$`. Null when it isn't a field.
 */
export function canonicalPath(input: string): string | null {
  let rest = input.trim();
  if (/^\$[.[]/u.test(rest)) rest = rest[1] === "." ? rest.slice(2) : rest.slice(1);
  let path = "";
  while (rest !== "") {
    const match = PATH_PART.exec(rest);
    if (match === null) return null;
    const { index, quoted, dot, key } = match.groups!;
    if (index !== undefined) path += `[${Number(index)}]`;
    else if (quoted !== undefined) {
      try {
        path = keySegment(path, JSON.parse(quoted) as string);
      } catch {
        return null;
      }
    } else {
      // The first name has no dot before it, and every later one does.
      if ((dot === ".") !== (path !== "")) return null;
      path = keySegment(path, key!);
    }
    rest = rest.slice(match[0].length);
  }
  return path !== "" && Buffer.byteLength(path) <= MAX_FIELD_BYTES ? path : null;
}
