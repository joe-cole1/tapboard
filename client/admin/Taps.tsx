import { useLocation } from "preact-iso";
import type {
  NewTapView,
  TapDetailView,
  TapListView,
  TapScaleView,
  TapSwapView,
} from "../../src/shared/web/admin-taps.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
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
import { TapSetupFields } from "./TapForms.tsx";
import { TapDetail } from "./TapDetail.tsx";
import { TapScale } from "./TapScale.tsx";
import { AdminView, type PageProps } from "./view.tsx";

const LIST = "/admin/taps";
const API = "/api/admin/taps";

export function Taps(page: PageProps) {
  const [, , , id, tab] = page.path.split("/");
  const mode = !id
    ? "list"
    : id === "new" && !tab
      ? "new"
      : tab === "swap" || tab === "scale"
        ? tab
        : "detail";
  const resource =
    mode === "list" || mode === "new"
      ? `${API}/views/${mode}`
      : mode === "detail"
        ? `${API}/${id}/view${tab ? "/" + tab : ""}`
        : `${API}/${id}/${mode}`;
  const heading = mode === "new" ? "Add Tap" : mode === "scale" ? "Check the scale" : "Taps";
  return (
    <AdminView<TapListView | NewTapView | TapDetailView | TapScaleView | TapSwapView>
      {...page}
      resource={resource}
      heading={heading}
      title={mode === "new" ? "Add Tap · Taps" : heading}
      isLive={mode !== "new" && mode !== "scale"}
    >
      {(view, bindings) =>
        mode === "list" ? (
          <TapList view={view as TapListView} />
        ) : mode === "new" ? (
          <NewTap view={view as NewTapView} {...bindings} />
        ) : mode === "swap" ? (
          <TapSwap view={view as TapSwapView} action={resource} {...bindings} />
        ) : mode === "scale" ? (
          <TapScale view={view as TapScaleView} action={resource} {...bindings} />
        ) : (
          <TapDetail view={view as TapDetailView} {...bindings} />
        )
      }
    </AdminView>
  );
}

function TapList({ view }: { view: TapListView }) {
  const { route } = useLocation();
  return (
    <>
      <Breadcrumb title="Taps" />
      <header class="page-header">
        <h1 data-tap-view>Taps</h1>
        <p>Every faucet, what it pours and how it is doing.</p>
      </header>
      <div class="header-row">
        <h2>All Taps</h2>
        <AdminLink class={primary} href="/admin/taps/new">
          Add Tap
        </AdminLink>
      </div>
      <p>
        {view.pagination.total} {view.pagination.total === 1 ? "Tap" : "Taps"}
      </p>
      <form
        class="form filter-form"
        role="search"
        aria-label="Filter Taps"
        method="get"
        action={LIST}
        onSubmit={(event) => {
          event.preventDefault();
          const query = new URLSearchParams();
          for (const [name, value] of new FormData(event.currentTarget)) {
            if (typeof value === "string" && value && !(name === "state" && value === "all"))
              query.set(name, value);
          }
          route(query.size ? LIST + "?" + query.toString() : LIST);
        }}
      >
        <Field label="Search">
          <input
            type="search"
            name="q"
            maxLength={80}
            defaultValue={view.filter.search?.value}
            placeholder={view.filter.search?.placeholder}
          />
        </Field>
        {view.filter.selects.map(({ name, label, options }) => (
          <Field key={name} label={label}>
            <select name={name}>
              {options.map((option) => (
                <option key={option.value} value={option.value} selected={option.selected}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
        ))}
        <div class="filter-form__actions">
          <button class={secondary} type="submit">
            Apply
          </button>
          {view.filter.clearHref && (
            <AdminLink class={secondary} href={view.filter.clearHref}>
              Clear
            </AdminLink>
          )}
        </div>
      </form>
      {view.taps.length === 0 ? (
        <section class="empty-state">
          <h2>{view.empty.title}</h2>
          <p>{view.empty.text}</p>
        </section>
      ) : (
        <table class="table table--wide table--library" aria-label="Taps">
          <caption class="sr-only">What each Tap pours, and its health</caption>
          <thead>
            <tr>
              {["Tap", "Beverage", "Remaining", "Health", "Status", "Action"].map((heading) => (
                <th scope="col" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.taps.map((tap) => {
              const href = `${LIST}/${encodeURIComponent(tap.id)}`;
              const name = `Tap ${tap.tapNumber}${tap.name ? " — " + tap.name : ""}`;
              return (
                <tr key={tap.id} data-tap-id={tap.id}>
                  <th scope="row">
                    <div class="library-cell">
                      <div class="library-cell__preview">
                        {tap.vessel && (
                          <VesselSvg
                            graphic={tap.vessel.graphic}
                            color={tap.vessel.displayColor}
                            label={tap.vessel.accessibleLabel}
                            fillPercent={tap.vessel.fillPercent}
                          />
                        )}
                      </div>
                      <a class="library-cell__name" href={href}>
                        {name}
                      </a>
                    </div>
                  </th>
                  <td data-label="Beverage">
                    {tap.assignment ? (
                      <>
                        <AdminLink href={`/admin/keg-room/fills/${tap.assignment.fillId}`}>
                          {tap.assignmentLabel}
                        </AdminLink>
                        {tap.assignment.kegId && (
                          <span class="muted">
                            {" "}
                            ·{" "}
                            <AdminLink href={`/admin/keg-room/kegs/${tap.assignment.kegId}`}>
                              {tap.kegLabel}
                            </AdminLink>
                          </span>
                        )}
                      </>
                    ) : (
                      "Empty"
                    )}
                    {tap.tastingReminder && (
                      <>
                        <br />
                        <small class="muted">{tap.tastingReminder}</small>
                      </>
                    )}
                  </td>
                  <td data-label="Remaining">{tap.remaining}</td>
                  <td data-label="Health">
                    <Badge badge={tap.healthBadge} />
                  </td>
                  <td data-label="Status">
                    <Badge badge={tap.statusBadge} />
                  </td>
                  <td>
                    <a class={secondary} href={href}>
                      Open<span class="sr-only"> {name}</span>
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {view.pagination.pageCount > 1 && (
        <nav class="pagination" aria-label="Tap pages">
          {view.pagination.previousHref && (
            <AdminLink class={secondary} href={view.pagination.previousHref}>
              Previous
            </AdminLink>
          )}
          <span>
            Page {view.pagination.page} of {view.pagination.pageCount}
          </span>
          {view.pagination.nextHref && (
            <AdminLink class={secondary} href={view.pagination.nextHref}>
              Next
            </AdminLink>
          )}
        </nav>
      )}
    </>
  );
}

function NewTap({ view, ...bindings }: FormBindings & { view: NewTapView }) {
  return (
    <>
      <Breadcrumb title="Add Tap" parents={[{ label: "Taps", href: LIST }]} />
      <h1 data-tap-view>Add Tap</h1>
      <p>Name the Tap now. You can put a Filled Keg on it and connect its scale afterward.</p>
      <div class="header-row">
        <h2>Tap details</h2>
      </div>
      <ActionForm
        {...bindings}
        action={`${API}/actions/create`}
        label="Add Tap"
        after={
          <AdminLink class={secondary} href={LIST}>
            Cancel
          </AdminLink>
        }
      >
        <TapSetupFields units={view.units} number={view.suggestedNumber} enabled isNew />
      </ActionForm>
    </>
  );
}

function TapSwap({
  view,
  action,
  ...bindings
}: FormBindings & { view: TapSwapView; action: string }) {
  const { current, waiting, tap } = view;
  return (
    <>
      <Breadcrumb
        title={current ? "Swap the keg" : "Put a keg on"}
        parents={[{ label: "Taps", href: LIST }, ...view.breadcrumbParents]}
      />
      <h1 data-tap-view>{view.documentTitle}</h1>
      {tap.retired ? (
        <p>
          This Tap was retired. <AdminLink href={LIST}>All Taps</AdminLink>
        </p>
      ) : !current && waiting.length === 0 ? (
        <section class="empty-state">
          <h2>No keg is ready</h2>
          <p>Fill a keg first.</p>
          <AdminLink class={primary} href="/admin/keg-room/fills/new">
            Add Filled Keg
          </AdminLink>
        </section>
      ) : (
        <ActionForm
          {...bindings}
          action={action}
          label={current ? "Swap" : "Put it on"}
          fields={{ current: current?.id ?? "", ...(current ? { confirmKick: "true" } : {}) }}
          confirm={
            current
              ? `Kick ${current.label}?${current.left ? ` It still has about ${current.left} left.` : ""} This can't be undone.`
              : undefined
          }
          after={
            <AdminLink class={secondary} href={tap.back}>
              Cancel
            </AdminLink>
          }
        >
          {current && (
            <>
              <h2>Coming off</h2>
              <p>
                <strong>{current.label}</strong> gets kicked and counts as empty for good.
              </p>
              {current.left && (
                <p class="warning">
                  <strong>About {current.left} is left.</strong> To keep this keg,{" "}
                  <AdminLink href={current.takeOffHref}>take it off the Tap</AdminLink> instead.
                </p>
              )}
              <p class="muted">
                Its empty weight can be measured while it still stands on the scale.{" "}
                <AdminLink href={current.weighHref}>Weigh it first</AdminLink>.
              </p>
            </>
          )}
          <Toggle name="lineCleaned">I cleaned the line</Toggle>
          <fieldset class="fieldset">
            <legend>Going on</legend>
            {waiting.map((fill) => (
              <label class="choice" key={fill.id}>
                <input
                  type="radio"
                  name="next"
                  value={fill.id}
                  defaultChecked={fill.chosen}
                  required
                />{" "}
                {fill.label}
                {fill.onDeck && <span class="muted"> · On Deck</span>}
              </label>
            ))}
            {current && (
              <label class="choice">
                <input
                  type="radio"
                  name="next"
                  value="none"
                  defaultChecked={waiting.length === 0}
                  required
                />{" "}
                Leave the Tap empty
              </label>
            )}
          </fieldset>
          {waiting.length > 0 && <Toggle name="mystery">Make it a Mystery Tap</Toggle>}
        </ActionForm>
      )}
    </>
  );
}
