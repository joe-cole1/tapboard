import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  FilterView,
  FormatCheck,
  FormatPreview,
  FormatView,
  LiveStateView,
} from "../../src/shared/web/admin-connections.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { EquipmentTicks, PARENTS, TargetFields } from "./ConnectionFields.tsx";
import { formFields, useFormCheck } from "./form-check.ts";
import { fieldControls, writeField } from "./form-fields.ts";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Copy, Section } from "./parts.tsx";

type Output = Pick<FilterView, "id" | "name" | "revision">;

const pathOf = ({ id }: Output) => `/admin/connections/${encodeURIComponent(id)}`;

function Header({ view, title, children }: { view: Output; title: string; children: string }) {
  return (
    <>
      <Breadcrumb title={title} parents={[...PARENTS, { label: view.name, href: pathOf(view) }]} />
      <header class="page-header">
        <h1>{title}</h1>
        <p>{children}</p>
      </header>
    </>
  );
}

/** The form of one of these pages. Saving it leads back to the connection. */
function OutputForm({
  view,
  name,
  label,
  fields,
  isWide = false,
  children,
  ...bindings
}: FormBindings & {
  view: Output;
  name: string;
  label: string;
  fields?: Record<string, string>;
  isWide?: boolean;
  children: ComponentChildren;
}) {
  return (
    <ActionForm
      {...bindings}
      action={`/api${pathOf(view)}/actions/${name}`}
      fields={{ ...fields, updatedAt: view.revision }}
      label={label}
      class={isWide ? "form form--wide" : "form"}
      conflictHelp={<p>Check the settings, then save again.</p>}
      after={
        <AdminLink class={secondary} href={pathOf(view)}>
          Cancel
        </AdminLink>
      }
    >
      {children}
    </ActionForm>
  );
}

export function Filter({ view, ...bindings }: FormBindings & { view: FilterView }) {
  const { events } = view;
  return (
    <>
      <Header view={view} title="Filter">
        {events
          ? "Choose which Taps, Equipment and warnings this connection hears about, and when. The switches on its page still decide which kinds of event it gets."
          : "Choose which Taps this connection gets the live state of. You choose Equipment under Live state."}
      </Header>
      <section aria-label="Filter">
        <OutputForm {...bindings} view={view} name="filter" label="Save filter">
          <TargetFields name="taps" targets={view.taps} />
          {events && (
            <>
              <TargetFields name="equipment" targets={events.equipment} />
              <Field
                label="Health warnings and low kegs"
                help="A connection that was told about a warning is also told when it ends."
              >
                <select name="minSeverity">
                  {events.severities.map(({ value, label }) => (
                    <Choice key={value} value={value} selected={value === events.minSeverity}>
                      {label}
                    </Choice>
                  ))}
                </select>
              </Field>
              <p class="muted">
                A change of a connection's status belongs to no Tap or Equipment, so only its own
                switch counts. Events that already wait to be sent still go out.
              </p>
              <fieldset class="fieldset" id="quiet-hours">
                <legend>Quiet hours</legend>
                <Toggle name="quiet" checked={events.quiet.isOn}>
                  Wait with messages at night{" "}
                  <small>
                    They are sent when quiet hours end. Pours from those hours are left out.
                  </small>
                </Toggle>
                <div class="auto-grid auto-grid--md">
                  <Field label="From">
                    <input name="quietFrom" type="time" defaultValue={events.quiet.from} />
                  </Field>
                  <Field label="Until">
                    <input name="quietUntil" type="time" defaultValue={events.quiet.until} />
                  </Field>
                </div>
                <Toggle name="quietUrgent" checked={events.quiet.isUrgentSent}>
                  Send real problems anyway{" "}
                  <small>
                    A suspected leak, a scale that went silent, temperature, pressure, and warnings
                    about Equipment.
                  </small>
                </Toggle>
                <p class="muted">
                  Times are in your time zone, {events.timeZone}. Live state and Test connection
                  don't wait.
                </p>
              </fieldset>
            </>
          )}
        </OutputForm>
      </section>
    </>
  );
}

export function MessageFormat({ view, ...bindings }: FormBindings & { view: FormatView }) {
  const area = useRef<HTMLDivElement>(null);
  const [samples, setSamples] = useState({
    eventSample: view.eventSamples[0]!.value,
    stateSample: view.stateSamples[0]!.value,
  });
  const { answer, error, ask } = useFormCheck<FormatCheck>(
    bindings.api,
    `/api${pathOf(view)}/format/actions/preview`,
  );
  const check = answer ?? view.check;
  const form = () => area.current!.querySelector("form")!;
  const preview = () => ask({ ...formFields(form()), ...samples });
  const isFirst = useRef(true);
  useEffect(() => {
    if (!isFirst.current) preview();
    isFirst.current = false;
  }, [samples, view.revision]);

  function start({ eventTemplate, stateTemplate, omitEmpty }: FormatView["starts"][number]) {
    const controls = fieldControls(form());
    for (const [name, value] of Object.entries({
      payloadFormat: "template",
      eventTemplate,
      stateTemplate,
      omitEmpty: omitEmpty ? "true" : "",
    }))
      writeField(controls.get(name)!, value);
    form().dispatchEvent(new Event("input", { bubbles: true }));
  }

  return (
    <div ref={area}>
      <Header view={view} title="Message format">
        Choose what a message looks like. The previews use made-up data, and nothing is sent.
      </Header>
      <div onInput={preview}>
        <OutputForm {...bindings} view={view} name="format" label="Save format" isWide>
          <Section id="format-heading" title="Format" class="stack">
            <Field label="Message format">
              <select name="payloadFormat">
                {view.formats.map(({ value, label }) => (
                  <Choice key={value} value={value} selected={value === view.payloadFormat}>
                    {label}
                  </Choice>
                ))}
              </select>
            </Field>
            <Toggle name="showMysteryNames" checked={view.showMysteryNames}>
              Show Mystery Taps' real names{" "}
              <small>
                Anyone who sees these messages can then learn what a Mystery Tap is. The standard
                format never has names.
              </small>
            </Toggle>
          </Section>
          <Section
            id="own-json-heading"
            title="My own JSON"
            intro={
              'Only used with that format. Write the JSON the receiver expects and put fields in it, like "{{tap.name}}".'
            }
            class="stack"
          >
            <div class="cluster" role="group" aria-label="Start from">
              <span>Start from</span>
              {view.starts.map((template) => (
                <button
                  key={template.key}
                  class={secondary}
                  type="button"
                  onClick={() => start(template)}
                >
                  {template.label}
                </button>
              ))}
            </div>
            {view.starts.map(
              ({ key, label, note }) =>
                note && (
                  <p class="muted" key={key}>
                    {label}: {note}
                  </p>
                ),
            )}
            <div class="auto-grid auto-grid--lg">
              <Template name="eventTemplate" label="Template for events" {...{ view, check }} />
              <Template name="stateTemplate" label="Template for live state" {...{ view, check }} />
            </div>
            <p class="muted">
              Leave one empty to send nothing of that kind. A template can be up to{" "}
              {view.maxTemplateKb} KB.
            </p>
            <Toggle name="omitEmpty" checked={view.omitEmpty}>
              Leave out fields without a value{" "}
              <small>For receivers that refuse an empty value.</small>
            </Toggle>
            <details class="disclosure">
              <summary>Fields you can use</summary>
              <table class="table">
                <caption class="sr-only">Fields for templates</caption>
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">What it is</th>
                    <th scope="col">Template for</th>
                  </tr>
                </thead>
                <tbody>
                  {view.fields.map((field) => (
                    <tr key={field.name}>
                      <th scope="row">
                        <code>{field.name}</code>
                      </th>
                      <td class="table__text" data-label="What it is">
                        {field.meaning}
                      </td>
                      <td data-label="Template for">{field.where}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </Section>
        </OutputForm>
      </div>
      <Section id="preview-heading" title="Preview">
        <div class="auto-grid auto-grid--lg">
          <Preview
            title="Event"
            preview={check.event}
            samples={view.eventSamples}
            sample={samples.eventSample}
            onSample={(eventSample) => setSamples({ ...samples, eventSample })}
          />
          <Preview
            title="Live state"
            preview={check.state}
            samples={view.stateSamples}
            sample={samples.stateSample}
            onSample={(stateSample) => setSamples({ ...samples, stateSample })}
          />
        </div>
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
        {!view.isLiveStateOn && (
          <p class="muted">
            Live state is off for this connection. Turn it on under{" "}
            <AdminLink href={`${pathOf(view)}/live-state`}>Live state</AdminLink>.
          </p>
        )}
      </Section>
    </div>
  );
}

function Template({
  name,
  label,
  view,
  check,
}: {
  name: "eventTemplate" | "stateTemplate";
  label: string;
  view: FormatView;
  check: FormatCheck;
}) {
  const { problem } = name === "eventTemplate" ? check.event : check.state;
  return (
    <div>
      <Field label={label}>
        <textarea
          class="code-text"
          name={name}
          rows={10}
          spellcheck={false}
          autoCapitalize="none"
          defaultValue={view[name]}
        />
      </Field>
      <div aria-live="polite">{problem && <p class="mapping-row__problem">{problem}</p>}</div>
    </div>
  );
}

function Preview({
  title,
  preview,
  samples,
  sample,
  onSample,
}: {
  title: string;
  preview: FormatPreview;
  samples: FormatView["eventSamples"];
  sample: string;
  onSample: (sample: string) => void;
}) {
  return (
    <div class="stack">
      <Field label={title}>
        <select value={sample} onChange={(event) => onSample(event.currentTarget.value)}>
          {samples.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {preview.message === null ? (
        <p class="muted">{preview.nothing}</p>
      ) : (
        <pre class="message-preview" tabIndex={0} role="region" aria-label={`${title} preview`}>
          <code>{preview.message}</code>
        </pre>
      )}
    </div>
  );
}

const Yaml = ({ label, value, rows }: { label: string; value: string; rows: number }) => (
  <>
    <Field label={label}>
      <textarea class="code-text" rows={rows} readOnly spellcheck={false} value={value} />
    </Field>
    <div class="cluster">
      <Copy value={value} label={`Copy ${label}`} />
    </div>
  </>
);

export function LiveState({ view, ...bindings }: FormBindings & { view: LiveStateView }) {
  const { broker, homeAssistant, showMysteryNames } = view;
  const format = <AdminLink href={`${pathOf(view)}/format`}>message format</AdminLink>;
  return (
    <>
      <Header view={view} title="Live state">
        Sends what is on each Tap and how much is left, when it changes and on a schedule. Only the
        newest state counts: after a break the connection gets it once, not everything it missed.
      </Header>
      {view.blocked === "discord" && (
        <p class="notice">
          Discord messages have no live state. To use it, choose another {format} first.
        </p>
      )}
      {view.blocked === "no-template" && (
        <p class="notice">
          Your own JSON has no template for live state yet, so none is sent. Write one under the{" "}
          {format}.
        </p>
      )}
      <section aria-label="Live state settings">
        <OutputForm
          {...bindings}
          view={view}
          name="live-state"
          label="Save live state"
          fields={{ units: view.units }}
        >
          <Toggle name="enabled" checked={view.isOn}>
            Send live state{" "}
            <small>
              {view.isFiltered
                ? "For the Taps its filter allows."
                : "For every Tap that is turned on."}
            </small>
          </Toggle>
          <EquipmentTicks
            intro="Choose what else to send. Equipment never shows on public pages."
            boxes={view.equipment}
          />
          <fieldset class="fieldset">
            <legend>When</legend>
            <div class="auto-grid auto-grid--md">
              <Amount name="minPercent" label="Level change (%)" value={view.minPercent} />
              <Amount
                name="minTemperature"
                label={`Temperature change (${view.temperatureUnit})`}
                value={view.minTemperature}
              />
              <Amount name="minGap" label="Shortest gap (seconds)" value={view.minGap} />
              <Amount name="repeat" label="Repeat after (minutes)" value={view.repeat} />
            </div>
            <p class="muted">
              Smaller changes than these wait for the next repeat. The gap and the repeat count for
              each Tap. Another keg, a Mystery change, and readings that stop or come back are sent
              within seconds.
            </p>
          </fieldset>
          {broker && (
            <>
              <Field
                label="Topic word"
                help="Every topic starts with it. Give each Tapboard on the same broker its own word, or they overwrite each other."
              >
                <input
                  name="topicWord"
                  defaultValue={broker.topicWord}
                  maxLength={40}
                  required
                  autoComplete="off"
                  autoCapitalize="none"
                  spellcheck={false}
                />
              </Field>
              <Toggle name="discovery" checked={broker.discovery}>
                Add them to Home Assistant{" "}
                <small>
                  For a Home Assistant that uses the same broker. It gets a device with sensors for
                  each Tap and piece of Equipment.
                </small>
              </Toggle>
            </>
          )}
          {showMysteryNames !== null && (
            <Toggle name="showMysteryNames" checked={showMysteryNames}>
              Show Mystery Taps' real names{" "}
              <small>
                {broker
                  ? "Anyone who may read these topics can then learn what a Mystery Tap is."
                  : "Anyone who sees them in Home Assistant can then learn what a Mystery Tap is."}
              </small>
            </Toggle>
          )}
        </OutputForm>
      </section>
      {broker && <Topics topics={broker.topics} />}
      {homeAssistant && (
        <>
          <div id="phone-messages">
            <Section
              id="phone-messages-heading"
              title="Messages on your phone"
              intro="With this automation, Home Assistant shows what Tapboard has to say as a notification. It works without live state."
            >
              <Yaml label="Automation" value={homeAssistant.automation} rows={14} />
              <p class="muted">
                In Home Assistant, open Settings, then Automations, create an automation, choose
                Edit in YAML from its menu and paste this over what is there. Replace notify.notify
                with your own phone, such as notify.mobile_app_my_phone. You choose what you hear
                about with the switches on this connection's page.
              </p>
            </Section>
          </div>
          <Section
            id="ha-sensors-heading"
            title="Sensors for Home Assistant"
            intro="Tapboard sends each state as the event tapboard_state. These sensors show it, and keep their value when Home Assistant restarts."
          >
            {homeAssistant.yaml ? (
              <>
                <Yaml label="For configuration.yaml" value={homeAssistant.yaml} rows={16} />
                <p class="muted">
                  Paste this into configuration.yaml and restart Home Assistant. If the file already
                  has a line "template:", put everything below that line under yours. Come back for
                  a new copy after you add a Tap or Equipment.
                </p>
                <p class="muted">
                  Tapboard recognizes these sensors and never reads them as a scale. It can't
                  recognize a sensor you calculate from them, so don't choose such a sensor for a
                  Tap. If Tapboard stops, they keep their last value.
                </p>
              </>
            ) : (
              <p class="empty-state">
                {homeAssistant.yaml === ""
                  ? "There is nothing to show yet. Add a Tap, or allow one in the filter."
                  : "Turn on live state and save to get them."}
              </p>
            )}
          </Section>
        </>
      )}
    </>
  );
}

const Amount = ({ name, label, value }: { name: string; label: string; value: string }) => (
  <Field label={label}>
    <input name={name} type="number" step="any" min="0" defaultValue={value} required />
  </Field>
);

function Topics({ topics }: { topics: NonNullable<LiveStateView["broker"]>["topics"] }) {
  return (
    <Section
      id="topics-heading"
      title="Topics"
      intro="The broker stores the last message of each, so a program that connects later gets it at once."
    >
      {topics.length > 0 ? (
        <table class="table">
          <caption class="sr-only">Where each state is sent</caption>
          <thead>
            <tr>
              <th scope="col">What</th>
              <th scope="col">Topic</th>
            </tr>
          </thead>
          <tbody>
            {topics.map(({ label, topic }) => (
              <tr key={topic}>
                <th scope="row">{label}</th>
                <td class="table__text" data-label="Topic">
                  <code>{topic}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="empty-state">Turn on live state and save to see them.</p>
      )}
      <p class="muted">
        Anyone who may read the broker sees what Tapboard sends there. When a Tap is removed or no
        longer sent, Tapboard deletes its message from the broker. If the broker can't be reached at
        that moment, Tapboard does it when it connects again, as long as this connection stays on.
      </p>
      <p class="muted">
        Tapboard never reads these topics as a scale. It can't recognize a value another program
        calculates from them, so don't choose such a value for a Tap.
      </p>
    </Section>
  );
}
