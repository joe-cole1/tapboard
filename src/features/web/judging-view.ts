import { randomUUID } from "node:crypto";
import type { WebRouteDependencies } from "./contracts.ts";
import { CATALOGS, suggestedStyle, type JudgingFormat } from "../../shared/judging/catalog.ts";
import { entryView, formatForBeverage } from "../../shared/judging/entry.ts";
import {
  INTENSITIES,
  JUDGE_STATUSES,
  QUALIFICATIONS,
  QUALITY_BANDS,
  COURTESY_MINIMUM,
  DISCUSSION_SPREAD,
  SCALE_LEVELS,
  SCORESHEETS,
  SERVING_FORMATS,
  classification,
} from "../../shared/judging/scoring.ts";
import type { GuestJudgingResult, JudgeEditor } from "../../shared/web/party.ts";
import type {
  Evaluation,
  JudgingEntry,
  JudgingSnapshot,
  Revision,
  Statistics,
} from "../../shared/judging/types.ts";

function elapsedDays(at: string, from: string | null | undefined) {
  const days = Math.floor((Date.parse(at) - Date.parse(from ?? "")) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

export function captureSnapshot(
  d: Pick<WebRouteDependencies, "beverageService" | "fillService" | "tapService">,
  beverageId: string,
  fillId: string | null,
  entry: JudgingEntry | null,
  at: string,
  blind = false,
  mystery = false,
): JudgingSnapshot {
  const detail = d.beverageService.getBeverage(beverageId);
  const assignment = d.tapService
    .listTaps()
    .find((tap) => fillId && tap.activeAssignment?.fillId === fillId);
  const fill = fillId ? d.fillService.getFill(fillId) : null;
  const link = detail.brewfatherLink;
  const brewDate =
    link &&
    d.beverageService
      .listCandidates()
      .find(
        (candidate) =>
          candidate.accountId === link.accountId && candidate.sourceBatchId === link.sourceBatchId,
      )?.brewDate;
  return {
    name: detail.effectivePresentation.name,
    evaluatedAt: at,
    fillId,
    kegNumber: fill?.kegNumber ?? null,
    tapNumber: assignment?.tapNumber ?? null,
    daysSinceBrew: elapsedDays(at, brewDate),
    daysSinceFill: elapsedDays(at, fill?.fillDate),
    daysSinceTap: elapsedDays(at, assignment?.activeAssignment?.assignedAt),
    entry,
    blind,
    mystery,
  };
}

export function setupView(
  type: string,
  name: string | null,
  format?: JudgingFormat,
  styleId?: string | null,
) {
  const selected = format ?? formatForBeverage(type) ?? "beer";
  const styles = CATALOGS[selected].styles;
  const keys = new Set(styles.map(({ id }) => id));
  const coded = /^(\d{1,2}[A-Z]|[MCX]\d[A-Z]?)\s*[·:–-]\s*(.+)$/iu.exec(name ?? "");
  const suggestion =
    formatForBeverage(type) === selected
      ? suggestedStyle(selected, coded?.[2] ?? name, coded?.[1])
      : undefined;
  const selectedStyle = styles.find(({ id }) => id === (styleId || suggestion?.id));
  return {
    formats: Object.entries(CATALOGS).map(([value, catalog]) => ({ value, label: catalog.title })),
    format: selected,
    styles,
    keys,
    selectedStyle,
    servings: SERVING_FORMATS,
  };
}

export function evaluationView(
  entry: JudgingEntry,
  evaluation?: Evaluation,
  revision?: Revision,
  fields: Readonly<Record<string, string>> = {},
  mystery = false,
) {
  return {
    fields,
    entry: entryView(entry, mystery),
    scoring: SCORESHEETS[entry.format],
    judge: evaluation?.judge,
    revision: revision?.revision ?? 0,
    sheet: revision?.sheet,
    total: revision?.total,
    rank: revision && classification(revision.total),
    submissionId: fields.submissionId || randomUUID(),
    judgeStatuses: JUDGE_STATUSES,
    qualifications: QUALIFICATIONS,
    intensities: INTENSITIES,
    scaleLevels: SCALE_LEVELS,
    bands: QUALITY_BANDS,
    courtesy: COURTESY_MINIMUM,
  };
}

/** A sheet for a page's data. It names its judge; the rest of the profile is only for a print. */
export function judgeEditor(...input: Parameters<typeof evaluationView>): JudgeEditor {
  const { judge, ...editor } = evaluationView(...input);
  return { ...editor, judge: judge && { displayName: judge.displayName, status: judge.status } };
}

/** What guests see of a published result: never one judge's own score. */
export function guestResult({
  headline,
  classification,
  count,
  consensus,
  average,
  categories,
  maximum,
  minimum,
}: Statistics): GuestJudgingResult {
  return {
    headline,
    classification,
    count,
    consensus,
    average,
    categories,
    wideSpread: maximum - minimum > DISCUSSION_SPREAD,
  };
}
