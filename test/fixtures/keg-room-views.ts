import type {
  FilledKegView,
  KegRoomView,
  NewFilledKegView,
} from "../../src/shared/web/admin-keg-room.ts";
import type {
  KegListView,
  KegView,
  KegWeighView,
  NewKegView,
} from "../../src/shared/web/admin-kegs.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

const PAGE =
  /^\/admin\/keg-room(?:\/(?<kind>fills|kegs)(?:\/(?<id>[^/]+)(?:\/(?<step>weigh))?)?)?$/u;

/** The JSON address that a Preact Keg Room or Kegs page reads, or null for any other page. */
export function kegRoomViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  const page = PAGE.exec(pathname!)?.groups;
  if (page === undefined) return null;
  const { kind, id, step } = page;
  const views = kind === "kegs" ? "kegs/views" : "keg-room/views";
  const view =
    id === undefined
      ? `${views}/list`
      : id === "new"
        ? `${views}/new`
        : `${kind}/${id}/view${step === undefined ? "" : `/${step}`}`;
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
export const kegList = (admin: Admin, query = "") =>
  read<KegListView>(admin, `/admin/keg-room/kegs${query}`);
export const newKeg = (admin: Admin, query = "") =>
  read<NewKegView>(admin, `/admin/keg-room/kegs/new${query}`);
export const keg = (admin: Admin, id: string) => read<KegView>(admin, `/admin/keg-room/kegs/${id}`);
/** Weighing, at the address its last step answered with. */
export const kegWeigh = (admin: Admin, path: string) => read<KegWeighView>(admin, path);
