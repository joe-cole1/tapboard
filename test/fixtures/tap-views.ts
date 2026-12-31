import type {
  NewTapView,
  TapDetailView,
  TapListView,
  TapScaleView,
  TapSwapView,
} from "../../src/shared/web/admin-taps.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

const TAP_PAGE =
  /^\/admin\/taps(?:\/(?<id>[0-9a-f-]{36})(?:\/(?<tab>identity|sensors|maintenance|history|swap|scale))?|\/(?<add>new))?$/u;

/** The JSON address that a Preact Tap page reads, or null for a page the server renders. */
export function tapViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  const page = TAP_PAGE.exec(pathname!)?.groups;
  if (page === undefined) return null;
  const { id, tab, add } = page;
  const view =
    id === undefined
      ? `views/${add ?? "list"}`
      : tab === "swap" || tab === "scale"
        ? `${id}/${tab}`
        : `${id}/view${tab === undefined ? "" : `/${tab}`}`;
  return `/api/admin/taps/${view}${query === undefined ? "" : `?${query}`}`;
}

async function read<T>(admin: Admin, path: string): Promise<T> {
  return JSON.parse(await admin.get(tapViewPath(path)!)) as T;
}

export const tapList = (admin: Admin, query = "") =>
  read<TapListView>(admin, `/admin/taps${query}`);
export const newTap = (admin: Admin) => read<NewTapView>(admin, "/admin/taps/new");
export const tapSwap = (admin: Admin, id: string) =>
  read<TapSwapView>(admin, `/admin/taps/${id}/swap`);
/** Scale Check, at the address its last step answered with. */
export const tapScale = (admin: Admin, path: string) => read<TapScaleView>(admin, path);

export async function tapTab<Tab extends TapDetailView["tab"]>(
  admin: Admin,
  id: string,
  tab: Tab,
): Promise<Extract<TapDetailView, { tab: Tab }>> {
  return read(admin, `/admin/taps/${id}${tab === "card" ? "" : `/${tab}`}`);
}
