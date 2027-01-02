import type {
  JudgeSheetView,
  JudgingModerationView,
  JudgingSessionView,
  SoloSheetView,
  SoloStartView,
} from "../../src/shared/web/admin-judging.ts";
import type { EventListView, TastingListView } from "../../src/shared/web/admin-events.ts";
import type {
  PartyPresentationView,
  PartyStartView,
  PartyView,
  TastingHostView,
  TastingScreenView,
  TastingStartView,
} from "../../src/shared/web/admin-parties.ts";
import type { TastingPage } from "../../src/shared/web/party.ts";
import type { MysteryTapsView, TapWarsView } from "../../src/shared/web/admin-tap-wars.ts";
import type { adminApp } from "./admin-app.ts";
import { publicBootstrap } from "./public-bootstrap.ts";

type Admin = Pick<Awaited<ReturnType<typeof adminApp>>, "get">;

const PAGES: readonly (readonly [RegExp, (match: RegExpExecArray) => string])[] = [
  [/^\/admin\/(tap-wars|mystery-taps)$/u, ([, page]) => `${page!}/view`],
  [/^\/admin\/(tastings\/solo\/[^/]+)$/u, ([, page]) => `${page!}/view`],
  [
    /^\/admin\/(tasting-parties(?:\/[^/]+(?:\/presentation|\/judging(?:\/(?:exclude|restore|sheet)\/[^/]+)?)?)?)$/u,
    ([, page]) => `${page!}/view`,
  ],
  [/^\/admin\/((?:tastings|judging)(?:\/(?:solo|history))?)$/u, ([, page]) => `${page!}/view`],
];

/** The JSON address that a Preact Events page reads, or null for any other page. */
export function eventsViewPath(path: string): string | null {
  const [pathname, query] = path.split("?");
  for (const [pattern, view] of PAGES) {
    const match = pattern.exec(pathname!);
    if (match) return `/api/admin/${view(match)}${query === undefined ? "" : `?${query}`}`;
  }
  return null;
}

async function read<T>(admin: Admin, path: string): Promise<T> {
  return JSON.parse(await admin.get(eventsViewPath(path)!)) as T;
}

export const tapWars = (admin: Admin, query = "") =>
  read<TapWarsView>(admin, `/admin/tap-wars${query}`);
export const mysteryTaps = (admin: Admin) => read<MysteryTapsView>(admin, "/admin/mystery-taps");
export const eventList = (admin: Admin, path: string) => read<EventListView>(admin, path);
export const tastingList = (admin: Admin, path: string) => read<TastingListView>(admin, path);
export const tastingStart = (admin: Admin) =>
  read<TastingStartView>(admin, "/admin/tasting-parties");
export const judgingStart = (admin: Admin, beverage: string) =>
  read<PartyStartView>(admin, `/admin/tasting-parties?beverage=${beverage}&structured=1`);
/** `path` is the tasting's own address, which each of its beers has. */
export const tastingHost = (admin: Admin, path: string) => read<TastingHostView>(admin, path);
export const tastingScreen = (admin: Admin, path: string, beer?: number) =>
  read<TastingScreenView>(
    admin,
    `${path}/presentation${beer === undefined ? "" : `?beer=${beer}`}`,
  );
/** What a guest's phone gets when it opens `link`. */
export async function guestPage(
  admin: Pick<Awaited<ReturnType<typeof adminApp>>, "request">,
  link: string,
  headers: Record<string, string> = {},
): Promise<TastingPage> {
  const { pathname, search } = new URL(link, "http://127.0.0.1:3000");
  const { data } = publicBootstrap(
    (await admin.request("GET", pathname + search, { headers })).body,
  );
  if (data.page !== "tasting") throw new Error(`This is a ${data.page} page.`);
  return data.party;
}
export const partyPage = (admin: Admin, path: string) => read<PartyView>(admin, path);
export const partyPresentation = (admin: Admin, path: string) =>
  read<PartyPresentationView>(admin, `${path}/presentation`);
/** `path` is the party's own address. */
export const judgingSession = (admin: Admin, path: string, query = "") =>
  read<JudgingSessionView>(admin, `${path}/judging${query}`);
export const judgeSheet = (admin: Admin, path: string, evaluation: string, query = "") =>
  read<JudgeSheetView>(admin, `${path}/judging/sheet/${evaluation}${query}`);
export const moderation = (
  admin: Admin,
  path: string,
  act: "exclude" | "restore",
  evaluation: string,
) => read<JudgingModerationView>(admin, `${path}/judging/${act}/${evaluation}`);
export const soloStart = (admin: Admin, query: string) =>
  read<SoloStartView>(admin, `/admin/tastings/solo/start?${query}`);
export const soloSheet = (admin: Admin, id: string, query = "") =>
  read<SoloSheetView>(admin, `/admin/tastings/solo/${id}${query}`);
