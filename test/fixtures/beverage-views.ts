import type {
  BeverageDetailView,
  BeverageListView,
  CalibrationView,
  MovedView,
  NewBeverageView,
  RecipeFileView,
  SavedTastingView,
  TasteView,
} from "../../src/shared/web/admin-beverages.ts";
import type { adminApp } from "./admin-app.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;
type ActingAdmin = Pick<Awaited<ReturnType<typeof adminApp>>, "get" | "post">;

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
export const tasteForm = (admin: Admin, path: string) => read<TasteView>(admin, path);
export const savedTasting = (admin: Admin, path: string) => read<SavedTastingView>(admin, path);

/** The solo page of a beverage after its host set the switches, each of them off by default. */
export async function soloForm(
  admin: ActingAdmin,
  root: string,
  { recipe = false, style = false, isPublic = true, tap = 0 } = {},
): Promise<TasteView> {
  await admin.post(`${root}/taste/settings`, {
    predictions: recipe ? "1" : "0",
    bjcp: style ? "1" : "0",
    public: isPublic ? "1" : "0",
  });
  return tasteForm(admin, `${root}/taste${tap ? `?tap=${tap}` : ""}`);
}

/** What a solo page sends along with the answers. */
export const tasteFields = (view: TasteView): Record<string, string> => ({
  ...view.fields,
  style: view.style?.code ?? "",
  order: view.form.picks.join(","),
  ...(view.editing
    ? {}
    : {
        public: view.settings.public ? "1" : "0",
        hinted: view.settings.predictions ? "1" : "0",
      }),
});

/** What the page of `v3.0.0` sent with hints on: the estimates, and what the last tasting said. */
export const olderTasteFields = (
  view: TasteView,
  last?: { id: string; updatedAt: string; stops: Record<string, number>; words: readonly string[] },
): Record<string, string> => ({
  ...view.fields,
  hidden: "0",
  style: "",
  public: "1",
  initial: last?.words.join(",") ?? "",
  order: last?.words.join(",") ?? "",
  prefillId: last?.id ?? "",
  prefillRevision: last?.updatedAt ?? "",
  ...Object.fromEntries(
    view.form.bars.flatMap(({ key, shown }) =>
      shown == null ? [] : [[`shown_${key}`, String(shown)]],
    ),
  ),
  ...Object.fromEntries(
    Object.entries(last?.stops ?? {}).map(([key, stop]) => [`initial_${key}`, String(stop)]),
  ),
});

export async function beverageTab<Tab extends BeverageDetailView["tab"]>(
  admin: Admin,
  id: string,
  tab: Tab,
): Promise<Extract<BeverageDetailView, { tab: Tab }>> {
  return read(admin, `/admin/beverages/${id}${tab === "info" ? "" : `/${tab}`}`);
}
