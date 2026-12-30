import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Bootstrap, PublicPage } from "../../src/shared/web/bootstrap.ts";
import type {
  PublicDashboardView,
  PublicDisplayDefaultsView,
  PublicHeaderView,
} from "../../src/shared/web/dashboard.ts";
import type { PublicTapWarView } from "../../src/shared/web/tap-wars.ts";
import { Dashboard, PublicHeader, SimulationBanner } from "./Dashboard.tsx";
import { useDisplay } from "./display.ts";
import { connectPublic, type LiveEventName } from "./live.ts";
import { Login } from "./Login.tsx";
import { postForm, refreshDashboard, requestJson, story } from "./data.ts";
import { Story } from "./Story.tsx";

type Screen = Extract<PublicPage, { page: "dashboard" | "story" }>;
interface Route {
  readonly href: string;
  readonly screen: Screen;
}

async function loadScreen(url: URL, signal: AbortSignal, current: Screen): Promise<Screen> {
  const match = /^\/taps\/([^/]+)\/story\/?$/u.exec(url.pathname);
  if (!match)
    return {
      page: "dashboard",
      dashboard: await requestJson<PublicDashboardView>("/api/public/dashboard", signal),
    };
  const id = decodeURIComponent(match[1]!);
  const shared = current.page === "dashboard" ? current.dashboard : current;
  return {
    page: "story",
    tapId: id,
    story: await story(id, signal),
    sharedDisplay: shared.sharedDisplay,
    header: shared.header,
  };
}

function reload() {
  window.dispatchEvent(new Event("tapboard:reload"));
}

function BoardApp({
  initial,
  bootstrap,
}: {
  readonly initial: Screen;
  readonly bootstrap: Omit<Bootstrap<PublicPage>, "data">;
}) {
  const [route, setRoute] = useState<Route>({ href: location.href, screen: initial });
  const [offline, setOffline] = useState(false);
  const [pourStateKnown, setPourStateKnown] = useState(true);
  const [previewEnabled, setPreviewEnabled] = useState(false);
  const current = useRef(route);
  const focusedRoute = useRef(route.href);
  const navigation = useRef<AbortController | null>(null);
  const loading = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  const screen = route.screen;
  const data = screen.page === "dashboard" ? screen.dashboard : screen;
  const display = useDisplay(data.sharedDisplay);

  function show(next: Route) {
    current.current = next;
    setRoute(next);
  }

  useLayoutEffect(() => {
    document.title =
      screen.page === "dashboard"
        ? data.header.tapboardName
        : (screen.story?.title ?? "Story unavailable") + " · " + data.header.tapboardName;
  }, [screen, data.header.tapboardName]);

  useLayoutEffect(() => {
    if (focusedRoute.current === route.href) return;
    focusedRoute.current = route.href;
    const hash = new URL(route.href).hash;
    if (hash) {
      document.getElementById(hash.slice(1))?.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
    document.getElementById("main-content")?.focus({ preventScroll: true });
  }, [route.href]);

  useEffect(() => {
    stopped.current = false;
    let timer = 0;
    let operator = false;
    const queue = new Map<string, LiveEventName>();
    const refresh = async () => {
      if (stopped.current || loading.current || navigation.current || !queue.size) return;
      const changes = new Map(queue);
      queue.clear();
      const controller = new AbortController();
      loading.current = controller;
      const active = current.current;
      let retryDelay = 100;
      try {
        const screen = active.screen;
        if (screen.page === "story") {
          const resync = changes.has("resync");
          const displayChanged = resync || changes.has("display.updated");
          const [projection, sharedDisplay, header] = await Promise.all([
            resync || changes.has("tap:" + screen.tapId)
              ? story(screen.tapId, controller.signal)
              : screen.story,
            displayChanged
              ? requestJson<PublicDisplayDefaultsView>(
                  "/api/public/dashboard/display",
                  controller.signal,
                )
              : screen.sharedDisplay,
            displayChanged || changes.has("integration_status.updated")
              ? requestJson<PublicHeaderView>("/api/public/dashboard/header", controller.signal)
              : screen.header,
          ]);
          if (current.current.href === active.href && !controller.signal.aborted)
            show({ ...active, screen: { ...screen, story: projection, sharedDisplay, header } });
        } else {
          const patch = await refreshDashboard(screen.dashboard, changes, controller.signal);
          const latest = current.current;
          if (
            latest.href === active.href &&
            latest.screen.page === "dashboard" &&
            !controller.signal.aborted
          ) {
            setPourStateKnown(true);
            show({
              ...latest,
              screen: { page: "dashboard", dashboard: { ...latest.screen.dashboard, ...patch } },
            });
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          // An acknowledged invalidation may be gone from the next replay.
          queue.set("resync", "resync");
          if (changes.has("resync")) {
            setPourStateKnown(false);
            retryDelay = 1500;
          }
        }
      } finally {
        loading.current = null;
        if (queue.size) schedule(retryDelay);
      }
    };
    function schedule(delay = 100) {
      if (!timer && !stopped.current)
        timer = window.setTimeout(() => {
          timer = 0;
          void refresh();
        }, delay);
    }

    const receive = (name: LiveEventName, tapId?: string, target?: string) => {
      const currentScreen = current.current.screen;
      if (
        navigation.current ||
        currentScreen.page === "dashboard" ||
        name === "resync" ||
        name === "display.updated" ||
        name === "integration_status.updated" ||
        (tapId === currentScreen.tapId &&
          (name === "tap.updated" ||
            name === "fill.updated" ||
            (operator && name === "health.updated")))
      ) {
        queue.set(tapId ? "tap:" + tapId : name, name);
        if (tapId && currentScreen.page === "dashboard")
          queue.set("integration_status.updated", "integration_status.updated");
        if (name === "display.updated" && target === "cards" && currentScreen.page === "dashboard")
          queue.set("resync", "resync");
        schedule();
      }
    };

    const capability = new AbortController();
    void fetch("/api/admin/display/access", {
      cache: "no-store",
      signal: capability.signal,
    })
      .then((response) => {
        if (capability.signal.aborted) return;
        operator = response.status === 204;
        setPreviewEnabled(operator);
      })
      .catch(() => undefined);
    const disconnect = connectPublic(bootstrap, receive, setOffline, (workspaceChanged) => {
      stopped.current = true;
      loading.current?.abort();
      navigation.current?.abort();
      if (workspaceChanged) window.location.reload();
      else reload();
    });

    async function navigate(url: URL, push: boolean) {
      navigation.current?.abort();
      loading.current?.abort();
      const controller = new AbortController();
      navigation.current = controller;
      try {
        const next = await loadScreen(url, controller.signal, current.current.screen);
        if (controller.signal.aborted) return;
        if (push) history.pushState(null, "", url);
        if (next.page === "dashboard") setPourStateKnown(true);
        show({ href: url.href, screen: next });
      } catch {
        if (!controller.signal.aborted) location.assign(url);
      } finally {
        if (navigation.current === controller) {
          navigation.current = null;
          if (queue.size) schedule();
        }
      }
    }

    const click = (event: MouseEvent) => {
      if (
        stopped.current ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute("download"))
        return;
      const url = new URL(link.href);
      if (
        url.origin !== location.origin ||
        url.hash ||
        (url.pathname !== "/" && !/^\/taps\/[^/]+\/story\/?$/u.test(url.pathname))
      )
        return;
      event.preventDefault();
      if (url.href !== current.current.href) void navigate(url, true);
    };
    const pop = () => {
      const url = new URL(location.href);
      if (
        url.pathname === new URL(current.current.href).pathname &&
        url.search === new URL(current.current.href).search
      )
        return;
      void navigate(url, false);
    };
    const periodic = window.setInterval(() => {
      if (document.hidden) return;
      const active = current.current.screen;
      if (active.page === "dashboard") receive("resync");
      // A reading can age without another server event.
      else if (operator && active.story) receive("health.updated", active.tapId);
    }, 60_000);
    const pouring = window.setInterval(() => {
      const active = current.current.screen;
      if (active.page === "dashboard" && !document.hidden)
        for (const tap of active.dashboard.taps)
          if (tap.pouring) receive("telemetry.updated", tap.id);
    }, 10_000);
    document.addEventListener("click", click);
    window.addEventListener("popstate", pop);
    return () => {
      stopped.current = true;
      capability.abort();
      disconnect();
      loading.current?.abort();
      navigation.current?.abort();
      window.clearTimeout(timer);
      window.clearInterval(periodic);
      window.clearInterval(pouring);
      document.removeEventListener("click", click);
      window.removeEventListener("popstate", pop);
    };
  }, [bootstrap]);

  const onVote = async (war: PublicTapWarView, side: 1 | 2) => {
    try {
      const response = await postForm(war.votePath, { side: String(side) });
      const result = (await response.json()) as {
        tapWars?: PublicTapWarView | null;
        error?: { message: string };
      };
      const active = current.current;
      if (active.screen.page === "dashboard" && !stopped.current && result.tapWars !== undefined) {
        show({
          ...active,
          screen: {
            page: "dashboard",
            dashboard: { ...active.screen.dashboard, tapWars: result.tapWars },
          },
        });
      }
      return response.ok
        ? "Vote counted!"
        : (result.error?.message ?? "The vote could not be recorded.");
    } catch {
      return "The vote could not be recorded.";
    }
  };

  return (
    <>
      {bootstrap.workspace === "simulation" && <SimulationBanner />}
      <PublicHeader
        header={data.header}
        dashboard={screen.page === "dashboard"}
        offline={offline}
      />
      {screen.page === "dashboard" ? (
        <Dashboard
          data={screen.dashboard}
          display={display}
          onVote={onVote}
          position={bootstrap.livePosition}
          previewEnabled={previewEnabled}
          pourStateKnown={pourStateKnown}
        />
      ) : (
        <Story
          key={screen.tapId}
          data={screen}
          search={new URL(route.href).search}
          operator={previewEnabled}
          position={bootstrap.livePosition}
        />
      )}
    </>
  );
}

const root = document.getElementById("tapboard-root");
const element = document.getElementById("tapboard-bootstrap");
if (root && element?.textContent) {
  const { data, ...bootstrap } = JSON.parse(element.textContent) as Bootstrap<PublicPage>;
  element.remove();
  root.replaceChildren();
  if (data.page === "dashboard" || data.page === "story") {
    render(<BoardApp initial={data} bootstrap={bootstrap} />, root);
  } else {
    // Guest and login forms keep their own document and cookie paths.
    const banner = bootstrap.workspace === "simulation" && <SimulationBanner />;
    if (data.page === "login") {
      render(
        <>
          {banner}
          <Login {...data} />
        </>,
        root,
      );
      document.getElementById("main-content")?.focus();
    } else {
      void import("./Party.tsx")
        .then(({ Party, Judging, Recovery }) => {
          render(
            <>
              {banner}
              {data.page === "party" ? (
                <Party initial={data.party} />
              ) : data.page === "judging" ? (
                <Judging party={data.party} />
              ) : (
                <Recovery party={data.party} />
              )}
            </>,
            root,
          );
          document.getElementById("main-content")?.focus();
          // These same-origin form enhancements also serve the legacy Admin judging and print pages.
          for (const file of data.page === "recovery"
            ? ["judging-party"]
            : data.page === "judging"
              ? ["judging-party", "judging", "tasting-party"]
              : ["tasting-party"]) {
            const script = document.createElement("script");
            script.type = "module";
            script.src = "/assets/js/" + file + ".js";
            document.body.append(script);
          }
        })
        .catch(reload);
    }
  }
}
