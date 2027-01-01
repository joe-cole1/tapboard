import { render, type VNode } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { LocationProvider, useLocation } from "preact-iso";
import type { AdminPage } from "../../src/shared/web/admin.ts";
import type { Bootstrap } from "../../src/shared/web/bootstrap.ts";
import { AdminClient, interrupted, requestMessage } from "./session.ts";
import { PhoneTag } from "./PhoneTag.tsx";
import { Beverages } from "./Beverages.tsx";
import { Judging, Tastings } from "./Events.tsx";
import { Home } from "./Home.tsx";
import { KegRoom } from "./KegRoom.tsx";
import { MysteryTaps } from "./MysteryTaps.tsx";
import { Taps } from "./Taps.tsx";
import { TapWars } from "./TapWars.tsx";
import { PARTIES } from "./TastingParties.tsx";
import {
  canFrame,
  isAdminPage,
  isJudgingAddress,
  isPresentation,
  opensHere,
  withoutMessage,
} from "./navigation.ts";
import { dropOldSheets } from "./sheet-drafts.ts";
import { AdminProblem } from "./AdminProblem.tsx";
import { AdminLink, primary, secondary } from "./forms.tsx";
import { PinEntry } from "../shared/components/PinEntry.tsx";
import { useOpen, type PageProps } from "./view.tsx";

interface Section {
  path: string;
  label: string;
  /** Whether the section only leads to other pages. */
  isMenu?: true;
  /** Pages of this section, with everything below them. */
  Page?: (props: PageProps) => VNode;
  /** Where those pages are, when that is not below the section itself. */
  pagePath?: string;
  /** The section whose menu item and page of links this one is listed under. */
  parent?: string;
}

/** Loads a section when it is opened, so the console starts without it. */
function lazy(
  label: string,
  load: () => Promise<(props: PageProps) => VNode>,
  /** Whether this document may show the section. Back can lead to one that it may not. */
  mayShow = true,
) {
  return function LazySection(page: PageProps) {
    const [Loaded, setLoaded] = useState<{ Page: (props: PageProps) => VNode }>();
    const [isMissing, setIsMissing] = useState(false);
    useEffect(() => {
      if (!mayShow) location.reload();
      else
        void load()
          .then((Page) => setLoaded({ Page }))
          .catch(() => setIsMissing(true));
    }, []);
    if (Loaded) return <Loaded.Page {...page} />;
    return (
      <>
        <h1>{label}</h1>
        {isMissing ? (
          <AdminProblem
            issue={{ kind: "unavailable", message: `${label} could not be loaded.` }}
            retry={() => location.reload()}
          />
        ) : (
          <p role="status">Loading…</p>
        )}
      </>
    );
  };
}

const EVENTS_PATH = "/admin/sections/events";
const HARDWARE_PATH = "/admin/sections/hardware";

const sections: readonly Section[] = [
  { path: "/admin", label: "Home" },
  { path: "/admin/taps", label: "Taps", Page: Taps },
  { path: "/admin/beverages", label: "Beverages", Page: Beverages },
  { path: "/admin/keg-room", label: "Keg Room", Page: KegRoom },
  { path: EVENTS_PATH, label: "Events", isMenu: true },
  { path: "/admin/tastings", label: "Tastings", parent: EVENTS_PATH, Page: Tastings },
  {
    path: "/admin/judging",
    label: "BJCP Judging",
    parent: EVENTS_PATH,
    // Solo scoresheets keep the address from when judging was part of Tastings.
    pagePath: "/admin/tastings/solo",
    Page: Judging,
  },
  { path: "/admin/tap-wars", label: "Tap Wars", parent: EVENTS_PATH, Page: TapWars },
  { path: "/admin/mystery-taps", label: "Mystery Taps", parent: EVENTS_PATH, Page: MysteryTaps },
  {
    path: "/admin/display",
    label: "Display Studio",
    // The server allows the preview's frame only in a document that was loaded at Display Studio.
    Page: lazy(
      "Display Studio",
      () => import("./DisplayStudio.tsx").then(({ DisplayStudio }) => DisplayStudio),
      canFrame,
    ),
  },
  { path: HARDWARE_PATH, label: "Hardware & Settings", isMenu: true },
  {
    path: "/admin/connections",
    label: "Connections",
    parent: HARDWARE_PATH,
    Page: lazy("Connections", () =>
      import("./Connections.tsx").then(({ Connections }) => Connections),
    ),
  },
  {
    // Kegs are Equipment, and keep the address from when they were part of Keg Room.
    path: "/admin/keg-room/kegs",
    label: "Equipment",
    parent: HARDWARE_PATH,
    pagePath: "/admin/equipment",
    Page: lazy("Equipment", () => import("./Equipment.tsx").then(({ Equipment }) => Equipment)),
  },
  {
    path: "/admin/system",
    label: "System",
    parent: HARDWARE_PATH,
    Page: lazy("System", () => import("./System.tsx").then(({ System }) => System)),
  },
  {
    path: "/admin/logs",
    label: "Activity log",
    parent: HARDWARE_PATH,
    Page: lazy("Activity log", () => import("./Logs.tsx").then(({ Logs }) => Logs)),
  },
  {
    path: "/admin/simulator",
    label: "Sandbox",
    Page: lazy("Simulation", () => import("./Simulator.tsx").then(({ Simulator }) => Simulator)),
  },
];

function sectionOf(path: string, url: string): Section | undefined {
  if (!isAdminPage(path)) return undefined;
  if (path.startsWith(PARTIES))
    return sections.find(
      (section) => section.Page === (isJudgingAddress(url) ? Judging : Tastings),
    );
  return sections.findLast(({ path: own, pagePath }) =>
    [own, pagePath].some((start) => path === start || path.startsWith(`${start}/`)),
  );
}

const childrenOf = (path: string): readonly Section[] =>
  sections.filter(({ parent }) => parent === path);

/** How long a click waits for a save that is on its way. */
const SAVE_WAIT_MS = 3_000;

/**
 * Asks before a link, Back or closing the page drops something typed and not saved. A save on its
 * way can still be refused, so the page is only left once the server has stored it.
 */
function useLeavePrompt(api: AdminClient, url: string) {
  const opened = useRef(url);
  opened.current = url;
  const open = useOpen();
  useLayoutEffect(() => {
    const isAgreed = () => window.confirm("Leave without saving?");
    /** What the last click asked for, while a save is on its way. */
    let next: (() => void) | undefined;
    let isResumed = false;
    const waitForSaves = async () => {
      const isStored = await api.settleSaves(SAVE_WAIT_MS);
      const leave = next;
      next = undefined;
      if (!leave || !(isStored === undefined ? isAgreed() : isStored && !api.hasUnsaved())) return;
      isResumed = true;
      leave();
      isResumed = false;
    };
    const mayLeave = (leave: () => void): boolean => {
      if (isResumed) return true;
      const isWaiting = next !== undefined;
      next = undefined;
      if (api.hasUnsaved()) return isAgreed();
      if (!api.isSaving()) return true;
      next = leave;
      if (!isWaiting) void waitForSaves();
      return false;
    };
    const mayOpen = (href: string): boolean => {
      if (withoutMessage(href) === withoutMessage(opened.current)) return true;
      const { pathname, search, hash } = new URL(href);
      return mayLeave(() => open(pathname + search + hash));
    };
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      const link = event
        .composedPath()
        .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
      // Links that load another document ask through `beforeunload`.
      if (!link?.href || link.target || !opensHere(link.pathname)) return;
      if (link.getAttribute("href")!.startsWith("#") || mayOpen(link.href)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    // A search or a filter opens another page too.
    const submit = (event: SubmitEvent) => {
      const form = event.target as HTMLFormElement;
      if (form.method !== "get" || !form.hasAttribute("action")) return;
      if (mayLeave(() => form.requestSubmit(event.submitter))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const back = (event: PopStateEvent) => {
      if (mayOpen(location.href)) return;
      event.stopImmediatePropagation();
      history.pushState(null, "", withoutMessage(opened.current));
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (api.hasUnsaved() || api.isSaving()) event.preventDefault();
    };
    // These run before the router's own listeners. A click is captured on its way down, but
    // `popstate` runs in the order of registration, so this effect must run only once.
    window.addEventListener("click", click, true);
    window.addEventListener("submit", submit, true);
    window.addEventListener("popstate", back);
    window.addEventListener("beforeunload", unload);
    return () => {
      next = undefined;
      window.removeEventListener("click", click, true);
      window.removeEventListener("submit", submit, true);
      window.removeEventListener("popstate", back);
      window.removeEventListener("beforeunload", unload);
    };
  }, [api]);
}

function PinCurtain({ api }: { api: AdminClient }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    modal.querySelector<HTMLInputElement>('input[name="pin"]')?.focus();
    return () => modal.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      class="admin-pin-curtain"
      aria-labelledby="admin-lock-title"
      onCancel={(event) => event.preventDefault()}
    >
      <div class="card login">
        <h1 id="admin-lock-title">Admin session locked</h1>
        <form
          class="form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const pin = new FormData(form).get("pin");
            if (pending || typeof pin !== "string") return;
            setPending(true);
            setError("");
            void api
              .unlock(pin)
              .catch((failure: unknown) => {
                if (!interrupted(failure)) setError(requestMessage(failure));
                form.reset();
              })
              .finally(() => setPending(false));
          }}
        >
          <PinEntry />
          {error && (
            <p class="error" role="alert">
              {error}
            </p>
          )}
          <button class={primary} type="submit" disabled={pending}>
            Unlock
          </button>
          <a class={secondary} href="/">
            Return to Tapboard
          </a>
        </form>
      </div>
    </dialog>
  );
}

function SectionList({
  items,
  current,
}: {
  items: readonly Section[];
  current: Section | undefined;
}) {
  return (
    <ul>
      {items.map((item) => {
        const children = childrenOf(item.path);
        return (
          <li key={item.path}>
            <AdminLink href={item.path} current={item === current ? "page" : undefined}>
              {item.label}
            </AdminLink>
            {children.length > 0 && <SectionList items={children} current={current} />}
          </li>
        );
      })}
    </ul>
  );
}

function AdminShell({
  api,
  page,
  initialPath,
}: {
  api: AdminClient;
  page: AdminPage;
  initialPath: string;
}) {
  const { path: route, url } = useLocation();
  const path = route.replace(/\/+$/u, "");
  const { siteName } = page;
  const main = useRef<HTMLElement>(null);
  const state = api.state.value;
  const workspace = api.workspace.value;
  const generation = api.generation.value;
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const section = sectionOf(path, url);
  const home = section?.path === "/admin";
  const Page = section?.path === path && section.isMenu ? undefined : section?.Page;
  const isBare = Page !== undefined && isPresentation(path);
  const tag = /^\/(t|k)\/([^/]+)$/u.exec(path);
  const issue = path === initialPath ? page.issue : undefined;
  const title =
    issue?.kind === "unavailable"
      ? "Admin page unavailable"
      : issue
        ? "Page not found"
        : (section?.label ?? (tag?.[1] === "t" ? "Tap tag" : tag ? "Keg tag" : "Page not found"));

  useEffect(() => {
    void api.start();
    const suspend = () => api.stop();
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) void api.start();
    };
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      suspend();
    };
  }, [api]);
  useLayoutEffect(() => {
    // An open page sets its own title, and its effect runs before this one.
    if (state !== "ready" || !Page || issue)
      document.title = `${state === "locked" ? "Admin session locked" : title} · ${siteName}`;
    if (state === "ready") main.current?.focus();
  }, [url, state, siteName, title, Page, issue]);
  // Admin has its own palette. A screen that guests see keeps the public theme.
  useLayoutEffect(() => {
    document.body.classList.toggle("admin-palette", !isBare);
  }, [isBare]);
  useLeavePrompt(api, url);
  useEffect(() => {
    setIsMenuOpen(false);
  }, [generation, url]);
  const openedUrl = useRef(url);
  useEffect(() => {
    if (openedUrl.current === url) return;
    openedUrl.current = url;
    api.navigated();
  }, [api, url]);

  return (
    <>
      <div class={isBare ? undefined : "admin-console"} inert={state === "locked"}>
        {state === "ready" ? (
          <>
            {!isBare && (
              <>
                <header class="admin-console-header">
                  <a class="admin-brand" href="/">
                    {siteName}
                  </a>
                  <button
                    type="button"
                    class="button button--secondary button--touch admin-console-menu"
                    aria-expanded={isMenuOpen}
                    aria-controls="admin-sections"
                    onClick={() => setIsMenuOpen(!isMenuOpen)}
                  >
                    Menu
                  </button>
                  <span data-admin-workspace>{workspace === "live" ? "Live" : "Simulation"}</span>
                  <form
                    method="post"
                    action="/admin/logout"
                    onSubmit={(event) => {
                      const token = api.csrfToken();
                      if (!token) {
                        event.preventDefault();
                        return;
                      }
                      // Set the field before the browser serializes the native form.
                      const field = event.currentTarget.elements.namedItem(
                        "_csrf",
                      ) as HTMLInputElement;
                      field.value = token;
                    }}
                  >
                    <input type="hidden" name="_csrf" />
                    <button type="submit" class={secondary}>
                      Log out
                    </button>
                  </form>
                </header>
                <nav
                  id="admin-sections"
                  class="admin-console-rail"
                  aria-label="Admin sections"
                  data-open={isMenuOpen}
                  onClick={(event) => {
                    if (event.target instanceof HTMLAnchorElement) setIsMenuOpen(false);
                  }}
                >
                  <SectionList
                    items={sections.filter(({ parent }) => parent === undefined)}
                    current={issue ? undefined : section}
                  />
                </nav>
              </>
            )}
            <main
              ref={main}
              id="main-content"
              class={
                isBare
                  ? "party-page party-presentation"
                  : Page
                    ? "admin-console-main admin-page"
                    : "admin-console-main"
              }
              tabIndex={-1}
            >
              {api.offline.value && (
                <p class="notice" role="status">
                  Reconnecting to live updates…
                </p>
              )}
              {api.outdated.value && (
                <div class="notice cluster">
                  <span role="status">
                    Tapboard was updated. Finish here, and the new version loads.
                  </span>
                  <button class={secondary} type="button" onClick={() => location.reload()}>
                    Reload now
                  </button>
                </div>
              )}
              {issue || (!section && !tag) ? (
                <>
                  <h1>{title}</h1>
                  <AdminProblem
                    issue={issue ?? { kind: "not-found" }}
                    retry={issue?.kind === "unavailable" ? () => location.reload() : undefined}
                  />
                </>
              ) : home ? (
                <Home key={`${generation}:${withoutMessage(url)}`} api={api} />
              ) : Page ? (
                <Page
                  key={`${generation}:${withoutMessage(url)}`}
                  api={api}
                  path={path}
                  url={url}
                  siteName={siteName}
                />
              ) : tag ? (
                <PhoneTag
                  key={`${generation}:${withoutMessage(url)}`}
                  api={api}
                  kind={tag[1] === "t" ? "tap" : "keg"}
                  number={tag[2]!}
                  siteName={siteName}
                  change={api.changes.value}
                />
              ) : (
                <>
                  <h1>{title}</h1>
                  <ul class="admin-console-links">
                    {(section ? childrenOf(section.path) : []).map(({ label, path }) => (
                      <li key={path}>
                        <AdminLink class={secondary} href={path}>
                          {label}
                        </AdminLink>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </main>
          </>
        ) : state !== "locked" ? (
          <main id="main-content" class="admin-console-main">
            <h1>Tapboard Admin</h1>
            {state === "unavailable" ? (
              <>
                <p class="error" role="alert">
                  The Admin session could not be checked.
                </p>
                <button class={secondary} type="button" onClick={() => void api.start()}>
                  Try again
                </button>
              </>
            ) : (
              <p role="status">
                {state === "switching" ? "Switching workspace…" : "Checking Admin session…"}
              </p>
            )}
            <a class={secondary} href="/">
              Return to Tapboard
            </a>
          </main>
        ) : null}
      </div>
      {state === "locked" && <PinCurtain api={api} />}
    </>
  );
}

const root = document.getElementById("tapboard-root");
const initial = document.getElementById("tapboard-bootstrap");
if (root?.dataset.area === "admin" && initial?.textContent) {
  const bootstrap = JSON.parse(initial.textContent) as Bootstrap<AdminPage>;
  initial.remove();
  root.replaceChildren();
  const api = new AdminClient(bootstrap);
  dropOldSheets();
  render(
    <LocationProvider scope="/admin">
      <AdminShell
        api={api}
        page={bootstrap.data}
        initialPath={location.pathname.replace(/\/+$/u, "")}
      />
    </LocationProvider>,
    root,
  );
}
