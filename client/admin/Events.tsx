import { useState } from "preact/hooks";
import type {
  EventListView,
  PartySummary,
  SoloSummary,
} from "../../src/shared/web/admin-events.ts";
import { AdminLink, Badge, Breadcrumb, danger, Field, primary, secondary } from "./forms.tsx";
import { FilterForm, Section, Tabs } from "./parts.tsx";
import { SoloJudging } from "./SoloJudging.tsx";
import { removeDraft, unfinishedSheets } from "./sheet-drafts.ts";
import { AdminView, EVENTS, useOpen, type PageProps } from "./view.tsx";

interface Start {
  label: string;
  href: (beverage: string) => string;
}

interface ListText {
  title: string;
  intro: string;
  starts: readonly Start[];
  /** The parties of this section: what the list is called, and what it says when it is empty. */
  parties: { active: string; none: string; past: string; answers: string };
}

const TASTINGS: ListText = {
  title: "Tastings",
  intro: "Taste a beverage yourself, or let guests say what they taste.",
  starts: [
    { label: "Start party", href: (id) => `/admin/tasting-parties?beverage=${id}` },
    { label: "Taste it yourself", href: (id) => `/admin/beverages/${id}/taste` },
  ],
  parties: {
    active: "Open parties and reviews",
    none: "No tasting party is open or waiting for review.",
    past: "Finished parties",
    answers: "Answers",
  },
};

const JUDGING: ListText = {
  title: "BJCP Judging",
  intro: "Score a beverage on a BJCP scoresheet, with other judges or alone.",
  starts: [
    {
      label: "Start judging session",
      href: (id) => `/admin/tasting-parties?beverage=${id}&structured=1`,
    },
  ],
  parties: {
    active: "Open sessions and reviews",
    none: "No judging session is open or waiting for review.",
    past: "Finished sessions",
    answers: "Scoresheets",
  },
};

const SOLO: ListText = {
  ...JUDGING,
  starts: [
    { label: "Start scoresheet", href: (id) => `/admin/tastings/solo/start?beverage=${id}` },
  ],
};

export function Tastings(page: PageProps) {
  return <EventList page={page} text={TASTINGS} />;
}

export function Judging(page: PageProps) {
  if (/^\/admin\/tastings\/solo\/./u.test(page.path)) return <SoloJudging {...page} />;
  return <EventList page={page} text={page.path.endsWith("/solo") ? SOLO : JUDGING} />;
}

function EventList({ page, text }: { page: PageProps; text: ListText }) {
  return (
    <AdminView<EventListView>
      {...page}
      resource={`${page.path.replace("/admin", "/api/admin")}/view`}
      heading={text.title}
    >
      {({ tabs, beverages, filter, parties, solo }) => (
        <>
          <Breadcrumb parents={[EVENTS]} title={text.title} />
          <header class="page-header">
            <h1>{text.title}</h1>
            <p>{text.intro}</p>
          </header>
          <Tabs tabs={tabs} />
          {beverages && <StartForm beverages={beverages} starts={text.starts} />}
          {filter && <FilterForm filter={filter} />}
          {solo && beverages && <Unfinished beverages={beverages} />}
          {parties && (
            <Section
              id="event-parties"
              title={filter ? text.parties.past : text.parties.active}
              badge={{ label: String(parties.length) }}
            >
              {parties.length === 0 ? (
                <p class="muted">
                  {filter
                    ? filter.clearHref
                      ? "None match these filters."
                      : "None yet."
                    : text.parties.none}
                </p>
              ) : (
                <Parties parties={parties} text={text} />
              )}
            </Section>
          )}
          {solo && (
            <Section
              id="event-solo"
              title="Solo scoresheets"
              badge={{ label: String(solo.length) }}
            >
              {solo.length === 0 ? (
                <p class="muted">{filter?.clearHref ? "None match these filters." : "None yet."}</p>
              ) : (
                <Solo sheets={solo} />
              )}
            </Section>
          )}
        </>
      )}
    </AdminView>
  );
}

function StartForm({
  beverages,
  starts,
}: {
  beverages: NonNullable<EventListView["beverages"]>;
  starts: readonly Start[];
}) {
  const open = useOpen();
  const [beverage, setBeverage] = useState("");
  if (beverages.length === 0)
    return (
      <section class="empty-state">
        <p>Add a beverage first.</p>
        <AdminLink class={primary} href="/admin/beverages">
          Open Beverages
        </AdminLink>
      </section>
    );
  return (
    <form
      class="form"
      aria-label="Start"
      onSubmit={(event) => {
        event.preventDefault();
        const { submitter } = event as SubmitEvent;
        const start = starts.find(({ label }) => label === submitter?.textContent) ?? starts[0]!;
        open(start.href(beverage));
      }}
    >
      <Field label="Beverage">
        <select
          name="beverage"
          required
          value={beverage}
          onChange={(event) => setBeverage(event.currentTarget.value)}
        >
          <option value="">Choose a beverage</option>
          {beverages.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <div class="form-actions">
        {starts.map(({ label }, index) => (
          <button key={label} class={index === 0 ? primary : secondary} type="submit">
            {label}
          </button>
        ))}
      </div>
    </form>
  );
}

function Parties({ parties, text }: { parties: readonly PartySummary[]; text: ListText }) {
  return (
    <table class="table">
      <caption class="sr-only">{text.title}</caption>
      <thead>
        <tr>
          {["Beverage", "Status", "Started", "Guests", text.parties.answers].map((heading) => (
            <th scope="col" key={heading}>
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {parties.map((party) => (
          <tr key={party.id} data-party-id={party.id}>
            <th scope="row">
              <AdminLink href={party.href}>{party.name}</AdminLink>
              {party.presentationHref && (
                <>
                  <br />
                  <AdminLink href={party.presentationHref}>
                    Presentation and QR code<span class="sr-only"> for {party.name}</span>
                  </AdminLink>
                </>
              )}
            </th>
            <td class="table__text" data-label="Status">
              <Badge badge={party.badge} />
              {party.result && (
                <>
                  <br />
                  {party.result}
                </>
              )}
            </td>
            <td data-label="Started">{party.started}</td>
            <td data-label="Guests">{party.participants}</td>
            <td data-label={text.parties.answers}>{party.answers}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Sheets that were started in this browser and never submitted. */
function Unfinished({ beverages }: { beverages: NonNullable<EventListView["beverages"]> }) {
  const [sheets, setSheets] = useState(unfinishedSheets);
  // The other workspace keeps its sheets in the same browser.
  const names = new Map(beverages.map(({ id, name }) => [id, name]));
  const here = sheets.flatMap(({ values, ...sheet }) => {
    const name = names.get(values.beverage ?? "");
    return name === undefined ? [] : [{ ...sheet, values, name }];
  });
  if (here.length === 0) return null;
  return (
    <Section
      id="event-unfinished"
      title="Unfinished on this device"
      badge={{ label: String(here.length) }}
    >
      <ul class="stack">
        {here.map(({ id, at, values, name }) => {
          const query = new URLSearchParams({
            beverage: values.beverage!,
            ...(values.fill ? { fill: values.fill } : {}),
            format: values.format!,
            styleId: values.styleId!,
            evaluation: id,
          });
          return (
            <li class="cluster" key={id}>
              <AdminLink href={`/admin/tastings/solo/start?${query.toString()}`}>{name}</AdminLink>
              <span class="muted">Last changed {new Date(at).toLocaleString()}</span>
              <button
                type="button"
                class={danger}
                onClick={() => {
                  if (!window.confirm(`Discard the unfinished scoresheet for ${name}?`)) return;
                  removeDraft(`solo:${id}:0`);
                  setSheets(unfinishedSheets());
                }}
              >
                Discard<span class="sr-only"> the scoresheet for {name}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Solo({ sheets }: { sheets: readonly SoloSummary[] }) {
  return (
    <table class="table">
      <caption class="sr-only">Solo scoresheets, newest first</caption>
      <thead>
        <tr>
          {["Beverage", "Date", "Score", "Days since filling", "Print"].map((heading) => (
            <th scope="col" key={heading}>
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheets.map((sheet) => (
          <tr key={sheet.id}>
            <th scope="row">
              <AdminLink href={sheet.href}>{sheet.name}</AdminLink>
            </th>
            <td data-label="Date">{sheet.date}</td>
            <td data-label="Score">{sheet.total} / 50</td>
            <td data-label="Days since filling">{sheet.daysSinceFill ?? "—"}</td>
            <td>
              <AdminLink href={`${sheet.href}/print`}>
                Print<span class="sr-only"> the scoresheet for {sheet.name}</span>
              </AdminLink>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
