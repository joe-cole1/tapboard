import { useRef, useState } from "preact/hooks";
import type { TapDetailView, TapIdentityTab } from "../../src/shared/web/admin-taps.ts";
import { TapCard } from "../shared/components/TapCard.tsx";
import {
  ActionForm,
  Badge,
  Choice,
  secondary,
  TapBreadcrumb,
  TapLink,
  TapSetupFields,
  Toggle,
  useTapAction,
  type FormBindings,
} from "./TapForms.tsx";

const TAPS = { label: "Taps", href: "/admin/taps" };

type DetailProps<Tab extends TapDetailView["tab"]> = FormBindings & {
  view: Extract<TapDetailView, { tab: Tab }>;
  base: string;
  action: string;
};

export function TapDetail({ view, ...bindings }: FormBindings & { view: TapDetailView }) {
  const { identity } = view.tap;
  const base = `/admin/taps/${encodeURIComponent(identity.id)}`;
  const action = `/api${base}/actions`;
  const title =
    view.tab === "card"
      ? view.header.title
      : (view.tabs.items.find(({ current }) => current)?.label ?? view.header.title);
  return (
    <>
      <TapBreadcrumb title={title} parents={[TAPS, ...(view.breadcrumbParents ?? [])]} />
      <header class="page-header">
        <h1 data-tap-view>{view.header.title}</h1>
        <Badge badge={view.header.badge} />
      </header>
      <nav class="tabs" aria-label={`${view.tabs.label} pages`}>
        <ul class="tabs__list">
          {view.tabs.items.map((item) => (
            <li key={item.href}>
              <a
                class="tabs__link"
                href={item.href}
                aria-current={item.current ? "page" : undefined}
              >
                {item.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {identity.levelPaused && (
        <p class="warning">
          This Tap's scale is being checked, so its level is paused.{" "}
          <TapLink href={base + "/scale"}>Finish the check</TapLink>.
        </p>
      )}
      {view.tab === "card" ? (
        <CardTab view={view} base={base} action={action} {...bindings} />
      ) : view.tab === "identity" ? (
        <Identity view={view} base={base} action={action} {...bindings} />
      ) : view.tab === "sensors" ? (
        <Sensors view={view} base={base} action={action} {...bindings} />
      ) : view.tab === "maintenance" ? (
        <Maintenance view={view} base={base} action={action} {...bindings} />
      ) : (
        <History view={view} base={base} action={action} {...bindings} />
      )}
    </>
  );
}

function CardTab({ view, base, action, ...bindings }: DetailProps<"card">) {
  const { tap, taste } = view;
  const { assignment, cardMetrics, displayDefaults, identity, publicPreview } = tap;
  const switches = useRef<Record<string, HTMLButtonElement>>({});
  const reset = useRef<string | undefined>(undefined);
  const status = useTapAction({
    ...bindings,
    async saved(reply) {
      await bindings.saved({ ...reply, path: base });
      if (reset.current) switches.current[reset.current]?.focus();
    },
  });
  return (
    <>
      <section aria-labelledby="public-preview-heading">
        <div class="cluster">
          <h2 id="public-preview-heading">Public preview</h2>
          {taste && (
            <TapLink class={secondary} href={taste.href}>
              {taste.label}
            </TapLink>
          )}
        </div>
        <div data-tap-preview>
          {publicPreview && displayDefaults ? (
            <div
              class="display-preview tap-public-preview__frame"
              data-display-preview
              data-preview-theme={displayDefaults.theme}
              data-preview-accent={displayDefaults.accent}
              data-preview-font={displayDefaults.font}
              data-preview-unit-system={displayDefaults.unitSystem}
              data-preview-show-serving-temperature={String(displayDefaults.showServingTemperature)}
            >
              <TapCard tap={publicPreview} display={displayDefaults} />
            </div>
          ) : (
            <p class="muted">
              Guests see no card for this Tap. It needs a Filled Keg and must be shown on the
              display.
            </p>
          )}
        </div>
      </section>
      <section aria-labelledby="public-card-heading">
        <h2 id="public-card-heading">On the public card</h2>
        {cardMetrics.length > 0 ? (
          <>
            <p class="muted">
              Each switch saves at once. A value you change here stops following{" "}
              <TapLink href="/admin/display/shared">Display › Default theme</TapLink> until you
              reset it.
            </p>
            <ul class="tap-card-metrics" aria-labelledby="public-card-heading">
              {cardMetrics.map((metric) => (
                <li class="cluster" key={metric.field}>
                  <button
                    type="button"
                    class="switch"
                    role="switch"
                    aria-checked={metric.shown}
                    aria-disabled={status.pending}
                    ref={(node) => {
                      if (node) switches.current[metric.field] = node;
                    }}
                    onClick={() => {
                      reset.current = undefined;
                      void status.submit(action + "/display", {
                        updatedAt: identity.updatedAt,
                        [metric.field]: metric.shown ? "hide" : "show",
                      });
                    }}
                  >
                    <span class="switch__control" aria-hidden="true" />
                    <span>
                      {metric.label}{" "}
                      <small>{metric.overridden ? "This Tap only" : "Display default"}</small>
                    </span>
                  </button>
                  {metric.overridden && (
                    <button
                      type="button"
                      class={secondary}
                      disabled={status.pending}
                      aria-label={`Reset ${metric.label} to Display default`}
                      onClick={() => {
                        reset.current = metric.field;
                        void status.submit(action + "/display", {
                          updatedAt: identity.updatedAt,
                          [metric.field]: "inherit",
                        });
                      }}
                    >
                      Reset
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {status.error && (
              <p class="error" role="alert">
                {status.error}
              </p>
            )}
            <output id="card-metrics-status" class="autosave-status" aria-live="polite">
              {status.notice ? "Saved" : ""}
            </output>
          </>
        ) : (
          <p class="muted">These settings are unavailable right now.</p>
        )}
      </section>
      <section aria-labelledby="mystery-heading">
        <h2 id="mystery-heading">Mystery Tap</h2>
        {assignment.mystery ? (
          <>
            <p class="muted">
              A Mystery Tap hides the Tap and beverage names. Guests see only the fields you reveal.
            </p>
            <ActionForm
              {...bindings}
              key={assignment.active?.fillId}
              action={action + "/mystery"}
              label="Save Mystery settings"
              submitClass={secondary}
              fields={{ updatedAt: identity.updatedAt, current: assignment.active?.fillId ?? "" }}
              autosave
            >
              <Toggle name="enabled" checked={assignment.mystery.enabled}>
                Mystery Tap
              </Toggle>
              <fieldset class="fieldset">
                <legend>Reveal to guests</legend>
                <div class="auto-grid auto-grid--xs">
                  {assignment.revealSwitches.map((field) => (
                    <Toggle key={field.name} name={field.name} checked={field.checked}>
                      {field.label}
                    </Toggle>
                  ))}
                </div>
              </fieldset>
            </ActionForm>
          </>
        ) : (
          <p class="muted">Put a Filled Keg on this Tap to make it a Mystery Tap.</p>
        )}
      </section>
    </>
  );
}

function KegLink({
  keg,
}: {
  keg: { kegId: string | null; kegNumber: number | null; kegLabel: string | null };
}) {
  return keg.kegId ? (
    <TapLink href={`/admin/keg-room/kegs/${keg.kegId}`}>
      Keg {keg.kegNumber}
      {keg.kegLabel && ` — ${keg.kegLabel}`}
    </TapLink>
  ) : (
    <>—</>
  );
}

function Copy({ value, label = "Copy" }: { value: string; label?: string }) {
  const [notice, setNotice] = useState("");
  if (!navigator.clipboard) return null;
  return (
    <>
      <button
        type="button"
        class={secondary}
        aria-label={label}
        onClick={() =>
          void navigator.clipboard
            .writeText(value)
            .then(() => setNotice("Copied"))
            .catch(() => setNotice("Select the text to copy it."))
        }
      >
        Copy
      </button>
      <output data-copy-status aria-live="polite">
        {notice}
      </output>
    </>
  );
}

function Identity({ view, base, action, ...bindings }: DetailProps<"identity">) {
  const { tap } = view;
  const { assignment, blockers, configuration, identity, lifecycle } = tap;
  const active = assignment.active;
  const fields = { updatedAt: identity.updatedAt, current: active?.fillId ?? "" };
  const lifecycleForm = (method: "retire" | "delete") => {
    const label = method === "retire" ? "Retire Tap" : "Delete Tap";
    if (blockers[method].length > 0) return <Blockers items={blockers[method]} />;
    const form = (
      <ActionForm
        {...bindings}
        action={action + "/" + method}
        fields={fields}
        label={label}
        submitClass="button button--danger button--touch"
      >
        {method === "delete" && (
          <div class="field">
            <div class="confirm-prompt">
              <label for="tap-delete-confirmation">
                Type "<span class="confirm-prompt__value">{identity.confirmationLabel}</span>" to
                confirm
              </label>
              <Copy
                value={identity.confirmationLabel}
                label={`Copy ${identity.confirmationLabel}`}
              />
            </div>
            <input id="tap-delete-confirmation" name="confirmation" autoComplete="off" required />
          </div>
        )}
        <label class="field">
          Reason <input name="reason" maxLength={255} />
        </label>
      </ActionForm>
    );
    return method === "retire" ? (
      <details class="disclosure">
        <summary>{label}</summary>
        {form}
      </details>
    ) : (
      form
    );
  };
  return (
    <>
      <section aria-labelledby="tap-identity-heading">
        <h2 id="tap-identity-heading">Identity</h2>
        <dl class="key-value-list">
          <div>
            <dt>First used</dt>
            <dd>{lifecycle.firstUsedAtLabel}</dd>
          </div>
          <div>
            <dt>Last updated</dt>
            <dd>
              <time dateTime={identity.updatedAt}>{identity.updatedAtLabel}</time>
            </dd>
          </div>
        </dl>
        <ActionForm
          {...bindings}
          action={action + "/update"}
          fields={{ updatedAt: identity.updatedAt }}
          label="Save name"
          tapNameForm
          submitClass={secondary}
          autosave
        >
          <label class="field">
            Tap name <input name="name" maxLength={120} defaultValue={identity.name ?? ""} />
          </label>
        </ActionForm>
        {lifecycle.isRetired ? (
          <p class="muted">
            Retired Taps keep their number and history, so the number can't change.
          </p>
        ) : (
          <ActionForm
            {...bindings}
            action={action + "/update"}
            fields={fields}
            label="Save Tap details"
            submitClass={secondary}
            autosave
            onSuccess={() => {
              const field = document.querySelector<HTMLInputElement>(
                'input[name="acknowledgeTelemetryEndpointImpact"]',
              );
              if (field) field.checked = false;
            }}
          >
            <TapSetupFields
              units={configuration.units}
              configuration={configuration}
              number={identity.tapNumber}
              enabled={lifecycle.enabled}
            />
            <Toggle name="acknowledgeTelemetryEndpointImpact">
              I'll update my devices if I change the number. They send readings to{" "}
              <code class="code-text">/api/v1/telemetry/taps/{"{tapNumber}"}</code>.
            </Toggle>
          </ActionForm>
        )}
      </section>
      <section id="assignment" aria-labelledby="assignment-heading">
        <div class="cluster">
          <h2 id="assignment-heading">Filled Keg</h2>
          {assignment.actions.map((link) => (
            <TapLink key={link.href} class={secondary} href={link.href}>
              {link.label}
            </TapLink>
          ))}
        </div>
        {active ? (
          <>
            <table class="table">
              <caption class="sr-only">The Filled Keg on this Tap</caption>
              <thead>
                <tr>
                  <th scope="col">Detail</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Beverage</th>
                  <td>
                    <TapLink href={`/admin/keg-room/fills/${active.fillId}`}>
                      {active.beverageName}
                    </TapLink>
                  </td>
                </tr>
                <tr>
                  <th scope="row">Keg</th>
                  <td>
                    <KegLink keg={active} />
                  </td>
                </tr>
                <tr>
                  <th scope="row">On tap since</th>
                  <td>{active.assignedAtLabel}</td>
                </tr>
              </tbody>
            </table>
            <div class="tap-assignment-actions">
              {tap.moveTargets.length > 0 && (
                <ActionForm
                  {...bindings}
                  action={action + "/move"}
                  fields={fields}
                  label="Move"
                  class="form tap-assignment-action"
                  submitClass={secondary}
                >
                  <label class="field">
                    Move to another Tap{" "}
                    <select name="targetTapId" required>
                      {tap.moveTargets.map((item) => (
                        <option key={item.id} value={item.id}>
                          Tap {item.tapNumber}
                          {item.name && ` — ${item.name}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p class="muted">The Filled Keg keeps its pours and history.</p>
                </ActionForm>
              )}
              <ActionForm
                {...bindings}
                action={action + "/unassign"}
                fields={fields}
                label="Take off tap"
                class="form tap-assignment-action"
                submitClass={secondary}
              >
                <p class="muted">Returns the Filled Keg to the Keg Room as Available.</p>
              </ActionForm>
              <details class="disclosure">
                <summary>Kick keg</summary>
                <ActionForm
                  {...bindings}
                  saved={(reply) => bindings.saved({ ...reply, path: base + "/identity" })}
                  action={`/api${base}/swap`}
                  fields={{ current: active.fillId, next: "none" }}
                  label="Kick keg"
                  submitClass="button button--danger button--touch"
                >
                  <Toggle name="confirmKick" required>
                    Kick this keg for good.
                  </Toggle>
                </ActionForm>
              </details>
            </div>
          </>
        ) : lifecycle.isRetired ? (
          <p class="muted">A retired Tap can't pour another Filled Keg.</p>
        ) : tap.assignableFills.length === 0 ? (
          <p class="muted">
            No Filled Keg is available.{" "}
            <TapLink href="/admin/keg-room/fills/new">Add Filled Keg</TapLink>.
          </p>
        ) : (
          <ActionForm
            {...bindings}
            action={action + "/assign"}
            fields={fields}
            label="Put on this Tap"
          >
            <label class="field">
              Filled Keg{" "}
              <select name="fillId" required>
                <option value="">Choose a Filled Keg</option>
                {tap.assignableFills.map((fill) => (
                  <option key={fill.id} value={fill.id}>
                    {fill.label}
                  </option>
                ))}
              </select>
            </label>
            <Toggle name="mystery">Keep it a mystery</Toggle>
            <p class="muted">
              Guests see “Mystery Tap” instead of the beer from the start. A Filled Keg marked
              “mystery” stays one either way.
            </p>
          </ActionForm>
        )}
      </section>
      {!lifecycle.isRetired && (
        <section id="lifecycle">
          <h2>Retire Tap</h2>
          <p>
            A retired Tap leaves the public display and keeps its number and history. Retiring can't
            be undone.
          </p>
          {lifecycleForm("retire")}
        </section>
      )}
      <section class="card card--danger">
        <h2>Delete Tap</h2>
        <p>Only a Tap that never poured can be deleted. Retire a Tap that has.</p>
        {tap.deletionImpact ? (
          lifecycleForm("delete")
        ) : (
          <p class="muted">
            Deleting is unavailable right now.{" "}
            <a href={base + "/identity"} target="_top">
              Try again
            </a>
            .
          </p>
        )}
      </section>
      {!lifecycle.isRetired && (
        <section>
          <h2>Phone tag</h2>
          <p>Write this address on an NFC tag with a tag app. Guests see this Tap's Story.</p>
          <div class="cluster">
            <code id="tap-tag-address">{identity.tagAddress}</code>{" "}
            <Copy value={identity.tagAddress} />
          </div>
        </section>
      )}
    </>
  );
}

function Blockers({ items }: { items: TapIdentityTab["blockers"]["retire"] }) {
  return (
    <ul class="blocker-list">
      {items.map((item) => (
        <li key={item.text}>
          {item.text}{" "}
          <TapLink href={item.href}>
            {item.linkLabel} <span aria-hidden="true">→</span>
          </TapLink>
        </li>
      ))}
    </ul>
  );
}

function Sensors({ view, base, action, ...bindings }: DetailProps<"sensors">) {
  const { tap } = view;
  const fields = { updatedAt: tap.identity.updatedAt };
  const configuration = { ...fields, units: tap.unitSystem };
  return (
    <>
      <section aria-labelledby="sensors-heading">
        <div class="cluster">
          <h2 id="sensors-heading">Sensors</h2>
          <TapLink class={secondary} href={base + "/scale"}>
            Check the scale
          </TapLink>
        </div>
        <p class="muted">
          {tap.telemetry.authoritySummary}. Latest pressure: {tap.telemetry.pressureLabel}.
        </p>
        {tap.detector.scale && (
          <>
            <p class="muted">{tap.detector.scale.summary}</p>
            {tap.detector.scale.warnings.map((warning) => (
              <p class="notice" key={warning}>
                {warning}
              </p>
            ))}
          </>
        )}
        {tap.telemetry.jobs.length === 0 ? (
          <p>Sensor choices are unavailable.</p>
        ) : (
          <ActionForm
            {...bindings}
            action={action + "/authority"}
            fields={fields}
            label="Save sources"
            submitClass={secondary}
            autosave
          >
            <p class="muted">
              A device can do several jobs. A flow meter records pours while the scale shows how
              much is left. After changing either device, the next steady reading sets the new
              level.
            </p>
            <p class="muted">
              A second choice takes over after three readings are missed and at least a minute has
              passed. Home Assistant can keep showing an old value after a device goes quiet.
            </p>
            {tap.telemetry.jobs.map((job) => (
              <fieldset class="fieldset sensor-choices" key={job.label}>
                <legend>{job.label}</legend>
                {job.choices.map((choice) => (
                  <label class="field" key={choice.name}>
                    {choice.label}
                    <select name={choice.name}>
                      <option value="">None</option>
                      {job.options.map((source) => (
                        <Choice
                          key={source.id}
                          value={source.id}
                          selected={source.id === choice.value}
                        >
                          {source.name}
                        </Choice>
                      ))}
                    </select>
                  </label>
                ))}
                {job.note.text && <p class="muted">{job.note.text}</p>}
              </fieldset>
            ))}
          </ActionForm>
        )}
      </section>
      <section aria-labelledby="advanced-heading">
        <details class="disclosure">
          <summary id="advanced-heading">
            Advanced settings<small>Pour detection, keg level and health rules.</small>
          </summary>
          <h3>Pour detection</h3>
          {tap.detector.groups.length === 0 ? (
            <p>Pour detection settings are unavailable.</p>
          ) : (
            <ActionForm
              {...bindings}
              action={action + "/detector-config"}
              fields={configuration}
              label="Save pour detection"
              submitClass={secondary}
              autosave
            >
              <p class="muted">
                Tapboard chooses these from how often the scale reports and how steady it is. A
                value you type stays until you clear it.
              </p>
              {tap.detector.groups.map((group) => (
                <fieldset class="fieldset" key={group.title}>
                  <legend>{group.title}</legend>
                  <p class="muted">{group.description}</p>
                  <div class="auto-grid auto-grid--sm">
                    {group.fields.map((field) => (
                      <label class="field" key={field.name}>
                        <span>{field.label}</span>
                        <input
                          name={`detector.${field.name}`}
                          type="number"
                          step="any"
                          defaultValue={field.override === null ? "" : String(field.override)}
                          placeholder={field.placeholder}
                          aria-describedby={`detector-help-${field.name}`}
                        />
                        <small class="field__help" id={`detector-help-${field.name}`}>
                          {field.help}
                        </small>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
            </ActionForm>
          )}
          <ActionForm
            {...bindings}
            action={action + "/rebaseline"}
            fields={fields}
            label="Reset keg level"
            submitClass={secondary}
          >
            <small class="field__help">
              Use this after moving the keg or adjusting the scale. The next steady reading becomes
              the new level without counting as a pour.
            </small>
          </ActionForm>
          <h3>Health rules</h3>
          <p class="status-line">
            <Badge badge={tap.health.overview.badge} />
          </p>
          {tap.health.overview.checks.length > 0 && (
            <ul class="compact-list">
              {tap.health.overview.checks.map((check) => (
                <li key={check.label}>
                  <strong>{check.label}</strong> — {check.stateLabel}
                  {check.reasonLabel && ` · ${check.reasonLabel}`}
                </li>
              ))}
            </ul>
          )}
          {tap.health.warnings.map((warning) => (
            <ActionForm
              key={warning.id}
              {...bindings}
              action={`/api/admin/health/incidents/${warning.id}/acknowledge`}
              label="Acknowledge"
              saved={() =>
                bindings.saved({ path: base + "/sensors", notice: "Warning acknowledged." })
              }
              submitClass={secondary}
            >
              <p class="warning">
                {warning.label} · {warning.reason}
              </p>
            </ActionForm>
          ))}
          {tap.health.sections.length === 0 ? (
            <p>Health rules are unavailable.</p>
          ) : (
            <ActionForm
              {...bindings}
              action={action + "/health-config"}
              fields={configuration}
              label="Save health rules"
              submitClass={secondary}
              autosave
            >
              <p class="muted">Leave a field blank to use the default.</p>
              {tap.health.sections.map((section) => (
                <fieldset class="fieldset" key={section.id}>
                  <legend>{section.title}</legend>
                  <p class="muted">{section.description}</p>
                  <div class="auto-grid auto-grid--sm">
                    {section.fields.map((field) => {
                      const name = `health.${section.id}.${field.name}`;
                      const value = field.override === null ? "" : String(field.override);
                      const help = `health-help-${section.id}-${field.name}`;
                      return (
                        <label class="field" key={name}>
                          <span>{field.label}</span>
                          {typeof field.effective === "boolean" ? (
                            <select name={name} aria-describedby={help}>
                              <Choice value="" selected={value === ""}>
                                Default ({field.effective ? "on" : "off"})
                              </Choice>
                              <Choice value="true" selected={value === "true"}>
                                On
                              </Choice>
                              <Choice value="false" selected={value === "false"}>
                                Off
                              </Choice>
                            </select>
                          ) : (
                            <input
                              name={name}
                              type="number"
                              step="any"
                              defaultValue={value}
                              aria-describedby={help}
                              placeholder={`Default: ${field.effectiveLabel}`}
                            />
                          )}
                          <small class="field__help" id={help}>
                            {field.help}
                          </small>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </ActionForm>
          )}
        </details>
      </section>
    </>
  );
}

function Maintenance({ view, action, ...bindings }: DetailProps<"maintenance">) {
  const { records, today } = view.tap.maintenance;
  const options = [
    ["line_cleaned", "Line cleaned"],
    ["sanitized", "Sanitized"],
    ["inspection", "Inspection"],
    ["repair", "Repair"],
    ["other", "Other"],
  ];
  return (
    <section aria-labelledby="maintenance-heading">
      <h2 id="maintenance-heading">Line maintenance</h2>
      {records.length > 0 ? (
        <table class="table">
          <caption class="sr-only">Line maintenance, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Done</th>
              <th scope="col">Type</th>
            </tr>
          </thead>
          <tbody>
            {records.map((record, index) => (
              <tr key={`${record.performedAt}:${index}`}>
                <th scope="row">
                  <time dateTime={record.performedAt}>{record.performedAtLabel}</time>
                </th>
                <td data-label="Type">{record.typeLabel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="muted">No maintenance recorded yet.</p>
      )}
      <ActionForm {...bindings} action={action + "/maintenance"} label="Record maintenance">
        <label class="field">
          Maintenance type{" "}
          <select name="maintenanceType">
            {options.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label class="field">
          Day <input name="performedOn" type="date" max={today} defaultValue={today} />
        </label>
        <Toggle name="allLines">For every Tap's line</Toggle>
        <label class="field">
          Notes <textarea name="notes" maxLength={255} />
        </label>
      </ActionForm>
    </section>
  );
}

function History({ view, base }: DetailProps<"history">) {
  const { fills, activity } = view.tap.history;
  return (
    <>
      <section aria-labelledby="fill-history-heading">
        <h2 id="fill-history-heading">Fill history</h2>
        {fills.length === 0 ? (
          <p class="muted">Nothing has been on this Tap yet.</p>
        ) : (
          <table class="table">
            <caption class="sr-only">Filled Kegs on this Tap, newest first</caption>
            <thead>
              <tr>
                {["Beverage", "Keg", "On tap", "Off tap", "How it ended"].map((label) => (
                  <th scope="col" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {fills.map((fill) => (
                <tr key={`${fill.fillId}:${fill.assignedAt}`}>
                  <th scope="row">
                    <TapLink href={`/admin/keg-room/fills/${fill.fillId}`}>
                      {fill.beverageName ?? "Unknown beverage"}
                    </TapLink>
                  </th>
                  <td data-label="Keg">
                    <KegLink keg={fill} />
                  </td>
                  <td data-label="On tap">
                    <time dateTime={fill.assignedAt}>{fill.assignedAtLabel}</time>
                  </td>
                  <td data-label="Off tap">
                    {fill.endedAt ? <time dateTime={fill.endedAt}>{fill.endedAtLabel}</time> : "—"}
                  </td>
                  <td data-label="How it ended">{fill.endLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="tap-activity-heading">
        <h2 id="tap-activity-heading">Activity</h2>
        <p>
          Changes to this Tap, newest first. For all changes, see the{" "}
          <TapLink href="/admin/logs">Activity log</TapLink>.
        </p>
        {!activity ? (
          <p>Activity is unavailable.</p>
        ) : activity.items.length === 0 ? (
          <p>No activity recorded for this Tap.</p>
        ) : (
          <table class="table">
            <caption class="sr-only">Activity for this Tap</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">What happened</th>
                <th scope="col">By</th>
              </tr>
            </thead>
            <tbody>
              {activity.items.map((item, index) => (
                <tr key={`${item.occurredAt}:${index}`}>
                  <td>
                    <time dateTime={item.occurredAt}>{item.occurredAtLabel}</time>
                  </td>
                  <td class="table__text" data-label="What happened">
                    {item.sentence}
                  </td>
                  <td data-label="By">{item.actorLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div class="cluster">
          {activity?.nextHref && (
            <TapLink class={secondary} href={activity.nextHref}>
              Older activity
            </TapLink>
          )}
          {activity?.hasCursor && (
            <TapLink class={secondary} href={base + "/history"}>
              Latest activity
            </TapLink>
          )}
        </div>
      </section>
    </>
  );
}
