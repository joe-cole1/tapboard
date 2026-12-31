import { useLayoutEffect, useRef } from "preact/hooks";
import type {
  FilledKegSummary,
  FilledKegView,
  KegDrawing,
  KegRoomView,
  NewFilledKegView,
  PourHistoryView,
} from "../../src/shared/web/admin-keg-room.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  Choice,
  Field,
  secondary,
  Toggle,
  useAction,
  type FormBindings,
} from "./forms.tsx";
import {
  Blockers,
  Confirmation,
  FilterForm,
  Pagination,
  Ratings,
  Section,
  Tabs,
} from "./parts.tsx";
import { AdminView, type PageProps } from "./view.tsx";

const LIST = "/admin/keg-room";
const API = "/api/admin/keg-room/views";
const KEG_ROOM = { label: "Keg Room", href: LIST };
const danger = "button button--danger button--touch";

const filledKegPath = (id: string) => `${LIST}/fills/${id}`;
const actions = (id: string) => `/api/admin/fills/${id}/actions`;

export function KegRoom(page: PageProps) {
  const id = page.path.split("/")[4];
  if (id === undefined)
    return (
      <AdminView<KegRoomView> {...page} resource={`${API}/list`} heading="Keg Room">
        {(view, bindings) => <FilledKegs view={view} {...bindings} />}
      </AdminView>
    );
  if (id === "new")
    return (
      <AdminView<NewFilledKegView>
        {...page}
        resource={`${API}/new`}
        heading="Add Filled Keg"
        title="Add Filled Keg · Keg Room"
        isLive={false}
      >
        {(view, bindings) => <NewFilledKeg view={view} {...bindings} />}
      </AdminView>
    );
  return (
    <AdminView<FilledKegView>
      {...page}
      resource={`/api/admin/fills/${id}/view`}
      heading="Filled Keg"
    >
      {(view, bindings) => <FilledKeg view={view} {...bindings} />}
    </AdminView>
  );
}

function KegPicture({ vessel }: { vessel: KegDrawing }) {
  return (
    <VesselSvg
      graphic={vessel.graphic}
      color={vessel.displayColor}
      label={vessel.accessibleLabel}
      fillPercent={vessel.fillPercent}
    />
  );
}

function FilledKegs({ view, ...bindings }: FormBindings & { view: KegRoomView }) {
  const { pagination, sections } = view;
  return (
    <>
      <Breadcrumb title="Keg Room" />
      <header class="page-header">
        <h1>Keg Room</h1>
        <p>Every Filled Keg, from Available to On Deck to On Tap.</p>
      </header>
      <Tabs tabs={view.tabs} />
      <Section
        id="keg-room-filters"
        title="Find a Filled Keg"
        intro={`${pagination.total} result${pagination.total === 1 ? "" : "s"}`}
        actions={[{ label: "Add Filled Keg", href: `${LIST}/fills/new`, primary: true }]}
      >
        <FilterForm filter={view.filter} />
      </Section>
      {sections.map(({ id, title, fills }) => (
        <Section
          key={id}
          class="keg-room-section"
          id={`keg-room-section-${id}`}
          title={title}
          badge={{ label: String(fills.length) }}
        >
          {fills.length === 0 ? (
            <p class="muted">None.</p>
          ) : (
            <table class="table table--wide table--library">
              <caption class="sr-only">{title} Filled Kegs</caption>
              <thead>
                <tr>
                  {["Filled Keg", "Keg", "Tap or queue", "Remaining", "Actions"].map((heading) => (
                    <th scope="col" key={heading}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fills.map((fill) => (
                  <FilledKegRow key={fill.id} fill={fill} {...bindings} />
                ))}
              </tbody>
            </table>
          )}
        </Section>
      ))}
      <Pagination label="Keg Room pages" pages={pagination} />
    </>
  );
}

function FilledKegRow({ fill, ...bindings }: FormBindings & { fill: FilledKegSummary }) {
  const href = filledKegPath(fill.id);
  const which = `${fill.beverageName}, ${fill.keg.label}`;
  return (
    <tr data-fill-id={fill.id}>
      <th scope="row">
        <div class="library-cell">
          <div class="library-cell__preview">
            <KegPicture vessel={fill.vessel} />
          </div>
          <AdminLink class="library-cell__name" href={href}>
            {fill.beverageName}
          </AdminLink>
          <span class="library-cell__type">
            <Badge badge={fill.badge} />
          </span>
        </div>
      </th>
      <td data-label="Keg">
        <AdminLink href={`${LIST}/kegs/${fill.keg.id}`}>{fill.keg.label}</AdminLink>
      </td>
      <td data-label="Tap or queue">
        {fill.tap?.id ? (
          <AdminLink href={`/admin/taps/${fill.tap.id}`}>{fill.tap.label}</AdminLink>
        ) : (
          (fill.tap?.label ?? fill.queueLabel ?? "—")
        )}
      </td>
      <td data-label="Remaining">{fill.remaining}</td>
      <td>
        <div class="cluster">
          <AdminLink class={secondary} href={href}>
            Open<span class="sr-only"> {which}</span>
          </AdminLink>
          {fill.state === "available" && (
            <ActionForm
              {...bindings}
              leaves
              action={`${actions(fill.id)}/on-deck`}
              label="Put On Deck"
              submitClass={secondary}
              class="cluster"
            />
          )}
          {fill.state === "on_deck" && (
            <>
              <AdminLink class={secondary} href={`${href}#assignment`}>
                Put on a Tap<span class="sr-only"> {which}</span>
              </AdminLink>
              <MoveButtons fill={fill} which={which} {...bindings} />
            </>
          )}
        </div>
      </td>
    </tr>
  );
}

function MoveButtons({
  fill,
  which,
  ...bindings
}: FormBindings & { fill: FilledKegSummary; which: string }) {
  const status = useAction(bindings);
  const pressed = useRef<HTMLButtonElement | null>(null);
  // The row moves with its keg, which takes the focus from the button that was pressed.
  useLayoutEffect(() => {
    pressed.current?.focus();
    pressed.current = null;
  }, [fill.queueLabel]);
  return (
    <>
      {(["up", "down"] as const).map((direction) => (
        <button
          key={direction}
          type="button"
          class={secondary}
          aria-disabled={status.pending}
          onClick={(event) => {
            pressed.current = event.currentTarget;
            void status.submit(`${actions(fill.id)}/move`, { direction });
          }}
        >
          Move {direction}
          <span class="sr-only"> {which}</span>
        </button>
      ))}
      <output class="autosave-status" aria-live="polite">
        {status.notice}
      </output>
      {status.error && (
        <p class="error" role="alert">
          {status.error}
        </p>
      )}
    </>
  );
}

function NewFilledKeg({ view, ...bindings }: FormBindings & { view: NewFilledKegView }) {
  const { missing } = view;
  return (
    <>
      <Breadcrumb title="Add Filled Keg" parents={[KEG_ROOM]} />
      <header class="page-header">
        <h1>Add Filled Keg</h1>
        <p>Record what you put in an empty keg.</p>
      </header>
      {missing ? (
        <section class="empty-state">
          <h2>{missing.title}</h2>
          <p>{missing.text}</p>
          <div class="cluster">
            {missing.actions.map((action) => (
              <AdminLink
                key={action.href}
                class={action.primary ? "button button--primary button--touch" : secondary}
                href={action.href}
              >
                {action.label}
              </AdminLink>
            ))}
          </div>
        </section>
      ) : (
        <ActionForm
          {...bindings}
          action="/api/admin/fills/actions/create"
          label="Add Filled Keg"
          after={
            <AdminLink class={secondary} href={LIST}>
              Cancel
            </AdminLink>
          }
        >
          <Field label="Beverage">
            <select name="beverageId" required>
              <option value="">Choose a beverage</option>
              {view.beverages.map((beverage) => (
                <option key={beverage.id} value={beverage.id}>
                  {beverage.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Keg">
            <select name="kegId" required>
              <option value="">Choose a Keg</option>
              {view.kegs.map((keg) => (
                <Choice key={keg.id} value={keg.id} selected={keg.id === view.chosenKegId}>
                  {keg.label}
                </Choice>
              ))}
            </select>
          </Field>
          <Field label="Fill date">
            <input name="fillDate" type="date" defaultValue={view.today} />
          </Field>
        </ActionForm>
      )}
    </>
  );
}

function FilledKeg({ view, ...bindings }: FormBindings & { view: FilledKegView }) {
  const { deletion, fill, inUse, ratings } = view;
  const base = filledKegPath(fill.id);
  const action = actions(fill.id);
  const fields = { updatedAt: fill.updatedAt };
  return (
    <>
      <Breadcrumb title="Filled Keg" parents={[KEG_ROOM]} />
      <header class="page-header">
        <h1>{view.title}</h1>
        <Badge badge={fill.badge} />
      </header>
      <Section
        id="filled-keg-overview"
        title="Details"
        actions={[{ label: `Open ${fill.keg.label}`, href: `${LIST}/kegs/${fill.keg.id}` }]}
      >
        <div class="keg-room-detail-visual">
          <KegPicture vessel={fill.vessel} />
        </div>
        <dl class="key-value-list">
          {(
            [
              ["Beverage", fill.beverageName],
              ["Keg", fill.keg.label],
              [
                "Tap or queue",
                fill.tap?.label ??
                  (fill.queueLabel ? `On Deck, ${fill.queueLabel.toLowerCase()}` : "—"),
              ],
              ["Remaining", fill.remaining],
              ["Fill date", fill.fillDate],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          <div>
            <dt>Updated</dt>
            <dd>
              <time dateTime={fill.updatedAt}>{fill.updatedAtLabel}</time>
            </dd>
          </div>
        </dl>
      </Section>
      <Pours pours={view.pours} base={base} />
      <Section
        id="guest-ratings"
        title="Guest ratings"
        intro="Every tap on a rating button on the Story page counts. Ratings given while the beer was a mystery are listed as blind."
      >
        <Ratings caption="Ratings of this Filled Keg" table={ratings} />
        {ratings && (
          <details class="disclosure">
            <summary>
              <span>
                <strong>Clear ratings…</strong>
                <small>Starts this Filled Keg over at zero.</small>
              </span>
            </summary>
            <ActionForm
              {...bindings}
              leaves
              action={`${action}/clear-ratings`}
              label="Clear ratings"
              submitClass={danger}
              confirm="Clear every rating of this Filled Keg? This can't be undone."
            />
          </details>
        )}
      </Section>
      {inUse && (
        <>
          <Section
            id="filled-keg-featured"
            title="Featured on public card"
            intro="Highlight this Filled Keg on its public card."
          >
            <ActionForm
              {...bindings}
              action={`${action}/featured`}
              // An unticked switch posts nothing, so the form says "false" for it.
              fields={{ ...fields, featured: "false" }}
              label="Save Featured"
              submitClass={secondary}
              autosave
            >
              <Toggle name="featured" checked={inUse.featured}>
                Featured
              </Toggle>
            </ActionForm>
          </Section>
          <Section
            id="filled-keg-mystery"
            title="Mystery"
            intro="Guests see “Mystery beer” On Deck and “Mystery Tap” on a Tap, from the moment it is assigned. Turning it off shows the beer."
          >
            <ActionForm
              {...bindings}
              action={`${action}/mystery`}
              fields={{ ...fields, mystery: "false" }}
              label="Save Mystery"
              submitClass={secondary}
              autosave
            >
              <Toggle name="mystery" checked={inUse.mystery}>
                Keep it a mystery
              </Toggle>
            </ActionForm>
          </Section>
          <Assignment fillId={fill.id} inUse={inUse} {...bindings} />
          <Section id="filled-keg-lifecycle" title="Kick keg">
            <details class="disclosure">
              <summary>
                <span>
                  <strong>Kick keg…</strong>
                  <small>Marks this Filled Keg as empty for good and takes it off its Tap.</small>
                </span>
              </summary>
              <ActionForm
                {...bindings}
                action={`${action}/kick`}
                label="Kick keg"
                submitClass={danger}
              >
                <Field label="Reason">
                  <input name="reason" maxLength={255} />
                </Field>
                <Toggle name="confirmKick" required>
                  Kick this keg for good.
                </Toggle>
              </ActionForm>
            </details>
          </Section>
        </>
      )}
      <Section
        class="card card--danger"
        id="delete-filled-keg"
        title="Delete Filled Keg"
        intro="This removes the Filled Keg, its pour history and its ratings."
      >
        {deletion.blockers.length > 0 ? (
          <Blockers items={deletion.blockers} />
        ) : (
          <>
            {deletion.impact && <p class="muted">{deletion.impact}</p>}
            <details class="disclosure">
              <summary>Delete Filled Keg</summary>
              <ActionForm
                {...bindings}
                action={`${action}/delete`}
                label="Delete Filled Keg"
                submitClass={danger}
              >
                <Confirmation name="confirmation" value={fill.confirmationLabel} />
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

function Pours({ pours, base }: { pours: PourHistoryView; base: string }) {
  return (
    <Section id="pour-history" title="Pour history" intro="Newest first.">
      {pours.cursorRejected && (
        <p class="error" role="alert">
          That pour history link is no longer valid. Showing the newest pours.
        </p>
      )}
      {!pours.available ? (
        <p class="muted">Pour history is unavailable right now.</p>
      ) : pours.entries.length === 0 ? (
        <p class="muted">{pours.isFirstPage ? "No pours recorded yet." : "No older pours."}</p>
      ) : (
        <table class="table">
          <caption class="sr-only">Pours from this Filled Keg, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Volume</th>
              <th scope="col">Poured</th>
            </tr>
          </thead>
          <tbody>
            {pours.entries.map((pour) => (
              <tr key={`${pour.completedAt} ${pour.volumeLabel}`}>
                <td>{pour.volumeLabel}</td>
                <td data-label="Poured">
                  {pour.relativeLabel} —{" "}
                  <time dateTime={pour.completedAt}>{pour.absoluteLabel}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(!pours.isFirstPage || pours.olderHref) && (
        <nav class="pagination" aria-label="Pour history pages">
          {!pours.isFirstPage && (
            <AdminLink class={secondary} href={`${base}#pour-history`}>
              Newest pours
            </AdminLink>
          )}
          {pours.olderHref && (
            <AdminLink class={secondary} href={pours.olderHref}>
              Older pours
            </AdminLink>
          )}
        </nav>
      )}
    </Section>
  );
}

function Assignment({
  fillId,
  inUse,
  ...bindings
}: FormBindings & { fillId: string; inUse: NonNullable<FilledKegView["inUse"]> }) {
  // These forms check a Tap's revision, so they keep their own chain apart from the keg's.
  const revision = useRef<FormBindings["revision"]["current"]>(undefined);
  return (
    <Section id="assignment" title="Tap">
      {inUse.tap ? (
        <p>
          On <strong>{inUse.tap.label}</strong>. Move it or take it off on the{" "}
          <AdminLink href={inUse.tap.href}>Tap's page</AdminLink>.
        </p>
      ) : inUse.emptyTaps.length === 0 ? (
        <p class="muted">Every Tap is in use. Take a Filled Keg off a Tap first.</p>
      ) : (
        <>
          <p>Choose an empty Tap for this Filled Keg.</p>
          <div class="cluster">
            {inUse.emptyTaps.map((tap) => (
              <ActionForm
                key={tap.id}
                {...bindings}
                revision={revision}
                action={`/api/admin/taps/${tap.id}/actions/assign`}
                fields={{ updatedAt: tap.updatedAt, current: "", fillId }}
                label={`Assign to ${tap.label}`}
                submitClass={secondary}
                class="cluster"
              />
            ))}
          </div>
        </>
      )}
    </Section>
  );
}
