import type { ServerResponse } from "node:http";
import { entryView } from "../../shared/judging/entry.ts";
import { classification, SCORESHEETS } from "../../shared/judging/scoring.ts";
import type {
  Evaluation,
  JudgingSnapshot,
  Revision,
  Statistics,
} from "../../shared/judging/types.ts";
import { displayStylesheetHref } from "../display/palette.ts";
import { missingJudging } from "../judging/service.ts";
import type { WebRouteDependencies } from "./contracts.ts";
import { guestResult } from "./judging-view.ts";
import { createPublicShell } from "./shell.ts";

/** Prints one scoresheet, or with `summary` every accepted one of a session after its result. */
export function printJudging(
  d: Pick<WebRouteDependencies, "displayService" | "publicShell" | "liveUpdates">,
  response: ServerResponse,
  { name, evaluatedAt, entry }: JudgingSnapshot,
  rows: readonly { evaluation: Evaluation; revision: Revision }[],
  query: URLSearchParams,
  options: {
    mystery?: boolean;
    hideIdentity?: boolean;
    summary?: { result: Statistics | null };
  } = {},
): void {
  if (!entry) missingJudging();
  const { theme, accent, font } = d.displayService.getSettings();
  const shell = d.publicShell ?? createPublicShell(undefined, false, false);
  const hasEmail = query.get("email") === "1";
  const hasBjcpId = query.get("bjcpId") === "1";
  const result = options.summary?.result;
  response.setHeader("x-robots-tag", "noindex, nofollow");
  shell.send(response, 200, {
    title: "BJCP Scoresheet · Tapboard",
    stylesheet: displayStylesheetHref(theme, accent, font),
    livePosition: d.liveUpdates.position(),
    data: {
      page: "print",
      print: {
        name: options.hideIdentity ? null : name,
        date: evaluatedAt.slice(0, 10),
        entry: entryView(entry, options.mystery),
        scoring: { categories: SCORESHEETS[entry.format].categories },
        options: {
          sheet: query.get("sheet"),
          revision: query.get("revision"),
          email: hasEmail,
          bjcpId: hasBjcpId,
        },
        summary: options.summary
          ? {
              result: result
                ? {
                    ...guestResult(result),
                    median: result.median,
                    minimum: result.minimum,
                    maximum: result.maximum,
                  }
                : null,
            }
          : null,
        sheets: rows.map(({ evaluation: { judge }, revision }) => ({
          kind: revision.kind,
          revision: revision.revision,
          total: revision.total,
          rank: classification(revision.total),
          sheet: revision.sheet,
          // The rest of a judge's profile stays here, so a page's source never tells more than it
          // shows.
          judge: {
            displayName: judge.displayName,
            status: judge.status,
            credentials: [...judge.qualifications, judge.otherCredentials].filter(Boolean),
            email: hasEmail ? judge.email : "",
            bjcpId: hasBjcpId ? judge.bjcpId : "",
          },
        })),
      },
    },
  });
}
