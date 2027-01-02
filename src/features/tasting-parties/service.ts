import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { RecipeFlavor, TastingAxis } from "../../shared/story/flavor/recipe-flavor.ts";
import { axes, otherAxes } from "../../shared/tasting/answers.ts";
import type { Tasting } from "../../shared/tasting/types.ts";
import {
  ANSWER_LIMIT,
  hasPartyResult,
  resultSteps,
  resultWords,
  tally,
  type PartyAnswer,
} from "../../shared/tasting-parties/answers.ts";
import { PartyRepository, type Decision, type Party, type Serving } from "./repository.ts";
import { groupComparison, type PartyGroup } from "../../shared/tasting-parties/comparison.ts";
import { signReceipt, verifyReceipt } from "./receipt.ts";

const ANSWER_RETENTION_MS = 30 * 86_400_000;

// Voting can run for one day, followed by up to 30 days for review and 30 days for guests.
export const RECEIPT_MAX_AGE_SECONDS = 61 * 86_400;

function conflict(message: string): never {
  throw new ApplicationError({
    category: "conflict",
    code: "tasting_party.conflict",
    clientMessage: message,
  });
}

export function randomPartyToken() {
  return randomBytes(32).toString("base64url");
}

export function validPartyToken(value: string | undefined): value is string {
  return (
    value !== undefined &&
    /^[A-Za-z0-9_-]{43}$/.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value
  );
}

function browserDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function violatesMystery(
  serving: Serving,
  options: Pick<Party, "showBeer" | "showPredictions" | "showGroupImmediately">,
) {
  return (
    serving.mystery === 1 &&
    (options.showBeer ||
      ((options.showPredictions || options.showGroupImmediately) && serving.revealSensory !== 1))
  );
}

export type PartyDrinkIdentity = { tapId: string; assignmentId: string } | { beverageId: string };

function visibleIdentity(party: Party, serving: Serving | undefined): PartyDrinkIdentity | null {
  if (!party.showBeer) return null;
  if (party.startedOffTap) return { beverageId: party.beverageId };
  return serving && !serving.mystery
    ? { tapId: serving.tapId, assignmentId: serving.assignmentId }
    : null;
}

export interface GuestComparison {
  phase: "voting" | "review" | "approved";
  immediate: boolean;
  answer: PartyAnswer;
  group: PartyGroup | null;
  axes: readonly TastingAxis[];
  identity: ReturnType<typeof visibleIdentity>;
  styleOf: string | null;
  receipt: string;
}

type GuestView =
  | { state: "unknown" | "ended" }
  | {
      state: "open";
      identity: PartyDrinkIdentity | null;
      axes: TastingAxis[];
      predictions: Party["predictions"] | null;
      styleOf: string | null;
      answer: ReturnType<PartyRepository["answer"]>;
    };

interface Options {
  readDrink: (beverageId: string) => { beer: boolean; flavor: RecipeFlavor | null };
  latestTasting: (beverageId: string) => Pick<Tasting, "id" | "tastedAt"> | undefined;
  writeTasting: (tasting: Tasting) => void;
  publishTasting: (beverageId: string) => void;
  now?: () => Date;
}

export class TastingPartyService {
  readonly #db: DatabaseExecutor;
  readonly #repo: PartyRepository;
  readonly #options: Options;
  readonly #now: () => Date;

  constructor(db: DatabaseExecutor, repo: PartyRepository, options: Options) {
    this.#db = db;
    this.#repo = repo;
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
  }

  #updateDeadlines(now: Date) {
    const at = now.toISOString();
    this.#repo.endOverdue(at);
    this.#repo.cleanupParticipantAnswers(at);
    const endedBy = new Date(now.getTime() - ANSWER_RETENTION_MS).toISOString();
    for (const { id } of this.#repo.pendingEndedBy(endedBy)) {
      this.#repo.decide(id, "expired", tally(this.#repo.answers(id)), null, at);
    }
  }

  list(beverageId: string) {
    return this.#db.withTransaction(() => {
      this.#updateDeadlines(this.#now());
      return this.#repo.list(beverageId);
    });
  }

  dashboard() {
    return this.#db.withTransaction(() => {
      this.#updateDeadlines(this.#now());
      return this.#repo.dashboard();
    });
  }

  servings(beverageId: string) {
    return this.#repo.servings(beverageId);
  }

  openOffTapParty(beverageId: string) {
    return this.#repo.openOffTapParty(beverageId);
  }

  start(input: {
    id: string;
    /** What a refusal calls the drink. */
    name?: string;
    beverageId: string;
    fillId: string | null;
    showPredictions: boolean;
    showBeer: boolean;
    showGroupImmediately?: boolean;
    showStyle?: boolean;
    isPublic?: boolean;
    participantVersion?: 1 | 2;
    /** The link of the tasting that this beer joins, and its place there. */
    linkCode?: string;
    position?: number;
    /** When it starts, which all beers of a tasting share. */
    at?: Date;
    /** False for a BJCP judging session: its casual voting is closed from the start. */
    casual?: boolean;
  }) {
    return this.#db.withTransaction(() => {
      const now = input.at ?? this.#now();
      this.#updateDeadlines(now);
      const prior = this.#repo.get(input.id);
      if (prior) {
        if (prior.beverageId !== input.beverageId) conflict("Reload the page and start again.");
        return prior.id;
      }
      const serving = this.#repo.serving(input.fillId);
      if (
        input.fillId !== null &&
        (!serving || !serving.enabled || serving.beverageId !== input.beverageId)
      )
        conflict("Choose a keg that is still on tap for this drink.");
      const casual = input.casual ?? true;
      if (casual && serving?.openPartyId)
        conflict(`${input.name ?? "This Filled Keg"} is already in an open tasting.`);
      const startedOffTap = input.fillId === null;
      if (startedOffTap && this.#repo.servings(input.beverageId).length)
        conflict("This drink is on tap now. Reload the page and choose its keg.");
      if (casual && startedOffTap && this.#repo.openOffTapParty(input.beverageId))
        conflict(`${input.name ?? "This drink"} is already in an open tasting.`);
      const showGroupImmediately = input.showGroupImmediately ?? false;
      const participantVersion = input.participantVersion ?? 1;
      // A tasting hides what Mystery hides. Only judging refuses to start.
      const isTasting = participantVersion === 2 && casual;
      if (!isTasting && serving && violatesMystery(serving, { ...input, showGroupImmediately })) {
        if (input.showBeer) conflict("Mystery requires hiding the drink’s name and details.");
        if (input.showPredictions)
          conflict("Mystery must reveal the flavor profile to show engine predictions.");
        conflict("Mystery must reveal the flavor profile to show group results immediately.");
      }
      const { beer, flavor } = this.#options.readDrink(input.beverageId);
      const stops: PartyAnswer["stops"] = {};
      if (flavor) {
        for (const axis of axes) {
          const stop = flavor.axes[axis].stop;
          if (stop !== null) stops[axis] = stop;
        }
      }
      const code = randomPartyToken();
      this.#repo.insert({
        ...input,
        participantVersion,
        startedOffTap,
        code,
        linkCode: input.linkCode ?? code,
        position: input.position ?? 1,
        beer,
        showPredictions: beer && input.showPredictions,
        showGroupImmediately,
        showStyle: beer && !!input.showStyle,
        isPublic: input.isPublic ?? true,
        predictions: { stops, words: flavor?.words.slice(0, 3).map(({ word }) => word) ?? [] },
        startedAt: now.toISOString(),
        endedAt: casual ? null : now.toISOString(),
        endReason: casual ? null : "host",
        decidedAt: null,
        decision: null,
        totals: null,
        tastingId: null,
      });
      return input.id;
    });
  }

  #requireParty(id: string): Party {
    const party = this.#repo.get(id);
    if (!party)
      throw new ApplicationError({
        category: "not_found",
        code: "tasting_party.unknown",
        clientMessage: "Tasting not found.",
      });
    return party;
  }

  /** Run under the same transaction as an answer or host action. Lifecycle hooks close eagerly. */
  #eligible(party: Party, now: Date): { serving?: Serving } | undefined {
    if (party.endedAt) return undefined;
    if (party.startedOffTap) return {};
    const serving = this.#repo.serving(party.fillId);
    if (serving && (party.isTasting || !violatesMystery(serving, party))) return { serving };
    this.#repo.end(party.id, serving ? "mystery" : "unavailable", now.toISOString());
    return undefined;
  }

  /** The beverage whose style range guests may see. Mystery hides the style too. */
  #styleOf(party: Party) {
    return party.showStyle && !this.#repo.mystery(party) ? party.beverageId : null;
  }

  guest(code: string, token: string | undefined): GuestView {
    if (!validPartyToken(code)) return { state: "unknown" };
    return this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      const party = this.#repo.byCode(code);
      if (!party || party.participantVersion !== 1) return { state: "unknown" } as const;
      const open = this.#eligible(party, now);
      if (!open) return { state: "ended" } as const;
      return {
        state: "open",
        identity: visibleIdentity(party, open.serving),
        axes: party.beer ? axes : otherAxes,
        predictions: party.showPredictions ? party.predictions : null,
        styleOf: this.#styleOf(party),
        answer: validPartyToken(token)
          ? this.#repo.answer(party.id, browserDigest(token))
          : undefined,
      } as const;
    });
  }

  #issueReceipt(id: string, digest: string, answer: PartyAnswer) {
    let key = this.#repo.receiptKey(id);
    if (!key) {
      key = randomPartyToken();
      this.#repo.setReceiptKey(id, key);
    }
    return signReceipt(key, id, digest, answer);
  }

  #approvedGroup(party: Party) {
    if (
      party.decision !== "approved" ||
      !party.tastingId ||
      !party.totals ||
      !this.#repo.allowsFlavor(party)
    )
      return null;
    return groupComparison(party.totals, party.beer ? axes : otherAxes, true);
  }

  comparison(
    code: string,
    token: string | undefined,
    receipt: string | undefined,
  ): GuestComparison | undefined {
    if (!validPartyToken(code) || !validPartyToken(token)) return undefined;
    return this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      let party = this.#repo.byCode(code);
      if (
        !party ||
        party.participantVersion !== 1 ||
        (party.decision && party.decision !== "approved")
      )
        return undefined;
      const digest = browserDigest(token);
      const open = this.#eligible(party, now);
      if (!open && !party.endedAt) party = this.#requireParty(party.id);
      const serving = open?.serving ?? this.#repo.serving(party.fillId);
      const shownAxes = party.beer ? axes : otherAxes;
      const identity = visibleIdentity(party, serving);
      if (party.decision === "approved") {
        if (
          !receipt ||
          !party.decidedAt ||
          now.getTime() >= Date.parse(party.decidedAt) + ANSWER_RETENTION_MS
        )
          return undefined;
        const key = this.#repo.receiptKey(party.id);
        const answer = key && verifyReceipt(key, party.id, digest, receipt);
        const group = answer && this.#approvedGroup(party);
        if (!answer || !group) return undefined;
        return {
          phase: "approved",
          immediate: party.showGroupImmediately,
          answer,
          group,
          axes: shownAxes,
          identity,
          styleOf: this.#styleOf(party),
          receipt,
        };
      }

      const saved = this.#repo.answer(party.id, digest);
      if (!saved) return undefined;
      const group =
        party.showGroupImmediately && this.#repo.allowsFlavor(party)
          ? groupComparison(tally(this.#repo.answers(party.id)), shownAxes, false)
          : null;
      return {
        phase: open ? "voting" : "review",
        immediate: party.showGroupImmediately,
        answer: saved.choices,
        group,
        axes: shownAxes,
        identity,
        styleOf: this.#styleOf(party),
        receipt: this.#issueReceipt(party.id, digest, saved.choices),
      };
    });
  }

  presentation(id: string) {
    return this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      let party = this.#requireParty(id);
      const open = this.#eligible(party, now);
      if (!open && !party.endedAt) party = this.#requireParty(id);
      return {
        open: !!open,
        code: open ? party.code : null,
        identity: visibleIdentity(party, open?.serving ?? this.#repo.serving(party.fillId)),
        styleOf: this.#styleOf(party),
        axes: party.beer ? axes : otherAxes,
        count: party.totals?.responses ?? this.#repo.count(party.id),
        decision: party.decision,
        group: this.#approvedGroup(party),
      };
    });
  }

  submit(code: string, token: string, answerId: string, answer: PartyAnswer) {
    if (!validPartyToken(code) || !validPartyToken(token)) return { state: "unavailable" } as const;
    return this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      const party = this.#repo.byCode(code);
      if (!party || party.participantVersion !== 1 || !this.#eligible(party, now))
        return { state: "unavailable" } as const;
      const digest = browserDigest(token);
      const prior = this.#repo.answer(party.id, digest);
      if (!prior) {
        if (this.#repo.hasAnswerId(party.id, answerId)) return { state: "answer_id" } as const;
        if (this.#repo.count(party.id) >= ANSWER_LIMIT) return { state: "full" } as const;
      }
      this.#repo.saveAnswer(party.id, prior?.id ?? answerId, digest, answer);
      return { state: "saved", receipt: this.#issueReceipt(party.id, digest, answer) } as const;
    });
  }

  admin(id: string) {
    return this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      let party = this.#requireParty(id);
      if (!party.endedAt && !this.#eligible(party, now)) party = this.#requireParty(id);
      const totals = party.totals ?? (party.endedAt ? tally(this.#repo.answers(id)) : null);
      return { party, count: totals?.responses ?? this.#repo.count(id), totals };
    });
  }

  syncParty(id: string) {
    const now = this.#now();
    this.#updateDeadlines(now);
    const party = this.#requireParty(id);
    if (!party.endedAt && !this.#eligible(party, now)) return this.#requireParty(id);
    return party;
  }

  acceptsStructured(party: Party, now: Date) {
    if (party.endReason !== "host" || now.getTime() - Date.parse(party.startedAt) >= 86_400_000)
      return false;
    if (party.startedOffTap) return true;
    const serving = this.#repo.serving(party.fillId);
    return !!(serving && !violatesMystery(serving, party));
  }

  publishTasting(beverageId: string) {
    this.#options.publishTasting(beverageId);
  }

  status(id: string) {
    return this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      const party = this.#requireParty(id);
      const open = this.#eligible(party, now) !== undefined;
      return { open, count: party.totals?.responses ?? this.#repo.count(id) };
    });
  }

  end(id: string) {
    this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      const party = this.#requireParty(id);
      if (this.#eligible(party, now)) this.#repo.end(id, "host", now.toISOString());
    });
  }

  decide(
    id: string,
    decision: Exclude<Decision, "expired">,
    ties: Readonly<Record<string, string>>,
    stillGreen = false,
    acknowledgedTasting?: string,
    publishNow = true,
    styleShown = false,
  ) {
    const published = this.#db.withTransaction(() => {
      const now = this.#now();
      this.#updateDeadlines(now);
      const party = this.#requireParty(id);
      if (party.decision === decision) return null;
      if (party.decision === "expired") return false;
      if (party.decision) conflict("This tasting already has a result.");
      if (!party.endedAt) conflict("End the tasting first.");
      const totals = party.totals ?? tally(this.#repo.answers(id));
      const at = now.toISOString();
      if (decision === "rejected") {
        this.#repo.decide(id, decision, totals, null, at);
        return null;
      }
      if (!hasPartyResult(totals)) conflict("Nobody has answered, so there is no result to save.");
      const latest = this.#options.latestTasting(party.beverageId);
      if (latest && latest.tastedAt > party.endedAt && latest.id !== acknowledgedTasting)
        conflict(
          "A newer tasting exists, and guests keep seeing that one. Check the result before you save it.",
        );
      const tastingId = randomUUID();
      const isStyleGuided = !party.hintsShown && (styleShown || party.showStyle);
      const answer = party.hintsShown || isStyleGuided ? "tapped" : "blind";
      const bars: Tasting["axes"] = {};
      const approvedStops: PartyAnswer["stops"] = {};
      const expectedTies = new Set<TastingAxis>();
      for (const axis of party.beer ? axes : otherAxes) {
        const result = resultSteps(totals.bars[axis]);
        if (!result) continue;
        const { steps, suggested } = result;
        if (steps.length > 1) expectedTies.add(axis);
        const stop =
          ties[axis] === undefined
            ? suggested
            : steps.find((candidate) => String(candidate) === ties[axis]);
        if (stop === undefined) conflict("Choose a step between the two middle answers.");
        approvedStops[axis] = stop;
        bars[axis] = {
          stop,
          recipeStop: party.predictions.stops[axis] ?? null,
          answer,
          ...(isStyleGuided ? { styleGuided: true as const } : {}),
        };
      }
      if (Object.keys(ties).some((axis) => !expectedTies.has(axis as TastingAxis)))
        conflict("Only tied bars need a choice.");
      const { words, none } = resultWords(totals);
      const approvedWords = words.map(({ word }) => word);
      this.#options.writeTasting({
        id: tastingId,
        beverageId: party.beverageId,
        fillId: party.fillId,
        tastedAt: party.endedAt,
        updatedAt: at,
        note: null,
        stillGreen,
        isPublic: publishNow,
        axes: bars,
        words: approvedWords,
        wordsAnswer: words.length || none ? answer : null,
      });
      this.#repo.decide(id, decision, { ...totals, approvedStops, approvedWords }, tastingId, at);
      return party.beverageId;
    });
    if (published === false) conflict("The answers of this tasting have expired.");
    if (published && publishNow) this.#options.publishTasting(published);
  }
}
