import type { EquipmentListView, EquipmentView } from "../../src/shared/web/admin-equipment.ts";
import type {
  ActivityView,
  RetentionView,
  SessionsView,
  SystemView,
} from "../../src/shared/web/admin-system.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

/** The JSON address that a Hardware & Settings page reads, or null for any other page. */
export function hardwareViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  const equipment = /^\/admin\/equipment(?:\/([^/]+))?$/u.exec(pathname!);
  const logs = /^\/admin\/logs(?:\/(sessions|retention))?$/u.exec(pathname!);
  const view =
    pathname === "/admin/system"
      ? "system/view"
      : logs
        ? `logs/views/${logs[1] ?? "activity"}`
        : equipment
          ? equipment[1] === undefined
            ? "equipment/views/list"
            : equipment[1] === "new"
              ? "equipment/views/new"
              : `equipment/${equipment[1]}/view`
          : null;
  return view === null ? null : `/api/admin/${view}${query === undefined ? "" : `?${query}`}`;
}

async function read<T>(admin: Admin, path: string): Promise<T> {
  return JSON.parse(await admin.get(hardwareViewPath(path)!)) as T;
}

export const equipmentList = (admin: Admin) => read<EquipmentListView>(admin, "/admin/equipment");
/** `path` is the page of one piece of Equipment. */
export const equipmentPage = (admin: Admin, path: string) => read<EquipmentView>(admin, path);
export const systemPage = (admin: Admin) => read<SystemView>(admin, "/admin/system");
export const activityPage = (admin: Admin, query = "") =>
  read<ActivityView>(admin, `/admin/logs${query}`);
export const sessionsPage = (admin: Admin) => read<SessionsView>(admin, "/admin/logs/sessions");
export const retentionPage = (admin: Admin) => read<RetentionView>(admin, "/admin/logs/retention");
