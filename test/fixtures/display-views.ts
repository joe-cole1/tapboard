import type { DefaultThemeView, DisplaySummaryView } from "../../src/shared/web/admin-display.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

/** The JSON address that a Display Studio page reads, or null for any other page. */
export function displayViewPath(path: string): string | null {
  const match = /^\/admin\/(display(?:\/(?:shared|this-display))?)$/u.exec(path);
  return match ? `/api/admin/${match[1]!}/view` : null;
}

export const displaySummary = async (admin: Admin) =>
  JSON.parse(await admin.get(displayViewPath("/admin/display")!)) as DisplaySummaryView;
export const defaultTheme = async (admin: Admin) =>
  JSON.parse(await admin.get(displayViewPath("/admin/display/shared")!)) as DefaultThemeView;
