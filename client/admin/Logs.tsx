import type {
  ActivityView,
  RetentionView,
  SessionsView,
} from "../../src/shared/web/admin-system.ts";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  danger,
  Field,
  secondary,
  type FormBindings,
} from "./forms.tsx";
import { ActivityTable, FilterForm, Section, Tabs, Time } from "./parts.tsx";
import { AdminView, HARDWARE, type PageProps } from "./view.tsx";

const LOGS = "/admin/logs";
const API = "/api/admin/logs";
const PARENTS = [HARDWARE, { label: "Activity log", href: LOGS }];

export function Logs(page: PageProps) {
  const isSimulation = page.api.workspace.value === "simulation";
  if (page.path === `${LOGS}/sessions`)
    return (
      <AdminView<SessionsView>
        {...page}
        resource={`${API}/views/sessions`}
        heading="Admin sessions"
        title="Admin sessions · Activity log"
      >
        {(view, bindings) => <Sessions view={view} isSimulation={isSimulation} {...bindings} />}
      </AdminView>
    );
  if (page.path === `${LOGS}/retention`)
    return (
      <AdminView<RetentionView>
        {...page}
        resource={`${API}/views/retention`}
        heading="Retention"
        title="Retention · Activity log"
      >
        {(view, bindings) => <Retention view={view} isSimulation={isSimulation} {...bindings} />}
      </AdminView>
    );
  return (
    <AdminView<ActivityView>
      {...page}
      resource={`${API}/views/activity`}
      heading="Activity log"
      // An older page would move under the reader.
      isLive={!new URLSearchParams(page.url.split("?")[1]).has("cursor")}
    >
      {(view) => <Activity view={view} isSimulation={isSimulation} />}
    </AdminView>
  );
}

function Activity({ view, isSimulation }: { view: ActivityView; isSimulation: boolean }) {
  return (
    <>
      <Breadcrumb title="Activity log" parents={[HARDWARE]} />
      <header class="page-header">
        <h1>Activity log</h1>
        <p>What happened in Tapboard, who is signed in, and how long records are kept.</p>
      </header>
      <Tabs tabs={view.tabs} />
      {isSimulation && <p class="muted">This activity belongs to the saved Simulation.</p>}
      <section aria-label="Entries">
        <FilterForm filter={view.filter} />
        {view.items.length === 0 ? (
          <p class="empty-state">No activity matches this view.</p>
        ) : (
          <ActivityTable caption="Activity log entries" items={view.items} isLinked />
        )}
        <p class="muted">
          50 entries per page. Passwords, keys and typed reasons are never shown here.
        </p>
        <div class="cluster">
          {view.olderHref && (
            <AdminLink class={secondary} href={view.olderHref}>
              Older activity
            </AdminLink>
          )}
          {view.latestHref && (
            <AdminLink class={secondary} href={view.latestHref}>
              Latest activity
            </AdminLink>
          )}
        </div>
      </section>
    </>
  );
}

function Sessions({
  view,
  isSimulation,
  ...bindings
}: FormBindings & { view: SessionsView; isSimulation: boolean }) {
  return (
    <>
      <Breadcrumb title="Admin sessions" parents={PARENTS} />
      <header class="page-header">
        <h1>Admin sessions</h1>
        <p>
          Browsers signed in to Admin. Sign-in times and the PIN are on{" "}
          <AdminLink href="/admin/system">System</AdminLink>.
        </p>
      </header>
      <Tabs tabs={view.tabs} />
      {isSimulation && <p class="muted">Sign-ins are shared with your real setup.</p>}
      <Section
        id="sessions-heading"
        title="Signed-in browsers"
        intro="Up to 100 browsers are shown, this one first."
      >
        <div class="stack stack--loose">
          {view.sessions.map((session) => (
            <article key={session.id} class="card" aria-labelledby={`session-${session.id}`}>
              <h3 id={`session-${session.id}`}>{session.title}</h3>
              <dl class="key-value-list">
                {session.times.map((time) => (
                  <div key={time.term}>
                    <dt>{time.term}</dt>
                    <dd>
                      <Time time={time} />
                    </dd>
                  </div>
                ))}
              </dl>
              <details class="disclosure">
                <summary>
                  {session.isCurrent ? "Sign out this browser" : "Sign out that browser"}
                </summary>
                <ActionForm
                  {...bindings}
                  leaves
                  action={`${API}/sessions/${session.id}/actions/revoke`}
                  fields={{ confirm: "revoke" }}
                  label="Sign out"
                  submitClass={danger}
                />
              </details>
            </article>
          ))}
        </div>
      </Section>
    </>
  );
}

/** Each field's name, label, least and most. Hours can have a fraction. */
const RETENTION = [
  ["activityDays", "Activity log (days)", 1, 3650],
  ["rawSeconds", "Individual readings (hours)", 0.08, 24],
  ["receiptSeconds", "Duplicate checks (hours)", 1, 168],
  ["reconnectSeconds", "Accept late readings for (hours)", 0.01, 24],
  ["hourlyRollupDays", "Hourly averages (days)", 1, 365],
  ["dailyRollupDays", "Daily averages (days)", 1, 3650],
  ["outboxDays", "Finished deliveries (days)", 1, 3650],
] as const;

function Retention({
  view,
  isSimulation,
  ...bindings
}: FormBindings & { view: RetentionView; isSimulation: boolean }) {
  return (
    <>
      <Breadcrumb title="Retention" parents={PARENTS} />
      <header class="page-header">
        <h1>Retention</h1>
        <p>How long Tapboard keeps activity, readings and delivery history.</p>
      </header>
      <Tabs tabs={view.tabs} />
      {isSimulation && <p class="muted">These settings belong to the saved Simulation.</p>}
      <section aria-label="How long to keep records">
        <p>
          Older records are deleted automatically. Kegs, Filled Kegs, pours, maintenance and
          deliveries that are still waiting are never deleted this way.
        </p>
        <ActionForm
          {...bindings}
          action={`${API}/actions/retention`}
          fields={{ updatedAt: view.revision }}
          label="Save"
          submitClass={secondary}
          class="form form--wide"
          autosave
        >
          <div class="auto-grid auto-grid--md">
            {RETENTION.map(([name, label, min, max]) => (
              <Field key={name} label={label}>
                <input
                  type="number"
                  name={name}
                  min={min}
                  max={max}
                  step={label.endsWith("(days)") ? 1 : "any"}
                  defaultValue={view.values[name]}
                  required
                />
              </Field>
            ))}
          </div>
        </ActionForm>
        <p class="muted">
          A device that was offline can send its readings later. Duplicate checks stop such a
          reading from counting twice, so keep them at least as long as individual readings and late
          readings. After individual readings are deleted, each Tap keeps its hourly and daily
          lowest, highest, average and last values.
        </p>
      </section>
    </>
  );
}
