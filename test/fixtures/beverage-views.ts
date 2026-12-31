import type {
  BeverageDetailView,
  BeverageListView,
  CalibrationView,
  MovedView,
  NewBeverageView,
  RecipeFileView,
  SavedTastingView,
  TasteFormView,
  TasteSetupView,
  TasteView,
} from "../../src/shared/web/admin-beverages.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

const BEVERAGE_PAGE =
  /^\/admin\/beverages(?:\/(?<page>new|from-file|calibration)|\/(?<id>[0-9a-f-]{36})(?:\/(?<tab>presentation|usage|recipe|flavor|delete|taste|tastings\/[0-9a-f-]{36}))?)?$/u;

/** The JSON address that a Preact Beverage page reads, or null for a page the server renders. */
export function beverageViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  const groups = BEVERAGE_PAGE.exec(pathname!)?.groups;
  if (groups === undefined) return null;
  const { page, id, tab } = groups;
  const view =
    id === undefined
      ? `views/${page ?? "list"}`
      : `${id}/view${tab === undefined ? "" : `/${tab}`}`;
  return `/api/admin/beverages/${view}${query === undefined ? "" : `?${query}`}`;
}

async function read<T>(admin: Admin, path: string): Promise<T> {
  return JSON.parse(await admin.get(beverageViewPath(path)!)) as T;
}

export const beverageList = (admin: Admin, query = "") =>
  read<BeverageListView>(admin, `/admin/beverages${query}`);
export const newBeverage = (admin: Admin) => read<NewBeverageView>(admin, "/admin/beverages/new");
/** The recipe file page, at the address its last step answered with. */
export const recipeFile = (admin: Admin, path = "/admin/beverages/from-file") =>
  read<RecipeFileView>(admin, path);
export const calibration = (admin: Admin) =>
  read<CalibrationView>(admin, "/admin/beverages/calibration");
/** A taste page or a saved tasting, by address. */
export const taste = (admin: Admin, path: string) => read<TasteView | MovedView>(admin, path);
export const tasteSetup = (admin: Admin, path: string) => read<TasteSetupView>(admin, path);
export const tasteForm = (admin: Admin, path: string) => read<TasteFormView>(admin, path);
export const savedTasting = (admin: Admin, path: string) => read<SavedTastingView>(admin, path);

/** The record that a taste form sends along with the answers. */
export const tasteFields = (view: TasteFormView): Record<string, string> => ({
  ...view.fields,
  style: view.showStyle ? (view.style?.code ?? "") : "",
  order: view.picks.join(","),
});

export async function beverageTab<Tab extends BeverageDetailView["tab"]>(
  admin: Admin,
  id: string,
  tab: Tab,
): Promise<Extract<BeverageDetailView, { tab: Tab }>> {
  return read(admin, `/admin/beverages/${id}${tab === "info" ? "" : `/${tab}`}`);
}
