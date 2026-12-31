import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import type {
  NewTapView,
  TapDetailView,
  TapListView,
  TapScaleView,
  TapSwapView,
} from "../../src/shared/web/admin-taps.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
import { AdminProblem } from "./AdminProblem.tsx";
import {
  ActionForm,
  Badge,
  primary,
  secondary,
  TapBreadcrumb,
  TapLink,
  TapSetupFields,
  Toggle,
  type FormBindings,
  type TapActionReply,
} from "./TapForms.tsx";
import { TapDetail } from "./TapDetail.tsx";
import { TapScale } from "./TapScale.tsx";
import { AdminRequestError, interrupted, requestMessage, type AdminClient } from "./session.ts";
import { isTapPage } from "./tap-navigation.ts";

const LIST = "/admin/taps";
const API = "/api/admin/taps";

export function Taps({
  api,
  path,
  url,
  siteName,
}: {
  api: AdminClient;
  path: string;
  url: string;
  siteName: string;
}) {
  const { route } = useLocation();
  const [, , , id, tab] = path.split("/");
  const mode = !id
    ? "list"
    : id === "new" && !tab
      ? "new"
      : tab === "swap"
        ? "swap"
        : tab === "scale"
          ? "scale"
          : "detail";
  const query = new URL(url, location.origin).searchParams;
  const [view, setView] = useState<
    TapListView | NewTapView | TapDetailView | TapScaleView | TapSwapView
  >();
  const [failure, setFailure] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const change =
    mode === "new" || mode === "scale" ? 0 : api.overviewChanges.value + api.changes.value;
  const resource =
    mode === "list" || mode === "new"
      ? `${API}/views/${mode}`
      : mode === "detail"
        ? `${API}/${id}/view${tab ? "/" + tab : ""}`
        : `${API}/${id}/${mode}`;
  const heading = mode === "new" ? "Add Tap" : mode === "scale" ? "Check the scale" : "Taps";
  const title =
    view && "documentTitle" in view
      ? view.documentTitle
      : mode === "new"
        ? "Add Tap · Taps"
        : heading;

  useLayoutEffect(() => {
    document.title = `${title} · ${siteName}`;
  }, [title, siteName]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        void api
          .get<typeof view>(
            resource + (query.size ? "?" + query.toString() : ""),
            controller.signal,
          )
          .then((result) => {
            setView(result);
            setFailure(undefined);
          })
          .catch((error: unknown) => {
            if (!interrupted(error)) setFailure(error);
          });
      },
      view === undefined || refresh > 0 ? 0 : 250,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, url, resource, change, refresh]);

  function saved(reply: TapActionReply) {
    if (reply.path === path || reply.path === url) {
      setRefresh((count) => count + 1);
      return;
    }
    const destination = new URL(reply.path, location.origin);
    const message = reply.error ?? reply.notice;
    if (message) destination.searchParams.set(reply.error ? "error" : "notice", message);
    if (isTapPage(destination.pathname) || /^\/t\/\d+$/u.test(destination.pathname))
      route(destination.pathname + destination.search);
    else location.assign(destination.pathname + destination.search);
  }

  const revision = useRef<FormBindings["revision"]["current"]>(undefined);
  const bindings = {
    api,
    saved,
    revision,
    refresh: () => setRefresh((count) => count + 1),
  };
  if (view === undefined || (failure instanceof AdminRequestError && failure.status === 404)) {
    if (!failure)
      return (
        <>
          <h1>{heading}</h1>
          <p role="status">Loading…</p>
        </>
      );
    return (
      <>
        <h1>
          {failure instanceof AdminRequestError && failure.status === 404
            ? "Page not found"
            : "Tap page unavailable"}
        </h1>
        <AdminProblem
          issue={
            failure instanceof AdminRequestError && failure.status === 404
              ? { kind: "not-found" }
              : { kind: "unavailable", message: requestMessage(failure) }
          }
          retry={() => setRefresh((count) => count + 1)}
        />
      </>
    );
  }

  return (
    <>
      {query.get("notice") && (
        <p class="notice" role="status">
          {query.get("notice")?.slice(0, 240)}
        </p>
      )}
      {query.get("error") && (
        <p class="error" role="alert">
          {query.get("error")?.slice(0, 240)}
        </p>
      )}
      {failure && (
        <p class="warning" role="status">
          {requestMessage(failure)}
        </p>
      )}
      {mode === "list" ? (
        <TapList view={view as TapListView} />
      ) : mode === "new" ? (
        <NewTap view={view as NewTapView} {...bindings} />
      ) : mode === "swap" ? (
        <TapSwap view={view as TapSwapView} action={resource} {...bindings} />
      ) : mode === "scale" ? (
        <TapScale view={view as TapScaleView} action={resource} {...bindings} />
      ) : (
        <TapDetail view={view as TapDetailView} {...bindings} />
      )}
    </>
  );
}

function TapList({ view }: { view: TapListView }) {
  const { route } = useLocation();
  return (
    <>
      <TapBreadcrumb title="Taps" />
      <header class="page-header">
        <h1 data-tap-view>Taps</h1>
        <p>Every faucet, what it pours and how it is doing.</p>
      </header>
      <div class="header-row">
        <h2>All Taps</h2>
        <TapLink class={primary} href="/admin/taps/new">
          Add Tap
        </TapLink>
      </div>
      <p>
        {view.pagination.total} {view.pagination.total === 1 ? "Tap" : "Taps"}
      </p>
      <form
        class="form filter-form"
        role="search"
        aria-label="Filter Taps"
        method="get"
        action={LIST}
        onSubmit={(event) => {
          event.preventDefault();
          const query = new URLSearchParams();
          for (const [name, value] of new FormData(event.currentTarget)) {
            if (typeof value === "string" && value && !(name === "state" && value === "all"))
              query.set(name, value);
          }
          route(query.size ? LIST + "?" + query.toString() : LIST);
        }}
      >
        <label class="field">
          Search{" "}
          <input
            type="search"
            name="q"
            maxLength={80}
            defaultValue={view.filter.search?.value}
            placeholder={view.filter.search?.placeholder}
          />
        </label>
        {view.filter.selects.map(({ name, label, options }) => (
          <label class="field" key={name}>
            {label}
            <select name={name}>
              {options.map((option) => (
                <option key={option.value} value={option.value} selected={option.selected}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <div class="filter-form__actions">
          <button class={secondary} type="submit">
            Apply
          </button>
          {view.filter.clearHref && (
            <TapLink class={secondary} href={view.filter.clearHref}>
              Clear
            </TapLink>
          )}
        </div>
      </form>
      {view.taps.length === 0 ? (
        <section class="empty-state">
          <h2>{view.empty.title}</h2>
          <p>{view.empty.text}</p>
        </section>
      ) : (
        <table class="table table--wide table--library" aria-label="Taps">
          <caption class="sr-only">What each Tap pours, and its health</caption>
          <thead>
            <tr>
              {["Tap", "Beverage", "Remaining", "Health", "Status", "Action"].map((heading) => (
                <th scope="col" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.taps.map((tap) => {
              const href = `${LIST}/${encodeURIComponent(tap.id)}`;
              const name = `Tap ${tap.tapNumber}${tap.name ? " — " + tap.name : ""}`;
              return (
                <tr key={tap.id} data-tap-id={tap.id}>
                  <th scope="row">
                    <div class="library-cell">
                      <div class="library-cell__preview">
                        {tap.vessel && (
                          <VesselSvg
                            graphic={tap.vessel.graphic}
                            color={tap.vessel.displayColor}
                            label={tap.vessel.accessibleLabel}
                            fillPercent={tap.vessel.fillPercent}
                          />
                        )}
                      </div>
                      <a class="library-cell__name" href={href}>
                        {name}
                      </a>
                    </div>
                  </th>
                  <td data-label="Beverage">
                    {tap.assignment ? (
                      <>
                        <TapLink href={`/admin/keg-room/fills/${tap.assignment.fillId}`}>
                          {tap.assignmentLabel}
                        </TapLink>
                        {tap.assignment.kegId && (
                          <span class="muted">
                            {" "}
                            ·{" "}
                            <TapLink href={`/admin/keg-room/kegs/${tap.assignment.kegId}`}>
                              {tap.kegLabel}
                            </TapLink>
                          </span>
                        )}
                      </>
                    ) : (
                      "Empty"
                    )}
                    {tap.tastingReminder && (
                      <>
                        <br />
                        <small class="muted">{tap.tastingReminder}</small>
                      </>
                    )}
                  </td>
                  <td data-label="Remaining">{tap.remaining}</td>
                  <td data-label="Health">
                    <Badge badge={tap.healthBadge} />
                  </td>
                  <td data-label="Status">
                    <Badge badge={tap.statusBadge} />
                  </td>
                  <td>
                    <a class={secondary} href={href}>
                      Open<span class="sr-only"> {name}</span>
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {view.pagination.pageCount > 1 && (
        <nav class="pagination" aria-label="Tap pages">
          {view.pagination.previousHref && (
            <TapLink class={secondary} href={view.pagination.previousHref}>
              Previous
            </TapLink>
          )}
          <span>
            Page {view.pagination.page} of {view.pagination.pageCount}
          </span>
          {view.pagination.nextHref && (
            <TapLink class={secondary} href={view.pagination.nextHref}>
              Next
            </TapLink>
          )}
        </nav>
      )}
    </>
  );
}

function NewTap({ view, ...bindings }: FormBindings & { view: NewTapView }) {
  return (
    <>
      <TapBreadcrumb title="Add Tap" parents={[{ label: "Taps", href: LIST }]} />
      <h1 data-tap-view>Add Tap</h1>
      <p>Name the Tap now. You can put a Filled Keg on it and connect its scale afterward.</p>
      <div class="header-row">
        <h2>Tap details</h2>
      </div>
      <ActionForm
        {...bindings}
        action={`${API}/actions/create`}
        label="Add Tap"
        after={
          <TapLink class={secondary} href={LIST}>
            Cancel
          </TapLink>
        }
      >
        <TapSetupFields units={view.units} number={view.suggestedNumber} enabled isNew />
      </ActionForm>
    </>
  );
}

function TapSwap({
  view,
  action,
  ...bindings
}: FormBindings & { view: TapSwapView; action: string }) {
  const { current, waiting, tap } = view;
  return (
    <>
      <TapBreadcrumb
        title={current ? "Swap the keg" : "Put a keg on"}
        parents={[{ label: "Taps", href: LIST }, ...view.breadcrumbParents]}
      />
      <h1 data-tap-view>{view.documentTitle}</h1>
      {tap.retired ? (
        <p>
          This Tap was retired. <TapLink href={LIST}>All Taps</TapLink>
        </p>
      ) : !current && waiting.length === 0 ? (
        <section class="empty-state">
          <h2>No keg is ready</h2>
          <p>Fill a keg first.</p>
          <TapLink class={primary} href="/admin/keg-room/fills/new">
            Add Filled Keg
          </TapLink>
        </section>
      ) : (
        <ActionForm
          {...bindings}
          action={action}
          label={current ? "Swap" : "Put it on"}
          fields={{ current: current?.id ?? "", ...(current ? { confirmKick: "true" } : {}) }}
          confirm={
            current
              ? `Kick ${current.label}?${current.left ? ` It still has about ${current.left} left.` : ""} This can't be undone.`
              : undefined
          }
          after={
            <TapLink class={secondary} href={tap.back}>
              Cancel
            </TapLink>
          }
        >
          {current && (
            <>
              <h2>Coming off</h2>
              <p>
                <strong>{current.label}</strong> gets kicked and counts as empty for good.
              </p>
              {current.left && (
                <p class="warning">
                  <strong>About {current.left} is left.</strong> To keep this keg,{" "}
                  <TapLink href={current.takeOffHref}>take it off the Tap</TapLink> instead.
                </p>
              )}
              <p class="muted">
                Its empty weight can be measured while it still stands on the scale.{" "}
                <TapLink href={current.weighHref}>Weigh it first</TapLink>.
              </p>
            </>
          )}
          <Toggle name="lineCleaned">I cleaned the line</Toggle>
          <fieldset class="fieldset">
            <legend>Going on</legend>
            {waiting.map((fill) => (
              <label class="choice" key={fill.id}>
                <input
                  type="radio"
                  name="next"
                  value={fill.id}
                  defaultChecked={fill.chosen}
                  required
                />{" "}
                {fill.label}
                {fill.onDeck && <span class="muted"> · On Deck</span>}
              </label>
            ))}
            {current && (
              <label class="choice">
                <input
                  type="radio"
                  name="next"
                  value="none"
                  defaultChecked={waiting.length === 0}
                  required
                />{" "}
                Leave the Tap empty
              </label>
            )}
          </fieldset>
          {waiting.length > 0 && <Toggle name="mystery">Make it a Mystery Tap</Toggle>}
        </ActionForm>
      )}
    </>
  );
}
