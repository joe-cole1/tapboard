import type {
  FilledKegView,
  KegRoomView,
  NewFilledKegView,
} from "../../src/shared/web/admin-keg-room.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

/** The JSON address that a Preact Keg Room page reads, or null for a page the server renders. */
export function kegRoomViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  const id = /^\/admin\/keg-room(?:\/fills\/([^/]+))?$/u.exec(pathname!);
  if (id === null) return null;
  const view =
    id[1] === undefined
      ? "keg-room/views/list"
      : id[1] === "new"
        ? "keg-room/views/new"
        : `fills/${id[1]}/view`;
  return `/api/admin/${view}${query === undefined ? "" : `?${query}`}`;
}

async function read<T>(admin: Admin, path: string): Promise<T> {
  return JSON.parse(await admin.get(kegRoomViewPath(path)!)) as T;
}

export const kegRoom = (admin: Admin, query = "") =>
  read<KegRoomView>(admin, `/admin/keg-room${query}`);
export const newFilledKeg = (admin: Admin, query = "") =>
  read<NewFilledKegView>(admin, `/admin/keg-room/fills/new${query}`);
export const filledKeg = (admin: Admin, id: string, query = "") =>
  read<FilledKegView>(admin, `/admin/keg-room/fills/${id}${query}`);
