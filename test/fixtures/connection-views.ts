import assert from "node:assert/strict";
import type {
  ConnectionKindsView,
  ConnectionsView,
  ConnectionView,
  FilterView,
  FormatCheck,
  FormatView,
  IssuedKey,
  LiveStateView,
  MappingCheck,
  MappingView,
  NewConnectionView,
} from "../../src/shared/web/admin-connections.ts";
import type { adminApp } from "./admin-app.ts";

type App = Awaited<ReturnType<typeof adminApp>>;
type Reader = Pick<App, "get">;
type Admin = Pick<App, "get" | "api">;

const CONNECTIONS = "/admin/connections";

/** The JSON address that a Connections page reads, or null for any other page. */
export function connectionViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  const page =
    /^\/admin\/connections(?:\/(new)(?:\/([^/]+))?|\/([^/]+)(?:\/(mapping|filter|format|live-state))?)?$/u.exec(
      pathname!,
    );
  if (page === null) return null;
  const [, add, kind, id, part] = page;
  const view =
    add !== undefined
      ? `views/new${kind === undefined ? "" : `/${kind}`}`
      : id === undefined
        ? "views/list"
        : `${id}${part === undefined ? "" : `/${part}`}/view`;
  return `/api${CONNECTIONS}/${view}${query === undefined ? "" : `?${query}`}`;
}

async function read<T>(admin: Reader, path: string): Promise<T> {
  return JSON.parse(await admin.get(connectionViewPath(path)!)) as T;
}

export const connectionList = (admin: Reader, query = "") =>
  read<ConnectionsView>(admin, `${CONNECTIONS}${query}`);
export const connectionKinds = (admin: Reader) =>
  read<ConnectionKindsView>(admin, `${CONNECTIONS}/new`);
export const newConnection = (admin: Reader, kind: string) =>
  read<NewConnectionView>(admin, `${CONNECTIONS}/new/${kind}`);
/** In each of these, `page` is the address of the connection's own page. */
export const connectionPage = (admin: Reader, page: string) => read<ConnectionView>(admin, page);
export const mappingPage = (admin: Reader, page: string) =>
  read<MappingView>(admin, `${page}/mapping`);
export const filterPage = (admin: Reader, page: string) =>
  read<FilterView>(admin, `${page}/filter`);
export const formatPage = (admin: Reader, page: string) =>
  read<FormatView>(admin, `${page}/format`);
export const liveStatePage = (admin: Reader, page: string) =>
  read<LiveStateView>(admin, `${page}/live-state`);

/** What an action answered, with its message in `said` whether it worked or not. */
export interface ActionAnswer {
  readonly status: number;
  readonly said: string;
  readonly path?: string;
  readonly revision?: string;
  readonly key?: IssuedKey;
  readonly fields?: Readonly<Record<string, string>>;
  readonly raw: string;
}

/** Sends a page's action as the page does. `path` has no `/actions`: `/admin/connections/1/test`. */
export async function act(
  admin: Pick<App, "api">,
  path: string,
  values: Readonly<Record<string, string>> = {},
  headers: Record<string, string> = {},
): Promise<ActionAnswer> {
  const { status, body: raw } = await admin.api(
    "POST",
    `/api${path.replace(/\/([^/]+)$/u, "/actions/$1")}`,
    values,
    headers,
  );
  const { error, notice, ...reply } = JSON.parse(raw) as {
    error?: string | { message: string; fields?: Record<string, string> };
    notice?: string;
    path?: string;
    key?: IssuedKey;
  };
  return {
    status,
    said: (typeof error === "string" ? error : error?.message) ?? notice ?? "",
    ...(typeof error === "object" ? { fields: error.fields ?? {} } : {}),
    ...reply,
    raw,
  };
}

/** The revision that the form of `action` on this connection was read at. */
export async function connectionRevision(admin: Reader, page: string, action: string) {
  if (["mapping", "filter", "format", "live-state"].includes(action))
    return (await read<{ revision: string }>(admin, `${page}/${action}`)).revision;
  const { polling, readKey, brewfather, destination, power } = await connectionPage(admin, page);
  return (polling ?? readKey ?? brewfather ?? destination ?? power)?.revision ?? "";
}

/** Saves a form of a connection as its page does, at the revision that the page has now. */
export async function saveConnection(
  admin: Admin,
  page: string,
  action: string,
  values: Readonly<Record<string, string>> = {},
): Promise<ActionAnswer> {
  const updatedAt = await connectionRevision(admin, page, action);
  return act(admin, `${page}/${action}`, { updatedAt, ...values });
}

/** Adds a connection and returns the address of its page. */
export async function addConnection(
  admin: Admin,
  kind: string,
  values: Readonly<Record<string, string>>,
): Promise<string> {
  const { status, path = "", said } = await act(admin, `${CONNECTIONS}/new/${kind}`, values);
  assert.equal(status, 200, said);
  const page = /^\/admin\/connections\/[0-9a-f-]{36}/u.exec(path)?.[0];
  assert.ok(page, `${path} ${said}`);
  return page;
}

/** Adds a connection that gets a key, which only this answer has. */
export async function addKey(
  admin: Admin,
  kind: IssuedKey["kind"],
  values: Readonly<Record<string, string>>,
): Promise<IssuedKey & { readonly id: string }> {
  const { status, key, said } = await act(admin, `${CONNECTIONS}/new/${kind}`, values);
  assert.equal(status, 200, said);
  assert.ok(key);
  return { ...key, id: key.href.split("/").at(-1)! };
}

export async function previewMapping(
  admin: Admin,
  page: string,
  values: Readonly<Record<string, string>>,
): Promise<MappingCheck> {
  const { status, raw } = await act(admin, `${page}/mapping/preview`, values);
  assert.equal(status, 200, raw);
  return JSON.parse(raw) as MappingCheck;
}

/** The previews of a format, with each message read back from its JSON. */
export async function previewFormat(
  admin: Admin,
  page: string,
  values: Readonly<Record<string, string>>,
) {
  const { status, raw } = await act(admin, `${page}/format/preview`, values);
  assert.equal(status, 200, raw);
  const check = JSON.parse(raw) as FormatCheck;
  const message = ({ message: text }: FormatCheck["event"]) =>
    text === null ? null : (JSON.parse(text) as Record<string, unknown>);
  return { ...check, eventMessage: message(check.event), stateMessage: message(check.state) };
}

/** What a connection's page says about its status, on one line. */
export async function statusOf(admin: Reader, page: string): Promise<string> {
  const { badge, statusNote } = await connectionPage(admin, page);
  return `${badge.label}: ${statusNote}`;
}
