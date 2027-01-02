import qrcode from "qrcode-generator";
import { parseCanonicalOrigin } from "../../../infrastructure/http/security/origin.ts";
import { wholePoint } from "../../../shared/judging/scoring.ts";
import { validationError } from "../../../shared/validation.ts";
import type { PartySummary, TastingSummary } from "../../../shared/web/admin-events.ts";
import type { GuestLink } from "../../../shared/web/admin-parties.ts";
import type { AdminBadge } from "../../../shared/web/admin.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { drinkGlass } from "../../story/vessels.ts";
import { timestampLabel } from "./presentation.ts";

export const partyRoot = "/admin/tasting-parties";
export const partyPath = (id: string) => `${partyRoot}/${encodeURIComponent(id)}`;

/** A switch of a party's form: 1 and true are on. */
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

/** How many days guests can open their result, from the form that starts a tasting or session. */
export function guestRetention(
  form: Readonly<Record<string, string>>,
  standard: number | null,
): number | null {
  if (form.retention === "forever") return null;
  if (form.retention !== "timed") return standard;
  const days = wholePoint(form.retentionDays, 36500, "retentionDays");
  if (days === 0) throw validationError("retentionDays", "Enter a positive number of days.");
  return days;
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
  if (decision === "approved") return { label: "Saved", tone: "healthy" };
  if (decision === "rejected") return { label: "Not saved", tone: "muted" };
  if (decision === "expired") return { label: "Answers expired", tone: "muted" };
  if (!endedAt) return { label: "Open", tone: "active" };
  return casualCount === 0
    ? { label: "No answers", tone: "muted" }
    : { label: "Ready to check", tone: "warning" };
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

type ListDependencies = Pick<
  WebRouteDependencies,
  "beverageService" | "displayService" | "partyJudgingService"
>;

const drinks = (d: ListDependencies) =>
  new Map(
    d.beverageService
      .listBeverages()
      .map(({ beverage, effectivePresentation }) => [beverage.id, effectivePresentation]),
  );

const nameOf = (names: ReturnType<typeof drinks>, party: PartyRow) =>
  party.historicalName ?? names.get(party.beverageId)?.name ?? "Deleted beverage";

/** The judging sessions that `includes` keeps, newest first. */
export function partySummaries(
  d: ListDependencies,
  includes: (party: PartyRow) => boolean,
): PartySummary[] {
  const names = drinks(d);
  const { timeZone } = d.displayService.getSettings();
  return d.partyJudgingService
    .dashboard()
    .filter((party) => has.judging(party) && includes(party))
    .map((party) => {
      const href = partyPath(party.id);
      const judges = party.accepted === 1 ? "1 judge" : `${party.accepted} judges`;
      return {
        id: party.id,
        name: nameOf(names, party),
        href: `${href}/judging`,
        started: timestampLabel(party.startedAt, timeZone),
        badge: judgingBadge(party),
        participants: party.participants,
        answers: party.sheets,
        // A score never leaves the server while it can still sway a host who has yet to judge.
        result:
          isFinished.judging(party) && party.score !== null
            ? `${party.scoreSource} ${party.score} / 50 from ${judges}`
            : null,
        presentationHref: party.scoring === "open" ? `${href}/presentation` : null,
      };
    });
}

export type TastingStage = "open" | "ready" | "finished";

/** The tastings, newest first, each with its beers in their order. */
export function tastingGroups(
  d: ListDependencies,
): readonly { readonly beers: readonly PartyRow[]; readonly stage: TastingStage }[] {
  const groups = new Map<string, PartyRow[]>();
  for (const party of d.partyJudgingService.dashboard()) {
    if (!has.tasting(party)) continue;
    const beers = groups.get(party.linkCode);
    if (beers) beers.push(party);
    else groups.set(party.linkCode, [party]);
  }
  return [...groups.values()].map((beers) => ({
    beers,
    stage: beers.some(({ endedAt }) => !endedAt)
      ? "open"
      : beers.every(isFinished.tasting)
        ? "finished"
        : "ready",
  }));
}

/** One badge for all beers: what is left to do, or else the best that came of it. */
export function groupBadge(beers: readonly Tasting[]): AdminBadge {
  const first = (is: (beer: Tasting) => boolean) => beers.find(is);
  return tastingBadge(
    first(({ endedAt }) => !endedAt) ??
      first(({ decision, casualCount }) => !decision && casualCount > 0) ??
      first(({ decision }) => decision === "approved") ??
      first(({ decision }) => decision !== null) ??
      beers[0]!,
  );
}

const counted = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

export function tastingSummaries(
  d: ListDependencies,
  groups: ReturnType<typeof tastingGroups>,
): TastingSummary[] {
  const names = drinks(d);
  const { timeZone } = d.displayService.getSettings();
  return groups.map(({ beers, stage }) => {
    const first = beers[0]!;
    const href = partyPath(first.id);
    const answers = beers.reduce((sum, { casualCount }) => sum + casualCount, 0);
    const endedAt = beers.reduce((last, { endedAt: at }) => (at && at > last ? at : last), "");
    const all = beers.map((party) => nameOf(names, party));
    return {
      id: first.id,
      title:
        all.length < 4
          ? new Intl.ListFormat("en").format(all)
          : `${all.slice(0, 3).join(", ")} and ${all.length - 3} more`,
      href,
      glasses: beers.slice(0, 3).flatMap(({ beverageId }) => {
        const drink = names.get(beverageId);
        return drink ? [drinkGlass(drink)] : [];
      }),
      facts: [
        counted(first.guests, "guest"),
        counted(answers, "answer"),
        stage === "open"
          ? `started ${timestampLabel(first.startedAt, timeZone)}`
          : `ended ${timestampLabel(endedAt, timeZone)}`,
      ].join(" · "),
      badge: groupBadge(beers),
      stage,
      screenHref: stage === "open" ? `${href}/presentation` : null,
    };
  });
}
