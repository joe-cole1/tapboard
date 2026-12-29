import { openSoloSnapshot, sealSoloSnapshot } from "../../judging/solo-snapshot.ts";
import { randomUUID } from "node:crypto";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import { readEntry } from "../../../shared/judging/entry.ts";
import { wholePoint } from "../../../shared/judging/scoring.ts";
import type { JudgingEntry } from "../../../shared/judging/types.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { captureSnapshot, evaluationView, setupView } from "../judging-view.ts";
import { requestUrl } from "./context.ts";
import {
  registerAdminAction,
  registerAdminFormPage,
  registerAdminGet,
  type AdminPageRequest,
  type RefusedForm,
} from "./http.ts";
import { renderAdmin } from "./layout.ts";

const root = "/admin/tastings";
export const soloPath = root + "/solo";
const evaluate = soloPath + "/:id";
const start = soloPath + "/start";
export const judgingFormLimits = { maxBytes: 260_000, maxFields: 150 };

export function revisionRequest(form: Readonly<Record<string, string>>) {
  return {
    submissionId: requireUuid(form.submissionId, "submissionId"),
    expectedRevision: wholePoint(
      form.expectedRevision,
      Number.MAX_SAFE_INTEGER,
      "expectedRevision",
    ),
    fields: form,
  };
}

export function registerAdminJudging(d: WebRouteDependencies) {
  const service = d.judgingService;

  function renderSetup({ request, response, context }: AdminPageRequest, refused?: RefusedForm) {
    const q = requestUrl(request).searchParams;
    const beverageId = requireUuid(q.get("beverage") ?? refused?.form.beverage, "beverage");
    const { effectivePresentation: beverage } = d.beverageService.getBeverage(beverageId);
    const value = q.get("format") ?? refused?.form.format;
    const format = value === "beer" || value === "mead" || value === "cider" ? value : undefined;
    const selected = q.get("styleId") ?? refused?.form.styleId;
    const assignment = d.tapService
      .listTaps()
      .filter((tap) => tap.activeAssignment?.beverageId === beverageId);
    renderAdmin(d, response, request, context, "/admin/judging-setup", "Start judging", root, {
      start,
      beverage,
      beverageId,
      fillId:
        q.get("fill") ??
        refused?.form.fill ??
        (assignment.length === 1 ? assignment[0]?.activeAssignment?.fillId : "") ??
        "",
      setup: setupView(beverage.beverageType, beverage.style, format, selected),
      casualQuery: q.get("casual") ?? "",
      casualHref:
        "/admin/beverages/" +
        beverageId +
        "/taste" +
        (q.get("casual") ? "?" + q.get("casual") : "?start=1"),
      refused,
    });
  }

  function firstForm(
    page: AdminPageRequest,
    fields: Readonly<Record<string, string>>,
    refused?: RefusedForm,
  ) {
    const { request, response, context } = page;
    const beverageId = requireUuid(fields.beverage, "beverage");
    const id = fields.evaluationId
      ? requireUuid(fields.evaluationId, "evaluationId")
      : randomUUID();
    const fillId = fields.fill ? requireUuid(fields.fill, "fill") : null;
    if (fillId && d.fillService.getFill(fillId).beverageId !== beverageId)
      throw validationError("fill", "Choose a Filled Keg that belongs to this beverage.");
    const snapshot =
      fields.snapshot && fields.signature
        ? openSoloSnapshot(fields.snapshot, fields.signature, context.sessionToken, id, beverageId)
        : captureSnapshot(d, beverageId, fillId, readEntry(fields), new Date().toISOString());
    const entry = snapshot.entry as JudgingEntry;
    const seal = sealSoloSnapshot(snapshot, context.sessionToken, id, beverageId);
    const setupFields = [
      { key: "beverage", value: beverageId },
      { key: "casual", value: fields.casual ?? "" },
      { key: "snapshot", value: seal.payload },
      { key: "signature", value: seal.signature },
    ];
    renderAdmin(d, response, request, context, "/admin/judging-sheet", "BJCP Scoring", root, {
      editor: evaluationView(entry, undefined, undefined, fields),
      path: soloPath + "/" + id,
      draftKey: "solo:" + id + ":0",
      setupFields,
      beverage: snapshot.name,
      casualHref: "/admin/beverages/" + beverageId + "/taste?" + (fields.casual || "start=1"),
      refused,
    });
  }

  function existing(page: AdminPageRequest, refused?: RefusedForm) {
    const { request, response, context, params } = page;
    const id = requireUuid(params.id, "evaluation");
    const { evaluation, snapshot, history } = service.solo(id);
    const entry = snapshot.entry as JudgingEntry;
    const q = requestUrl(request).searchParams;
    const revision = q.get("revision");
    const selected = revision
      ? history.find((row) => String(row.revision) === revision)
      : history[0];
    const path = soloPath + "/" + id;
    renderAdmin(d, response, request, context, "/admin/judging-sheet", "BJCP Scoring", root, {
      editor: evaluationView(entry, evaluation, selected, refused?.form),
      beverage: snapshot.name,
      path,
      draftKey: "solo:" + id + ":" + (selected?.revision ?? 0),
      history,
      clearDraft:
        q.get("notice") === "Evaluation saved." && history[0]
          ? "solo:" + id + ":" + (history[0].revision - 1)
          : null,
      previous: !!revision && revision !== String(history[0]?.revision),
      printHref: path + "/print" + (revision ? "?revision=" + revision : ""),
      snapshot,
      setupFields: [{ key: "beverage", value: evaluation.beverageId }],
      casualHref: "/admin/beverages/" + evaluation.beverageId + "/taste?start=1",
      startHref: start + "?beverage=" + evaluation.beverageId,
      refused,
    });
  }

  registerAdminGet(d, start, (request, response, context, params) =>
    renderSetup({ request, response, context, params }),
  );
  registerAdminFormPage(d, start + "/sheet", {
    returnPath: () => soloPath,
    failure: "The judging setup could not be opened.",
    readFormOptions: judgingFormLimits,
    act: (form) => form,
    page: (form, page) => firstForm(page, form),
  });
  registerAdminGet(d, evaluate, (request, response, context, params) =>
    existing({ request, response, context, params }),
  );
  registerAdminAction(
    d,
    evaluate,
    (params) => soloPath + "/" + params.id,
    (form, context, params) => {
      const id = requireUuid(params.id, "evaluation");
      const beverageId = requireUuid(form.beverage, "beverage");
      const input = revisionRequest(form);
      const snapshot =
        input.expectedRevision === 0
          ? openSoloSnapshot(
              form.snapshot ?? "",
              form.signature ?? "",
              context.sessionToken,
              id,
              beverageId,
            )
          : null;
      service.saveSolo(id, beverageId, snapshot, input);
    },
    "Evaluation saved.",
    judgingFormLimits,
    undefined,
    (page, refused) => {
      if (refused.form.expectedRevision === "0") {
        firstForm(page, { ...refused.form, evaluationId: page.params.id! }, refused);
      } else existing(page, refused);
    },
  );
}
