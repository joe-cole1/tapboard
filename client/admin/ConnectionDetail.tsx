import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  ConnectionHistoryEntry,
  ConnectionTap,
  ConnectionView,
  DestinationView,
  IssuedKey,
  LatestView,
  MachineAccess,
} from "../../src/shared/web/admin-connections.ts";
import type { Blocker } from "../../src/shared/web/admin.ts";
import {
  BrewfatherFields,
  BROKER_NETWORK,
  BrokerFields,
  EventFields,
  HeaderFields,
  KeyPlace,
  MethodField,
  NameField,
  NoSecretStorage,
  PARENTS,
  PollingFields,
  PrivateNetwork,
  ReadScope,
} from "./ConnectionFields.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  Field,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { OneTimeKey } from "./OneTimeKey.tsx";
import { Blockers, Section, Time } from "./parts.tsx";
import { TapSources } from "./TapSources.tsx";

const HISTORY_SHOWN = 10;

type Part = FormBindings & {
  view: ConnectionView;
  /** Where this connection's actions are. */
  actions: string;
};

/**
 * One connection. Every kind has the same order: how it is reached, what it says, which Taps use
 * it, and what it gets.
 */
export function ConnectionDetail({ view, ...bindings }: FormBindings & { view: ConnectionView }) {
  const [issued, setIssued] = useState<IssuedKey>();
  const isKeyClosed = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // The button that closed the key left the page, so the focus moves to the page it opened.
  useEffect(() => {
    if (!issued && isKeyClosed.current) heading.current?.focus();
  }, [issued]);
  if (issued)
    return (
      <OneTimeKey
        api={bindings.api}
        issued={issued}
        close={() => {
          isKeyClosed.current = true;
          setIssued(undefined);
        }}
      />
    );
  const part = {
    ...bindings,
    view,
    actions: `/api/admin/connections/${encodeURIComponent(view.id)}/actions`,
  };
  const { access, brewfather, destination, polling, readKey, latest, taps, remove } = view;
  return (
    <>
      <Breadcrumb title={view.name} parents={PARENTS} />
      <header class="page-header">
        <h1 ref={heading} tabIndex={-1}>
          {view.name}
        </h1>
        <p>{view.kindLabel}</p>
      </header>
      <Status {...part} />
      {access && <Access {...part} access={access} onKey={setIssued} />}
      {polling && (
        <Section id="connection-settings" title="Address">
          <ActionForm
            {...bindings}
            action={`${part.actions}/polling`}
            fields={{ updatedAt: polling.revision }}
            label="Save settings"
            submitClass={secondary}
          >
            <PollingFields polling={polling} intervals={polling.intervals} />
          </ActionForm>
        </Section>
      )}
      {brewfather && <Brewfather {...part} brewfather={brewfather} />}
      {destination && !view.isRemoved && <Address {...part} destination={destination} />}
      {view.kind === "scale" && <Readings view={view} />}
      {latest && <Latest latest={latest} isRemoved={view.isRemoved} />}
      {taps && <Taps {...bindings} taps={taps} />}
      {readKey && (
        <Section
          id="connection-scope"
          title="Name and what it may read"
          intro="It can only read. It never sees a Tap that is turned off."
        >
          <ActionForm
            {...bindings}
            action={`${part.actions}/scope`}
            fields={{ updatedAt: readKey.revision }}
            label="Save settings"
            submitClass={secondary}
          >
            <ReadScope fields={readKey} />
          </ActionForm>
        </Section>
      )}
      {destination && <Gets {...part} destination={destination} />}
      {destination && destination.undelivered.length > 0 && (
        <Undelivered {...part} destination={destination} />
      )}
      <History entries={view.history} />
      {remove && (
        <Section id="connection-remove" title="Remove this connection" class="card card--danger">
          <Permanent
            {...bindings}
            blockers={remove.blockers}
            impact={remove.impact}
            action={`${part.actions}/remove`}
            label="Remove connection"
          />
        </Section>
      )}
    </>
  );
}

/** Something that can't be undone: what stops it, or its button behind one more click. */
function Permanent({
  blockers = [],
  impact,
  label,
  summary = label,
  children,
  ...form
}: FormBindings & {
  blockers?: readonly Blocker[];
  impact?: string;
  action: string;
  fields?: Record<string, string>;
  label: string;
  /** Opens the button. */
  summary?: string;
  children?: ComponentChildren;
}) {
  if (blockers.length > 0) return <Blockers items={blockers} />;
  return (
    <>
      {impact && <p class="muted">{impact}</p>}
      <details class="disclosure">
        <summary>{summary}</summary>
        <ActionForm {...form} label={label} submitClass={danger}>
          {children}
        </ActionForm>
      </details>
    </>
  );
}

function Status({ view, actions, ...bindings }: Part) {
  const { power } = view;
  return (
    <Section id="connection-status" title="Status" badge={view.badge}>
      <p>{view.statusNote}</p>
      {view.canTest && (
        <ActionForm
          {...bindings}
          action={`${actions}/test`}
          label="Test connection"
          submitClass={secondary}
        />
      )}
      {power && (
        <ActionForm
          {...bindings}
          action={`${actions}/enabled`}
          // A switch that is off sends nothing itself.
          fields={{ updatedAt: power.revision, enabled: "false" }}
          label="Save"
          submitClass={secondary}
          autosave
        >
          <Toggle name="enabled" checked={power.isOn}>
            Turned on
          </Toggle>
        </ActionForm>
      )}
    </Section>
  );
}

const Bearer = () => <code>Authorization: Bearer …</code>;

function AccessHelp({ view, access }: { view: ConnectionView; access: MachineAccess }) {
  switch (view.kind) {
    case "json-webhook":
      return (
        <p>
          {access.isKeyInAddress ? (
            "The device's key replaces the … in the address."
          ) : (
            <>
              Send the whole key as <Bearer />.
            </>
          )}{" "}
          Tapboard can't call the device, so the next message is the test.
        </p>
      );
    case "read-key":
      return (
        <p>
          Send the whole key as <Bearer />. It doesn't work in the address or from a script on a web
          page. A key can ask 120 times a minute.
        </p>
      );
    case "maintenance-key":
      return (
        <p>
          Send the whole key as <Bearer />. It can only log maintenance, and reads nothing. The same
          cleaning sent again within 10 minutes counts once.
        </p>
      );
    default:
      return (
        <p>
          Send the whole key as <Bearer />. Tapboard can't call the device, so the next reading is
          the test.
        </p>
      );
  }
}

const SEND_TO: Partial<Record<ConnectionView["kind"], string>> = {
  scale: "Send readings to",
  "json-webhook": "Send messages to",
  "read-key": "Ask here",
  "maintenance-key": "Send here",
};

const CLEANINGS = [
  ["One line", '{"type":"line_cleaned","tap":2}'],
  ["All lines", '{"type":"line_cleaned","tap":"all"}'],
  ["A keg", '{"type":"keg_cleaned","keg":3}'],
] as const;

function Access({
  view,
  actions,
  access,
  onKey,
  ...bindings
}: Part & { access: MachineAccess; onKey: (key: IssuedKey) => void }) {
  return (
    <Section id="connection-settings" title="Address and key">
      <AccessHelp view={view} access={access} />
      <dl class="key-value-list">
        <div>
          <dt>{SEND_TO[view.kind]}</dt>
          <dd>
            <code>
              {access.method} {access.endpointUrl}
            </code>
          </dd>
        </div>
        {view.kind === "maintenance-key" &&
          CLEANINGS.map(([label, example]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <code>{example}</code>
              </dd>
            </div>
          ))}
        <div>
          <dt>Key ID</dt>
          <dd>
            <code>{access.keyId}</code>
          </dd>
        </div>
        <div>
          <dt>Key issued</dt>
          <dd>
            <Time time={access.keyIssued} />
          </dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>
            <Time time={access.added} />
          </dd>
        </div>
      </dl>
      <Permanent
        {...bindings}
        saved={(reply) => {
          if (!reply.key) return bindings.saved(reply);
          onKey(reply.key);
          // What an earlier action said is over, such as that a key can't be shown again.
          bindings.done({ path: reply.path });
        }}
        impact="The key ID is not the key. A new key is shown once, and the current one stops working right away."
        action={`${actions}/rotate`}
        label="Replace key"
      >
        {access.isKeyInAddress !== null && <KeyPlace isInAddress={access.isKeyInAddress} />}
      </Permanent>
    </Section>
  );
}

function Brewfather({
  actions: _own,
  view: _view,
  brewfather,
  ...bindings
}: Part & { brewfather: NonNullable<ConnectionView["brewfather"]> }) {
  const actions = "/api/admin/connections/brewfather/actions";
  const { links, linkedBeverages, oldestRefresh } = brewfather;
  return (
    <>
      <Section
        id="connection-settings"
        title="Account"
        intro="The User ID and API key belong to one account, so enter them together. Leave the API key blank to keep the saved one. Neither is ever shown."
      >
        {!brewfather.canStoreSecrets && <NoSecretStorage />}
        <ActionForm
          {...bindings}
          action={`${actions}/account`}
          fields={{ updatedAt: brewfather.revision }}
          label="Save account"
          submitClass={secondary}
        >
          <BrewfatherFields keyLabel="New API key" />
        </ActionForm>
        {brewfather.isKeySaved && (
          <Permanent
            {...bindings}
            action={`${actions}/remove-key`}
            fields={{ updatedAt: brewfather.revision }}
            label="Remove API key and stop updates"
            summary="Remove API key"
          />
        )}
      </Section>
      <Section id="connection-latest" title="Latest data">
        <dl class="key-value-list">
          <div>
            <dt>Last data update</dt>
            <dd>
              {brewfather.lastDataUpdate ? <Time time={brewfather.lastDataUpdate} /> : "Never"}
            </dd>
          </div>
          <div>
            <dt>Linked beverages</dt>
            <dd>{linkedBeverages}</dd>
          </div>
          {linkedBeverages > 0 && (
            <>
              <div>
                <dt>Refreshed</dt>
                <dd>{links.refreshed}</dd>
              </div>
              <div>
                <dt>Waiting for a refresh</dt>
                <dd>{links.waiting}</dd>
              </div>
              <div>
                <dt>Failed</dt>
                <dd>{links.failed}</dd>
              </div>
              {oldestRefresh && (
                <div>
                  <dt>Oldest refresh</dt>
                  <dd>
                    <Time time={oldestRefresh} />
                  </dd>
                </div>
              )}
            </>
          )}
          <div>
            <dt>Batches you can add</dt>
            <dd>{brewfather.candidates}</dd>
          </div>
        </dl>
        <p class="muted">
          Each hour, Tapboard refreshes beers in kegs, batches being brewed, and ones that are new,
          changed or failed. The others take turns, so a large library is spread over several hours.
        </p>
        <ActionForm
          {...bindings}
          action={`${actions}/sync`}
          label="Refresh Brewfather now"
          submitClass={secondary}
        />
      </Section>
      <Section
        id="connection-gives"
        title="What it gives"
        intro="Batches with these statuses can be added on the Beverages page. Linked beverages keep updating either way."
      >
        <ActionForm
          {...bindings}
          action={`${actions}/discovery-statuses`}
          fields={{ updatedAt: brewfather.revision }}
          label="Save batch statuses"
          submitClass={secondary}
          autosave
        >
          <fieldset class="fieldset">
            <legend>Batch statuses</legend>
            <div class="auto-grid auto-grid--sm">
              {brewfather.statuses.map(({ name, label, checked }) => (
                <Toggle key={name} name={name} checked={checked}>
                  {label}
                </Toggle>
              ))}
            </div>
          </fieldset>
        </ActionForm>
      </Section>
    </>
  );
}

function Address({
  view,
  actions,
  destination,
  ...bindings
}: Part & { destination: DestinationView }) {
  const { broker, credential, revision } = destination;
  const fields = { updatedAt: revision };
  const isHomeAssistant = view.kind === "home-assistant";
  return (
    <Section
      id="connection-settings"
      title={
        broker ? "Address and sign-in" : isHomeAssistant ? "Address and access token" : "Address"
      }
    >
      {broker ? (
        <dl class="key-value-list">
          <div>
            <dt>Address</dt>
            <dd>
              <code>{broker.url}</code>
            </dd>
          </div>
          <div>
            <dt>User name</dt>
            <dd>{broker.username || "None"}</dd>
          </div>
          <div>
            <dt>Password</dt>
            <dd>{credential.label}</dd>
          </div>
        </dl>
      ) : (
        <p class="muted">
          {isHomeAssistant
            ? `Access token: ${credential.label}. If the scheme, host or port changes, Tapboard discards the saved token and the events still waiting, so enter the token for the new address too.`
            : `Address: ${credential.label}. Tapboard never shows it and doesn't follow redirects. If the scheme, host or port changes, Tapboard discards the saved secret header values and the events still waiting.`}
        </p>
      )}
      <details class="disclosure">
        <summary>{broker ? "Change address or sign-in" : "Change address"}</summary>
        <ActionForm
          {...bindings}
          action={`${actions}/endpoint`}
          fields={fields}
          label={broker ? "Save address and sign-in" : "Change address"}
          submitClass={secondary}
        >
          {broker ? (
            <BrokerFields broker={broker} />
          ) : (
            <div class="auto-grid auto-grid--lg">
              <Field label="New address">
                <input
                  name="url"
                  type="url"
                  maxLength={2048}
                  required
                  autoComplete="off"
                  data-secret
                />
              </Field>
              {isHomeAssistant && (
                <Field label="Token for the new address">
                  <input
                    name="token"
                    type="password"
                    maxLength={4096}
                    autoComplete="new-password"
                  />
                </Field>
              )}
            </div>
          )}
        </ActionForm>
      </details>
      {isHomeAssistant && (
        <>
          <details class="disclosure">
            <summary>Replace token</summary>
            <ActionForm
              {...bindings}
              action={`${actions}/token`}
              label="Replace token"
              submitClass={secondary}
            >
              <Field label="New access token">
                <input
                  name="token"
                  type="password"
                  maxLength={4096}
                  autoComplete="new-password"
                  required
                />
              </Field>
            </ActionForm>
          </details>
          {credential.isSaved && (
            <Permanent
              {...bindings}
              action={actions.replace(/actions$/u, "token/actions/remove")}
              label="Remove token and stop sending"
              summary="Remove token"
            />
          )}
        </>
      )}
      {!broker && <Headers {...bindings} view={view} actions={actions} destination={destination} />}
    </Section>
  );
}

function Headers({
  view: _view,
  actions,
  destination,
  ...bindings
}: Part & { destination: DestinationView }) {
  const { staticHeaders, secretHeaders } = destination;
  const count = staticHeaders.length + secretHeaders.length;
  return (
    <details class="disclosure">
      <summary>
        Extra headers
        <small>
          {count === 0
            ? "None"
            : [...staticHeaders, ...secretHeaders].map(({ name }) => name).join(", ")}
        </small>
      </summary>
      <ActionForm
        {...bindings}
        action={`${actions}/headers`}
        fields={{ updatedAt: destination.revision }}
        label="Save headers"
        submitClass={secondary}
        class="form form--wide"
      >
        <HeaderFields
          api={bindings.api}
          staticHeaders={staticHeaders}
          secretHeaders={secretHeaders}
          max={destination.maxHeaders}
        />
      </ActionForm>
      {secretHeaders.map(({ name, slot, label }) => (
        <div class="outbound-secret-row" key={slot}>
          <span>
            <strong>{name}</strong>
            <small>Secret value: {label}</small>
          </span>
          <ActionForm
            {...bindings}
            action={`${actions}/header-secret`}
            fields={{ slot }}
            label="Replace value"
            submitClass={secondary}
          >
            <Field label={`New value for ${name}`}>
              <input
                name="secret"
                type="password"
                maxLength={1024}
                autoComplete="new-password"
                required
              />
            </Field>
          </ActionForm>
          <Permanent
            {...bindings}
            action={actions.replace(/actions$/u, "header-secret/actions/remove")}
            fields={{ slot }}
            label="Remove value and stop sending"
            summary="Remove value"
          />
        </div>
      ))}
    </details>
  );
}

function Readings({ view }: { view: ConnectionView }) {
  return (
    <Section id="connection-latest" title="What it gives">
      {view.readings.length === 0 ? (
        <p class="empty-state">No readings yet.</p>
      ) : (
        <table class="table">
          <caption class="sr-only">Newest readings</caption>
          <thead>
            <tr>
              <th scope="col">Reading</th>
              <th scope="col">Value</th>
              <th scope="col">Tap</th>
              <th scope="col">Received</th>
            </tr>
          </thead>
          <tbody>
            {view.readings.map((reading) => (
              <tr key={`${reading.label}:${reading.goesTo}`}>
                <th scope="row">{reading.label}</th>
                <td data-label="Value">{reading.value}</td>
                <td data-label="Tap">{reading.goesTo}</td>
                <td data-label="Received">
                  <Time time={reading.received} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

/** What the device's own JSON, Home Assistant's sensors or a broker's topics say, and become. */
function Latest({ latest, isRemoved }: { latest: LatestView; isRemoved: boolean }) {
  const { isMapped, rows, shape, mapping } = latest;
  return (
    <Section
      id="connection-latest"
      title="What it gives"
      intro={
        latest.received && (
          <>
            Last message <Time time={latest.received} />
          </>
        )
      }
      actions={isRemoved ? [] : [{ ...mapping, primary: !isMapped }]}
    >
      {isMapped ? (
        <table class="table">
          <caption class="sr-only">What each mapped field becomes</caption>
          <thead>
            <tr>
              <th scope="col">{latest.noun}</th>
              <th scope="col">Received</th>
              <th scope="col">Becomes</th>
              <th scope="col">Goes to</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <th scope="row">
                  <code>{row.field}</code>
                </th>
                <td data-label="Received">
                  {row.received}
                  {row.at && (
                    <small class="connection-line">
                      <Time time={row.at} />
                    </small>
                  )}
                </td>
                <td data-label="Becomes">{row.becomes ?? "Nothing"}</td>
                <td data-label="Goes to">{row.goesTo}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !shape && <p class="empty-state">{latest.nothingYet}</p>
      )}
      {latest.missing && <p class="muted">{latest.missing}</p>}
      {shape && (
        <>
          <p>
            {isMapped
              ? "The last message had none of the mapped fields. It had these:"
              : `The last message had these fields.${isRemoved ? "" : " Edit the mapping to choose what they mean."}`}
          </p>
          {shape.length === 0 ? (
            <p class="muted">None: it was empty.</p>
          ) : (
            <table class="table">
              <caption class="sr-only">Fields of the last message</caption>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Type</th>
                </tr>
              </thead>
              <tbody>
                {shape.map(({ field, type }) => (
                  <tr key={field}>
                    <th scope="row">
                      <code>{field}</code>
                    </th>
                    <td data-label="Type">{type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Section>
  );
}

function Taps({ taps, ...bindings }: FormBindings & { taps: readonly ConnectionTap[] }) {
  return (
    <Section
      id="connection-taps"
      title="Taps that use it"
      intro="For each Tap, choose which device decides the level, the temperature and the pours."
    >
      {!taps.some(({ roles }) => roles) && (
        <p class="muted">{taps.length === 0 ? "There are no Taps yet." : "No Tap uses it yet."}</p>
      )}
      {taps.map((tap) => (
        <Tap key={tap.id} tap={tap} {...bindings} />
      ))}
    </Section>
  );
}

function Tap({ tap, ...bindings }: FormBindings & { tap: ConnectionTap }) {
  // Each Tap is a record of its own, with its own chain of saved revisions.
  const revision = useRef<FormBindings["revision"]["current"]>(undefined);
  const [isOpen, setIsOpen] = useState(false);
  return (
    <details class="disclosure" onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary>
        {tap.label}
        <small>{tap.roles || "Doesn't use it"}</small>
      </summary>
      {isOpen && (
        <>
          <TapSources
            {...bindings}
            // The save belongs to the Tap, and the page stays here.
            saved={bindings.refresh}
            revision={revision}
            tapId={tap.id}
            updatedAt={tap.updatedAt}
            jobs={tap.jobs}
          />
          <p>
            <AdminLink href={tap.href}>{tap.label}'s other sensor settings</AdminLink>
          </p>
        </>
      )}
    </details>
  );
}

function Gets({
  view,
  actions,
  destination,
  ...bindings
}: Part & { destination: DestinationView }) {
  const { broker, held, waiting, events } = destination;
  const fields = { updatedAt: destination.revision };
  if (view.isRemoved)
    return broker ? null : (
      <Section id="connection-gets" title="What it got">
        <p>
          {events
            .filter(({ checked }) => checked)
            .map(({ label }) => label)
            .join(", ") || "Nothing"}
        </p>
      </Section>
    );
  return (
    <>
      <Section id="connection-gets" title={broker ? "Name and network" : "Name and what it gets"}>
        {held && (
          <p>
            {held.count} {held.count === 1 ? "message waits" : "messages wait"} until {held.until},
            when quiet hours end.
          </p>
        )}
        {waiting > 0 && (
          <p>
            {waiting} {waiting === 1 ? "event is" : "events are"} waiting to be sent.
          </p>
        )}
        <ActionForm
          {...bindings}
          action={`${actions}/settings`}
          fields={fields}
          label="Save settings"
          submitClass={secondary}
          class="form form--wide"
          autosave
        >
          <NameField name="label" value={view.name} />
          {!broker && <EventFields events={events} />}
          {destination.webhookMethod && <MethodField value={destination.webhookMethod} />}
          {destination.allowPrivateNetwork !== null && (
            <PrivateNetwork
              checked={destination.allowPrivateNetwork}
              use={broker ? BROKER_NETWORK : undefined}
            />
          )}
        </ActionForm>
        <ActionForm
          {...bindings}
          action={`${actions}/required`}
          fields={{ ...fields, required: "false" }}
          label="Save"
          submitClass={secondary}
          autosave
        >
          <Toggle name="required" checked={destination.isRequired}>
            Required{" "}
            <small>
              {broker
                ? "A required connection that doesn't work shows as a connection problem on Home."
                : "Failed deliveries to a required connection show as a connection problem on Home."}
            </small>
          </Toggle>
        </ActionForm>
      </Section>
      <Section id="connection-outputs" title={broker ? "What it gets" : "How it gets it"}>
        <table class="table">
          <caption class="sr-only">Settings for what is sent</caption>
          <thead>
            <tr>
              <th scope="col">Setting</th>
              <th scope="col">Now</th>
            </tr>
          </thead>
          <tbody>
            {destination.outputs.map(({ label, value, href }) => (
              <tr key={href}>
                <th scope="row">
                  <AdminLink href={href}>{label}</AdminLink>
                </th>
                <td class="table__text" data-label="Now">
                  {value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </>
  );
}

function Undelivered({
  view,
  actions,
  destination,
  ...bindings
}: Part & { destination: DestinationView }) {
  const deliveries = actions.replace(/actions$/u, "deliveries");
  return (
    <Section
      id="connection-undelivered"
      title="Not delivered"
      intro="Tapboard stopped trying to send these."
    >
      <table class="table table--wide">
        <caption class="sr-only">Events that were not delivered</caption>
        <thead>
          <tr>
            <th scope="col">Event</th>
            <th scope="col">When</th>
            <th scope="col">Why</th>
            <th scope="col">
              <span class="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {destination.undelivered.map((item) => (
            <tr key={item.id}>
              <th scope="row">{item.event}</th>
              <td data-label="When">
                <Time time={item.created} />
              </td>
              <td class="table__text" data-label="Why">
                {item.problem}
              </td>
              <td>
                {!view.isRemoved && (
                  <div class="cluster">
                    <ActionForm
                      {...bindings}
                      action={`${deliveries}/${encodeURIComponent(item.id)}/actions/retry`}
                      label="Retry"
                      submitClass={secondary}
                      leaves="always"
                    />
                    <ActionForm
                      {...bindings}
                      action={`${deliveries}/${encodeURIComponent(item.id)}/actions/dismiss`}
                      label="Dismiss"
                      submitClass={danger}
                      leaves="always"
                    />
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

function History({ entries }: { entries: readonly ConnectionHistoryEntry[] }) {
  const older = entries.slice(HISTORY_SHOWN);
  return (
    <Section id="connection-history" title="History" intro="The last 200 results.">
      {entries.length === 0 ? (
        <p class="empty-state">Nothing has happened yet.</p>
      ) : (
        <Results caption="Newest results" entries={entries.slice(0, HISTORY_SHOWN)} />
      )}
      {older.length > 0 && (
        <details class="disclosure">
          <summary>Show {older.length} older</summary>
          <Results caption="Older results" entries={older} />
        </details>
      )}
    </Section>
  );
}

function Results({
  caption,
  entries,
}: {
  caption: string;
  entries: readonly ConnectionHistoryEntry[];
}) {
  return (
    <table class="table">
      <caption class="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Result</th>
          <th scope="col">What happened</th>
          <th scope="col">When</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry, index) => (
          <tr key={index}>
            <td>
              <Badge badge={entry.badge} />
            </td>
            <td class="table__text" data-label="What happened">
              {entry.sentence}
              {entry.repeats && <small class="connection-line">{entry.repeats}</small>}
            </td>
            <td data-label="When">
              <Time time={entry} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
