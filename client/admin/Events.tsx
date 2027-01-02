import { useState } from "preact/hooks";
import type {
  EventListView,
  SoloSummary,
  TastingListView,
  TastingSummary,
} from "../../src/shared/web/admin-events.ts";
import { Glass } from "../shared/TasteBars.tsx";
import { AdminLink, Badge, Breadcrumb, danger, Field, primary, secondary } from "./forms.tsx";
import { JudgingSession } from "./JudgingSession.tsx";
import { FilterForm, Pagination, Section, Tabs } from "./parts.tsx";
import { PartyTable } from "./PartyTable.tsx";
import { SoloJudging } from "./SoloJudging.tsx";
import { removeDraft, unfinishedSheets } from "./sheet-drafts.ts";
import { PARTIES } from "./party-parts.tsx";
import { TastingParties } from "./TastingParties.tsx";
import { AdminView, EVENTS, useOpen, type PageProps } from "./view.tsx";

interface ListText {
  title: string;
  intro: string;
  start: { label: string; href: (beverage: string) => string };
}

const JUDGING: ListText = {
  title: "BJCP Judging",
  intro: "Score a beverage on a BJCP scoresheet, with other judges or alone.",
  start: {
    label: "Start judging session",
    href: (id) => `/admin/tasting-parties?beverage=${id}&structured=1`,
  },
};

const SOLO: ListText = {
  ...JUDGING,
  start: { label: "Start scoresheet", href: (id) => `/admin/tastings/solo/start?beverage=${id}` },
};

export function Tastings(page: PageProps) {
  if (page.path.startsWith(PARTIES)) return <TastingParties {...page} />;
  return (
    <AdminView<TastingListView>
      {...page}
      resource={`${page.path.replace("/admin", "/api/admin")}/view`}
      heading="Tastings"
    >
      {(view) => <TastingList view={view} />}
    </AdminView>
  );
}

function TastingList({ view: { tabs, tastings, past } }: { view: TastingListView }) {
  const groups = [
    { title: "Open now", items: tastings.filter(({ stage }) => stage === "open") },
    { title: "Ready to check", items: tastings.filter(({ stage }) => stage === "ready") },
  ].filter(({ items }) => items.length > 0);
  return (
    <>
      <Breadcrumb parents={[EVENTS]} title="Tastings" />
      <div class="header-row">
        <div>
          <h1>Tastings</h1>
          <p class="muted">Taste a beverage yourself, or with a group.</p>
        </div>
        <AdminLink class={primary} href={PARTIES}>
          Start tasting
        </AdminLink>
      </div>
      <Tabs tabs={tabs} />
      {past ? (
        <>
          <FilterForm filter={past.filter} />
          {tastings.length === 0 ? (
            <p class="muted">{past.filter.clearHref ? "None match these filters." : "None yet."}</p>
          ) : (
            <section aria-label="Finished tastings">
              <TastingRows tastings={tastings} />
            </section>
          )}
          <Pagination label="Pages of finished tastings" pages={past.pages} />
        </>
      ) : groups.length === 0 ? (
        <p class="muted">No tasting is open or waits for you.</p>
      ) : (
        groups.map(({ title, items }) => (
          <section key={title} aria-label={title}>
            <h2 class="list-title">{title}</h2>
            <TastingRows tastings={items} />
          </section>
        ))
      )}
    </>
  );
}

function TastingRows({ tastings }: { tastings: readonly TastingSummary[] }) {
  return (
    <ul class="tasting-rows">
      {tastings.map(({ id, title, href, glasses, facts, badge, stage, screenHref }) => (
        <li class="tasting-row" key={id} data-party-id={id}>
          <span class="glass-stack">
            {glasses.map((glass, index) => (
              <Glass key={index} glass={glass} />
            ))}
          </span>
          <div>
            <h3>{stage === "finished" ? <AdminLink href={href}>{title}</AdminLink> : title}</h3>
            <p class="muted">{facts}</p>
          </div>
          <span class="cluster">
            {stage === "finished" ? (
              <Badge badge={badge} />
            ) : (
              <>
                {screenHref && (
                  <AdminLink class={secondary} href={screenHref}>
                    Big screen<span class="sr-only"> of {title}</span>
                  </AdminLink>
                )}
                <AdminLink class={secondary} href={href}>
                  {stage === "open" ? "Open" : "Check result"}
                  <span class="sr-only">{stage === "open" ? ` ${title}` : ` of ${title}`}</span>
                </AdminLink>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Judging(page: PageProps) {
  if (page.path.startsWith(`${PARTIES}/`)) return <JudgingSession {...page} />;
  if (page.path === PARTIES) return <TastingParties {...page} />;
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
          {beverages && <StartForm beverages={beverages} start={text.start} />}
          {filter && <FilterForm filter={filter} />}
          {solo && beverages && <Unfinished beverages={beverages} />}
          {parties && (
            <Section
              id="event-parties"
              title={filter ? "Finished sessions" : "Open sessions and reviews"}
              badge={{ label: String(parties.length) }}
            >
              {parties.length === 0 ? (
                <p class="muted">
                  {filter
                    ? filter.clearHref
                      ? "None match these filters."
                      : "None yet."
                    : "No judging session is open or waiting for review."}
                </p>
              ) : (
                <PartyTable parties={parties} caption={text.title} />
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
  start,
}: {
  beverages: NonNullable<EventListView["beverages"]>;
  start: ListText["start"];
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
        <button class={primary} type="submit">
          {start.label}
        </button>
      </div>
    </form>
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
                  removeDraft(`solo:${id}`, 0);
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
    <table class="table table--wide">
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
