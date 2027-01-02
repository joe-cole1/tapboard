import { useEffect, useState } from "preact/hooks";
import type {
  PartyPresentationView,
  PartyStartView,
  PartyView,
  TastingHostView,
  TastingScreenView,
  TastingStartView,
} from "../../src/shared/web/admin-parties.ts";
import { JudgingStart } from "./JudgingStart.tsx";
import { isJudgingAddress } from "./navigation.ts";
import { OlderParty, OlderPresentation } from "./OlderParty.tsx";
import { api, PARTIES } from "./party-parts.tsx";
import { StartTasting } from "./StartTasting.tsx";
import { TastingHost } from "./TastingHost.tsx";
import { TastingScreen } from "./TastingScreen.tsx";
import { AdminView, type PageProps } from "./view.tsx";

/** Starting a tasting or a judging session, one of them, and what guests see of it on a screen. */
export function TastingParties(opened: PageProps) {
  // A choice made here is only in the address, also when the page opens again after a lock.
  const [url, setUrl] = useState(location.pathname + location.search);
  useEffect(() => {
    const back = () => setUrl(location.pathname + location.search);
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const choose = (next: string, isStep = false) => {
    if (isStep) history.pushState(null, "", next);
    else history.replaceState(history.state, "", next);
    setUrl(next);
  };
  const page = { ...opened, url, resource: `${api(opened.path)}/view`, isLive: false };
  if (page.path === PARTIES)
    return isJudgingAddress(url) ? (
      <AdminView<PartyStartView> {...page} heading="Start a judging session">
        {(view, bindings) => <JudgingStart view={view} choose={choose} {...bindings} />}
      </AdminView>
    ) : (
      // The steps don't change what there is to choose from.
      <AdminView<TastingStartView> {...page} url={page.path} heading="Start tasting">
        {(view, bindings) => <StartTasting view={view} url={url} choose={choose} {...bindings} />}
      </AdminView>
    );
  if (page.path.endsWith("/presentation"))
    return (
      <AdminView<TastingScreenView | PartyPresentationView> {...page} heading="Big screen">
        {(view, bindings) =>
          view.kind === "tasting" ? (
            <TastingScreen view={view} path={page.path} choose={choose} {...bindings} />
          ) : (
            <OlderPresentation view={view} refresh={bindings.refresh} />
          )
        }
      </AdminView>
    );
  return (
    <AdminView<TastingHostView | PartyView> {...page} heading="Tasting">
      {(view, bindings) =>
        view.kind === "tasting" ? (
          <TastingHost view={view} path={page.path} {...bindings} />
        ) : (
          <OlderParty view={view} path={page.path} {...bindings} />
        )
      }
    </AdminView>
  );
}
