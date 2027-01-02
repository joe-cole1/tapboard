import type { IncomingMessage } from "node:http";
import type {
  EventListView,
  PartySummary,
  SoloSummary,
  TastingListView,
} from "../../../shared/web/admin-events.ts";
import { calendarDate } from "../../../shared/time-zone.ts";
import { requireUuid } from "../../../shared/validation.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { requestUrl } from "./context.ts";
import { registerAdminGet } from "./http.ts";
import { adminTabs } from "./layout.ts";
import {
  isFinished,
  partySummaries,
  tastingGroups,
  tastingSummaries,
  type PartyKind,
} from "./party-lists.ts";
import { filterForm, timestampLabel } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { registerView } from "./views.ts";

const TASTINGS = "/admin/tastings";
const JUDGING = "/admin/judging";
const PAGE_SIZE = 25;

export function registerActivities(d: WebRouteDependencies) {
  const timeZone = () => d.displayService.getSettings().timeZone;
  const beverages = () =>
    d.beverageService.listBeverages().map(({ beverage, effectivePresentation }) => ({
      id: beverage.id,
      name: effectivePresentation.name,
    }));

  /** The history filters, and what is left of a list after them. */
  function history(kind: PartyKind, request: IncomingMessage) {
    const query = requestUrl(request).searchParams;
    const [beverage, status, from, through] = ["beverage", "status", "from", "through"].map(
      (name) => query.get(name) ?? "",
    ) as [string, string, string, string];
    const type = kind === "judging" ? (query.get("type") ?? "") : "party";
    const zone = timeZone();
    const root = kind === "tasting" ? TASTINGS : JUDGING;
    return {
      includes(id: string, at: string) {
        // The dates on the page are the household's, so the filter's are too.
        const date = calendarDate(new Date(at), zone);
        return (
          (!beverage || id === beverage) && (!from || date >= from) && (!through || date <= through)
        );
      },
      status,
      type,
      filter: filterForm({
        action: `${root}/history`,
        label: kind === "tasting" ? "Find a tasting" : "Find BJCP judging",
        selects: [
          {
            name: "beverage",
            label: "Beverage",
            value: beverage,
            defaultValue: "",
            options: [
              { value: "", label: "All beverages" },
              ...beverages().map(({ id, name }) => ({ value: id, label: name })),
            ],
          },
          ...(kind === "judging"
            ? [
                {
                  name: "type",
                  label: "Judged by",
                  value: type,
                  defaultValue: "",
                  options: [
                    { value: "", label: "Anyone" },
                    { value: "solo", label: "One judge alone" },
                    { value: "party", label: "A judging session" },
                  ],
                },
              ]
            : []),
          {
            name: "status",
            label: kind === "tasting" ? "Result" : "Decision",
            value: status,
            defaultValue: "",
            options: [
              { value: "", label: kind === "tasting" ? "All results" : "All decisions" },
              { value: "approved", label: kind === "tasting" ? "Saved" : "Published" },
              { value: "rejected", label: kind === "tasting" ? "Not saved" : "Rejected" },
            ],
          },
        ],
        dates: [
          { name: "from", label: "From", value: from },
          { name: "through", label: "Through", value: through },
        ],
      }),
    };
  }

  const sessions = (isPast: boolean, past?: ReturnType<typeof history>): PartySummary[] =>
    partySummaries(d, (party) => {
      if (isFinished.judging(party) !== isPast) return false;
      if (!past) return true;
      return (
        past.type !== "solo" &&
        past.includes(party.beverageId, party.startedAt) &&
        (!past.status || party.judgingDecision === past.status)
      );
    });

  /** What is open or waits for the host. */
  const currentTastings = (): Omit<TastingListView, "documentTitle" | "tabs"> => ({
    tastings: tastingSummaries(
      d,
      tastingGroups(d).filter(({ stage }) => stage !== "finished"),
    ),
    past: null,
  });

  function pastTastings(request: IncomingMessage): Omit<TastingListView, "documentTitle" | "tabs"> {
    const { filter, status, ...past } = history("tasting", request);
    const found = tastingGroups(d).filter(
      ({ beers, stage }) =>
        stage === "finished" &&
        beers.some(
          ({ beverageId, startedAt, decision }) =>
            past.includes(beverageId, startedAt) && (!status || decision === status),
        ),
    );
    const query = requestUrl(request).searchParams;
    const pageCount = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
    const asked = Number(query.get("page") ?? 1);
    const page = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), pageCount) : 1;
    const href = (number: number) => {
      const next = new URLSearchParams(query);
      next.set("page", String(number));
      return `${TASTINGS}/history?${next.toString()}`;
    };
    return {
      tastings: tastingSummaries(d, found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)),
      past: {
        filter,
        pages: {
          total: found.length,
          page,
          pageCount,
          previousHref: page > 1 ? href(page - 1) : null,
          nextHref: page < pageCount ? href(page + 1) : null,
        },
      },
    };
  }

  function solo(past?: ReturnType<typeof history>): SoloSummary[] {
    // A sheet that one judge filled in alone has no decision.
    if (past && (past.type === "party" || past.status)) return [];
    const zone = timeZone();
    return d.judgingService.soloHistory().flatMap((row) => {
      const at = row.snapshot?.evaluatedAt ?? row.createdAt;
      if (past && !past.includes(row.beverageId, at)) return [];
      return {
        id: row.id,
        name: row.snapshot?.name ?? "Deleted beverage",
        href: `${TASTINGS}/solo/${row.id}`,
        date: timestampLabel(at, zone),
        total: row.total,
        daysSinceFill: row.snapshot?.daysSinceFill ?? null,
      };
    });
  }

  const pages: readonly {
    path: string;
    documentTitle: string;
    section: "tastings" | "judging";
    list: (
      request: IncomingMessage,
    ) =>
      | Omit<EventListView, "documentTitle" | "tabs">
      | Omit<TastingListView, "documentTitle" | "tabs">;
  }[] = [
    {
      path: TASTINGS,
      documentTitle: "Tastings",
      section: "tastings",
      list: currentTastings,
    },
    {
      path: `${TASTINGS}/history`,
      documentTitle: "History · Tastings",
      section: "tastings",
      list: pastTastings,
    },
    {
      path: JUDGING,
      documentTitle: "BJCP Judging",
      section: "judging",
      list: () => ({
        beverages: beverages(),
        filter: null,
        parties: sessions(false),
        solo: null,
      }),
    },
    {
      path: `${JUDGING}/solo`,
      documentTitle: "Solo · BJCP Judging",
      section: "judging",
      list: () => ({ beverages: beverages(), filter: null, parties: null, solo: solo() }),
    },
    {
      path: `${JUDGING}/history`,
      documentTitle: "History · BJCP Judging",
      section: "judging",
      list: (request) => {
        const past = history("judging", request);
        return {
          beverages: null,
          filter: past.filter,
          parties: sessions(true, past),
          solo: solo(past),
        };
      },
    },
  ];

  /** Where an address from before leads: a Start button, or what is now under BJCP Judging. */
  function moved(path: string, request: IncomingMessage): string | undefined {
    const { searchParams: query, search } = requestUrl(request);
    const beverage = query.get("beverage");
    const start = query.get("start");
    if (beverage && (start === "party" || start === "solo")) {
      const id = requireUuid(beverage, "beverage");
      d.beverageService.getBeverage(id);
      return start === "party"
        ? `/admin/tasting-parties?beverage=${id}`
        : `/admin/beverages/${id}/taste`;
    }
    if (path === `${TASTINGS}/solo`) return `${JUDGING}/solo${search}`;
    if (path === `${TASTINGS}/history` && query.get("type") === "solo")
      return `${JUDGING}/history${search}`;
    return undefined;
  }

  for (const { path, documentTitle, section, list } of pages) {
    registerAdminGet(d, path, (_request, response) => sendAdminShell(d, response));
    registerView(d, `${path.replace("/admin", "/api/admin")}/view`, (_params, request) => {
      const elsewhere = moved(path, request);
      if (elsewhere) return { moved: elsewhere };
      return { documentTitle, tabs: adminTabs(section, path), ...list(request) };
    });
  }
  registerAdminGet(d, `${TASTINGS}/solo`, (_request, response) => sendAdminShell(d, response));
  registerView(d, "/api/admin/tastings/solo/view", (_params, request) => ({
    moved: moved(`${TASTINGS}/solo`, request),
  }));
}
