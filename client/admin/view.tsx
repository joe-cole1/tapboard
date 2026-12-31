import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { AdminProblem } from "./AdminProblem.tsx";
import type { ActionReply, FormBindings } from "./forms.tsx";
import { isAdminPage, withoutMessage } from "./navigation.ts";
import { AdminRequestError, interrupted, requestMessage, type AdminClient } from "./session.ts";

/** What every page of a section gets from the shell. */
export interface PageProps {
  api: AdminClient;
  path: string;
  url: string;
  siteName: string;
}

/**
 * What the last action said, from the address it led to. It leaves the address at once, so
 * loading the page again does not say it twice.
 */
export function Messages() {
  const [{ notice, error }] = useState(() => {
    const query = new URLSearchParams(location.search);
    return { notice: query.get("notice"), error: query.get("error") };
  });
  useEffect(() => {
    if (notice !== null || error !== null)
      history.replaceState(history.state, "", withoutMessage(location.href) + location.hash);
  }, []);
  return (
    <>
      {notice && (
        <p class="notice" role="status">
          {notice.slice(0, 240)}
        </p>
      )}
      {error && (
        <p class="error" role="alert">
          {error.slice(0, 240)}
        </p>
      )}
    </>
  );
}

/** One Admin page: reads its data, reads it again when it changes, and says when it can't. */
export function AdminView<View extends object>({
  api,
  path,
  url,
  siteName,
  resource,
  heading,
  title = heading,
  isLive = true,
  children,
}: PageProps & {
  resource: string;
  heading: string;
  /** Names the document until the data brings its own `documentTitle`. */
  title?: string;
  /** A page that follows changes made elsewhere. */
  isLive?: boolean;
  children: (view: View, bindings: FormBindings) => ComponentChildren;
}) {
  const { route } = useLocation();
  const [view, setView] = useState<View>();
  const [failure, setFailure] = useState<unknown>();
  const [reads, setReads] = useState(0);
  const change = isLive ? api.overviewChanges.value + api.changes.value : 0;
  const query = withoutMessage(url).split("?")[1];
  const address = resource + (query === undefined ? "" : "?" + query);
  const documentTitle = (view as { documentTitle?: string } | undefined)?.documentTitle ?? title;

  useLayoutEffect(() => {
    document.title = `${documentTitle} · ${siteName}`;
  }, [documentTitle, siteName]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        void api
          .get<View>(address, controller.signal)
          .then((result) => {
            setView(result);
            setFailure(undefined);
          })
          .catch((error: unknown) => {
            if (!interrupted(error)) setFailure(error);
          });
      },
      view === undefined || reads > 0 ? 0 : 250,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, address, change, reads]);

  const refresh = () => setReads((count) => count + 1);
  function saved(reply: ActionReply) {
    if (reply.path === path || reply.path === withoutMessage(url)) {
      refresh();
      return;
    }
    const destination = new URL(reply.path, location.origin);
    const message = reply.error ?? reply.notice;
    if (message) destination.searchParams.set(reply.error ? "error" : "notice", message);
    const next = destination.pathname + destination.search;
    if (isAdminPage(destination.pathname) || /^\/[tk]\/\d+$/u.test(destination.pathname))
      route(next);
    else location.assign(next);
  }

  const revision = useRef<FormBindings["revision"]["current"]>(undefined);
  const isGone = failure instanceof AdminRequestError && failure.status === 404;
  if (view === undefined || isGone) {
    if (!failure)
      return (
        <>
          <h1>{heading}</h1>
          <p role="status">Loading…</p>
        </>
      );
    return (
      <>
        <h1>{isGone ? "Page not found" : "Admin page unavailable"}</h1>
        <AdminProblem
          issue={
            isGone
              ? { kind: "not-found" }
              : { kind: "unavailable", message: requestMessage(failure) }
          }
          retry={refresh}
        />
      </>
    );
  }
  return (
    <>
      <Messages />
      {failure && (
        <p class="warning" role="status">
          {requestMessage(failure)}
        </p>
      )}
      {children(view, { api, saved, revision, refresh })}
    </>
  );
}
