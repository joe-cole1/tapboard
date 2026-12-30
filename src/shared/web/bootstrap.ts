import type { CasualPage, JudgingPage, RecoveryPage } from "./party.ts";
import type { PublicStoryView } from "../story/types.ts";
import type {
  PublicDashboardView,
  PublicDisplayDefaultsView,
  PublicHeaderView,
} from "./dashboard.ts";

export interface Bootstrap<Data> {
  readonly buildId: string;
  readonly livePosition: string;
  readonly workspace: "live" | "simulation";
  readonly data: Data;
}

export type StoryResponse = Omit<PublicStoryView, "history"> & { readonly likes: number };

export interface StoryPageData {
  readonly tapId: string;
  readonly story: StoryResponse | null;
  readonly sharedDisplay: PublicDisplayDefaultsView;
  readonly header: PublicHeaderView;
}

export interface LoginPageData {
  readonly siteName: string;
  readonly next: string | undefined;
  readonly error?: string;
  readonly notice?: string;
}

export type PublicPage =
  | { readonly page: "dashboard"; readonly dashboard: PublicDashboardView }
  | ({ readonly page: "story" } & StoryPageData)
  | ({ readonly page: "login" } & LoginPageData)
  | { readonly page: "party"; readonly party: CasualPage }
  | { readonly page: "judging"; readonly party: JudgingPage }
  | { readonly page: "recovery"; readonly party: RecoveryPage };
