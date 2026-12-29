import { redirect } from "../../../infrastructure/http/html.ts";
import { requireUuid } from "../../../shared/validation.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { requestUrl } from "./context.ts";
import { registerAdminGet } from "./http.ts";
import { adminTabs, renderAdmin } from "./layout.ts";
import { timestampLabel } from "./presentation.ts";

const root = "/admin/tastings";

export function registerActivities(d: WebRouteDependencies) {
  for (const path of [root, root + "/solo", root + "/history"]) {
    registerAdminGet(d, path, (request, response, context) => {
      const query = requestUrl(request).searchParams;
      const beverage = query.get("beverage");
      const start = query.get("start");
      if (beverage && (start === "party" || start === "solo")) {
        const id = requireUuid(beverage, "beverage");
        d.beverageService.getBeverage(id);
        return redirect(
          response,
          start === "party"
            ? "/admin/tasting-parties?beverage=" + id
            : "/admin/beverages/" + id + "/taste",
        );
      }
      const beverages = d.beverageService
        .listBeverages()
        .map(({ beverage, effectivePresentation }) => ({
          id: beverage.id,
          name: effectivePresentation.name,
        }));
      const names = new Map(beverages.map(({ id, name }) => [id, name]));
      const timeZone = d.displayService.getSettings().timeZone;
      const mode = path === root ? "parties" : path.endsWith("/solo") ? "solo" : "history";
      const from = query.get("from") ?? "";
      const through = query.get("through") ?? "";
      const status = query.get("status") ?? "";
      const type = query.get("type") ?? "";
      const includes = (id: string, date: string) =>
        (!beverage || id === beverage) &&
        (!from || date.slice(0, 10) >= from) &&
        (!through || date.slice(0, 10) <= through);
      const solo =
        mode === "parties" || type === "party" || status === "approved" || status === "rejected"
          ? []
          : d.judgingService
              .soloHistory()
              .filter((row) => includes(row.beverageId, row.createdAt))
              .map((row) => ({
                ...row,
                date: timestampLabel(row.snapshot?.evaluatedAt ?? row.createdAt, timeZone),
                href: root + "/solo/" + row.id,
              }));
      const parties =
        mode === "solo"
          ? []
          : d.tastingPartyService.dashboard().map((party) => {
              const complete =
                !!party.endedAt &&
                (!!party.decision || party.casualCount === 0) &&
                party.judgingDecision !== "pending";
              return {
                ...party,
                complete,
                name: party.historicalName ?? names.get(party.beverageId),
                date: timestampLabel(party.startedAt, timeZone),
                href: "/admin/tasting-parties/" + party.id,
                needsDiscussion:
                  party.scoring === "closed" &&
                  party.judgingDecision === "pending" &&
                  (party.spread ?? 0) > 7,
                state: !party.endedAt
                  ? party.scoring === "closed"
                    ? "Casual voting open · Scoring closed"
                    : "Voting open"
                  : complete
                    ? party.decision === "expired"
                      ? "Answers expired"
                      : "Decided"
                    : "Voting closed · Review pending",
              };
            });
      renderAdmin(d, response, request, context, "/admin/activities", "Tastings", root, {
        root,
        tabs: adminTabs("tastings", path),
        mode,
        beverages,
        solo,
        filter: { beverage, from, through, status, type },
        parties: parties.filter((party) =>
          mode === "history"
            ? party.complete &&
              type !== "solo" &&
              includes(party.beverageId, party.startedAt) &&
              (!status || party.judgingDecision === status || party.decision === status)
            : !party.complete,
        ),
      });
    });
  }
}
