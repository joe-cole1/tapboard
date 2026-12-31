import type { IncomingMessage } from "node:http";
import qrcode from "qrcode-generator";
import { parseCanonicalOrigin } from "../../../infrastructure/http/security/origin.ts";
import { ApplicationError, type StaleRecord } from "../../../shared/errors.ts";
import { readEntry } from "../../../shared/judging/entry.ts";
import { wholePoint } from "../../../shared/judging/scoring.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import {
  hasPartyResult,
  medianChoices,
  resultWords,
} from "../../../shared/tasting-parties/answers.ts";
import { axes, otherAxes } from "../../../shared/tasting/answers.ts";
import { matchStyle } from "../../../shared/tasting/styles.ts";
import { rejectUnknownKeys, requireUuid, validationError } from "../../../shared/validation.ts";
import type { MovedView } from "../../../shared/web/admin-beverages.ts";
import type {
  GuestLink,
  PartyPresentationView,
  PartyReview,
  PartyStartView,
  PartyView,
} from "../../../shared/web/admin-parties.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { captureSnapshot, guestResult } from "../judging-view.ts";
import { comparisonBars, partyStyle } from "../tasting-party-view.ts";
import { requestUrl } from "./context.ts";
import { registerAdminGet } from "./http.ts";
import { judgingSetup } from "./judging.ts";
import { partyPath, partyRoot, partySummaries, tastingBadge } from "./party-lists.ts";
import { sendAdminShell } from "./shell.ts";
import { registerFormAction, registerView } from "./views.ts";

const root = partyRoot;
const party = root + "/:partyId";
const api = (path: string) => "/api" + path;

type Params = Readonly<Record<string, string>>;

/** A switch of a party's form. The pages from before the Preact Admin send 1 and 0. */
function isOn(form: Params, key: string): boolean {
  const value = form[key] ?? "0";
  if (!["0", "1", "true"].includes(value))
    throw validationError(key, "Choose one of the settings.");
  return value !== "0";
}

const closedText = {
  host: "Voting is closed.",
  mystery: "Voting closed when Mystery hid information shared by this party.",
  timeout: "Voting ended after 24 hours.",
  unavailable: "Voting closed when the original keg was taken off tap.",
};

export function registerAdminTastingParties(d: WebRouteDependencies) {
  const casual = d.tastingPartyService;
  const judging = d.partyJudgingService;

  function guestLink(code: string | null): GuestLink | null {
    const origin = parseCanonicalOrigin(d.canonicalOrigin);
    if (!origin || !code) return null;
    const link = `${origin}/party/${code}`;
    const symbol = qrcode(0, "M");
    symbol.addData(link);
    symbol.make();
    return { link, qr: symbol.createDataURL(5) };
  }

  function startView(request: IncomingMessage): PartyStartView | MovedView {
    const query = requestUrl(request).searchParams;
    const asked = query.get("beverage");
    const isJudged = query.get("structured") === "1";
    if (!asked) return { moved: isJudged ? "/admin/judging" : "/admin/tastings" };
    const id = requireUuid(asked, "beverage");
    const beverage = d.beverageService.getBeverage(id).effectivePresentation;
    const isBeer = beverage.beverageType === "beer";
    const openHref = (fillId: string, partyId: string | null | undefined) => {
      if (!isJudged) return partyId ? partyPath(partyId) : null;
      const session = judging.openSession(id, fillId || null);
      return session ? `${partyPath(session)}/judging` : null;
    };
    const servings = casual.servings(id);
    return {
      documentTitle: `${beverage.name} · ${isJudged ? "BJCP Judging" : "Tastings"}`,
      beverage: { id, name: beverage.name },
      isBeer,
      hasStyle: isBeer && !!matchStyle(beverage.style),
      hasAddress: !!parseCanonicalOrigin(d.canonicalOrigin),
      isInsecure: !!d.canonicalOrigin?.startsWith("http://"),
      retentionDays: judging.defaults(),
      servings:
        servings.length === 0
          ? [
              {
                fillId: "",
                label: "Off tap",
                openHref: openHref("", casual.openOffTapParty(id)),
                isMystery: false,
                hidesFlavor: false,
              },
            ]
          : servings.map(({ fillId, tapNumber, openPartyId, mystery, revealSensory }) => ({
              fillId,
              label: `Tap ${tapNumber}`,
              openHref: openHref(fillId, openPartyId),
              isMystery: !!mystery,
              hidesFlavor: !!mystery && !revealSensory,
            })),
      judging: isJudged ? judgingSetup(beverage, query) : null,
      parties: partySummaries(
        d,
        isJudged ? "judging" : "tasting",
        ({ beverageId }) => beverageId === id,
      ),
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
      approved: "Approved as one tasting.",
      rejected: "Result rejected.",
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
          : count < 3
            ? "At least three answers are needed to approve a tasting."
            : "There are too few qualifying bar or word answers to approve a tasting.",
      bars: (party.beer ? axes : otherAxes).map((key) => {
        const { label, stops } = TASTING_AXES[key];
        const counts = totals.bars[key];
        const total = counts.reduce((sum, n) => sum + n, 0);
        return {
          key,
          label,
          total,
          counts: counts.flatMap((n, stop) => (n ? [{ label: stops[stop]!, count: n }] : [])),
          choices:
            total < 3 ? [] : medianChoices(counts).map((stop) => ({ stop, label: stops[stop] })),
        };
      }),
      words: count < 3 ? [] : words,
      isWordless: count >= 3 && none,
      canApprove,
      canReject: !decision && count > 0,
      newerTasting: latest && latest.tastedAt > endedAt ? latest.id : null,
    };
  }

  function partyView(id: string): PartyView {
    const session = judging.isUnifiedId(id) ? judging.host(id).session : undefined;
    const admin = casual.admin(id);
    const { party, count } = admin;
    const isScoring = session?.scoring === "open";
    const isJudged = isScoring || session?.scoring === "closed";
    const { name } = d.beverageService.getBeverage(party.beverageId).effectivePresentation;
    return {
      documentTitle: `${name} · Tasting party`,
      beverage: { id: party.beverageId, name },
      badge: tastingBadge({ ...party, casualCount: count }),
      status: judging.status(id),
      settings: [
        ...(party.beer ? [`Engine predictions ${party.showPredictions ? "shown" : "hidden"}`] : []),
        !party.showBeer
          ? "Name and details hidden"
          : party.showPredictions || !party.beer
            ? "Name and details shown"
            : "Name shown",
        `Group comparison shown after ${party.showGroupImmediately ? "submission" : "approval"}`,
        ...(party.styleCode === null ? [] : ["BJCP bands shown"]),
      ],
      guest: guestLink(party.endedAt && !isScoring ? null : party.code),
      related: session
        ? {
            label: isJudged ? "BJCP judging" : "Participants and access",
            href: `${partyPath(id)}/judging`,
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
    const style = view.group
      ? partyStyle(d.storyService, view.identity, view.styleCode)
      : undefined;
    const kind = "Tasting party";
    const title = drink?.beverageName ?? kind;
    return {
      documentTitle: title,
      backHref: partyPath(id),
      kind,
      title,
      facts: [`${view.count} ${view.count === 1 ? "answer" : "answers"} received`],
      join: guestLink(view.code),
      message:
        view.open || view.group
          ? null
          : view.decision
            ? "This tasting party has ended."
            : "Voting is closed. The host is reviewing the result.",
      comparison: view.group && {
        bars: comparisonBars(view.axes, null, view.group, style),
        words: null,
        group: view.group,
        approved: true,
      },
      styleSource: style?.source ?? null,
      result: null,
    };
  }

  function presentationView(id: string): PartyPresentationView {
    if (!judging.isUnifiedId(id)) return firstPresentation(id);
    const view = judging.presentation(id);
    const isJudged = view.scoring !== "disabled";
    const amount = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
    const kind = view.hasCasual ? "Tasting party" : "BJCP judging session";
    const title = view.name ?? (view.entryNumber ? `Entry ${view.entryNumber}` : kind);
    return {
      documentTitle: title,
      backHref: view.hasCasual ? partyPath(id) : `${partyPath(id)}/judging`,
      kind,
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
      join: guestLink(view.open ? view.code : null),
      message:
        view.open || view.casual || view.result
          ? null
          : view.isDecided
            ? `This ${view.hasCasual ? "tasting party" : "judging session"} has ended.`
            : "The host is reviewing the result.",
      comparison: view.casual && {
        bars: comparisonBars(view.axes, null, view.casual, undefined),
        words: null,
        group: view.casual,
        approved: true,
      },
      styleSource: null,
      result: view.result && guestResult(view.result),
    };
  }

  const partyId = (params: Params) => requireUuid(params.partyId, "party");
  const pages = [
    [party, partyView],
    [party + "/presentation", presentationView],
  ] as const;
  registerAdminGet(d, root, (_request, response) => sendAdminShell(d, response));
  registerView(d, api(root) + "/view", (_params, request) => startView(request));
  for (const [path, view] of pages) {
    registerAdminGet(d, path, (_request, response, _context, params) => {
      casual.admin(partyId(params));
      sendAdminShell(d, response);
    });
    registerView(d, api(path) + "/view", (params) => view(partyId(params)));
  }
  registerView(d, api(party) + "/status", (params) => judging.status(partyId(params)));

  registerFormAction(
    d,
    root,
    (_params, form) => (form.beverage ? `${root}?beverage=${form.beverage}` : root),
    (form) => {
      rejectUnknownKeys(form, [
        "id",
        "beverage",
        "fill",
        "predictions",
        "identity",
        "group",
        "bjcp",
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
      if (!parseCanonicalOrigin(d.canonicalOrigin))
        throw new ApplicationError({
          category: "conflict",
          code: "tasting_party.origin",
          clientMessage: "Configure Tapboard’s external origin before starting a party.",
        });
      const beverageId = requireUuid(form.beverage, "beverage");
      const fillId = form.fill === "" ? null : requireUuid(form.fill, "keg");
      const entry = form.structured === "1" ? readEntry(form) : null;
      const retention =
        form.retention === "timed"
          ? wholePoint(form.retentionDays, 36500, "retentionDays")
          : form.retention === "forever"
            ? null
            : judging.defaults();
      if (retention === 0)
        throw validationError("retentionDays", "Enter a positive number of days.");
      const snapshot = captureSnapshot(
        d,
        beverageId,
        fillId,
        entry,
        new Date().toISOString(),
        !!entry && form.blind !== "0",
        casual
          .servings(beverageId)
          .some((serving) => serving.fillId === fillId && serving.mystery === 1),
      );
      const id = judging.start(
        {
          id: requireUuid(form.id, "party"),
          beverageId,
          fillId,
          showPredictions: isOn(form, "predictions"),
          showBeer: isOn(form, "identity"),
          showGroupImmediately: isOn(form, "group"),
          showStyle: isOn(form, "bjcp"),
        },
        snapshot,
        !isOn(form, "hostOptOut"),
        retention,
      );
      return {
        path: partyPath(id),
        notice: entry ? "Judging session started." : "Tasting party started.",
      };
    },
    {
      apiPath: api(root) + "/actions/start",
      form: { maxBytes: 12000, maxFields: 35 },
    },
  );

  const back = (params: Params) => partyPath(params.partyId!);

  registerFormAction(
    d,
    party + "/end",
    back,
    (form, _context, params) => {
      rejectUnknownKeys(form, ["_csrf", "section"]);
      const id = partyId(params);
      if (!judging.isUnifiedId(id)) casual.end(id);
      else if (form.section === "casual") judging.closeCasual(id);
      else judging.closeAll(id);
    },
    { notice: "Voting closed.", form: { maxBytes: 1024, maxFields: 2 } },
  );

  /** What the host's page shows of a party that someone else changed first. */
  const record = (params: Params): StaleRecord => {
    const { version, ...current } = judging.status(partyId(params));
    return { current, revision: version ?? "" };
  };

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
        notice: isApproval ? "Tasting approved." : "Tasting result rejected.",
        form: { maxBytes: 2048, maxFields: 10 },
        record,
      },
    );
  }
}
