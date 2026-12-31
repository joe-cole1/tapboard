import type { ServerResponse } from "node:http";
import { sendHtml } from "../../../infrastructure/http/html.ts";
import {
  COURTESY_MINIMUM,
  SCORESHEETS,
  textField,
  wholePoint,
} from "../../../shared/judging/scoring.ts";
import type {
  Evaluation,
  JudgingSnapshot,
  Revision,
  Statistics,
} from "../../../shared/judging/types.ts";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import type { MovedView } from "../../../shared/web/admin-beverages.ts";
import type {
  JudgeSheet,
  JudgeSheetView,
  JudgingModerationView,
  JudgingReview,
  JudgingSessionView,
} from "../../../shared/web/admin-judging.ts";
import { missingJudging } from "../../judging/service.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { evaluationView, guestResult, judgeEditor } from "../judging-view.ts";
import { requestUrl } from "./context.ts";
import { registerAdminGet } from "./http.ts";
import { contextFacts, judgingFormLimits, revisionRequest, soloPath } from "./judging.ts";
import { guestLink, isOn, judgingBadge, partyPath, partyRoot } from "./party-lists.ts";
import { timestampLabel } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { registerFormAction, registerView } from "./views.ts";

const base = partyRoot + "/:partyId/judging";
const pathFor = (id: string) => partyPath(id) + "/judging";
const actionPath = (act: string) => `/api${base}/actions/${act}`;

type Params = Readonly<Record<string, string>>;

const PROVENANCE: Record<Evaluation["provenance"], string> = {
  solo: "Solo",
  blind: "Blind",
  non_blind: "Non-blind",
  host: "Host · Non-blind",
  host_override: "Host · Non-blind · Viewed scores before submission",
};

const REVISIONS: Record<Revision["kind"], string> = {
  initial: "First version",
  correction: "Correction",
  edit: "Edit",
  discussion: "After a discussion",
  confirmed: "Confirmed after a discussion",
};

const EVENTS: Readonly<Record<string, string>> = {
  initial: "Scoresheet submitted",
  correction: "Scoresheet corrected",
  edit: "Scoresheet edited",
  override: "Host viewed the scores before submitting",
  scoring_closed: "Scoring closed",
  voting_closed: "Casual voting closed",
  casual_approved: "Tasting approved",
  casual_rejected: "Tasting result rejected",
  approve_sheet: "Scoresheet approved",
  unapprove_sheet: "Scoresheet moved back to review",
  exclude: "Scoresheet excluded",
  restore: "Scoresheet restored",
  reopen: "Scoresheet reopened for correction",
  consensus: "Consensus saved",
  publish_results: "Results published",
  reject: "Judging rejected",
  publish: "Score published to the Story",
  unpublish: "Score removed from the Story",
  publication_replaced: "The Story took the score of a newer session",
  revoke: "Guest access revoked",
};
/** What a host may read before scoring. The rest would tell how the other judges are doing. */
const GUARDED_EVENTS = ["override", "revoke", "scoring_closed"];

export function printJudging(
  d: Pick<WebRouteDependencies, "renderer">,
  response: ServerResponse,
  snapshot: JudgingSnapshot,
  rows: readonly { evaluation: Evaluation; revision: Revision }[],
  query: URLSearchParams,
  options: { mystery?: boolean; hideIdentity?: boolean; result?: unknown; batch?: boolean } = {},
) {
  const documents = snapshot.entry
    ? rows.map(({ evaluation, revision }) => ({
        editor: evaluationView(snapshot.entry!, evaluation, revision, {}, options.mystery),
        email: query.get("email") === "1" ? evaluation.judge.email : "",
        bjcpId: query.get("bjcpId") === "1" ? evaluation.judge.bjcpId : "",
        date: snapshot.evaluatedAt.slice(0, 10),
        kind: revision.kind,
      }))
    : [];
  sendHtml(
    response,
    200,
    d.renderer.render("/public/judging-print", {
      name: options.hideIdentity ? null : snapshot.name,
      documents,
      result: options.result,
      batch: options.batch,
      sheetFilter: query.get("sheet"),
      revisionFilter: query.get("revision"),
      mystery: options.mystery,
      email: query.get("email") === "1",
      bjcpId: query.get("bjcpId") === "1",
    }),
    { "x-robots-tag": "noindex, nofollow" },
  );
}

export function registerPartyJudgingAdmin(d: WebRouteDependencies) {
  const party = d.partyJudgingService;
  type Host = ReturnType<typeof party.host>;

  const partyId = (params: Params) => requireUuid(params.partyId, "party");
  const timeZone = () => d.displayService.getSettings().timeZone;
  const beverageOf = ({ session, party }: Pick<Host, "session" | "party">) => ({
    id: party.beverageId,
    name: session.snapshot.name,
  });

  function sheetSummary({ session }: Host, { evaluation, revision }: Host["rows"][number]) {
    const isExcluded = !!evaluation.excludedAt;
    const isApproved = !!evaluation.approved;
    const badge: JudgeSheet["badge"] = isExcluded
      ? { label: "Excluded", tone: "muted" }
      : evaluation.correctionOpen
        ? { label: "Correction permitted", tone: "warning" }
        : session.scoring !== "closed"
          ? null
          : isApproved
            ? { label: "Approved for publication", tone: "healthy" }
            : { label: "Pending review", tone: "warning" };
    return {
      id: evaluation.id,
      judge: evaluation.judge.displayName,
      total: revision.total,
      provenance: PROVENANCE[evaluation.provenance],
      badge,
      isExcluded,
      isApproved,
      canReopen:
        !!session.blind &&
        session.scoring === "open" &&
        !isExcluded &&
        !evaluation.correctionOpen &&
        evaluation.provenance === "blind",
    };
  }

  const storyText = ({ headline, classification, count }: Statistics) =>
    `BJCP Scoring · ${headline} / 50 · ${classification} · ${count} judges`;

  function reviewView(host: Host): JudgingReview | null {
    const { session, stats, staged, guestPublication: published, story } = host;
    if (host.guarded) return null;
    const isDeciding = session.scoring === "closed" && session.decision !== "rejected";
    return {
      sheets: host.rows.map((row) => sheetSummary(host, row)),
      result: stats && {
        ...guestResult(stats),
        // It is worth a warning once the results are out, not while the host still decides.
        wideSpread: false,
        median: stats.median,
        minimum: stats.minimum,
        maximum: stats.maximum,
      },
      isBelowCourtesy: !!stats && stats.minimum < COURTESY_MINIMUM,
      canApprove: isDeciding,
      staged:
        isDeciding && staged
          ? { count: staged.count, minimum: staged.minimum, maximum: staged.maximum }
          : null,
      consensus: session.consensus,
      canReject: isDeciding && session.decision === "pending" && !published,
      publication: published && {
        version: published.version,
        count: published.result?.count ?? 0,
        wideSpread: host.finalized && published.result?.discuss ? published.result.spread : null,
      },
      story: {
        offer: host.canPublish && published?.result ? storyText(published.result) : null,
        state: story && (story.hidden ? "hidden" : "published"),
      },
    };
  }

  function sessionView(id: string, query: URLSearchParams): JudgingSessionView {
    const host = party.host(id);
    const { session, guarded } = host;
    const { entry } = session.snapshot;
    const beverage = beverageOf(host);
    const isOpen = session.scoring === "open";
    const zone = timeZone();
    return {
      documentTitle: `${beverage.name} · ${entry ? "Judging session" : "Participants"}`,
      beverage,
      status: party.status(id),
      partyHref: !entry || host.hasCasual ? partyPath(id) : null,
      guest: guestLink(d, entry && (isOpen || !host.party.endedAt) ? host.party.code : null),
      context: contextFacts(session.snapshot, zone),
      judging: entry && {
        badge: judgingBadge({ scoring: session.scoring, judgingDecision: session.decision }),
        entry: evaluationView(entry).entry,
        categories: SCORESHEETS[entry.format].categories,
        isBlind: !!session.blind,
        isOpen,
        host: session.hostJudging
          ? {
              revision: host.hostRevision?.revision ?? 0,
              canScore: host.canHostScore,
              saves: host.hostSaves,
              editor:
                query.get("host") === "1" ? judgeEditor(entry, host.host, host.hostRevision) : null,
            }
          : null,
        review: reviewView(host),
      },
      participants: host.participants.map(({ id, receipt, isHost, revoked }) => ({
        id,
        receipt: String(receipt).padStart(3, "0"),
        note: isHost ? "Host" : revoked ? "Access ended" : "Has access",
        canRevoke: !isHost && !revoked,
      })),
      access: {
        text: session.revokedAt
          ? "Guest access revoked."
          : session.retentionDays
            ? `Guests keep access for ${session.retentionDays} days from voting closure.`
            : "Guests keep access until you revoke it.",
        isRevoked: !!session.revokedAt,
      },
      activity: host.events
        .filter(({ kind }) => !guarded || GUARDED_EVENTS.includes(kind))
        .map(({ kind, occurredAt, reason }) => ({
          at: timestampLabel(occurredAt, zone),
          text: (EVENTS[kind] ?? kind.replaceAll("_", " ")) + (reason ? ` · ${reason}` : ""),
        })),
    };
  }

  function moderationView(
    params: Params,
    act: "exclude" | "restore",
  ): JudgingModerationView | MovedView {
    const id = partyId(params);
    const evaluation = requireUuid(params.evaluation, "evaluation");
    // Someone else, or an answer that got lost, already did it.
    const sheet = party.host(id).rows.find((row) => row.evaluation.id === evaluation)?.evaluation;
    if (sheet && !!sheet.excludedAt === (act === "exclude")) return { moved: pathFor(id) };
    const preview = party.moderationPreview(id, evaluation, act);
    const { current, after, published, storyBefore, storyAfter, storyResult } = preview;
    const isRestore = act === "restore";
    const effect = (label: string, read: (result: Statistics) => string | number, none = "—") => ({
      label,
      current: current ? String(read(current)) : none,
      after: after ? String(read(after)) : none,
    });
    const note = (isShown: boolean, text: string, isWarning = true) =>
      isShown ? [{ text, isWarning }] : [];
    const beverage = beverageOf(preview.ctx);
    return {
      documentTitle: `${isRestore ? "Restore" : "Exclude"} a scoresheet · ${beverage.name}`,
      beverage,
      act,
      judge: preview.row.judge.displayName,
      evaluation,
      version: preview.ctx.session.version,
      effects: [
        effect("Accepted judges", ({ count }) => count, "0"),
        effect("Score", ({ headline }) => headline),
        effect("Classification", ({ classification }) => classification),
        effect("Score source", ({ consensus }) => (consensus === null ? "Average" : "Consensus")),
      ],
      notes: [
        ...note(
          !!current && current.consensus !== null,
          "The existing consensus will be cleared.",
          false,
        ),
        ...note(
          published && (after?.count ?? 0) < 3,
          "The published results will offer personal sheets only.",
        ),
        ...note(storyBefore && !storyAfter, "The public Story score will be removed."),
        ...note(!storyBefore && storyAfter, "The public Story score will return."),
        ...note(
          storyAfter && !!storyResult,
          `Story after confirmation · ${storyResult ? storyText(storyResult) : ""}`,
          false,
        ),
      ],
    };
  }

  function judgeSheetView(params: Params, query: URLSearchParams): JudgeSheetView {
    const id = partyId(params);
    const host = party.host(id);
    const { entry } = host.session.snapshot;
    const selected = host.rows.find(({ evaluation }) => evaluation.id === params.evaluation);
    if (!entry || !selected) missingJudging();
    const { evaluation } = selected;
    const history = party.sheetHistory(id, evaluation.id);
    const asked = query.get("revision");
    const revision = asked
      ? history.find((item) => String(item.revision) === asked)
      : selected.revision;
    if (!revision) missingJudging();
    const { scoring, sheet, total, rank, judge, ...editor } = judgeEditor(
      entry,
      evaluation,
      revision,
    );
    const beverage = beverageOf(host);
    return {
      documentTitle: `${judge!.displayName} · ${beverage.name}`,
      beverage,
      judge: judge!.displayName,
      provenance: PROVENANCE[evaluation.provenance],
      entry: editor.entry,
      readout: { scoring, sheet, total, rank },
      revision: revision.revision,
      history: history.map(({ revision, total, kind }) => ({
        revision,
        total,
        kind: REVISIONS[kind],
      })),
    };
  }

  const pages = [
    [base, (params: Params, query: URLSearchParams) => sessionView(partyId(params), query)],
    [base + "/exclude/:evaluation", (params: Params) => moderationView(params, "exclude")],
    [base + "/restore/:evaluation", (params: Params) => moderationView(params, "restore")],
    [base + "/sheet/:evaluation", judgeSheetView],
  ] as const;
  for (const [path, view] of pages) {
    const read = (params: Params, query: URLSearchParams) => view(params, query);
    registerAdminGet(d, path, (request, response, _context, params) => {
      read(params, requestUrl(request).searchParams);
      sendAdminShell(d, response);
    });
    registerView(d, `/api${path}/view`, (params, request) =>
      read(params, requestUrl(request).searchParams),
    );
  }

  registerFormAction(
    d,
    base + "/score",
    (params) => pathFor(params.partyId!) + "?host=1",
    (form, _context, params) => {
      const id = partyId(params);
      const input = revisionRequest(form);
      party.submitSheet({ hostParty: id }, { host: true, submissionId: input.submissionId }, input);
      return { path: pathFor(id), notice: "Evaluation saved." };
    },
    {
      apiPath: actionPath("score"),
      form: judgingFormLimits,
      maxBytes: judgingFormLimits.maxBytes,
      record: (params) => {
        const { hostRevision } = party.host(partyId(params));
        return {
          current: hostRevision ? { total: hostRevision.total, sheet: hostRevision.sheet } : {},
          revision: hostRevision?.revision ?? 0,
        };
      },
    },
  );

  registerFormAction(
    d,
    base + "/control",
    (params) => pathFor(params.partyId!),
    (form, _context, params) => {
      const id = partyId(params);
      const version = wholePoint(form.expectedVersion, Number.MAX_SAFE_INTEGER, "expectedVersion");
      const confirm = isOn(form, "confirm");
      const evaluation = () => requireUuid(form.evaluation, "evaluation");
      const { act } = form;
      switch (act) {
        case "override":
          party.control(id, version, { act });
          return { notice: "Scores are shown." };
        case "close":
          party.control(id, version, { act });
          return { notice: "Scoring closed." };
        case "publish_results":
          party.control(id, version, { act, confirm });
          return { notice: "Results published." };
        case "reject":
          party.control(id, version, { act, confirm });
          return { notice: "Judging rejected." };
        case "publish":
          party.control(id, version, { act, confirm });
          return { notice: "Score published to the Story." };
        case "unpublish":
          party.control(id, version, { act, confirm });
          return { notice: "Score removed from the Story." };
        case "approve_sheet":
          party.control(id, version, { act, evaluation: evaluation() });
          return { notice: "Scoresheet approved." };
        case "unapprove_sheet":
          party.control(id, version, { act, evaluation: evaluation() });
          return { notice: "Scoresheet moved back to review." };
        case "restore":
        case "reopen":
        case "exclude":
          party.control(id, version, {
            act,
            confirm,
            evaluation: evaluation(),
            reason: textField(form.reason, "reason", 1000),
          });
          return {
            notice: {
              restore: "Scoresheet restored.",
              reopen: "The judge can correct the scoresheet.",
              exclude: "Scoresheet excluded.",
            }[act],
          };
        case "consensus":
          party.control(id, version, {
            act,
            confirm,
            score: wholePoint(form.consensus, 50, "consensus"),
          });
          return { notice: "Consensus saved." };
        case "revoke":
          party.control(id, version, {
            act,
            confirm,
            participant: form.participant ? requireUuid(form.participant, "participant") : null,
          });
          return { notice: "Guest access revoked." };
        default:
          throw validationError("act", "Choose a judging action.");
      }
    },
    {
      apiPath: actionPath("control"),
      form: { maxBytes: 6000, maxFields: 10 },
      record: (params) => {
        const { version, ...current } = party.status(partyId(params));
        return { current, revision: version ?? "" };
      },
    },
  );

  registerAdminGet(d, base + "/print", (request, response, _ctx, params) => {
    const id = requireUuid(params.partyId, "party");
    const summary = party.host(id);
    if (summary.guarded || !summary.session.snapshot.entry) missingJudging();
    const query = requestUrl(request).searchParams;
    const idFilter = query.get("sheet");
    let rows = idFilter
      ? summary.rows.filter(({ evaluation }) => evaluation.id === idFilter)
      : summary.rows.filter(({ evaluation }) => !evaluation.excludedAt);
    const revision = query.get("revision");
    if (idFilter && revision && rows.length) {
      const selected = party
        .sheetHistory(id, idFilter)
        .find((r) => String(r.revision) === revision);
      if (!selected) missingJudging();
      rows = [{ evaluation: rows[0]!.evaluation, revision: selected }];
    }
    if (!rows.length) missingJudging();
    printJudging(d, response, summary.session.snapshot, rows, query, {
      result: idFilter ? null : summary.stats,
      batch: !idFilter,
    });
  });

  registerAdminGet(d, soloPath + "/:id/print", (request, response, _ctx, params) => {
    const solo = d.judgingService.solo(requireUuid(params.id, "evaluation"));
    const query = requestUrl(request).searchParams;
    const number = query.get("revision");
    const revision = number
      ? solo.history.find((item) => String(item.revision) === number)
      : solo.history[0];
    if (!revision) missingJudging();
    printJudging(d, response, solo.snapshot, [{ evaluation: solo.evaluation, revision }], query);
  });
}
