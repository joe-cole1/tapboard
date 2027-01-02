import { parseCanonicalOrigin } from "../../../infrastructure/http/security/origin.ts";
import { ApplicationError, type StaleRecord } from "../../../shared/errors.ts";
import { readEntry } from "../../../shared/judging/entry.ts";
import { SCORESHEETS, wholePoint } from "../../../shared/judging/scoring.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import {
  hasPartyResult,
  resultSteps,
  resultWords,
} from "../../../shared/tasting-parties/answers.ts";
import { axes, otherAxes } from "../../../shared/tasting/answers.ts";
import { rejectUnknownKeys, requireUuid, validationError } from "../../../shared/validation.ts";
import type { MovedView } from "../../../shared/web/admin-beverages.ts";
import type {
  PartyPresentationView,
  PartyReview,
  PartyStartView,
  PartyView,
  TastingHostView,
  TastingScreenView,
} from "../../../shared/web/admin-parties.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { captureSnapshot, guestResult } from "../judging-view.ts";
import { beerPosition, beverageStyle, comparisonBars } from "../tasting-party-view.ts";
import { requestUrl } from "./context.ts";
import { groupTastings } from "./group-tastings.ts";
import { registerAdminGet } from "./http.ts";
import { judgingSetup } from "./judging.ts";
import {
  guestLink,
  guestRetention,
  isOn,
  partyPath,
  partyRoot,
  partySummaries,
  tastingBadge,
} from "./party-lists.ts";
import { sendAdminShell } from "./shell.ts";
import { registerFormAction, registerView } from "./views.ts";

const root = partyRoot;
const party = root + "/:partyId";
const api = (path: string) => "/api" + path;

type Params = Readonly<Record<string, string>>;

const closedText = {
  host: "Voting is closed.",
  mystery: "Voting closed when Mystery hid information shared by this party.",
  timeout: "Voting ended after 24 hours.",
  unavailable: "Voting closed when the original keg was taken off tap.",
};

export function registerAdminTastingParties(d: WebRouteDependencies) {
  const casual = d.tastingPartyService;
  const judging = d.partyJudgingService;

  const group = groupTastings(d);

  /** What starts a judging session. Without a beverage, its list does. */
  function judgingStart(query: URLSearchParams): PartyStartView | MovedView {
    const asked = query.get("beverage");
    if (!asked) return { moved: "/admin/judging" };
    const id = requireUuid(asked, "beverage");
    const beverage = d.beverageService.getBeverage(id).effectivePresentation;
    const openHref = (fillId: string | null) => {
      const session = judging.openSession(id, fillId);
      return session ? `${partyPath(session)}/judging` : null;
    };
    const servings = casual.servings(id);
    return {
      kind: "judging",
      documentTitle: `${beverage.name} · BJCP Judging`,
      beverage: { id, name: beverage.name },
      hasAddress: !!parseCanonicalOrigin(d.canonicalOrigin),
      retentionDays: judging.defaults(),
      servings:
        servings.length === 0
          ? [{ fillId: "", label: "Off tap", openHref: openHref(null), isMystery: false }]
          : servings.map(({ fillId, tapNumber, mystery }) => ({
              fillId,
              label: `Tap ${tapNumber}`,
              openHref: openHref(fillId),
              isMystery: !!mystery,
            })),
      judging: judgingSetup(beverage, query),
      parties: partySummaries(d, ({ beverageId }) => beverageId === id),
    };
  }

  type Admin = ReturnType<typeof casual.admin>;

  function reviewView({ party, count, totals }: Admin): PartyReview | null {
    if (!party.endedAt || !totals) return null;
    const { decision, endedAt } = party;
    const canApprove = !decision && hasPartyResult(totals);
    const latest = decision ? undefined : d.tastingService.latestPublic(party.beverageId);
    const { words, none } = resultWords(totals);
    const outcome = {
      approved: "Saved as one tasting.",
      rejected: "Not saved.",
      expired: "The 30-day review window expired. Only the totals remain.",
    };
    return {
      closed: `${closedText[party.endReason ?? "host"]} ${count} ${count === 1 ? "answer" : "answers"} received.`,
      outcome: decision && {
        text: outcome[decision],
        href:
          decision === "approved" && party.tastingId
            ? `/admin/beverages/${party.beverageId}/tastings/${party.tastingId}`
            : null,
      },
      problem:
        decision || canApprove || count === 0
          ? null
          : "Nobody answered a bar or picked a word, so there is no result.",
      bars: (party.beer ? axes : otherAxes).map((key) => {
        const { label, stops } = TASTING_AXES[key];
        const counts = totals.bars[key];
        const total = counts.reduce((sum, n) => sum + n, 0);
        const result = resultSteps(counts);
        return {
          key,
          label,
          total,
          counts: counts.flatMap((n, stop) => (n ? [{ label: stops[stop]!, count: n }] : [])),
          choices: result?.steps.map((stop) => ({ stop, label: stops[stop] })) ?? [],
          suggested: result?.suggested ?? null,
        };
      }),
      words,
      isWordless: none,
      canApprove,
      canReject: !decision && count > 0,
      newerTasting: latest && latest.tastedAt > endedAt ? latest.id : null,
    };
  }

  function partyView(id: string): TastingHostView | PartyView | MovedView {
    if (judging.isTastingId(id)) return group.host(id);
    const session = judging.isUnifiedId(id) ? judging.host(id).session : undefined;
    const admin = casual.admin(id);
    const { party, count } = admin;
    const isScoring = session?.scoring === "open";
    const isJudged = isScoring || session?.scoring === "closed";
    const judgingHref = `${partyPath(id)}/judging`;
    if (isJudged && party.endedAt && count === 0) return { moved: judgingHref };
    const { name } = d.beverageService.getBeverage(party.beverageId).effectivePresentation;
    return {
      kind: "party",
      documentTitle: `${name} · Tasting`,
      beverage: { id: party.beverageId, name },
      badge: tastingBadge({ ...party, casualCount: count }),
      status: judging.status(id),
      settings: [
        ...(party.beer ? [`Recipe hints ${party.showPredictions ? "shown" : "hidden"}`] : []),
        !party.showBeer
          ? "Name and details hidden"
          : party.showPredictions || !party.beer
            ? "Name and details shown"
            : "Name shown",
        `Group shown ${party.showGroupImmediately ? "after answering" : "with the result"}`,
        ...(party.showStyle ? ["BJCP style range shown"] : []),
      ],
      guest: guestLink(d, party.endedAt && !isScoring ? null : party.code),
      related: session
        ? {
            label: isJudged ? "BJCP judging" : "Participants and access",
            href: judgingHref,
          }
        : null,
      isScoring,
      review: reviewView(admin),
    };
  }

  /** A party from before guests had recovery links. */
  function firstPresentation(id: string): PartyPresentationView {
    const view = casual.presentation(id);
    const drink = view.identity && d.storyService.getPartyDrink(view.identity);
    const style = view.group ? beverageStyle(d, view.styleOf) : undefined;
    const name = "Tasting";
    const title = drink?.beverageName ?? name;
    return {
      kind: "party",
      documentTitle: title,
      backHref: partyPath(id),
      name,
      title,
      facts: [`${view.count} ${view.count === 1 ? "answer" : "answers"} received`],
      join: guestLink(d, view.code),
      message:
        view.open || view.group
          ? null
          : view.decision
            ? "This tasting has ended."
            : "Voting is closed. The host is reviewing the result.",
      comparison: view.group && {
        bars: comparisonBars(view.axes, null, view.group, style),
        words: null,
        group: view.group,
        approved: true,
      },
      styleSource: style?.source ?? null,
      result: null,
      categories: null,
    };
  }

  function presentationView(
    id: string,
    query: URLSearchParams,
  ): TastingScreenView | PartyPresentationView {
    if (judging.isTastingId(id)) return group.screen(id, beerPosition(query.get("beer")));
    if (!judging.isUnifiedId(id)) return firstPresentation(id);
    const view = judging.presentation(id);
    const isJudged = view.scoring !== "disabled";
    const amount = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
    const name = view.hasCasual ? "Tasting" : "BJCP judging session";
    const title = view.name ?? (view.entryNumber ? `Entry ${view.entryNumber}` : name);
    return {
      kind: view.hasCasual ? "party" : "judging",
      documentTitle: title,
      backHref: view.hasCasual ? partyPath(id) : `${partyPath(id)}/judging`,
      name,
      title,
      facts: [
        [
          amount(view.count, "participant"),
          ...(view.hasCasual ? [amount(view.casualCount, "answer")] : []),
          ...(isJudged ? [amount(view.sheets, "scoresheet")] : []),
        ].join(" · "),
        [
          ...(view.hasCasual ? [view.casualOpen ? "Voting open" : "Voting closed"] : []),
          ...(isJudged ? [view.scoring === "open" ? "Scoring open" : "Scoring closed"] : []),
        ].join(" · "),
      ],
      join: guestLink(d, view.open ? view.code : null),
      message:
        view.open || view.casual || view.result
          ? null
          : view.isDecided
            ? `This ${view.hasCasual ? "tasting" : "judging session"} has ended.`
            : "The host is reviewing the result.",
      comparison: view.casual && {
        bars: comparisonBars(view.axes, null, view.casual, undefined),
        words: null,
        group: view.casual,
        approved: true,
      },
      styleSource: null,
      result: view.result && guestResult(view.result),
      categories:
        view.result && view.format
          ? SCORESHEETS[view.format].categories.map(({ key, label, max }) => ({ key, label, max }))
          : null,
    };
  }

  const partyId = (params: Params) => requireUuid(params.partyId, "party");
  const pages = [
    [party, partyView],
    [party + "/presentation", presentationView],
  ] as const;
  registerAdminGet(d, root, (_request, response) => sendAdminShell(d, response));
  registerView(d, api(root) + "/view", (_params, request) => {
    const query = requestUrl(request).searchParams;
    return query.get("structured") === "1" ? judgingStart(query) : group.start();
  });
  for (const [path, view] of pages) {
    registerAdminGet(d, path, (_request, response, _context, params) => {
      casual.admin(partyId(params));
      sendAdminShell(d, response);
    });
    registerView(d, api(path) + "/view", (params, request) =>
      view(partyId(params), requestUrl(request).searchParams),
    );
  }
  registerView(d, api(party) + "/status", (params) => judging.status(partyId(params)));

  registerFormAction(
    d,
    root,
    root,
    (form) => {
      if (!parseCanonicalOrigin(d.canonicalOrigin))
        throw new ApplicationError({
          category: "conflict",
          code: "tasting_party.origin",
          clientMessage: "Configure Tapboard’s external origin before guests can join.",
        });
      return form.structured === "1" ? startJudging(form) : group.begin(form);
    },
    {
      apiPath: api(root) + "/actions/start",
      maxFields: 35,
    },
  );

  function startJudging(form: Params) {
    rejectUnknownKeys(form, [
      "id",
      "beverage",
      "fill",
      "identity",
      "structured",
      "blind",
      "hostOptOut",
      "retention",
      "retentionDays",
      "format",
      "styleId",
      "entryNumber",
      "specialIngredients",
      "serving",
      ...Object.keys(form).filter((key) => key === "_csrf" || key.startsWith("declaration.")),
    ]);
    const beverageId = requireUuid(form.beverage, "beverage");
    const fillId = form.fill === "" ? null : requireUuid(form.fill, "keg");
    const snapshot = captureSnapshot(
      d,
      beverageId,
      fillId,
      readEntry(form),
      new Date().toISOString(),
      form.blind !== "0",
      casual
        .servings(beverageId)
        .some((serving) => serving.fillId === fillId && serving.mystery === 1),
    );
    const id = judging.start(
      {
        id: requireUuid(form.id, "party"),
        beverageId,
        fillId,
        showPredictions: false,
        showBeer: isOn(form, "identity"),
      },
      snapshot,
      !isOn(form, "hostOptOut"),
      guestRetention(form, judging.defaults()),
    );
    return { path: `${partyPath(id)}/judging`, notice: "Judging session started." };
  }

  const back = (params: Params) => partyPath(params.partyId!);

  registerFormAction(
    d,
    party + "/end",
    back,
    (form, _context, params) => {
      rejectUnknownKeys(form, ["_csrf", "section"]);
      const id = partyId(params);
      if (judging.isTastingId(id)) judging.endTasting(id);
      else if (!judging.isUnifiedId(id)) casual.end(id);
      else if (form.section === "casual") judging.closeCasual(id);
      else judging.closeAll(id);
    },
    { notice: "The tasting has ended. Check the result.", maxFields: 2 },
  );

  registerFormAction(
    d,
    party + "/settings",
    back,
    (form, _context, params) => group.change(partyId(params), form),
    { notice: "Saved.", maxFields: 6 },
  );

  /** What the host's page shows of a party that someone else changed first. */
  const record = (params: Params): StaleRecord => {
    const { version, ...current } = judging.status(partyId(params));
    return { current, revision: version ?? "" };
  };

  registerFormAction(
    d,
    party + "/save",
    back,
    (form, _context, params) => group.save(partyId(params), form),
    { notice: "Result saved.", maxFields: 120, record },
  );

  for (const decision of ["approved", "rejected"] as const) {
    const isApproval = decision === "approved";
    registerFormAction(
      d,
      party + (isApproval ? "/approve" : "/reject"),
      back,
      (form, _context, params) => {
        rejectUnknownKeys(
          form,
          isApproval
            ? ["_csrf", "green", "newer", "expectedVersion", ...axes]
            : ["_csrf", "confirm", "expectedVersion"],
        );
        const { _csrf, green: _green, newer, confirm: _confirm, expectedVersion, ...ties } = form;
        const id = partyId(params);
        if (!isApproval && !isOn(form, "confirm"))
          throw validationError("confirm", "Confirm that the result should be rejected.");
        const isGreen = isOn(form, "green");
        const newerTasting = newer === undefined ? undefined : requireUuid(newer, "newer tasting");
        if (judging.isUnifiedId(id))
          judging.decideCasual(
            id,
            decision,
            ties,
            isGreen,
            newerTasting,
            wholePoint(expectedVersion, Number.MAX_SAFE_INTEGER, "expectedVersion"),
          );
        else casual.decide(id, decision, ties, isGreen, newerTasting);
      },
      {
        notice: isApproval ? "Result saved." : "The result was not saved.",
        maxFields: 10,
        record,
      },
    );
  }
}
