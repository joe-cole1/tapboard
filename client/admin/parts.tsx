import type { ComponentChildren, TargetedMouseEvent } from "preact";
import { useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import type {
  ActionLink,
  ActivityItem,
  AdminBadge,
  Blocker,
  ListFilter,
  ListPagination,
  PageTabs,
  RatingsTable,
  TimeLabel,
} from "../../src/shared/web/admin.ts";
import type { KegDrawing } from "../../src/shared/web/admin-keg-room.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
import { AdminLink, Badge, Field, primary, secondary } from "./forms.tsx";

export function Tabs({ tabs }: { tabs: PageTabs }) {
  return (
    <nav class="tabs" aria-label={`${tabs.label} pages`}>
      <ul class="tabs__list">
        {tabs.items.map((item) => (
          <li key={item.href}>
            <AdminLink
              class="tabs__link"
              href={item.href}
              current={item.current ? "page" : undefined}
            >
              {item.label}
            </AdminLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export const Time = ({ time }: { time: TimeLabel }) => (
  <time dateTime={time.datetime}>{time.label}</time>
);

export function ActivityTable({
  caption,
  items,
  isLinked = false,
}: {
  caption: string;
  items: readonly ActivityItem[];
  /** Links each entry to its record. */
  isLinked?: boolean;
}) {
  return (
    <table class="table">
      <caption class="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">What happened</th>
          <th scope="col">By</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item, index) => (
          <tr key={`${item.occurredAt}:${index}`}>
            <td>
              <time dateTime={item.occurredAt}>{item.occurredAtLabel}</time>
            </td>
            <td class="table__text" data-label="What happened">
              {isLinked && item.href ? (
                <AdminLink href={item.href}>{item.sentence}</AdminLink>
              ) : (
                item.sentence
              )}
            </td>
            <td data-label="By">{item.actorLabel}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One section of a page, with its heading, what it is for, and where else to go. */
export function Section({
  id,
  title,
  intro,
  badge,
  actions = [],
  class: className,
  children,
}: {
  id: string;
  title: string;
  intro?: ComponentChildren | undefined;
  badge?: AdminBadge | undefined;
  actions?: readonly (ActionLink & { primary?: boolean })[];
  class?: string;
  children?: ComponentChildren;
}) {
  return (
    <section class={className} aria-labelledby={id}>
      <div class="header-row">
        <div>
          <h2 id={id}>{title}</h2>
          {intro && <p class="muted">{intro}</p>}
        </div>
        {(badge || actions.length > 0) && (
          <div class="cluster">
            {badge && <Badge badge={badge} />}
            {actions.map((action) => (
              <AdminLink
                key={action.href}
                class={action.primary ? primary : secondary}
                href={action.href}
              >
                {action.label}
              </AdminLink>
            ))}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}

/** A list's search box, dropdowns and dates. They stay in the address, so a filtered list can be kept. */
export function FilterForm({ filter }: { filter: ListFilter }) {
  const { route } = useLocation();
  return (
    <form
      class="form filter-form"
      role="search"
      aria-label={filter.label}
      method="get"
      action={filter.action}
      onSubmit={(event) => {
        event.preventDefault();
        const query = new URLSearchParams();
        for (const [name, value] of new FormData(event.currentTarget)) {
          const { options } = filter.selects.find((select) => select.name === name) ?? {};
          if (typeof value === "string" && value && value !== options?.[0]?.value)
            query.set(name, value);
        }
        route(query.size ? `${filter.action}?${query.toString()}` : filter.action);
      }}
    >
      {filter.search && (
        <Field label="Search">
          <input
            type="search"
            name="q"
            maxLength={80}
            defaultValue={filter.search.value}
            placeholder={filter.search.placeholder}
          />
        </Field>
      )}
      {filter.selects.map(({ name, label, options }) => (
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
      {filter.dates.map(({ name, label, value }) => (
        <Field key={name} label={label}>
          <input type="date" name={name} defaultValue={value} />
        </Field>
      ))}
      <div class="filter-form__actions">
        <button class={secondary} type="submit">
          Apply
        </button>
        {filter.clearHref && (
          <AdminLink class={secondary} href={filter.clearHref}>
            Clear
          </AdminLink>
        )}
      </div>
    </form>
  );
}

export function Pagination({ label, pages }: { label: string; pages: ListPagination }) {
  if (pages.pageCount <= 1) return null;
  return (
    <nav class="pagination" aria-label={label}>
      {pages.previousHref && (
        <AdminLink class={secondary} href={pages.previousHref}>
          Previous
        </AdminLink>
      )}
      <span>
        Page {pages.page} of {pages.pageCount}
      </span>
      {pages.nextHref && (
        <AdminLink class={secondary} href={pages.nextHref}>
          Next
        </AdminLink>
      )}
    </nav>
  );
}

export function Blockers({ items }: { items: readonly Blocker[] }) {
  return (
    <ul class="blocker-list">
      {items.map((item) => (
        <li key={item.text}>
          {item.text}{" "}
          <AdminLink href={item.href}>
            {item.linkLabel} <span aria-hidden="true">→</span>
          </AdminLink>
        </li>
      ))}
    </ul>
  );
}

export function Copy({
  value,
  label = "Copy",
  text = "Copy",
}: {
  /** The text, or how to read it when the button is pressed. */
  value: string | (() => string);
  label?: string;
  text?: string;
}) {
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
            .writeText(typeof value === "string" ? value : value())
            .then(() => setNotice("Copied"))
            .catch(() => setNotice("Select the text to copy it."))
        }
      >
        {text}
      </button>
      <output data-copy-status aria-live="polite">
        {notice}
      </output>
    </>
  );
}

/** Asks for a record's own name before it is deleted for good. */
export function Confirmation({ name, value }: { name: string; value: string }) {
  return (
    <div class="confirm-prompt">
      <Field
        label={
          <>
            Type "<span class="confirm-prompt__value">{value}</span>" to confirm
          </>
        }
      >
        <input name={name} autoComplete="off" required />
      </Field>
      <Copy value={value} label={`Copy ${value}`} />
    </div>
  );
}

/**
 * Opens the record of a list row that is clicked anywhere but on its links and controls. It presses
 * the row's own link, so an unsaved edit is asked about in the same way.
 */
export function openRow(event: TargetedMouseEvent<HTMLTableSectionElement>): void {
  const target = event.target as Element;
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    target.closest("a,button,input,select,label")
  )
    return;
  target.closest("[data-row-href]")?.querySelector<HTMLAnchorElement>("th a")?.click();
}

export function Ratings({ caption, table }: { caption: string; table: RatingsTable | null }) {
  if (table === null) return <p class="muted">No ratings yet.</p>;
  return (
    <table class="table">
      <caption class="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Rating</th>
          <th scope="col">Guests</th>
          {table.hasBlind && <th scope="col">Rated blind</th>}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row) => (
          <tr key={row.label}>
            <th scope="row">{row.label}</th>
            <td data-label="Guests">{row.named}</td>
            {table.hasBlind && <td data-label="Rated blind">{row.blind}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function KegPicture({ vessel }: { vessel: KegDrawing }) {
  return (
    <VesselSvg
      graphic={vessel.graphic}
      color={vessel.displayColor}
      label={vessel.accessibleLabel}
      fillPercent={vessel.fillPercent}
    />
  );
}
