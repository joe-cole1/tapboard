import type { IncomingMessage } from "node:http";
import { CATALOGS } from "../../../shared/judging/catalog.ts";
import { readEntry } from "../../../shared/judging/entry.ts";
import { wholePoint } from "../../../shared/judging/scoring.ts";
import type { JudgingSnapshot } from "../../../shared/judging/types.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import type { MovedView } from "../../../shared/web/admin-beverages.ts";
import type {
  JudgingSetup,
  SoloSheetView,
  SoloStartView,
} from "../../../shared/web/admin-judging.ts";
import { missingJudging } from "../../judging/service.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { captureSnapshot, judgeEditor, setupView } from "../judging-view.ts";
import { requestUrl } from "./context.ts";
import { registerAdminGet } from "./http.ts";
import { timestampLabel } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { registerFormAction, registerView } from "./views.ts";

export const soloPath = "/admin/tastings/solo";
const start = soloPath + "/start";
const evaluate = soloPath + "/:id";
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

/** The setup form for a beverage, with the style that its own style name suggests. */
export function judgingSetup(
  beverage: { readonly beverageType: string; readonly style: string | null },
  query: URLSearchParams,
): JudgingSetup {
  const format = query.get("format");
  const { formats, styles, selectedStyle, servings, ...setup } = setupView(
    beverage.beverageType,
    beverage.style,
    format !== null && Object.hasOwn(CATALOGS, format)
      ? (format as keyof typeof CATALOGS)
      : undefined,
    query.get("styleId"),
  );
  const label = ({ code, name, kind }: (typeof styles)[number]) =>
    `${code} · ${name}${kind === "provisional" ? " (provisional)" : ""}`;
  return {
    formats,
    format: setup.format,
    styles: styles.map((style) => ({ id: style.id, label: label(style) })),
    style: selectedStyle
      ? {
          id: selectedStyle.id,
          label: label(selectedStyle),
          declarations: selectedStyle.declarations.map(({ key, label, required, options }) => ({
            key,
            label,
            required,
            options: options ?? null,
          })),
        }
      : null,
    servings,
  };
}

/** The keg that was judged, and how old the beverage was. */
export function contextFacts(
  snapshot: JudgingSnapshot,
  timeZone: string,
): SoloSheetView["context"] {
  const facts: readonly (readonly [string, string | number | null])[] = [
    ["Recorded", timestampLabel(snapshot.evaluatedAt, timeZone)],
    ["Filled Keg", snapshot.kegNumber && `Keg ${snapshot.kegNumber}`],
    ["Tap", snapshot.tapNumber && `Tap ${snapshot.tapNumber}`],
    ["Days since brewing", snapshot.daysSinceBrew],
    ["Days since filling", snapshot.daysSinceFill],
    ["Days since tapping", snapshot.daysSinceTap],
  ];
  return facts.flatMap(([label, value]) =>
    value === null ? [] : [[label, String(value)] as const],
  );
}

export function registerAdminJudging(d: WebRouteDependencies) {
  const service = d.judgingService;

  /** Null once that Filled Keg is deleted, so a sheet begun before that can still be saved. */
  function judgedFill(value: string, beverageId: string): string | null {
    const id = requireUuid(value, "fill");
    try {
      if (d.fillService.getFill(id).beverageId === beverageId) return id;
    } catch (error) {
      if (error instanceof ApplicationError && error.code === "fill.not_found") return null;
      throw error;
    }
    throw validationError("fill", "Choose a Filled Keg that belongs to this beverage.");
  }

  function startView(request: IncomingMessage): SoloStartView | MovedView {
    const query = requestUrl(request).searchParams;
    const id = requireUuid(query.get("beverage"), "beverage");
    const { effectivePresentation: beverage } = d.beverageService.getBeverage(id);
    // A sheet whose save was not confirmed can turn out to be saved.
    const evaluation = query.get("evaluation");
    if (evaluation !== null && service.isSaved(requireUuid(evaluation, "evaluation")))
      return { moved: `${soloPath}/${evaluation}` };
    const asked = query.get("fill");
    const onTap = d.tapService
      .listTaps()
      .flatMap(({ tapNumber, activeAssignment }) =>
        activeAssignment?.beverageId === id
          ? [{ fillId: activeAssignment.fillId, label: `Tap ${tapNumber}` }]
          : [],
      );
    const fillId = asked ?? (onTap.length === 1 ? onTap[0]!.fillId : "");
    const setup = judgingSetup(beverage, query);
    return {
      documentTitle: "Solo scoresheet · BJCP Judging",
      beverage: { id, name: beverage.name },
      fillId: fillId ? (judgedFill(fillId, id) ?? "") : "",
      kegs: onTap.length > 1 ? onTap : [],
      setup,
      editor: setup.style
        ? judgeEditor(
            readEntry({ format: setup.format, styleId: setup.style.id, serving: "Draft" }),
          )
        : null,
    };
  }

  function sheetView(id: string, request: IncomingMessage): SoloSheetView {
    const { evaluation, snapshot, history } = service.solo(requireUuid(id, "evaluation"));
    const entry = snapshot.entry!;
    const asked = requestUrl(request).searchParams.get("revision");
    const older =
      asked === null ? history[0] : history.find(({ revision }) => String(revision) === asked);
    if (!older) missingJudging();
    const readout = judgeEditor(entry, evaluation, older);
    return {
      documentTitle: `${snapshot.name} · Solo scoresheet`,
      beverage: { id: evaluation.beverageId, name: snapshot.name },
      editor: judgeEditor(entry, evaluation, history[0]),
      older:
        older === history[0]
          ? null
          : {
              revision: older.revision,
              scoring: readout.scoring,
              sheet: readout.sheet,
              total: readout.total,
              rank: readout.rank,
            },
      history: history.map(({ revision, total }) => ({ revision, total })),
      saves: history.map(({ submissionId }) => submissionId),
      context: contextFacts(snapshot, d.displayService.getSettings().timeZone),
    };
  }

  registerAdminGet(d, start, (_request, response) => sendAdminShell(d, response));
  registerView(d, `/api${start}/view`, (_params, request) => startView(request));
  registerAdminGet(d, evaluate, (_request, response, _context, params) => {
    service.solo(requireUuid(params.id, "evaluation"));
    sendAdminShell(d, response);
  });
  registerView(d, `/api${evaluate}/view`, (params, request) => sheetView(params.id!, request));
  registerFormAction(
    d,
    evaluate,
    (params) => `${soloPath}/${params.id}`,
    (form, _context, params) => {
      const id = requireUuid(params.id, "evaluation");
      const beverageId = requireUuid(form.beverage, "beverage");
      const input = revisionRequest(form);
      const fillId = form.fill ? judgedFill(form.fill, beverageId) : null;
      service.saveSolo(
        id,
        beverageId,
        // The first save records what was judged, and when.
        input.expectedRevision === 0 && !service.isSaved(id)
          ? captureSnapshot(d, beverageId, fillId, readEntry(form), new Date().toISOString())
          : null,
        input,
      );
    },
    {
      notice: "Evaluation saved.",
      apiPath: `/api${evaluate}/actions/save`,
      form: judgingFormLimits,
      maxBytes: judgingFormLimits.maxBytes,
      record: (params) => {
        const [latest] = service.solo(requireUuid(params.id, "evaluation")).history;
        return {
          current: { total: latest!.total, sheet: latest!.sheet },
          revision: latest!.revision,
        };
      },
    },
  );
}
