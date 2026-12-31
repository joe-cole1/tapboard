import qrcode from "qrcode-generator";
import { parseCanonicalOrigin } from "../../../infrastructure/http/security/origin.ts";
import { validationError } from "../../../shared/validation.ts";
import type { PartySummary } from "../../../shared/web/admin-events.ts";
import type { GuestLink } from "../../../shared/web/admin-parties.ts";
import type { AdminBadge } from "../../../shared/web/admin.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { timestampLabel } from "./presentation.ts";

export const partyRoot = "/admin/tasting-parties";
export const partyPath = (id: string) => `${partyRoot}/${encodeURIComponent(id)}`;

/** A switch of a party's form. The pages from before the Preact Admin send 1 and 0. */
export function isOn(form: Readonly<Record<string, string>>, key: string): boolean {
  const value = form[key] ?? "0";
  if (!["0", "1", "true"].includes(value))
    throw validationError(key, "Choose one of the settings.");
  return value !== "0";
}

export function guestLink(
  { canonicalOrigin }: Pick<WebRouteDependencies, "canonicalOrigin">,
  code: string | null,
): GuestLink | null {
  const origin = parseCanonicalOrigin(canonicalOrigin);
  if (!origin || !code) return null;
  const link = `${origin}/party/${code}`;
  const symbol = qrcode(0, "M");
  symbol.addData(link);
  symbol.make();
  return { link, qr: symbol.createDataURL(5) };
}

export type PartyRow = ReturnType<WebRouteDependencies["partyJudgingService"]["dashboard"]>[number];
export type PartyKind = "tasting" | "judging";

type Tasting = Pick<PartyRow, "endedAt" | "decision" | "casualCount">;

// Parties from before tastings and judging were separate can have both. Each list shows its half.
const has: Record<PartyKind, (party: PartyRow) => boolean> = {
  tasting: ({ scoring, endedAt, casualCount }) =>
    scoring === null || scoring === "disabled" || !endedAt || casualCount > 0,
  judging: ({ scoring }) => scoring === "open" || scoring === "closed",
};

export const isFinished: Record<PartyKind, (party: PartyRow) => boolean> = {
  tasting: ({ endedAt, decision, casualCount }) => !!endedAt && (!!decision || casualCount === 0),
  judging: ({ scoring, judgingDecision }) => scoring !== "open" && judgingDecision !== "pending",
};

export function tastingBadge({ endedAt, decision, casualCount }: Tasting): AdminBadge {
  if (decision === "approved") return { label: "Approved", tone: "healthy" };
  if (decision === "rejected") return { label: "Rejected", tone: "muted" };
  if (decision === "expired") return { label: "Answers expired", tone: "muted" };
  if (!endedAt) return { label: "Voting open", tone: "active" };
  return casualCount === 0
    ? { label: "No answers", tone: "muted" }
    : { label: "Ready to review", tone: "warning" };
}

export function judgingBadge({
  scoring,
  judgingDecision,
}: Pick<PartyRow, "scoring" | "judgingDecision">): AdminBadge {
  if (judgingDecision === "approved") return { label: "Published", tone: "healthy" };
  if (judgingDecision === "rejected") return { label: "Rejected", tone: "muted" };
  if (scoring === "open") return { label: "Scoring open", tone: "active" };
  return judgingDecision === "pending"
    ? { label: "Ready to review", tone: "warning" }
    : { label: "No scoresheets", tone: "muted" };
}

/** The tasting parties or the judging sessions that `includes` keeps, newest first. */
export function partySummaries(
  d: Pick<WebRouteDependencies, "beverageService" | "displayService" | "partyJudgingService">,
  kind: PartyKind,
  includes: (party: PartyRow) => boolean,
): PartySummary[] {
  const names = new Map(
    d.beverageService
      .listBeverages()
      .map(({ beverage, effectivePresentation }) => [beverage.id, effectivePresentation.name]),
  );
  const { timeZone } = d.displayService.getSettings();
  return d.partyJudgingService
    .dashboard()
    .filter((party) => has[kind](party) && includes(party))
    .map((party) => {
      const href = partyPath(party.id);
      const isOpen = kind === "tasting" ? !party.endedAt : party.scoring === "open";
      const judges = party.accepted === 1 ? "1 judge" : `${party.accepted} judges`;
      return {
        id: party.id,
        name: party.historicalName ?? names.get(party.beverageId) ?? "Deleted beverage",
        href: kind === "tasting" ? href : `${href}/judging`,
        started: timestampLabel(party.startedAt, timeZone),
        badge: kind === "tasting" ? tastingBadge(party) : judgingBadge(party),
        participants: party.participants,
        answers: kind === "tasting" ? party.casualCount : party.sheets,
        // A score never leaves the server while it can still sway a host who has yet to judge.
        result:
          kind === "judging" && isFinished.judging(party) && party.score !== null
            ? `${party.scoreSource} ${party.score} / 50 from ${judges}`
            : null,
        presentationHref: isOpen ? `${href}/presentation` : null,
      };
    });
}
