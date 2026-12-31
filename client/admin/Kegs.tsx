import type {
  KegListView,
  KegView,
  KegWeighView,
  NewKegView,
} from "../../src/shared/web/admin-kegs.ts";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  Field,
  primary,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Choice } from "../shared/components/Choice.tsx";
import {
  Blockers,
  Confirmation,
  Copy,
  FilterForm,
  KegPicture,
  Pagination,
  Section,
  Tabs,
} from "./parts.tsx";
import { ScaleReading, useScaleReading } from "./scale-reading.tsx";
import { AdminView, type PageProps } from "./view.tsx";

const LIST = "/admin/keg-room/kegs";
const API = "/api/admin/kegs";
const HARDWARE = { label: "Hardware & Settings", href: "/admin/sections/hardware" };
const PARENTS = [HARDWARE, { label: "Kegs", href: LIST }];

export function Kegs(page: PageProps) {
  const [id, step] = page.path.split("/").slice(4);
  if (id === undefined)
    return (
      <AdminView<KegListView> {...page} resource={`${API}/views/list`} heading="Kegs">
        {(view) => <KegList view={view} />}
      </AdminView>
    );
  if (id === "new")
    return (
      <AdminView<NewKegView>
        {...page}
        resource={`${API}/views/new`}
        heading="Add Keg"
        title="Add Keg · Kegs"
        isLive={false}
      >
        {(view, bindings) => <NewKeg view={view} {...bindings} />}
      </AdminView>
    );
  if (step === "weigh")
    return (
      <AdminView<KegWeighView>
        {...page}
        resource={`${API}/${id}/view/weigh`}
        heading="Weigh the empty keg"
      >
        {(view, bindings) => <WeighKeg view={view} {...bindings} />}
      </AdminView>
    );
  return (
    <AdminView<KegView> {...page} resource={`${API}/${id}/view`} heading="Keg">
      {(view, bindings) => <Keg view={view} {...bindings} />}
    </AdminView>
  );
}

function KegList({ view }: { view: KegListView }) {
  const { filter, kegs, pagination } = view;
  return (
    <>
      <Breadcrumb title="Kegs" parents={[HARDWARE]} />
      <header class="page-header">
        <h1>Kegs</h1>
        <p>The kegs you own, full or empty.</p>
      </header>
      <Tabs tabs={view.tabs} />
      <Section
        id="keg-filters"
        title="Find a Keg"
        intro={`${pagination.total} Keg${pagination.total === 1 ? "" : "s"}`}
        actions={[{ label: "Add Keg", href: `${LIST}/new`, primary: true }]}
      >
        <FilterForm filter={filter} />
      </Section>
      <section aria-label="Kegs">
        {kegs.length === 0 ? (
          <p class="empty-state">{filter.clearHref ? "No matching Kegs." : "No Kegs yet."}</p>
        ) : (
          <table class="table table--wide table--library">
            <caption class="sr-only">Kegs</caption>
            <thead>
              <tr>
                {["Keg", "Holds", "Capacity", "Empty weight", "Status", "History", "Action"].map(
                  (heading) => (
                    <th scope="col" key={heading}>
                      {heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {kegs.map((keg) => (
                <tr key={keg.id}>
                  <th scope="row">
                    <div class="library-cell">
                      <div class="library-cell__preview" aria-hidden="true">
                        <KegPicture vessel={keg.vessel} />
                      </div>
                      <AdminLink class="library-cell__name" href={`${LIST}/${keg.id}`}>
                        {keg.name}
                      </AdminLink>
                    </div>
                  </th>
                  <td data-label="Holds">
                    {keg.holds ? (
                      <AdminLink href={keg.holds.href}>{keg.holds.label}</AdminLink>
                    ) : (
                      <>
                        <span class="muted">Empty</span>
                        {keg.uncleaned && (
                          <small class="connection-line">Not cleaned since {keg.uncleaned}</small>
                        )}
                      </>
                    )}
                  </td>
                  <td data-label="Capacity">{keg.capacity}</td>
                  <td data-label="Empty weight">{keg.emptyWeight}</td>
                  <td data-label="Status">
                    <Badge badge={keg.badge} />
                  </td>
                  <td data-label="History">
                    {keg.history ? (
                      <AdminLink href={keg.history.href}>{keg.history.label}</AdminLink>
                    ) : (
                      <span class="muted">Never filled</span>
                    )}
                  </td>
                  <td>
                    <AdminLink class={secondary} href={`${LIST}/${keg.id}`}>
                      Open<span class="sr-only"> {keg.name}</span>
                    </AdminLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <Pagination label="Keg pages" pages={pagination} />
    </>
  );
}

function NewKeg({ view, ...bindings }: FormBindings & { view: NewKegView }) {
  const { preset, units } = view;
  return (
    <>
      <Breadcrumb title="Add Keg" parents={PARENTS} />
      <header class="page-header">
        <h1>Add Keg</h1>
        <p>Use the number written on the keg, so you can find it later.</p>
      </header>
      <Section id="new-keg-form" title="Keg details">
        <p class="cluster">
          Start with a typical keg:
          {view.presets.map((choice) => (
            <AdminLink
              key={choice.href}
              class={secondary}
              href={choice.href}
              current={choice.current ? "true" : undefined}
            >
              {choice.label}
            </AdminLink>
          ))}
        </p>
        <ActionForm
          {...bindings}
          action={`${API}/actions/create`}
          fields={{ units: units.system }}
          label="Add Keg"
          after={
            <AdminLink class={secondary} href={LIST}>
              Cancel
            </AdminLink>
          }
        >
          <Field label="Keg number">
            <input
              name="kegNumber"
              type="number"
              min="1"
              defaultValue={view.kegNumber ?? ""}
              required
            />
          </Field>
          <Field label="Label">
            <input name="label" maxLength={120} />
          </Field>
          <Field label={`Capacity (${units.capacity})`}>
            <input
              name="capacityMl"
              type="number"
              min="0.01"
              step="any"
              defaultValue={preset?.capacity}
              required
            />
          </Field>
          <details class="disclosure" open={preset !== null}>
            <summary>
              <span>
                <strong>Advanced settings</strong>
                <small>The empty keg's weight.</small>
              </span>
            </summary>
            <Field
              label={`Empty keg weight (${units.weight})`}
              help={
                preset &&
                `Typical for a ${preset.label}. Kegs differ by a pound or two, so weigh this one when it is empty.`
              }
            >
              <input
                name="currentTareG"
                type="number"
                min="0"
                step="any"
                defaultValue={preset?.emptyWeight}
              />
            </Field>
          </details>
        </ActionForm>
      </Section>
    </>
  );
}

function Keg({ view, ...bindings }: FormBindings & { view: KegView }) {
  const { deletion, holds, keg, uncleaned, units } = view;
  const action = `${API}/${keg.id}/actions`;
  const fields = { updatedAt: keg.updatedAt };
  return (
    <>
      <Breadcrumb title={`Keg ${keg.kegNumber}`} parents={PARENTS} />
      <header class="page-header">
        <h1>{view.title}</h1>
        <Badge badge={view.badge} />
      </header>
      {uncleaned && (
        <ActionForm
          {...bindings}
          leaves
          action={`${action}/maintenance`}
          fields={{ maintenanceType: "Cleaned" }}
          label="It is clean now"
          submitClass={secondary}
          class="cluster"
        >
          <p class="warning">Not cleaned since {uncleaned}.</p>
        </ActionForm>
      )}
      <Section id="keg-details" title="Details">
        <dl class="key-value-list">
          <div>
            <dt>Holds</dt>
            <dd>
              {holds ? (
                <>
                  <AdminLink href={holds.href}>{holds.label}</AdminLink> · {holds.state}
                </>
              ) : (
                "Empty"
              )}
            </dd>
          </div>
          <div>
            <dt>Empty weight</dt>
            <dd>
              {keg.emptyWeightLabel}
              {keg.isEstimate && <span class="muted"> (typical, not weighed)</span>} ·{" "}
              <AdminLink href={`${LIST}/${keg.id}/weigh`}>Weigh this empty keg</AdminLink>
            </dd>
          </div>
          <div>
            <dt>Last updated</dt>
            <dd>
              <time dateTime={keg.updatedAt}>{keg.updatedAtLabel}</time>
            </dd>
          </div>
        </dl>
        <ActionForm
          {...bindings}
          action={`${action}/update`}
          fields={fields}
          label="Save label"
          submitClass={secondary}
          autosave
        >
          <Field label="Label">
            <input name="label" maxLength={120} defaultValue={keg.label} />
          </Field>
        </ActionForm>
        <ActionForm
          {...bindings}
          action={`${action}/update`}
          fields={{ ...fields, units: units.system }}
          label="Save details"
          submitClass={secondary}
          autosave
        >
          <div class="auto-grid auto-grid--sm">
            <Field label="Keg number">
              <input
                name="kegNumber"
                type="number"
                min="1"
                defaultValue={String(keg.kegNumber)}
                required
              />
            </Field>
            <Field label={`Capacity (${units.capacity})`}>
              <input
                name="capacityMl"
                type="number"
                min="0.01"
                step="any"
                defaultValue={keg.capacity}
                required
              />
            </Field>
            <Field label="Status">
              <select name="isActive">
                <Choice value="true" selected={keg.isActive}>
                  Active
                </Choice>
                <Choice value="false" selected={!keg.isActive}>
                  Inactive
                </Choice>
              </select>
            </Field>
          </div>
        </ActionForm>
      </Section>
      <Section
        id="keg-fill-history"
        title="Fill history"
        actions={[{ label: "Keg Room", href: "/admin/keg-room" }]}
      >
        <FillHistory fills={view.fills} />
      </Section>
      <Section id="keg-maintenance" title="Maintenance">
        {view.maintenance.length === 0 ? (
          <p class="muted">No maintenance recorded yet.</p>
        ) : (
          <ul class="compact-list">
            {view.maintenance.map((item) => (
              <li key={item.id}>
                {item.type} · <time dateTime={item.recordedAt}>{item.recordedAtLabel}</time>
              </li>
            ))}
          </ul>
        )}
        <ActionForm
          {...bindings}
          action={`${action}/maintenance`}
          label="Record maintenance"
          submitClass={secondary}
        >
          <div class="auto-grid auto-grid--sm">
            <Field label="Type">
              <input name="maintenanceType" maxLength={80} list="keg-maintenance-types" required />
            </Field>
            <datalist id="keg-maintenance-types">
              {["Cleaned", "Sanitized", "Repaired"].map((type) => (
                <option key={type} value={type} />
              ))}
            </datalist>
            <Field label="Day">
              <input name="performedOn" type="date" max={view.today} defaultValue={view.today} />
            </Field>
            <Field label="Notes">
              <textarea name="notes" maxLength={2048} rows={2} />
            </Field>
          </div>
        </ActionForm>
      </Section>
      <Section
        id="keg-tag"
        title="Phone tag"
        intro="Write this address on an NFC tag with a tag app. It opens this keg on your phone, once you are signed in."
      >
        <div class="cluster">
          <code id="keg-tag-address">{view.tagAddress}</code>
          <Copy value={view.tagAddress} />
        </div>
      </Section>
      <section aria-labelledby="keg-advanced">
        <details class="disclosure">
          <summary>
            <span>
              <strong id="keg-advanced">Advanced settings</strong>
              <small>The empty keg's weight and its corrections.</small>
            </span>
          </summary>
          <EmptyWeight view={view} action={`${action}/update`} fields={fields} {...bindings} />
        </details>
      </section>
      <Section
        class="card card--danger"
        id="delete-keg"
        title="Delete Keg"
        intro="This removes the Keg with its weight and maintenance records."
      >
        {deletion.blockers.length > 0 ? (
          <Blockers items={deletion.blockers} />
        ) : (
          <>
            <p class="muted">{deletion.impact}</p>
            <details class="disclosure">
              <summary>Delete Keg</summary>
              <ActionForm
                {...bindings}
                action={`${action}/delete`}
                label="Delete Keg"
                submitClass={danger}
              >
                <Confirmation name="confirmation" value={deletion.confirmationLabel} />
                <Field label="Reason">
                  <input name="reason" maxLength={255} />
                </Field>
              </ActionForm>
            </details>
          </>
        )}
      </Section>
    </>
  );
}

function FillHistory({ fills }: Pick<KegView, "fills">) {
  if (fills.length === 0) return <p class="muted">Never filled.</p>;
  return (
    <table class="table">
      <caption class="sr-only">Filled Kegs in this Keg, newest first</caption>
      <thead>
        <tr>
          <th scope="col">Beverage</th>
          <th scope="col">Fill date</th>
          <th scope="col">State</th>
          <th scope="col">Ended</th>
        </tr>
      </thead>
      <tbody>
        {fills.map((fill) => (
          <tr key={fill.id}>
            <th scope="row">
              <AdminLink href={`/admin/keg-room/fills/${fill.id}`}>{fill.beverageName}</AdminLink>
            </th>
            <td data-label="Fill date">{fill.fillDate}</td>
            <td data-label="State">
              <Badge badge={fill.badge} />
            </td>
            <td data-label="Ended">
              {fill.endedAt ? <time dateTime={fill.endedAt}>{fill.endedAtLabel}</time> : "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EmptyWeight({
  view: { corrections, keg, units },
  action,
  fields,
  ...bindings
}: FormBindings & { view: KegView; action: string; fields: Record<string, string> }) {
  return (
    <>
      <ActionForm
        {...bindings}
        action={action}
        fields={{ ...fields, units: units.system }}
        label="Save weight"
        submitClass={secondary}
        autosave
      >
        <div class="auto-grid auto-grid--sm">
          <Field label={`Empty keg weight (${units.weight})`}>
            <input
              name="currentTareG"
              type="number"
              min="0"
              step="any"
              defaultValue={keg.emptyWeight}
              required
            />
          </Field>
          <Field label="Correction reason" help="Saved with the next change of weight.">
            {/* Starts empty again once a reason is recorded, so the next change needs its own. */}
            <input
              key={corrections.find(({ reason }) => reason !== null)?.id}
              name="reason"
              maxLength={255}
            />
          </Field>
        </div>
      </ActionForm>
      <h3>Weight corrections</h3>
      {corrections.length === 0 ? (
        <p class="muted">No corrections yet.</p>
      ) : (
        <ul class="compact-list">
          {corrections.map((item) => (
            <li key={item.id}>
              {item.change} · <time dateTime={item.recordedAt}>{item.recordedAtLabel}</time>
              {item.reason && ` · ${item.reason}`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function WeighKeg({ view, ...bindings }: FormBindings & { view: KegWeighView }) {
  const { choices, found, holds, keg, saved, scale } = view;
  const page = `${LIST}/${keg.id}`;
  const action = `${API}/${keg.id}/actions`;
  const scaleReading = useScaleReading({
    api: bindings.api,
    refresh: bindings.refresh,
    selection: scale !== null && found === null ? { tap: scale.tapId, keg: keg.id } : null,
    first: view.reading,
  });
  const { reading } = scaleReading;
  return (
    <>
      <Breadcrumb
        title="Weigh the empty keg"
        parents={[...PARENTS, { label: `Keg ${keg.number}`, href: page }]}
      />
      <header class="page-header">
        <h1>Weigh Keg {keg.number}</h1>
        <p>Weigh it empty, the way it stands when it is full: with the same lid and lines.</p>
      </header>
      {holds && (
        <p class="warning">
          Tapboard thinks this keg still holds {holds}. Weigh it only if it is empty.
        </p>
      )}
      {choices.length === 0 && (
        <section class="empty-state">
          <h2>No free scale</h2>
          <p>
            This needs a scale that sends its whole weight, under a Tap without a keg or under the
            Tap this keg is on.
          </p>
          <AdminLink class={secondary} href={page}>
            Back to the keg
          </AdminLink>
        </section>
      )}
      {choices.length > 0 && scale === null && (
        <Section id="weigh-scale" title="Which scale is it on?">
          <div class="auto-grid auto-grid--sm">
            {choices.map((choice) => (
              <AdminLink key={choice.href} class="card card--link" href={choice.href}>
                <strong>{choice.label}</strong>
                <span class="muted">{choice.detail}</span>
              </AdminLink>
            ))}
          </div>
        </Section>
      )}
      {scale && found === null && (
        <Section
          id="weigh-live"
          title={scale.name}
          intro={`Put Keg ${keg.number} on this scale and wait for “Steady”.`}
        >
          <ScaleReading {...scaleReading} />
          <ActionForm
            {...bindings}
            action={`${action}/weigh-read`}
            fields={{ tap: scale.tapId }}
            label="Use this weight"
            disabled={reading === null || reading.state === "No reading"}
            after={
              <AdminLink class={secondary} href={page}>
                Cancel
              </AdminLink>
            }
          >
            <Toggle name="anyway">Use it anyway, if it never gets steady</Toggle>
          </ActionForm>
          <p class="muted">
            Saved now: {saved.label}. Is the scale right?{" "}
            <AdminLink href={scale.checkHref}>Check it with a known weight</AdminLink>.
          </p>
          {choices.length > 1 && (
            <details class="disclosure">
              <summary>Use another scale</summary>
              <ul class="compact-list">
                {choices.map((choice) => (
                  <li key={choice.href}>
                    <AdminLink href={choice.href}>{choice.label}</AdminLink> · {choice.detail}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Section>
      )}
      {scale && found && (
        <Section id="weigh-result" title="Empty weight">
          <dl class="key-value-list">
            <div>
              <dt>New</dt>
              <dd>
                <strong>{found.label}</strong> ({found.difference})
              </dd>
            </div>
            <div>
              <dt>Saved now</dt>
              <dd>{saved.label}</dd>
            </div>
            <div>
              <dt>Scale</dt>
              <dd>{scale.name}</dd>
            </div>
          </dl>
          {found.isRough && (
            <p class="warning">The scale was not steady, so this may be a little off.</p>
          )}
          {found.refusal ? (
            <>
              <p class="error">{found.refusal}</p>
              <AdminLink class={primary} href={scale.href}>
                Weigh again
              </AdminLink>
            </>
          ) : (
            <ActionForm
              {...bindings}
              action={`${action}/weigh`}
              fields={{
                tap: scale.tapId,
                weight: String(found.grams),
                saved: String(saved.grams),
              }}
              label={`Save ${found.label}`}
              after={
                <AdminLink class={secondary} href={scale.href}>
                  Weigh again
                </AdminLink>
              }
            >
              {found.mustConfirm && (
                <Toggle name="confirmed" required>
                  The keg is empty, and this weight is right.
                </Toggle>
              )}
            </ActionForm>
          )}
        </Section>
      )}
    </>
  );
}
