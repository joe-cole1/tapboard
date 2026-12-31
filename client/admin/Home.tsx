import { tapLinkTarget } from "./tap-navigation.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type {
  AdminOverview,
  AdminOverviewBadge,
  AdminOverviewCount,
  AdminPageIssue,
} from "../../src/shared/web/admin.ts";
import { AdminProblem } from "./AdminProblem.tsx";
import { AdminRequestError, interrupted, requestMessage, type AdminClient } from "./session.ts";

const healthMessages = {
  empty: "",
  unreported: "No Tap reports its health yet.",
  healthy: "All Taps are healthy.",
  partial: "No Tap needs attention.",
  attention: "",
  unavailable: "Some Tap health reports are unavailable.",
} satisfies Record<AdminOverview["health"], string>;

function Badge({ badge }: { badge: AdminOverviewBadge }) {
  return <span class={badge.tone ? `badge badge--${badge.tone}` : "badge"}>{badge.label}</span>;
}

function Counts({ counts }: { counts: readonly AdminOverviewCount[] }) {
  return (
    <div class="auto-grid auto-grid--xs">
      {counts.map(({ label, value, href }) => (
        <a class="card card--link" href={href} target={tapLinkTarget(href)} key={href}>
          <span class="card__label">{label}</span>
          <strong class="card__value">{value}</strong>
        </a>
      ))}
    </div>
  );
}

function HomeSection({
  id,
  title,
  href,
  link,
  children,
}: {
  id: string;
  title: string;
  href: string;
  link: string;
  children: ComponentChildren;
}) {
  return (
    <section class="admin-home-section" aria-labelledby={id}>
      <div class="header-row">
        <h2 id={id}>{title}</h2>
        <a class="button button--secondary button--touch" href={href} target={tapLinkTarget(href)}>
          {link}
        </a>
      </div>
      {children}
    </section>
  );
}

function Overview({ view }: { view: AdminOverview }) {
  return (
    <>
      {view.attention.length > 0 && (
        <section class="card card--warning admin-home-section" aria-labelledby="attention-heading">
          <h2 id="attention-heading">Needs attention</h2>
          <ul class="attention-list">
            {view.attention.map(({ title, href, badge, checksLabel }) => (
              <li key={href}>
                <Badge badge={badge} />
                <a class="admin-home-row-link" href={href} target={tapLinkTarget(href)}>
                  <strong>{title}</strong>
                </a>
                {checksLabel && <span class="muted">{checksLabel}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {healthMessages[view.health] && (
        <p class="muted" role="status">
          {healthMessages[view.health]}
        </p>
      )}
      <HomeSection id="tap-summary-heading" title="On tap" href="/admin/taps" link="Manage Taps">
        {view.taps.length === 0 ? (
          <div class="empty-state">
            <p>No Taps yet.</p>
            <a class="button button--secondary button--touch" href="/admin/taps/new">
              Add Tap
            </a>
          </div>
        ) : (
          <table class="table" aria-labelledby="tap-summary-heading">
            <thead>
              <tr>
                <th scope="col">Tap</th>
                <th scope="col">Beverage</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {view.taps.map(({ title, href, assignmentLabel, badge }) => (
                <tr key={href}>
                  <th scope="row">
                    <a class="admin-home-row-link" href={href} target={tapLinkTarget(href)}>
                      {title}
                    </a>
                  </th>
                  <td class="table__text" data-label="Beverage">
                    {assignmentLabel}
                  </td>
                  <td data-label="Status">
                    <Badge badge={badge} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </HomeSection>
      <HomeSection
        id="keg-room-heading"
        title="Keg Room"
        href="/admin/keg-room"
        link="Open Keg Room"
      >
        <Counts counts={view.kegRoom} />
      </HomeSection>
      <HomeSection
        id="connectivity-heading"
        title="Connections"
        href="/admin/connections"
        link="Open Connections"
      >
        <p class="status-line">
          <Badge badge={view.connectivity} />
        </p>
        <Counts counts={view.connections} />
      </HomeSection>
    </>
  );
}

export function Home({ api, url }: { api: AdminClient; url: string }) {
  const [view, setView] = useState<AdminOverview>();
  const [issue, setIssue] = useState<AdminPageIssue>();
  const [retried, retry] = useState(0);
  const query = new URL(url, location.origin).searchParams;
  const notice = query.get("notice")?.slice(0, 240);
  const error = query.get("error")?.slice(0, 240);

  useEffect(() => {
    const controller = new AbortController();
    let needRefresh = false;
    let reading = false;
    let timer: number | undefined;

    async function refresh() {
      timer = undefined;
      reading = true;
      needRefresh = false;
      try {
        const overview = await api.get<AdminOverview>("/api/admin/overview", controller.signal);
        if (controller.signal.aborted) return;
        setView(overview);
        setIssue(undefined);
      } catch (failure) {
        if (!controller.signal.aborted && !interrupted(failure)) {
          if (failure instanceof AdminRequestError && failure.status === 404) {
            setView(undefined);
            setIssue({ kind: "not-found" });
          } else {
            setIssue({ kind: "unavailable", message: requestMessage(failure) });
          }
        }
      } finally {
        reading = false;
        if (needRefresh && !controller.signal.aborted) schedule();
      }
    }

    function schedule() {
      needRefresh = true;
      if (!reading && timer === undefined) timer = window.setTimeout(() => void refresh(), 350);
    }

    // The subscription calls back immediately and coalesces a burst into one read.
    const unsubscribe = api.overviewChanges.subscribe(schedule);
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, retried]);

  return (
    <>
      <h1>Home</h1>
      <p>What is on tap, and anything that needs a look.</p>
      {notice && (
        <p class="notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {!view && !issue && <p role="status">Loading Home…</p>}
      {issue && (
        <AdminProblem
          issue={issue}
          hasSnapshot={view !== undefined}
          backToHome={false}
          retry={() => retry(retried + 1)}
        />
      )}
      {view && <Overview view={view} />}
    </>
  );
}
