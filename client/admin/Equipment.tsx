import type {
  EquipmentKindOption,
  EquipmentListView,
  EquipmentView,
  NewEquipmentView,
} from "../../src/shared/web/admin-equipment.ts";
import { Choice } from "../shared/components/Choice.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  Field,
  secondary,
  type FormBindings,
} from "./forms.tsx";
import { Kegs } from "./Kegs.tsx";
import { Blockers, openRow, Section, Tabs, Time } from "./parts.tsx";
import { AdminView, HARDWARE, type PageProps } from "./view.tsx";

const LIST = "/admin/equipment";
const API = "/api/admin/equipment";
const PARENTS = [HARDWARE, { label: "Equipment", href: LIST }];

export function Equipment(page: PageProps) {
  if (!page.path.startsWith(LIST)) return <Kegs {...page} />;
  const id = page.path.split("/")[3];
  if (id === undefined)
    return (
      <AdminView<EquipmentListView> {...page} resource={`${API}/views/list`} heading="Equipment">
        {(view) => <EquipmentList view={view} />}
      </AdminView>
    );
  if (id === "new")
    return (
      <AdminView<NewEquipmentView>
        {...page}
        resource={`${API}/views/new`}
        heading="Add Equipment"
        title="Add Equipment · Equipment"
        isLive={false}
      >
        {(view, bindings) => <NewEquipment view={view} {...bindings} />}
      </AdminView>
    );
  return (
    <AdminView<EquipmentView> {...page} resource={`${API}/${id}/view`} heading="Equipment">
      {(view, bindings) => <Detail view={view} {...bindings} />}
    </AdminView>
  );
}

function EquipmentList({ view }: { view: EquipmentListView }) {
  return (
    <>
      <Breadcrumb title="Equipment" parents={[HARDWARE]} />
      <header class="page-header">
        <h1>Equipment</h1>
        <p>
          Things with a sensor that belong to no Tap, such as a CO₂ tank or a keezer. Only Admin
          shows them.
        </p>
      </header>
      <Tabs tabs={view.tabs} />
      <Section
        id="equipment-list"
        title="Other equipment"
        actions={[{ label: "Add Equipment", href: `${LIST}/new`, primary: true }]}
      >
        {view.equipment.length === 0 ? (
          <p class="empty-state">No Equipment yet.</p>
        ) : (
          <table class="table table--library">
            <caption class="sr-only">Equipment</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Now</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody onClick={openRow}>
              {view.equipment.map((item) => (
                <tr key={item.href} data-row-href={item.href}>
                  <th scope="row">
                    <AdminLink href={item.href}>{item.name}</AdminLink>
                    {item.kind && <small class="connection-line">{item.kind}</small>}
                  </th>
                  <td data-label="Now">{item.values || "Nothing yet"}</td>
                  <td data-label="Status">
                    <Badge badge={item.badge} />
                    {item.detail && <small class="connection-line">{item.detail}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  );
}

function Details({
  kinds,
  name,
  kind,
}: {
  kinds: readonly EquipmentKindOption[];
  name?: string;
  kind?: string;
}) {
  return (
    <div class="auto-grid auto-grid--sm">
      <Field label="Name">
        <input name="name" maxLength={60} autoComplete="off" defaultValue={name} required />
      </Field>
      <Field label="Kind">
        <select name="kind">
          {kinds.map(({ value, label }) => (
            <Choice key={value} value={value} selected={value === kind}>
              {label}
            </Choice>
          ))}
        </select>
      </Field>
    </div>
  );
}

function NewEquipment({ view, ...bindings }: FormBindings & { view: NewEquipmentView }) {
  return (
    <>
      <Breadcrumb title="Add Equipment" parents={PARENTS} />
      <header class="page-header">
        <h1>Add Equipment</h1>
        <p>Name it now. You can map a connection to it and set its limits afterward.</p>
      </header>
      <section aria-label="Details">
        <ActionForm
          {...bindings}
          action={`${API}/actions/create`}
          label="Add Equipment"
          after={
            <AdminLink class={secondary} href={LIST}>
              Cancel
            </AdminLink>
          }
        >
          <Details kinds={view.kinds} />
        </ActionForm>
      </section>
    </>
  );
}

function Detail({ view, ...bindings }: FormBindings & { view: EquipmentView }) {
  const base = `${API}/${view.id}`;
  const fields = { updatedAt: view.updatedAt };
  return (
    <>
      <Breadcrumb title={view.name} parents={PARENTS} />
      <header class="page-header">
        <h1>{view.name}</h1>
        <p>{view.kindLabel}</p>
        <Badge badge={view.badge} />
      </header>
      {view.problems.length > 0 && <p class="warning">{view.problems.join(". ")}.</p>}
      <Section id="equipment-readings" title="Latest readings">
        <Readings readings={view.readings} />
      </Section>
      {view.limits.length > 0 && (
        <Section
          id="equipment-limits"
          title="Limits"
          intro="Tapboard warns you below the low limit or above the high one, once it lasted the whole wait. Leave both empty for no warning. It also warns when readings stop."
        >
          {view.limits.map((limit) => (
            <ActionForm
              {...bindings}
              key={limit.metric}
              action={`${base}/limits/actions/${limit.metric}`}
              fields={{ ...fields, units: view.units }}
              label={`Save ${limit.title.toLowerCase()} limits`}
              submitClass={secondary}
              conflictHelp={<p>Check the limits, then save again.</p>}
            >
              <h3>{limit.title}</h3>
              <div class="auto-grid auto-grid--sm">
                <Field label={`Low limit (${limit.unit})`}>
                  <input
                    name="low"
                    type="number"
                    step="any"
                    placeholder="None"
                    defaultValue={limit.low}
                  />
                </Field>
                <Field label={`High limit (${limit.unit})`}>
                  <input
                    name="high"
                    type="number"
                    step="any"
                    placeholder="None"
                    defaultValue={limit.high}
                  />
                </Field>
                <Field label="Wait (minutes)">
                  <input
                    name="wait"
                    type="number"
                    min="0"
                    max="1440"
                    step="any"
                    defaultValue={limit.wait}
                    required
                  />
                </Field>
              </div>
            </ActionForm>
          ))}
        </Section>
      )}
      <Section id="equipment-warnings" title="Warnings">
        <Warnings warnings={view.warnings} base={base} {...bindings} />
      </Section>
      <Section id="equipment-details" title="Details">
        <ActionForm
          {...bindings}
          action={`${base}/actions/update`}
          fields={fields}
          label="Save details"
          submitClass={secondary}
          autosave
        >
          <Details kinds={view.kinds} name={view.name} kind={view.kind} />
        </ActionForm>
      </Section>
      <Section class="card card--danger" id="equipment-remove" title="Remove this Equipment">
        {view.removeBlockers.length > 0 ? (
          <Blockers items={view.removeBlockers} />
        ) : (
          <>
            <p class="muted">Its limits and past warnings are deleted with it.</p>
            <details class="disclosure">
              <summary>Remove Equipment</summary>
              <ActionForm
                {...bindings}
                action={`${base}/actions/remove`}
                label="Remove Equipment"
                submitClass={danger}
              />
            </details>
          </>
        )}
      </Section>
    </>
  );
}

function Readings({ readings }: Pick<EquipmentView, "readings">) {
  if (readings.length === 0)
    return (
      <p class="muted">
        No connection gives it readings yet. Open the connection of its sensor in{" "}
        <AdminLink href="/admin/connections">Connections</AdminLink>, and choose this Equipment in
        its mapping.
      </p>
    );
  return (
    <table class="table table--wide">
      <caption class="sr-only">Latest readings</caption>
      <thead>
        <tr>
          <th scope="col">Reading</th>
          <th scope="col">Now</th>
          <th scope="col">Measured</th>
          <th scope="col">Comes from</th>
        </tr>
      </thead>
      <tbody>
        {readings.map((reading) => (
          <tr key={reading.label}>
            <th scope="row">{reading.label}</th>
            <td data-label="Now">{reading.value ?? "Nothing yet"}</td>
            <td data-label="Measured">
              {reading.measured ? <Time time={reading.measured} /> : "Never"}
              {reading.isOld && <span class="muted"> (old)</span>}
            </td>
            <td data-label="Comes from">
              <AdminLink href={reading.connection.href}>{reading.connection.label}</AdminLink>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Warnings({
  warnings,
  base,
  ...bindings
}: FormBindings & Pick<EquipmentView, "warnings"> & { base: string }) {
  if (warnings.length === 0) return <p class="empty-state">No warnings yet.</p>;
  return (
    <table class="table">
      <caption class="sr-only">Warnings, newest first</caption>
      <thead>
        <tr>
          <th scope="col">Warning</th>
          <th scope="col">Started</th>
          <th scope="col">Ended</th>
        </tr>
      </thead>
      <tbody>
        {warnings.map((warning) => (
          <tr key={warning.id}>
            <th scope="row">
              {warning.label}
              {warning.value && ` (${warning.value})`}
            </th>
            <td data-label="Started">
              <Time time={warning.started} />
            </td>
            <td data-label="Ended">
              {warning.ended ? (
                <Time time={warning.ended} />
              ) : warning.isSeen ? (
                "Not yet, marked as seen"
              ) : (
                <ActionForm
                  {...bindings}
                  leaves
                  action={`${base}/warnings/${warning.id}/actions/acknowledge`}
                  label="Mark as seen"
                  submitClass={secondary}
                />
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
