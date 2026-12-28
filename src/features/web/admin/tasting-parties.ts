import { randomUUID } from "node:crypto";
import qrcode from "qrcode-generator";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { sendHtml } from "../../../infrastructure/http/html.ts";
import { parseCanonicalOrigin } from "../../../infrastructure/http/security/origin.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { rejectUnknownKeys, requireUuid, validationError } from "../../../shared/validation.ts";
import { displayStylesheetHref } from "../../display/palette.ts";
import { TASTING_AXES } from "../../story/flavor/recipe-flavor.ts";
import { hasPartyResult, medianChoices, resultWords } from "../../tasting-parties/answers.ts";
import { axes, otherAxes } from "../../tasting/answers.ts";
import { matchStyle } from "../../tasting/styles.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { comparisonBars, partyStyle } from "../tasting-party-view.ts";
import { adminContext, requestUrl } from "./context.ts";
import { registerAdminAction, registerAdminGet } from "./http.ts";
import { renderAdmin } from "./layout.ts";
import { timestampLabel } from "./presentation.ts";

type Dependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "beverageService"
  | "canonicalOrigin"
  | "dashboardService"
  | "displayService"
  | "logger"
  | "renderer"
  | "router"
  | "storyService"
  | "tastingPartyService"
  | "tastingService"
>;

const root = "/admin/tasting-parties";
const setupPath = (id: string) => root + "?beverage=" + encodeURIComponent(id);
const detailPath = (id: string) => root + "/" + encodeURIComponent(id);
const flavorPath = (id: string) => "/admin/beverages/" + encodeURIComponent(id) + "/flavor";
const navPath = "/admin/beverages";

function guestLink(origin: string | undefined, code: string | null) {
  const canonical = parseCanonicalOrigin(origin);
  return canonical && code ? canonical + "/party/" + code : null;
}

function guestQr(link: string | null) {
  if (!link) return null;
  const symbol = qrcode(0, "M");
  symbol.addData(link);
  symbol.make();
  return symbol.createDataURL(5);
}

function flag(value: string | undefined, key: string) {
  if (value !== "0" && value !== "1") throw validationError(key, "Choose a visibility setting.");
  return value === "1";
}

function closedMessage(reason: string | null) {
  if (reason === "mystery")
    return "Voting closed when Mystery hid information shared by this party.";
  if (reason === "timeout") return "Voting ended after 24 hours.";
  if (reason === "unavailable") return "Voting closed when the original keg was taken off tap.";
  return "Voting is closed.";
}

function partyBadge(party: { decision: string | null; endedAt: string | null }) {
  if (party.decision === "approved") return { label: "Approved", tone: "healthy" as const };
  if (party.decision === "rejected") return { label: "Rejected", tone: "muted" as const };
  if (party.decision === "expired") return { label: "Answers expired", tone: "muted" as const };
  if (party.endedAt) return { label: "Ready to review", tone: "warning" as const };
  return { label: "Voting open", tone: "active" as const };
}

export function registerAdminTastingPartyPages(d: Dependencies) {
  const partyService = d.tastingPartyService;
  registerAdminGet(d, root, (request, response, context) => {
    const value = requestUrl(request).searchParams.get("beverage");
    const id = value ? requireUuid(value, "beverage") : null;
    const beer = id ? d.beverageService.getBeverage(id).effectivePresentation : null;
    const timeZone = d.displayService.getSettings().timeZone;
    const list = id ? partyService.list(id) : [];
    const servings = id ? partyService.servings(id) : [];
    const offTapParty = id && !servings.length ? partyService.openOffTapParty(id) : undefined;
    const options = servings.length
      ? servings.map((serving) => ({
          ...serving,
          key: String(serving.tapNumber),
          label: "Tap " + serving.tapNumber,
        }))
      : [
          {
            fillId: "",
            key: "off-tap",
            label: "Off tap",
            openPartyId: offTapParty,
            mystery: 0,
            revealSensory: null,
          },
        ];
    renderAdmin(
      d,
      response,
      request,
      context,
      "/admin/tasting-parties",
      "Tasting parties",
      navPath,
      {
        ...(beer && id ? { breadcrumbParents: [{ label: beer.name, href: flavorPath(id) }] } : {}),
        title: beer ? "Tasting parties for " + beer.name : "Tasting parties",
        beer: beer?.beverageType === "beer",
        styleAvailable: beer?.beverageType === "beer" && !!matchStyle(beer.style),
        flavorHref: id ? flavorPath(id) : navPath,
        id,
        root,
        hasOrigin: !!parseCanonicalOrigin(d.canonicalOrigin),
        servings: options.map((serving) => ({
          ...serving,
          intent: randomUUID(),
          openHref: serving.openPartyId ? detailPath(serving.openPartyId) : null,
        })),
        parties: list.map((party) => ({
          ...party,
          href: detailPath(party.id),
          date: timestampLabel(party.startedAt, timeZone),
          badge: partyBadge(party),
        })),
      },
    );
  });
  registerAdminGet(d, root + "/:partyId", (request, response, context, params) => {
    const id = requireUuid(params.partyId, "party");
    const { party, count, totals } = partyService.admin(id);
    const path = detailPath(id);
    const drink = d.beverageService.getBeverage(party.beverageId).effectivePresentation.name;
    const share = guestLink(d.canonicalOrigin, party.endedAt ? null : party.code);
    const bars =
      totals &&
      (party.beer ? axes : otherAxes).map((key) => {
        const { label, stops } = TASTING_AXES[key];
        const counts = totals.bars[key];
        const total = counts.reduce((sum, n) => sum + n, 0);
        return {
          key,
          label,
          stops,
          total,
          counts: counts.flatMap((count, stop) => (count ? [{ label: stops[stop], count }] : [])),
          choices:
            total < 3 ? [] : medianChoices(counts).map((stop) => ({ stop, label: stops[stop] })),
        };
      });
    const latest =
      party.endedAt && !party.decision
        ? d.tastingService.latestPublic(party.beverageId)
        : undefined;
    const wordResult = totals && resultWords(totals);
    renderAdmin(d, response, request, context, "/admin/tasting-party", "Tasting party", navPath, {
      breadcrumbParents: [
        { label: drink, href: flavorPath(party.beverageId) },
        { label: "Tasting parties", href: setupPath(party.beverageId) },
      ],
      statusBadge: partyBadge(party),
      drink,
      count,
      bars,
      path,
      share,
      qr: guestQr(share),
      presentationHref: path + "/presentation",
      closed: !!party.endedAt,
      closedMessage: closedMessage(party.endReason),
      decision: party.decision,
      canApprove: !party.decision && totals && hasPartyResult(totals),
      newerTasting: latest && party.endedAt && latest.tastedAt > party.endedAt ? latest.id : null,
      beer: party.beer,
      showBeer: party.showBeer,
      showPredictions: party.showPredictions,
      showGroupImmediately: party.showGroupImmediately,
      showStyle: party.styleCode !== null,
      words: wordResult?.words ?? [],
      none: wordResult?.none ?? false,
      listHref: setupPath(party.beverageId),
      tastingHref: party.tastingId
        ? "/admin/beverages/" + party.beverageId + "/tastings/" + party.tastingId
        : null,
    });
  });
  registerAdminGet(d, root + "/:partyId/presentation", (request, response, _context, params) => {
    const view = partyService.presentation(requireUuid(params.partyId, "party"));
    const { theme, accent, font } = d.displayService.getSettings();
    const identity = view.identity && d.storyService.getPartyDrink(view.identity);
    const style = view.group
      ? partyStyle(d.storyService, view.identity, view.styleCode)
      : undefined;
    const share = guestLink(d.canonicalOrigin, view.code);
    sendHtml(
      response,
      200,
      d.renderer.render("/admin/tasting-party-presentation", {
        name: identity?.beverageName,
        stylesheet: displayStylesheetHref(theme, accent, font),
        refreshHref: requestUrl(request).pathname,
        open: view.open,
        count: view.count,
        done: view.decision !== null,
        share,
        qr: guestQr(share),
        style,
        comparison: view.group && {
          bars: comparisonBars(view.axes, null, view.group, style),
          words: null,
          group: view.group,
          approved: true,
          personal: false,
        },
      }),
      { "x-robots-tag": "noindex, nofollow" },
    );
  });
  d.router.get("/api/admin/tasting-parties/:partyId/status", (request, response, params) => {
    if (!adminContext(request, d.authService)) {
      sendJson(response, 401, { error: { message: "Admin sign-in required." } });
      return;
    }
    try {
      sendJson(response, 200, partyService.status(requireUuid(params.partyId, "party")));
    } catch (error) {
      const missing =
        isApplicationError(error) && ["not_found", "validation"].includes(error.category);
      sendJson(response, missing ? 404 : 500, {
        error: { message: "Tasting party status unavailable." },
      });
    }
  });
}

export function registerAdminTastingPartyActions(d: Dependencies) {
  const partyService = d.tastingPartyService;
  registerAdminAction(
    d,
    root,
    (_params, form) => (form.beverage ? setupPath(form.beverage) : root),
    (form) => {
      rejectUnknownKeys(form, [
        "_csrf",
        "id",
        "beverage",
        "fill",
        "predictions",
        "identity",
        "group",
        "bjcp",
      ]);
      if (!parseCanonicalOrigin(d.canonicalOrigin))
        throw new ApplicationError({
          category: "conflict",
          code: "tasting_party.origin",
          clientMessage: "Configure Tapboard’s external origin before starting a party.",
        });
      const id = partyService.start({
        id: requireUuid(form.id, "party"),
        beverageId: requireUuid(form.beverage, "beverage"),
        fillId: form.fill === "" ? null : requireUuid(form.fill, "keg"),
        showPredictions: flag(form.predictions ?? "0", "engine predictions"),
        showBeer: flag(form.identity, "beer details"),
        showGroupImmediately: flag(form.group ?? "0", "group results"),
        showStyle: flag(form.bjcp ?? "0", "BJCP bands"),
      });
      return detailPath(id);
    },
    "Tasting party started.",
    { maxBytes: 2048, maxFields: 8 },
  );

  registerAdminAction(
    d,
    root + "/:partyId/end",
    (params) => detailPath(params.partyId!),
    (form, _context, params) => {
      rejectUnknownKeys(form, ["_csrf"]);
      partyService.end(requireUuid(params.partyId, "party"));
    },
    "Voting ended.",
    { maxBytes: 1024, maxFields: 1 },
  );

  for (const decision of ["approved", "rejected"] as const) {
    const action = decision === "approved" ? "approve" : "reject";
    registerAdminAction(
      d,
      root + "/:partyId/" + action,
      (params) => detailPath(params.partyId!),
      (form, _context, params) => {
        rejectUnknownKeys(
          form,
          decision === "approved" ? ["_csrf", "green", "newer", ...axes] : ["_csrf", "confirm"],
        );
        const { _csrf, green, newer, confirm, ...ties } = form;
        if (decision === "rejected" && confirm !== "1")
          return { error: "Confirm that rejecting permanently deletes the individual answers." };
        partyService.decide(
          requireUuid(params.partyId, "party"),
          decision,
          ties,
          flag(green ?? "0", "green beer"),
          newer === undefined ? undefined : requireUuid(newer, "newer tasting"),
        );
      },
      decision === "approved" ? "Tasting approved." : "Tasting result rejected.",
      { maxBytes: 2048, maxFields: 9 },
    );
  }
}
