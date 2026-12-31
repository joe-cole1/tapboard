import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import type { Fact, SystemView } from "../../src/shared/web/admin-system.ts";
import { Choice } from "../shared/components/Choice.tsx";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Section, Time } from "./parts.tsx";
import { AdminView, HARDWARE, type PageProps } from "./view.tsx";

const ACTIONS = "/api/admin/system/actions";

export function System(page: PageProps) {
  return (
    <AdminView<SystemView> {...page} resource="/api/admin/system/view" heading="System">
      {(view, bindings) => (
        <Settings
          view={view}
          isSimulation={page.api.workspace.value === "simulation"}
          {...bindings}
        />
      )}
    </AdminView>
  );
}

/** One group of settings. Each is a record of its own, with its own chain of saved revisions. */
function Saved({
  name,
  revision,
  label,
  fields,
  children,
  ...bindings
}: Omit<FormBindings, "revision"> & {
  name: string;
  revision: string | number;
  label: string;
  fields?: Record<string, string>;
  children: ComponentChildren;
}) {
  const saves = useRef<FormBindings["revision"]["current"]>(undefined);
  return (
    <ActionForm
      {...bindings}
      revision={saves}
      action={`${ACTIONS}/${name}`}
      fields={{ ...fields, updatedAt: String(revision) }}
      label={label}
      submitClass={secondary}
      class="form form--wide"
      autosave
    >
      {children}
    </ActionForm>
  );
}

function Facts({ facts, children }: { facts: readonly Fact[]; children?: ComponentChildren }) {
  return (
    <dl class="key-value-list">
      {facts.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      {children}
    </dl>
  );
}

function Minutes({ name, label, value }: { name: string; label: string; value: string }) {
  return (
    <Field label={label}>
      <input
        type="number"
        name={name}
        min="1"
        max="525600"
        step="any"
        defaultValue={value}
        required
      />
    </Field>
  );
}

function Pin({ name, label, use }: { name: string; label: string; use: "current" | "new" }) {
  return (
    <Field label={label}>
      <input
        type="password"
        name={name}
        inputMode="numeric"
        pattern="[0-9]{4}"
        minLength={4}
        maxLength={4}
        autoComplete={`${use}-password`}
        required
      />
    </Field>
  );
}

function Settings({
  view,
  isSimulation,
  revision: pageRevision,
  ...page
}: FormBindings & { view: SystemView; isSimulation: boolean }) {
  const { calculation, tasting, guestRetention, units, sessions } = view;
  return (
    <>
      <Breadcrumb title="System" parents={[HARDWARE]} />
      <header class="page-header">
        <h1>System</h1>
        <p>Status, default values, units and sign-in.</p>
      </header>
      {isSimulation && (
        <p class="muted">
          These settings and numbers belong to the Simulation. Sign-in is shared with your real
          taproom.
        </p>
      )}
      <Section
        id="system-status"
        title="System status"
        badge={view.badge}
        actions={[{ label: "Connections", href: "/admin/connections" }]}
      >
        <Facts facts={view.status} />
        <p class="muted">
          Your taproom and its displays keep working when an integration is disconnected.
        </p>
      </Section>
      <Section id="system-records" title="Stored records">
        <Facts facts={view.records}>
          <div>
            <dt>Last cleanup time</dt>
            <dd>{view.lastCleanup ? <Time time={view.lastCleanup} /> : "—"}</dd>
          </div>
        </Facts>
        <p class="muted">
          Choose how long to keep these in{" "}
          <AdminLink href="/admin/logs/retention">Activity log › Retention</AdminLink>.
        </p>
      </Section>
      <Section id="system-calculation" title="Default values">
        <p>
          Tapboard uses the final gravity for a beverage that has none, and the serving size to
          count the servings left. Recorded pours stay as they are.
        </p>
        <Saved
          {...page}
          name="calculation"
          revision={calculation.revision}
          fields={{ units: calculation.units }}
          label="Save default values"
        >
          <div class="auto-grid auto-grid--md">
            <Field label="Final gravity">
              <input
                type="number"
                name="fallbackFg"
                min="0.5"
                max="2"
                step="any"
                defaultValue={calculation.fallbackFg}
                required
              />
            </Field>
            <Field label={`Default serving size (${calculation.servingUnit})`}>
              <input
                type="number"
                name="servingSizeMl"
                min="0.01"
                step="any"
                defaultValue={calculation.servingSize}
                required
              />
            </Field>
          </div>
        </Saved>
        <p class="muted">
          Health rules and pour detection are on each Tap's page in{" "}
          <AdminLink href="/admin/taps">Taps</AdminLink>.
        </p>
      </Section>
      <Section
        id="system-tasting"
        title="Tasting defaults"
        intro="Starting switch positions when you open the tasting setup screen for a beer."
      >
        <Saved {...page} name="tasting" revision={tasting.revision} label="Save tasting defaults">
          <Toggle name="recipe" checked={tasting.recipe}>
            Show engine predictions by default
          </Toggle>
          <Toggle name="style" checked={tasting.style}>
            Show BJCP style by default
          </Toggle>
        </Saved>
      </Section>
      <Section id="system-guest-retention" title="Tasting party guest access">
        <Saved
          {...page}
          name="guest-retention"
          revision={guestRetention.revision}
          label="Save guest access default"
        >
          <Field
            label="Guest access duration for new parties (days)"
            help="Counted from voting closure. Leave empty to allow access until revoked. A party can override this default."
          >
            <input
              type="number"
              name="days"
              min="1"
              max="36500"
              defaultValue={guestRetention.days}
            />
          </Field>
        </Saved>
      </Section>
      <Section id="units-heading" title="Units and time zone">
        <p>
          Admin and the displays use these units. A display can still choose its own on{" "}
          <AdminLink href="/admin/display/this-display">This display</AdminLink>. Admin dates use
          the time zone. Displays never show it.
        </p>
        <Saved {...page} name="units" revision={units.revision} label="Save units and time zone">
          <Field label="Units">
            <select name="unitSystem">
              <Choice value="us" selected={units.unitSystem === "us"}>
                US customary
              </Choice>
              <Choice value="metric" selected={units.unitSystem === "metric"}>
                Metric
              </Choice>
            </select>
          </Field>
          <Toggle name="showServingTemperature" checked={units.showServingTemperature}>
            Show serving temperature on displays
          </Toggle>
          <Field label="Time zone">
            <select name="timeZone">
              {units.timeZones.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.options.map(({ value, label, selected }) => (
                    <Choice key={value} value={value} selected={selected}>
                      {label}
                    </Choice>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
        </Saved>
      </Section>
      <Section id="system-access" title="Sign-in">
        <p>
          Signed-in browsers are listed in{" "}
          <AdminLink href="/admin/logs/sessions">Activity log › Admin sessions</AdminLink>. Tapboard
          sees this browser at {view.browserAddress}.
        </p>
        <h3>How long a sign-in lasts</h3>
        <p>
          Use one minute to one year (525,600 minutes). A shorter time applies right away. A longer
          idle time applies the next time a browser is used, and a longer “in any case” time from
          the next sign-in.
        </p>
        <Saved
          {...page}
          name="session-policy"
          revision={sessions.revision}
          label="Save sign-in times"
        >
          <div class="auto-grid auto-grid--md">
            <Minutes
              name="inactivityMinutes"
              label="Sign out when idle for (minutes)"
              value={sessions.inactivityMinutes}
            />
            <Minutes
              name="absoluteMinutes"
              label="Sign out in any case after (minutes)"
              value={sessions.absoluteMinutes}
            />
          </div>
        </Saved>
        <h3>Change Admin PIN</h3>
        <p>
          Use exactly four digits, 0 to 9. Changing the PIN signs out every browser, including this
          one.
        </p>
        <ActionForm
          {...page}
          revision={pageRevision}
          action={`${ACTIONS}/pin`}
          label="Change PIN and sign out everywhere"
          submitClass={secondary}
          class="form form--wide"
        >
          <div class="auto-grid auto-grid--md">
            <Pin name="currentPin" label="Current PIN" use="current" />
            <Pin name="newPin" label="New PIN" use="new" />
            <Pin name="confirmPin" label="Confirm new PIN" use="new" />
          </div>
        </ActionForm>
      </Section>
    </>
  );
}
