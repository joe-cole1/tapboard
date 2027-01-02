import { useState } from "preact/hooks";
import type {
  ConnectionKindsView,
  ConnectionsView,
  ConnectionView,
  FilterView,
  FormatView,
  IssuedKey,
  LiveStateView,
  MappingView,
  NewConnectionView,
} from "../../src/shared/web/admin-connections.ts";
import { ConnectionDetail } from "./ConnectionDetail.tsx";
import {
  BrewfatherFields,
  BROKER_NETWORK,
  BrokerFields,
  CONNECTIONS,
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
import { ConnectionMapping } from "./ConnectionMapping.tsx";
import { Filter, LiveState, MessageFormat } from "./ConnectionOutputs.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  Field,
  primary,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { OneTimeKey } from "./OneTimeKey.tsx";
import { FilterForm, openRow } from "./parts.tsx";
import { AdminView, HARDWARE, type PageProps } from "./view.tsx";

const LIST = CONNECTIONS.href;
const API = "/api/admin/connections";
export function Connections(page: PageProps) {
  const [id, part] = page.path.split("/").slice(3);
  if (id === undefined)
    return (
      <AdminView<ConnectionsView> {...page} resource={`${API}/views/list`} heading="Connections">
        {(view) => (
          <ConnectionList view={view} isSimulation={page.api.workspace.value === "simulation"} />
        )}
      </AdminView>
    );
  if (id === "new")
    return part === undefined ? (
      <AdminView<ConnectionKindsView>
        {...page}
        resource={`${API}/views/new`}
        heading="Add connection"
        title="Add connection · Connections"
        isLive={false}
      >
        {(view) => <Kinds view={view} />}
      </AdminView>
    ) : (
      <AdminView<NewConnectionView>
        {...page}
        resource={`${API}/views/new/${part}`}
        heading="Add connection"
        title="Add connection · Connections"
        isLive={false}
      >
        {(view, bindings) => <NewConnection view={view} {...bindings} />}
      </AdminView>
    );
  const resource = `${API}/${id}`;
  switch (part) {
    case "mapping":
      return (
        <AdminView<MappingView> {...page} resource={`${resource}/mapping/view`} heading="Mapping">
          {(view, bindings) => <ConnectionMapping view={view} {...bindings} />}
        </AdminView>
      );
    case "filter":
      return (
        <AdminView<FilterView> {...page} resource={`${resource}/filter/view`} heading="Filter">
          {(view, bindings) => <Filter view={view} {...bindings} />}
        </AdminView>
      );
    case "format":
      return (
        <AdminView<FormatView>
          {...page}
          resource={`${resource}/format/view`}
          heading="Message format"
        >
          {(view, bindings) => <MessageFormat view={view} {...bindings} />}
        </AdminView>
      );
    case "live-state":
      return (
        <AdminView<LiveStateView>
          {...page}
          resource={`${resource}/live-state/view`}
          heading="Live state"
        >
          {(view, bindings) => <LiveState view={view} {...bindings} />}
        </AdminView>
      );
    default:
      return (
        <AdminView<ConnectionView> {...page} resource={`${resource}/view`} heading="Connection">
          {(view, bindings) => <ConnectionDetail view={view} {...bindings} />}
        </AdminView>
      );
  }
}

function ConnectionList({ view, isSimulation }: { view: ConnectionsView; isSimulation: boolean }) {
  return (
    <>
      <Breadcrumb title="Connections" parents={[HARDWARE]} />
      <header class="page-header">
        <h1>Connections</h1>
        <p>Everything that gives Tapboard data or gets it from Tapboard.</p>
      </header>
      {isSimulation ? (
        <p class="muted">These are samples. Connections can't be added or changed in Simulation.</p>
      ) : (
        <div class="cluster page-actions">
          <AdminLink class={primary} href={`${LIST}/new`}>
            Add connection
          </AdminLink>
        </div>
      )}
      <FilterForm filter={view.filter} />
      <section aria-label="Connections">
        {view.connections.length === 0 ? (
          <p class="empty-state">
            {view.hasAny || view.filter.clearHref
              ? "No matching connections."
              : "No connections yet."}
          </p>
        ) : (
          <table class="table table--library">
            <caption class="sr-only">Connections</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody onClick={openRow}>
              {view.connections.map((connection) => (
                <tr key={connection.id} data-row-href={connection.href}>
                  <th scope="row">
                    <AdminLink href={connection.href}>{connection.name}</AdminLink>
                    <small class="connection-line">{connection.about}</small>
                  </th>
                  <td data-label="Status">
                    <Badge badge={connection.badge} />
                    <small class="connection-line">{connection.detail}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p class="muted">
          Recipe files need no connection. Import them on{" "}
          <AdminLink href="/admin/beverages">Beverages</AdminLink>.
        </p>
      </section>
    </>
  );
}

function Kinds({ view }: { view: ConnectionKindsView }) {
  return (
    <>
      <Breadcrumb title="Add connection" parents={PARENTS} />
      <header class="page-header">
        <h1>Add connection</h1>
        <p>What do you want to connect?</p>
      </header>
      <section class="auto-grid auto-grid--md" aria-label="Kinds of connection">
        {view.kinds.map(({ label, text, href }) => (
          <article class="card" key={href}>
            <div class="header-row">
              <h2>
                <AdminLink href={href}>{label}</AdminLink>
              </h2>
            </div>
            <p>{text}</p>
          </article>
        ))}
      </section>
    </>
  );
}

const DEVICE_KINDS = ["scale", "json-webhook", "json-polling", "read-key", "maintenance-key"];

function NewConnection({ view, ...bindings }: FormBindings & { view: NewConnectionView }) {
  const { kind, title } = view;
  const [issued, setIssued] = useState<IssuedKey>();
  if (issued) return <OneTimeKey api={bindings.api} issued={issued} />;
  const isBrewfather = kind === "brewfather";
  return (
    <>
      <Breadcrumb
        title={title}
        parents={[...PARENTS, { label: "Add connection", href: `${LIST}/new` }]}
      />
      <header class="page-header">
        <h1>{title}</h1>
        <p>{view.text}</p>
      </header>
      <section aria-label={title}>
        {isBrewfather && !view.canStoreSecrets && <NoSecretStorage />}
        <ActionForm
          {...bindings}
          saved={(reply) => (reply.key ? setIssued(reply.key) : bindings.saved(reply))}
          action={isBrewfather ? `${API}/brewfather/actions/account` : `${API}/new/actions/${kind}`}
          fields={isBrewfather ? { updatedAt: "" } : {}}
          label={title}
          class={DEVICE_KINDS.includes(kind) || isBrewfather ? "form" : "form form--wide"}
          after={
            <AdminLink class={secondary} href={LIST}>
              Cancel
            </AdminLink>
          }
        >
          <KindFields view={view} api={bindings.api} />
        </ActionForm>
      </section>
    </>
  );
}

function KindFields({ view, api }: Pick<FormBindings, "api"> & { view: NewConnectionView }) {
  switch (view.kind) {
    case "scale":
      return (
        <>
          <NameField />
          <p class="muted">Tapboard then shows its key once.</p>
        </>
      );
    case "json-webhook":
      return (
        <>
          <NameField />
          <KeyPlace isInAddress={false} />
          <p class="muted">Tapboard then shows the address and its key once.</p>
        </>
      );
    case "json-polling":
      return (
        <>
          <NameField />
          <PollingFields polling={null} intervals={view.pollIntervals} />
          <p class="muted">
            Tapboard then reads the address once, and you choose what each field means.
          </p>
        </>
      );
    case "maintenance-key":
      return (
        <>
          <NameField />
          <p class="muted">Tapboard then shows the address and the key once.</p>
        </>
      );
    case "read-key":
      return (
        <>
          {view.readKey && <ReadScope fields={view.readKey} />}
          <p class="muted">Tapboard then shows the address and the key once.</p>
        </>
      );
    case "brewfather":
      return <BrewfatherFields keyLabel="API key" />;
    default:
      return <DestinationFields view={view} api={api} />;
  }
}

function DestinationFields({ view, api }: Pick<FormBindings, "api"> & { view: NewConnectionView }) {
  const { kind } = view;
  const isBroker = kind === "mqtt";
  return (
    <>
      <NameField name="label" />
      {isBroker ? (
        <>
          <BrokerFields broker={null} />
          <PrivateNetwork checked={false} use={BROKER_NETWORK} />
          <p class="muted">Nothing is read or sent yet. You choose that next.</p>
        </>
      ) : kind === "home-assistant" ? (
        <>
          <div class="auto-grid auto-grid--lg">
            <Field label="Address">
              <input
                name="baseUrl"
                type="url"
                maxLength={2048}
                placeholder="http://homeassistant.lan:8123"
                required
                autoComplete="off"
              />
            </Field>
            <Field label="Access token">
              <input name="token" type="password" maxLength={4096} autoComplete="new-password" />
            </Field>
          </div>
          <p class="muted">
            Create a long-lived access token on your Home Assistant profile page. Tapboard never
            shows it again.
          </p>
        </>
      ) : (
        <>
          <Field label={kind === "discord" ? "Discord webhook address" : "Address"}>
            <input
              name="webhookUrl"
              type="url"
              maxLength={2048}
              required
              autoComplete="off"
              data-secret
            />
          </Field>
          <p class="muted">Tapboard never shows the address again, and doesn't follow redirects.</p>
          {kind === "webhook" && (
            <>
              <MethodField value="POST" />
              <PrivateNetwork checked={false} />
              <Field
                label="Message format"
                help="Names add the Tap, the beverage and the Equipment. You can write your own JSON after adding it."
              >
                <select name="payloadFormat">
                  <option value="standard">Standard Tapboard JSON</option>
                  <option value="names">Standard JSON with names</option>
                </select>
              </Field>
            </>
          )}
        </>
      )}
      {!isBroker && <EventFields events={view.events} />}
      <div class="auto-grid auto-grid--md">
        <Toggle name="enabled" checked>
          Turned on{" "}
          <small>
            {isBroker
              ? "Turn off to add it without connecting yet."
              : "Turn off to add it without sending anything yet."}
          </small>
        </Toggle>
        <Toggle name="required">
          Required{" "}
          <small>
            {isBroker
              ? "Show it on Home when it doesn't work."
              : "Show failed deliveries as a connection problem on Home."}
          </small>
        </Toggle>
      </div>
      {kind !== "discord" && !isBroker && (
        <HeaderFields api={api} staticHeaders={[]} secretHeaders={[]} max={view.maxHeaders} />
      )}
    </>
  );
}
