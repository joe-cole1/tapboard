import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { LocationProvider, useLocation } from "preact-iso";
import type { AdminPage } from "../../src/shared/web/admin.ts";
import type { Bootstrap } from "../../src/shared/web/bootstrap.ts";
import { AdminClient, interrupted, requestMessage } from "./session.ts";
import { PhoneTag } from "./PhoneTag.tsx";
import { Home } from "./Home.tsx";
import { Taps } from "./Taps.tsx";
import { isTapPage, tapLinkTarget } from "./tap-navigation.ts";
import { AdminProblem } from "./AdminProblem.tsx";

const sections = [
  { path: "/admin", label: "Home", links: [] },
  { path: "/admin/sections/taps", label: "Taps", links: [["Manage taps", "/admin/taps"]] },
  {
    path: "/admin/sections/beers",
    label: "Beers & Pipeline",
    links: [
      ["Beverages", "/admin/beverages"],
      ["Keg Room", "/admin/keg-room"],
    ],
  },
  {
    path: "/admin/sections/events",
    label: "Events",
    links: [
      ["Activities", "/admin/tastings"],
      ["Tasting Parties", "/admin/tasting-parties"],
      ["Tap Wars", "/admin/tap-wars"],
    ],
  },
  {
    path: "/admin/sections/insights",
    label: "Insights",
    links: [["Tap history and health", "/admin/taps"]],
  },
  {
    path: "/admin/sections/display",
    label: "Display Studio",
    links: [["Display settings", "/admin/display"]],
  },
  {
    path: "/admin/sections/hardware",
    label: "Hardware & Settings",
    links: [
      ["Connections", "/admin/connections"],
      ["Equipment", "/admin/equipment"],
      ["System settings", "/admin/system"],
      ["Activity log", "/admin/logs"],
    ],
  },
  { path: "/admin/sections/sandbox", label: "Sandbox", links: [["Simulator", "/admin/simulator"]] },
] as const;

function PinCurtain({ api }: { api: AdminClient }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [pin, setPin] = useState("");

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.focus();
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
            if (pending) return;
            setPending(true);
            setError("");
            void api
              .unlock(pin)
              .catch((failure: unknown) => {
                if (!interrupted(failure)) setError(requestMessage(failure));
                setPin("");
                input.current?.focus();
              })
              .finally(() => setPending(false));
          }}
        >
          <label for="admin-unlock-pin">Admin PIN</label>
          <input
            ref={input}
            id="admin-unlock-pin"
            value={pin}
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            required
            pattern="[0-9]{4}"
            maxLength={4}
            onInput={(event) =>
              setPin(event.currentTarget.value.replace(/[^0-9]/gu, "").slice(0, 4))
            }
          />
          {error && (
            <p class="error" role="alert">
              {error}
            </p>
          )}
          <button class="button button--primary button--touch" type="submit" disabled={pending}>
            Unlock
          </button>
          <a class="button button--secondary button--touch" href="/">
            Return to Tapboard
          </a>
        </form>
      </div>
    </dialog>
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
  const [error, setError] = useState("");
  const section = sections.find((item) => item.path === path);
  const home = path === "/admin" || path === "/admin/overview";
  const taps = isTapPage(path);
  const tag = /^\/(t|k)\/([^/]+)$/u.exec(path);
  const issue = path === initialPath ? page.issue : undefined;
  const title =
    issue?.kind === "unavailable"
      ? "Admin page unavailable"
      : issue
        ? "Page not found"
        : home
          ? "Home"
          : taps
            ? "Taps"
            : (section?.label ??
              (tag?.[1] === "t" ? "Tap tag" : tag ? "Keg tag" : "Page not found"));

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
    // An open Tap page sets its own title, and its effect runs before this one.
    if (state !== "ready" || !taps)
      document.title = `${state === "locked" ? "Admin session locked" : title} · ${siteName}`;
    if (state === "ready") main.current?.focus();
  }, [url, state, siteName, title, taps]);
  useEffect(() => {
    setError("");
  }, [generation, path]);
  const openedUrl = useRef(url);
  useEffect(() => {
    if (openedUrl.current === url) return;
    openedUrl.current = url;
    api.navigated();
  }, [api, url]);

  return (
    <>
      <div class="admin-console" inert={state === "locked"}>
        {state === "ready" ? (
          <>
            <header class="admin-console-header">
              <a class="admin-brand" href="/">
                {siteName}
              </a>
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
                  const field = event.currentTarget.elements.namedItem("_csrf") as HTMLInputElement;
                  field.value = token;
                }}
              >
                <input type="hidden" name="_csrf" />
                <button type="submit" class="button button--secondary button--touch">
                  Log out
                </button>
              </form>
            </header>
            <nav class="admin-console-rail" aria-label="Admin sections">
              <ul>
                {sections.map(({ path: href, label }) => (
                  <li key={href}>
                    <a
                      href={href}
                      aria-current={
                        !issue &&
                        (href === "/admin"
                          ? home
                          : path === href || (taps && href === "/admin/sections/taps"))
                          ? "page"
                          : undefined
                      }
                    >
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <main
              ref={main}
              id="main-content"
              class={taps ? "admin-console-main admin-page" : "admin-console-main"}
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
                  <button
                    class="button button--secondary button--touch"
                    type="button"
                    onClick={() => location.reload()}
                  >
                    Reload now
                  </button>
                </div>
              )}
              {issue || (!home && !section && !tag && !taps) ? (
                <>
                  <h1>{title}</h1>
                  <AdminProblem
                    issue={issue ?? { kind: "not-found" }}
                    retry={issue?.kind === "unavailable" ? () => location.reload() : undefined}
                  />
                </>
              ) : home ? (
                <Home key={generation} api={api} url={url} />
              ) : taps ? (
                <Taps
                  key={`${generation}:${url}`}
                  api={api}
                  path={path}
                  url={url}
                  siteName={siteName}
                />
              ) : tag ? (
                <PhoneTag
                  key={`${generation}:${url}`}
                  api={api}
                  kind={tag[1] === "t" ? "tap" : "keg"}
                  number={tag[2]!}
                  siteName={siteName}
                  change={api.changes.value}
                />
              ) : (
                <>
                  <h1>{title}</h1>
                  {section && (
                    <ul class="admin-console-links">
                      {section.links.map(([label, href]) => (
                        <li key={href}>
                          <a
                            class="button button--secondary button--touch"
                            href={href}
                            target={tapLinkTarget(href)}
                          >
                            {label}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                  {section?.label === "Sandbox" && (
                    <button
                      class="button button--primary button--touch"
                      type="button"
                      onClick={() => {
                        setError("");
                        void api
                          .switchWorkspace(workspace === "live" ? "simulation" : "live")
                          .catch((failure: unknown) => {
                            if (!interrupted(failure)) setError(requestMessage(failure));
                          });
                      }}
                    >
                      {workspace === "live" ? "Enter Simulation" : "Return to Live"}
                    </button>
                  )}
                  {error && (
                    <p class="error" role="alert">
                      {error}
                    </p>
                  )}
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
                <button
                  class="button button--secondary button--touch"
                  type="button"
                  onClick={() => void api.start()}
                >
                  Try again
                </button>
              </>
            ) : (
              <p role="status">
                {state === "switching" ? "Switching workspace…" : "Checking Admin session…"}
              </p>
            )}
            <a class="button button--secondary button--touch" href="/">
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
