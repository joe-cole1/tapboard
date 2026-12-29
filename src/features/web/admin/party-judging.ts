import { LIVE_JUDGING_DISCUSSION } from "../../judging/lifecycle.ts";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import type { ServerResponse } from "node:http";
import { sendHtml } from "../../../infrastructure/http/html.ts";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import { missingJudging } from "../../judging/service.ts";
import { SCORESHEETS, textField, wholePoint } from "../../../shared/judging/scoring.ts";
import type { Evaluation, JudgingSnapshot, Revision } from "../../../shared/judging/types.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { evaluationView } from "../judging-view.ts";
import { messageLocation, requestUrl } from "./context.ts";
import {
  registerAdminAction,
  registerAdminGet,
  type AdminPageRequest,
  type RefusedForm,
} from "./http.ts";
import { judgingFormLimits, revisionRequest, soloPath } from "./judging.ts";
import { renderAdmin } from "./layout.ts";

const partyRoot = "/admin/tasting-parties";
const base = partyRoot + "/:partyId/judging";
const pathFor = (id: string) => partyRoot + "/" + id + "/judging";
const navPath = "/admin/tastings";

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
  registerAdminGet(d, base, (request, response, context, params) => {
    const id = requireUuid(params.partyId, "party");
    const summary = party.host(id);
    const entry = summary.session.snapshot.entry;
    const discussion = LIVE_JUDGING_DISCUSSION && summary.round ? party.hostDiscussion(id) : null;
    const q = requestUrl(request).searchParams;
    const editing = q.get("host") === "1";
    const preview = q.get("preview") === "publish";
    renderAdmin(d, response, request, context, "/admin/party-judging", "Party judging", navPath, {
      ...summary,
      liveDiscussion: LIVE_JUDGING_DISCUSSION,
      entry,
      path: pathFor(id),
      casualHref: partyRoot + "/" + id,
      categories: entry && SCORESHEETS[entry.format].categories,
      editor:
        entry && (editing || discussion)
          ? evaluationView(entry, summary.host, summary.hostRevision)
          : null,
      discussion,
      preview,
      setupFields: discussion
        ? [
            { key: "operation", value: "discussion" },
            { key: "round", value: discussion.roundId },
          ]
        : [],
      draftKey: "host:" + id + ":" + (discussion?.roundId ?? summary.hostRevision?.revision ?? 0),
      name: summary.session.snapshot.name,
    });
  });

  if (LIVE_JUDGING_DISCUSSION)
    registerAdminGet(
      d,
      "/api/admin/tasting-parties/:partyId/discussion",
      (_request, response, _ctx, params) => {
        sendJson(response, 200, party.discussionProgress(requireUuid(params.partyId, "party")));
      },
      (_request, response) => sendJson(response, 403, { active: false }),
    );

  registerAdminAction(
    d,
    base + "/score",
    (params) => pathFor(params.partyId!) + "?host=1",
    (form, _ctx, params) => {
      const id = requireUuid(params.partyId, "party");
      const input = revisionRequest(form);
      if (form.operation === "discussion") {
        if (!LIVE_JUDGING_DISCUSSION) missingJudging();
        party.discussionAction({ hostParty: id }, requireUuid(form.round, "round"), {
          save: input,
          unchanged: form.confirmUnchanged === "1",
        });
      } else
        party.submitSheet(
          { hostParty: id },
          { host: true, submissionId: input.submissionId },
          input,
        );
      return pathFor(id);
    },
    "Evaluation saved.",
    judgingFormLimits,
  );

  if (LIVE_JUDGING_DISCUSSION)
    registerAdminAction(
      d,
      base + "/consent",
      (params) => pathFor(params.partyId!),
      (form, _ctx, params) => {
        const id = requireUuid(params.partyId, "party");
        if (form.share !== "0" && form.share !== "1")
          throw validationError("share", "Choose a comparison preference.");
        party.discussionAction({ hostParty: id }, requireUuid(form.round, "round"), {
          consent: form.share === "1",
        });
      },
      "Comparison preference saved.",
    );

  function renderModeration(
    page: AdminPageRequest,
    evaluation: string,
    act: "exclude" | "restore",
    refused?: RefusedForm,
  ) {
    const id = requireUuid(page.params.partyId, "party");
    const preview = party.moderationPreview(id, requireUuid(evaluation, "evaluation"), act);
    renderAdmin(
      d,
      page.response,
      page.request,
      page.context,
      "/admin/judging-exclusion",
      act === "restore" ? "Restore judge sheet" : "Exclude judge sheet",
      navPath,
      {
        ...preview,
        path: pathFor(id),
        refused,
      },
    );
  }

  registerAdminAction(
    d,
    base + "/control",
    (params) => pathFor(params.partyId!),
    (form, _ctx, params) => {
      const id = requireUuid(params.partyId, "party");
      const version = wholePoint(form.expectedVersion, Number.MAX_SAFE_INTEGER, "expectedVersion");
      const confirm = form.confirm === "1";
      const act = form.act;
      switch (act) {
        case "override":
        case "close":
          party.control(id, version, { act });
          break;
        case "start_round":
        case "finish_round":
          if (!LIVE_JUDGING_DISCUSSION) missingJudging();
          party.control(id, version, { act });
          break;
        case "publish_results":
        case "reject":
        case "publish":
        case "unpublish":
          party.control(id, version, { act, confirm });
          break;
        case "approve_sheet":
        case "unapprove_sheet":
          party.control(id, version, {
            act,
            evaluation: requireUuid(form.evaluation, "evaluation"),
          });
          break;
        case "restore":
        case "reopen":
        case "exclude":
          party.control(id, version, {
            act,
            confirm,
            evaluation: requireUuid(form.evaluation, "evaluation"),
            reason: textField(form.reason, "reason", 1000),
          });
          break;
        case "consensus":
          party.control(id, version, {
            act,
            confirm,
            score: wholePoint(form.consensus, 50, "consensus"),
          });
          break;
        case "revoke":
          party.control(id, version, {
            act,
            confirm,
            participant: form.participant ? requireUuid(form.participant, "participant") : null,
          });
          break;
        default:
          throw validationError("act", "Choose a judging action.");
      }
    },
    "Party updated.",
    { maxBytes: 6000, maxFields: 10 },
    undefined,
    (page, refused) => {
      const act = refused.form.act;
      if ((act === "exclude" || act === "restore") && refused.form.evaluation) {
        try {
          return renderModeration(page, refused.form.evaluation, act, refused);
        } catch (error) {
          if (page.response.headersSent) throw error;
        }
      }
      redirect(
        page.response,
        messageLocation(pathFor(page.params.partyId!), "error", refused.message),
      );
    },
  );

  for (const act of ["exclude", "restore"] as const) {
    registerAdminGet(d, base + "/" + act + "/:evaluation", (request, response, context, params) =>
      renderModeration({ request, response, context, params }, params.evaluation!, act),
    );
  }

  registerAdminGet(d, base + "/sheet/:evaluation", (request, response, context, params) => {
    const id = requireUuid(params.partyId, "party");
    const summary = party.host(id);
    if (summary.guarded || !summary.session.snapshot.entry) missingJudging();
    const selected = summary.rows.find(({ evaluation }) => evaluation.id === params.evaluation);
    if (!selected) missingJudging();
    const history = party.sheetHistory(id, selected.evaluation.id);
    const query = requestUrl(request).searchParams;
    const requested = query.get("revision");
    const revision = requested
      ? history.find((r) => String(r.revision) === requested)
      : selected.revision;
    if (!revision) missingJudging();
    renderAdmin(d, response, request, context, "/admin/party-judge-sheet", "Judge sheet", navPath, {
      name: summary.session.snapshot.name,
      editor: evaluationView(summary.session.snapshot.entry, selected.evaluation, revision),
      evaluation: selected.evaluation,
      history,
      path: pathFor(id),
      selected: revision.revision,
    });
  });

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
