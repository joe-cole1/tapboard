import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { AdminProblem } from "./AdminProblem.tsx";
import type { ActionReply, FormBindings } from "./forms.tsx";
import { opensHere, withoutMessage } from "./navigation.ts";
import { AdminRequestError, interrupted, requestMessage, type AdminClient } from "./session.ts";

export const EVENTS = { label: "Events", href: "/admin/sections/events" };
export const HARDWARE = { label: "Hardware & Settings", href: "/admin/sections/hardware" };

/** Opens an address in the console, or as a document of its own when this document can't show it. */
export function useOpen(): (address: string, isReplaced?: boolean) => void {
  const { route } = useLocation();
  return (address, isReplaced = false) => {
    const { pathname } = new URL(address, location.origin);
    if (opensHere(pathname) || /^\/[tk]\/\d+$/u.test(pathname)) route(address, isReplaced);
    else if (isReplaced) location.replace(address);
    else location.assign(address);
  };
}

/** Runs every five seconds while the page is on screen, and as soon as it is again. */
export function useWhileShown(run: () => void): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const isDue = () => {
      if (!document.hidden) latest.current();
    };
    const timer = window.setInterval(isDue, 5000);
    document.addEventListener("visibilitychange", isDue);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", isDue);
    };
  }, []);
}

/** What every page of a section gets from the shell. */
export interface PageProps {
  api: AdminClient;
  path: string;
  url: string;
  siteName: string;
}

/**
 * What the last action said, from the page itself or from the address it led to. It leaves the
 * address at once, so loading the page again does not say it twice.
 */
export function Messages({ reply }: { reply?: ActionReply | undefined }) {
  const [arrived] = useState(() => {
    const query = new URLSearchParams(location.search);
    return { notice: query.get("notice"), error: query.get("error") };
  });
  const { notice, error } = reply ?? arrived;
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (arrived.notice !== null || arrived.error !== null)
      history.replaceState(history.state, "", withoutMessage(location.href) + location.hash);
  }, []);
  // The button that was pressed left the page, so the focus moves to what it did.
  useEffect(() => {
    if (reply) message.current?.focus();
  }, [reply]);
  return (
    <>
      {notice && (
        <p ref={message} class="notice" role="status" tabIndex={-1}>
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
  follows,
  children,
}: PageProps & {
  resource: string;
  heading: string;
  /** Names the document until the data brings its own `documentTitle`. */
  title?: string;
  /** A page that follows changes made elsewhere. */
  isLive?: boolean;
  /** Changes that only this page shows. */
  follows?: { readonly value: number };
  children: (view: View, bindings: FormBindings) => ComponentChildren;
}) {
  const open = useOpen();
  const [view, setView] = useState<View>();
  const [failure, setFailure] = useState<unknown>();
  const [reads, setReads] = useState(0);
  const [reply, setReply] = useState<ActionReply>();
  const change = isLive ? api.overviewChanges.value + api.changes.value + (follows?.value ?? 0) : 0;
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
          .get<View | { moved: string }>(address, controller.signal)
          .then((result) => {
            if ("moved" in result) {
              open(result.moved, true);
              return;
            }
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

  // The browser looks for the address's section before this page has any.
  const isShown = view !== undefined;
  useEffect(() => {
    if (isShown && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [isShown]);

  const refresh = () => setReads((count) => count + 1);
  const isHere = ({ path: next }: ActionReply) => next === path || next === withoutMessage(url);
  function done(result: ActionReply) {
    if (isHere(result)) setReply(result);
    saved(result);
  }
  function saved(reply: ActionReply) {
    if (isHere(reply)) {
      refresh();
      return;
    }
    const destination = new URL(reply.path, location.origin);
    const message = reply.error ?? reply.notice;
    if (message) destination.searchParams.set(reply.error ? "error" : "notice", message);
    open(destination.pathname + destination.search);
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
      <Messages reply={reply} />
      {failure && (
        <p class="warning" role="status">
          {requestMessage(failure)}
        </p>
      )}
      {children(view, { api, saved, done, revision, refresh })}
    </>
  );
}
