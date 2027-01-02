import { vocabulary } from "../story/flavor/server-catalog.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { axes, otherAxes } from "../../shared/tasting/answers.ts";
import { readAnswer, tally } from "../../shared/tasting-parties/answers.ts";
import { groupComparison } from "../../shared/tasting-parties/comparison.ts";
import {
  PartyRepository,
  type Party,
  type TastingSettings,
} from "../tasting-parties/repository.ts";
import {
  randomPartyToken,
  type TastingPartyService,
  validPartyToken,
} from "../tasting-parties/service.ts";
import { accessExpiry, judgingGuard, revealEligible, votingClosed } from "./lifecycle.ts";
import {
  allocateParticipant,
  findParticipant,
  participantAccess,
  revokeParticipant,
  sessionDigest,
  tokenDigest,
  type SubmitIdentity,
} from "./participants.ts";
import { JudgingRepository } from "./repository.ts";
import {
  classification,
  judgingStatistics,
  readJudge,
  readSheet,
} from "../../shared/judging/scoring.ts";
import {
  appendSheet,
  judgingConflict,
  judgingDigest,
  missingJudging,
  type EvaluationSave,
} from "./service.ts";
import type { PartyStatus } from "../../shared/web/admin-parties.ts";
import type {
  DiscussionRound,
  Evaluation,
  JudgingSession,
  JudgingSnapshot,
  Participant,
  PublishedMember,
} from "../../shared/judging/types.ts";

type Context = { party: Party; session: JudgingSession; at: string };
type PartyStart = Parameters<TastingPartyService["start"]>[0];
type Decision = "approved" | "rejected";
type Guest = { ctx: Context; participant: Participant };

/** What the host decided about one beer before saving the result. */
export interface BeerResult {
  readonly isLeftOut: boolean;
  /** The step of each tied bar that the host changed. */
  readonly ties: Readonly<Record<string, string>>;
  readonly stillGreen: boolean;
  /** The newer tasting that the host has seen. */
  readonly newer: string | undefined;
}

export class PartyJudgingService {
  readonly #db: DatabaseExecutor;
  readonly #repo: JudgingRepository;
  readonly #parties: PartyRepository;
  readonly #casual: TastingPartyService;
  readonly #now: () => Date;

  constructor(
    db: DatabaseExecutor,
    casual: TastingPartyService,
    now: () => Date = () => new Date(),
  ) {
    this.#db = db;
    this.#repo = new JudgingRepository(db);
    this.#parties = new PartyRepository(db);
    this.#casual = casual;
    this.#now = now;
  }

  defaults() {
    return this.#repo.guestRetention();
  }
  setDefaults(days: number | null) {
    this.#repo.setGuestRetention(days);
  }

  /** Every party as it is now: a session whose scoring ran out is closed before it is listed. */
  dashboard() {
    return this.#db.withTransaction(() => {
      for (const { id, scoring } of this.#casual.dashboard())
        if (scoring === "open") this.#context(id);
      return this.#casual.dashboard();
    });
  }

  /** The BJCP judging session that still takes sheets for this keg, or for this off-tap drink. */
  openSession(beverageId: string, fillId: string | null) {
    return this.#db.withTransaction(
      () =>
        this.#repo
          .openScoring(beverageId, fillId)
          .find(({ id }) => this.#context(id).session.scoring === "open")?.id,
    );
  }

  /** Starts a tasting of one or several beers under one link. Returns the first beer's party. */
  startTasting(
    id: string,
    beers: readonly {
      beverageId: string;
      fillId: string | null;
      snapshot: JudgingSnapshot;
    }[],
    settings: TastingSettings,
    retentionDays: number | null,
  ) {
    return this.#db.withTransaction(() => {
      const prior = this.#parties.get(id);
      if (prior) {
        if (!prior.isTasting || prior.beverageId !== beers[0]?.beverageId)
          judgingConflict("Reload the page and start again.");
        return id;
      }
      const linkCode = randomPartyToken();
      const startedAt = this.#now();
      for (const [index, { beverageId, fillId, snapshot }] of beers.entries()) {
        const party = this.#casual.start({
          ...settings,
          id: index === 0 ? id : randomUUID(),
          name: snapshot.name,
          beverageId,
          fillId,
          participantVersion: 2,
          linkCode,
          position: index + 1,
          at: startedAt,
        });
        this.#repo.insertSession({
          partyId: party,
          snapshot: { ...snapshot, evaluatedAt: this.#parties.get(party)!.startedAt },
          blind: 0,
          hostJudging: 0,
          hostOverrideAt: null,
          scoring: "disabled",
          scoringClosedAt: null,
          decision: "not_applicable",
          retentionDays,
          revokedAt: null,
          consensus: null,
          version: 0,
        });
      }
      return id;
    });
  }

  /** Starts a BJCP judging session. */
  start(
    input: PartyStart,
    snapshot: JudgingSnapshot,
    hostJudging: boolean,
    retentionDays: number | null,
  ) {
    return this.#db.withTransaction(() => {
      const prior = this.#parties.get(input.id);
      if (prior) {
        if (prior.beverageId !== input.beverageId || prior.participantVersion !== 2)
          judgingConflict("Reload the setup page and try again.");
        return prior.id;
      }
      if (this.openSession(input.beverageId, input.fillId))
        judgingConflict("This drink already has BJCP judging open.");
      const id = this.#casual.start({
        ...input,
        participantVersion: 2,
        casual: false,
        showBeer: input.showBeer && !snapshot.blind,
        showPredictions: false,
        showGroupImmediately: false,
        showStyle: false,
      });
      this.#repo.insertSession({
        partyId: id,
        snapshot: { ...snapshot, evaluatedAt: this.#parties.get(id)!.startedAt },
        blind: Number(snapshot.blind),
        hostJudging: Number(hostJudging),
        hostOverrideAt: null,
        scoring: "open",
        scoringClosedAt: null,
        decision: "pending",
        retentionDays,
        revokedAt: null,
        consensus: null,
        version: 0,
      });
      return id;
    });
  }

  isUnified(code: string) {
    return validPartyToken(code) && this.#parties.byCode(code)?.participantVersion === 2;
  }

  isUnifiedId(id: string) {
    return this.#parties.get(id)?.participantVersion === 2;
  }

  /** The link of a tasting, as opposed to one that has BJCP judging. */
  isTasting(code: string) {
    return validPartyToken(code) && !!this.#parties.byCode(code)?.isTasting;
  }

  isTastingId(id: string) {
    return !!this.#parties.get(id)?.isTasting;
  }

  #beers(party: Party | undefined): Context[] {
    if (!party?.isTasting) missingJudging();
    return this.#parties.byLink(party.linkCode).map(({ id }) => this.#context(id));
  }

  #openTo(ctx: Context, credential: string | undefined) {
    const participant = this.#guestParticipant(ctx, credential);
    return participant ? [{ ctx, participant }] : [];
  }

  /** The guest's place at each beer of the link that they answered. */
  #guestRows(ctx: Context, credential: string | undefined): Guest[] {
    return ctx.party.isTasting
      ? this.#beers(ctx.party).flatMap((beer) => this.#openTo(beer, credential))
      : this.#openTo(ctx, credential);
  }

  /** What changes while guests answer, added up over the beers. */
  #progress(beers: readonly Context[]): PartyStatus {
    return {
      open: beers.some(({ party }) => !party.endedAt),
      count: beers.reduce(
        (sum, { party }) => sum + (party.totals?.responses ?? this.#parties.count(party.id)),
        0,
      ),
      version: beers.reduce((sum, { session }) => sum + session.version, 0),
    };
  }

  /** What the group tastes: the saved result, or the answers so far if they are shown live. */
  #groupOf({ party }: Context, hasFlavor: boolean) {
    const isSaved = party.decision === "approved";
    if (!hasFlavor || (party.decision ? !isSaved : !party.showGroupImmediately)) return null;
    return groupComparison(
      party.totals ?? tally(this.#parties.answers(party.id)),
      party.beer ? axes : otherAxes,
      isSaved,
    );
  }

  /** What guests may know about a beer. Mystery wins over the host's settings. */
  #beerView(ctx: Context) {
    const { party, session } = ctx;
    const shown = this.#visible(ctx);
    return {
      id: party.id,
      position: party.position,
      isOpen: !party.endedAt,
      isSaved: party.decision === "approved",
      /** Left out or expired, so there will be no result. */
      isDropped: party.decision !== null && party.decision !== "approved",
      count: shown.casualCount,
      name: shown.identity ? session.snapshot.name : null,
      beverageId: shown.identity ? party.beverageId : null,
      styleOf: party.showStyle && !shown.mystery ? party.beverageId : null,
      axes: party.beer ? axes : otherAxes,
      hasFlavor: shown.flavor,
    };
  }

  tasting(id: string) {
    return this.#db.withTransaction(() => {
      const beers = this.#beers(this.#parties.get(id));
      const { party, session } = beers[0]!;
      return {
        ...this.#progress(beers),
        linkCode: party.linkCode,
        startedAt: party.startedAt,
        isRevoked: !!session.revokedAt,
        guests: this.#guests(beers).length,
        /** What an ended beer was set to is history, so an open one speaks for the tasting. */
        settings: (beers.find((beer) => !beer.party.endedAt) ?? beers[0]!).party,
        beers: beers.map((ctx) => ({
          party: ctx.party,
          name: ctx.session.snapshot.name,
          count: ctx.party.totals?.responses ?? this.#parties.count(ctx.party.id),
          isMystery: this.#visible(ctx).mystery,
          hidesFlavor: !this.#parties.allowsFlavor(ctx.party),
        })),
      };
    });
  }

  tastingScreen(id: string, position: number | null) {
    return this.#db.withTransaction(() => {
      const beers = this.#beers(this.#parties.get(id));
      const shown =
        beers.find(({ party }) => party.position === position) ??
        beers.find(({ party }) => !party.endedAt) ??
        beers[0]!;
      const beer = this.#beerView(shown);
      return {
        ...this.#progress(beers),
        linkCode: shown.party.linkCode,
        guests: this.#guests(beers).length,
        isLive: shown.party.showGroupImmediately,
        beers: beers.map((ctx) => this.#beerView(ctx)),
        beer,
        group: this.#groupOf(shown, beer.hasFlavor),
      };
    });
  }

  /** What a guest's phone shows: all beers, and one of them to answer or to compare. */
  guestTasting(code: string, credential: string | undefined, position: number | null) {
    return this.#db.withTransaction(() => {
      const beers = this.#beers(this.#parties.byCode(code));
      const rows = beers.flatMap((ctx) => this.#openTo(ctx, credential));
      const answers = new Map(
        rows.flatMap(({ ctx, participant }) => {
          const answer = this.#parties.participantAnswer(participant.id);
          return answer ? [[ctx.party.id, answer.choices] as const] : [];
        }),
      );
      const current =
        beers.find(({ party }) => party.position === position) ??
        beers.find(({ party }) => !party.endedAt && !answers.has(party.id)) ??
        beers.find(({ party }) => answers.has(party.id)) ??
        beers[0]!;
      const { party } = current;
      const beer = this.#beerView(current);
      const answer = answers.get(party.id);
      const home =
        rows.find(({ participant }) => participant.id === participant.guestId) ?? rows[0];
      return {
        blocked: !!(credential && rows.length === 0) || !!current.session.revokedAt,
        /** Names this guest's drafts on the device. Empty before the first answer. */
        draftOwner: home
          ? (home.ctx.party.position === 1 ? "" : home.ctx.party.position + "-") +
            home.participant.receipt
          : null,
        beers: beers.map((ctx) => ({
          ...this.#beerView(ctx),
          isAnswered: answers.has(ctx.party.id),
        })),
        beer,
        answer,
        predictions: beer.hasFlavor && party.showPredictions ? party.predictions : null,
        isLive: party.showGroupImmediately && beer.hasFlavor,
        // The group's answers must not sway a guest who has yet to taste this beer.
        group: answer ? this.#groupOf(current, beer.hasFlavor) : null,
      };
    });
  }

  changeTasting(id: string, change: Partial<TastingSettings>) {
    this.#db.withTransaction(() => {
      const open = this.#beers(this.#parties.get(id)).filter(({ party }) => !party.endedAt);
      if (!open.length) judgingConflict("This tasting has ended.");
      for (const ctx of open) {
        const { party } = ctx;
        const next = { ...party, ...change };
        // A result that was tasted with the range on keeps saying so after it is switched off.
        if (party.showStyle && !next.showStyle) this.#repo.event(party.id, "style_shown", ctx.at);
        this.#parties.change(party.id, next);
        this.#save(ctx);
      }
    });
  }

  endTasting(id: string) {
    this.#db.withTransaction(() => {
      for (const { party } of this.#beers(this.#parties.get(id))) this.closeCasual(party.id);
    });
  }

  /** Saves the result of every beer at once, or of none. */
  saveTasting(id: string, results: ReadonlyMap<string, BeerResult>, expected: number) {
    const changed = this.#db.withTransaction(() => {
      const beers = this.#beers(this.#parties.get(id));
      const progress = this.#progress(beers);
      if (progress.open) judgingConflict("End the tasting first.");
      if (progress.version !== expected)
        judgingConflict("Someone changed this first. Check the result again, then save it.");
      const beverages = new Set<string>();
      // Two kegs of one beverage: the result of the one that ended first must not seem newer.
      const byEnd = beers.toSorted((a, b) =>
        (a.party.endedAt ?? "").localeCompare(b.party.endedAt ?? ""),
      );
      for (const ctx of byEnd) {
        const { party } = ctx;
        if (party.decision || !party.totals?.responses) continue;
        const result = results.get(party.id);
        if (!result) judgingConflict("Reload the page and check every beer.");
        const decision = result.isLeftOut ? "rejected" : "approved";
        const styleShown = this.#repo.events(party.id).some(({ kind }) => kind === "style_shown");
        this.#casual.decide(
          party.id,
          decision,
          result.isLeftOut ? {} : result.ties,
          result.stillGreen,
          result.newer,
          false,
          styleShown,
        );
        ctx.party = this.#parties.get(party.id)!;
        this.#repo.event(party.id, "casual_" + decision, ctx.at);
        this.#save(ctx);
        if (this.#refreshCasualPublication(ctx)) beverages.add(party.beverageId);
      }
      return beverages;
    });
    for (const beverage of changed) this.#casual.publishTasting(beverage);
  }

  /** Everybody who answered, once, whichever beers they tasted. */
  #guests(beers: readonly Context[]) {
    const guests = new Map<
      string,
      { id: string; receipt: number; isHost: boolean; createdAt: string; revoked: boolean }
    >();
    for (const { party, session, at } of beers)
      for (const row of this.#repo.partyParticipants(party.id)) {
        const revoked =
          !!row.revokedAt || !!session.revokedAt || !!(row.expiresAt && row.expiresAt <= at);
        const known = guests.get(row.guestId);
        if (known) known.revoked &&= revoked;
        else
          guests.set(row.guestId, {
            id: row.id,
            receipt: row.receipt,
            isHost: !!row.isHost,
            createdAt: row.createdAt,
            revoked,
          });
      }
    const list = [...guests.values()];
    if (beers.length > 1)
      list
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .forEach((guest, index) => (guest.receipt = index + 1));
    return list;
  }

  /** What changes while guests answer, for a host's page to notice that it is behind. */
  status(id: string): PartyStatus {
    return this.#db.withTransaction(() => {
      if (!this.isUnifiedId(id)) return { ...this.#casual.status(id), version: null };
      if (this.isTastingId(id)) return this.#progress(this.#beers(this.#parties.get(id)));
      const { party, session } = this.#context(id);
      return {
        open: !party.endedAt,
        count: party.totals?.responses ?? this.#parties.count(id),
        version: session.version,
      };
    });
  }

  discussionProgress(id: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      const round = this.#repo.activeRound(id);
      if (!round) return { active: false } as const;
      const host = this.#hostSheet(ctx);
      const view = host && this.#discussion(ctx, round, host);
      if (view) return { active: true, ...view } as const;
      const panel = this.#repo.responses(round.id).filter(({ status }) => status !== "ineligible");
      return {
        active: true,
        size: panel.length,
        submitted: panel.filter(({ status }) => status !== "pending").length,
        compared: [],
        tallies: [],
      } as const;
    });
  }

  hostDiscussion(id: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      const host = this.#hostSheet(ctx);
      const round = this.#repo.activeRound(id);
      return host && round ? this.#discussion(ctx, round, host) : null;
    });
  }

  #context(id: string): Context {
    const party = this.#casual.syncParty(id);
    const session = this.#repo.session(id);
    if (!session || party.participantVersion !== 2) missingJudging();
    const at = this.#now().toISOString();
    if (party.endedAt) {
      if (!party.totals) {
        party.totals = tally(this.#parties.answers(id));
        this.#parties.freezeCasualTotals(id, party.totals);
      }
      if (session.scoring === "open" && !this.#casual.acceptsStructured(party, new Date(at))) {
        this.#closeScoring({ party, session, at });
        session.version++;
        this.#refreshCasualPublication({ party, session, at });
      }
      const expiry = accessExpiry(party, session);
      if (expiry) {
        this.#repo.expireAtClosure(id, expiry);
        if (at >= expiry) {
          const round = this.#repo.activeRound(id);
          if (round) {
            for (const response of this.#repo.responses(round.id)) {
              const member = this.#repo.evaluation(response.evaluationId);
              if (member && member.provenance !== "host" && member.provenance !== "host_override")
                this.#repo.removeResponse(round.id, member.id);
            }
            this.#panelChanged({ party, session, at }, round);
            this.#save({ party, session, at });
            session.version++;
          }
        }
      }
      this.#parties.cleanupParticipantAnswers(at);
    }
    return { party, session, at };
  }

  #byCode(code: string) {
    const party = validPartyToken(code) ? this.#parties.byCode(code) : undefined;
    if (!party || party.participantVersion !== 2) missingJudging();
    return this.#context(party.id);
  }

  #accepted(context: Context) {
    return this.#repo
      .partyEvaluations(context.party.id)
      .filter(({ evaluation }) => !evaluation.excludedAt);
  }

  #stats(context: Context, approvedOnly = false) {
    return judgingStatistics(
      this.#accepted(context)
        .filter(({ evaluation }) => !approvedOnly || evaluation.approved)
        .map(({ revision }) => revision),
      context.session.consensus,
    );
  }

  #publicationStats(
    partyId: string,
    members: readonly PublishedMember[],
    change?: {
      act: "exclude" | "restore";
      evaluation: string;
    },
  ) {
    const included = this.#repo
      .publishedRevisions(partyId, members)
      .filter(({ excludedAt, revision }) =>
        revision.evaluationId === change?.evaluation ? change.act === "restore" : !excludedAt,
      );
    return judgingStatistics(
      included.map(({ revision }) => revision),
      null,
    );
  }

  #save(context: Context, bump = true) {
    if (!this.#repo.saveSession(context.session, this.#stats(context), bump))
      judgingConflict(
        "Someone changed this first. Review the refreshed information and try again.",
      );
  }

  #hostSheet(context: Context) {
    const host = this.#repo.host(context.party.id);
    return host ? this.#repo.participantEvaluation(host.id) : undefined;
  }

  #guard(context: Context) {
    return judgingGuard(context.session, !!this.#hostSheet(context));
  }

  #visible(context: Context) {
    const { party, session } = context;
    const mystery = party.fillId
      ? this.#parties.mystery(party)
      : session.snapshot.mystery || this.#parties.mystery(party);
    const mysteryAllowsIdentity = !mystery;
    const round = this.#repo.activeRound(party.id);
    const casualCount = party.totals?.responses ?? this.#parties.count(party.id);
    const publication = this.#repo.publishedJudging(party.id);
    const final = revealEligible(party, session, !!publication);
    return {
      mystery,
      final,
      round,
      publication,
      casualCount,
      // Before tastings and judging were separate, a party could have both.
      hasCasual: session.scoring === "disabled" || !party.endedAt || casualCount > 0,
      // The names of a blind tasting appear with its result.
      identity:
        mysteryAllowsIdentity &&
        (session.blind ? final : party.showBeer || (party.isTasting && final)),
      flavor: this.#parties.allowsFlavor(party),
    };
  }

  #guestParticipant(context: Context, credential: string | undefined) {
    return findParticipant(this.#repo, context.party, context.session, credential, context.at);
  }

  #canScore(ctx: Context, evaluation?: Evaluation) {
    return (
      ctx.session.scoring === "open" &&
      !evaluation?.excludedAt &&
      (!evaluation ||
        !ctx.session.blind ||
        (!!ctx.session.snapshot.entry &&
          (evaluation.provenance === "host" ||
            evaluation.provenance === "host_override" ||
            !!evaluation.correctionOpen)))
    );
  }

  guest(code: string, credential: string | undefined) {
    return this.#db.withTransaction(() => {
      const context = this.#byCode(code);
      const { party, session } = context;
      const shown = this.#visible(context);
      const p = this.#guestParticipant(context, credential);
      const evaluation = p ? this.#repo.participantEvaluation(p.id) : undefined;
      const revision = evaluation ? this.#repo.latest(evaluation.id) : undefined;
      const answer = p ? this.#parties.participantAnswer(p.id) : undefined;
      const shownAxes = party.beer ? axes : otherAxes;
      const group =
        p && shown.flavor && party.decision === "approved" && party.totals
          ? groupComparison(party.totals, shownAxes, true)
          : p && shown.flavor && party.showGroupImmediately && !party.decision
            ? groupComparison(tally(this.#parties.answers(party.id)), shownAxes, false)
            : null;
      const result = p && shown.flavor ? (shown.publication?.result ?? null) : null;
      const lastRound = evaluation && !shown.round ? this.#repo.lastRound(party.id) : undefined;
      const withdrawal =
        p &&
        evaluation &&
        lastRound &&
        this.#repo
          .responses(lastRound.id)
          .some(
            ({ evaluationId, consent, status }) =>
              evaluationId === evaluation.id && consent === 1 && status !== "ineligible",
          )
          ? lastRound.id
          : null;
      return {
        partyId: party.id,
        entry: session.snapshot.entry,
        mystery: shown.mystery,
        identity: shown.identity ? session.snapshot.name : null,
        legacyIdentity: shown.identity
          ? party.fillId
            ? this.#parties.serving(party.fillId)
            : null
          : null,
        beverageId: shown.identity && !party.fillId ? party.beverageId : null,
        participant: p ? { receipt: p.receipt, id: p.id } : null,
        blocked: !!(credential && !p) || !!session.revokedAt,
        casualOpen: !party.endedAt && !session.revokedAt,
        hasCasual: shown.hasCasual,
        scoring: session.scoring,
        canScore: !session.revokedAt && this.#canScore(context, evaluation),
        evaluation,
        revision,
        answer,
        axes: shownAxes,
        predictions:
          !session.blind && shown.flavor && party.showPredictions ? party.predictions : null,
        styleOf: !session.blind && shown.identity && party.showStyle ? party.beverageId : null,
        group,
        result: result && result.count >= 3 ? result : null,
        publicationVersion: shown.publication?.version ?? null,
        discussion:
          p && evaluation && shown.round
            ? this.#discussion(context, shown.round, evaluation)
            : null,
        withdrawal,
        expectedRevision: revision?.revision ?? 0,
        phase: party.decision === "approved" ? "approved" : party.endedAt ? "review" : "voting",
      };
    });
  }

  submitCasual(
    code: string,
    identity: SubmitIdentity,
    fields: Readonly<Record<string, string>>,
    position: number | null = null,
  ) {
    return this.#db.withTransaction(() => {
      const first = this.#byCode(code);
      const ctx =
        position === null || !first.party.isTasting
          ? first
          : this.#beers(first.party).find(({ party }) => party.position === position);
      if (!ctx) missingJudging();
      const answer = readAnswer(vocabulary, fields, ctx.party.beer ? axes : otherAxes);
      const available = () => {
        if (ctx.party.endedAt) judgingConflict("The host has closed voting. Your draft was kept.");
      };
      const allocated = allocateParticipant(
        this.#repo,
        ctx.party,
        ctx.session,
        identity,
        judgingDigest({ casual: answer }),
        ctx.at,
        available,
        this.#guestRows(ctx, identity.credential)[0]?.participant,
      );
      if (allocated.replayed) return allocated;
      available();
      const prior = this.#parties.participantAnswer(allocated.participant.id);
      this.#parties.saveParticipantAnswer(
        ctx.party.id,
        allocated.participant.id,
        prior?.id ?? randomUUID(),
        tokenDigest("casual", allocated.participant.id),
        answer,
      );
      this.#save(ctx);
      return allocated;
    });
  }

  submitSheet(
    party: { code: string } | { hostParty: string },
    identity: SubmitIdentity,
    input: EvaluationSave,
  ) {
    return this.#db.withTransaction(() => {
      const ctx = "code" in party ? this.#byCode(party.code) : this.#context(party.hostParty);
      const entry = ctx.session.snapshot.entry;
      if (!entry || (identity.host && !ctx.session.hostJudging))
        judgingConflict("Judging is unavailable for this participant.");
      const sheet = readSheet(entry.format, entry.serving, input.fields);
      const judge = input.expectedRevision === 0 ? readJudge(input.fields) : undefined;
      const open = () => {
        if (ctx.session.scoring !== "open")
          judgingConflict("Scoring has closed. Your draft was kept.");
      };
      const hash = judgingDigest({ structured: sheet, judge, expected: input.expectedRevision });
      const allocated = allocateParticipant(
        this.#repo,
        ctx.party,
        ctx.session,
        identity,
        hash,
        ctx.at,
        open,
      );
      const p = allocated.participant;
      if (allocated.replayed) return allocated;
      let evaluation = this.#repo.participantEvaluation(p.id);
      const retry = evaluation && this.#repo.submission(evaluation.id, input.submissionId);
      if (!retry) {
        open();
        if (!this.#canScore(ctx, evaluation)) judgingConflict("This sheet is locked.");
      }
      if (!evaluation) {
        if (!judge) judgingConflict("Start again from the current judging form.");
        evaluation = {
          id: randomUUID(),
          beverageId: ctx.party.beverageId,
          partyId: ctx.party.id,
          participantId: p.id,
          createdAt: ctx.at,
          snapshot: null,
          judge,
          excludedAt: null,
          approved: 0,
          correctionOpen: 0,
          provenance: identity.host
            ? ctx.session.hostOverrideAt
              ? "host_override"
              : "host"
            : ctx.session.blind
              ? "blind"
              : "non_blind",
        };
        this.#repo.insertEvaluation(evaluation);
      }
      const kind =
        input.expectedRevision === 0
          ? "initial"
          : ctx.session.blind && !identity.host
            ? "correction"
            : "edit";
      const committed = appendSheet(
        this.#repo,
        evaluation,
        input,
        sheet,
        judge ?? evaluation.judge,
        kind,
        ctx.at,
      );
      if (committed.changed) {
        this.#repo.correction(evaluation.id, false);
        ctx.session.consensus = null;
        this.#repo.event(ctx.party.id, kind, ctx.at, undefined, evaluation.id);
        this.#save(ctx);
      }
      return allocated;
    });
  }

  redeem(raw: string) {
    if (!validPartyToken(raw)) missingJudging();
    return this.#db.withTransaction(() => {
      const p = this.#repo.recoveryParticipant(tokenDigest("recovery", raw));
      if (!p || p.isHost) missingJudging();
      const open = this.#repo.guestParticipants(p.guestId).flatMap((participant) => {
        const ctx = this.#context(participant.partyId);
        const { party, session, at } = ctx;
        return participantAccess(participant, session, at, accessExpiry(party, session))
          ? [{ ctx, participant }]
          : [];
      });
      if (!open.length) missingJudging();
      const token = randomPartyToken();
      for (const { ctx, participant } of open)
        this.#repo.credentials({
          ...participant,
          sessionDigest: sessionDigest(ctx.party, token),
          initialBrowserDigest: null,
        });
      return { code: open[0]!.ctx.party.linkCode, token };
    });
  }

  switch(code: string, credential: string | undefined) {
    return this.#db.withTransaction(() => {
      for (const { participant } of this.#guestRows(this.#byCode(code), credential))
        this.#repo.credentials({ ...participant, sessionDigest: null, initialBrowserDigest: null });
    });
  }

  newRecovery(code: string, credential: string | undefined) {
    return this.#db.withTransaction(() => {
      const rows = this.#guestRows(this.#byCode(code), credential);
      const first = rows[0];
      if (!first) missingJudging();
      const recovery = randomPartyToken();
      const recoveryDigest = tokenDigest("recovery", recovery);
      // Only the newest link works, whichever beer the earlier one came with.
      for (const participant of this.#repo.guestParticipants(first.participant.guestId))
        this.#repo.credentials({
          ...participant,
          recoveryDigest: participant.id === first.participant.id ? recoveryDigest : null,
          initialBrowserDigest: null,
        });
      return { receipt: first.participant.receipt, recovery };
    });
  }

  host(id: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      const guarded = this.#guard(ctx);
      const shown = this.#visible(ctx);
      const host = this.#hostSheet(ctx);
      const rows = guarded ? [] : this.#repo.partyEvaluations(id);
      const beers = ctx.party.isTasting ? this.#beers(ctx.party) : [ctx];
      const participants = this.#guests(beers);
      return {
        session: ctx.session,
        party: ctx.party,
        hasCasual: shown.hasCasual,
        guarded,
        host,
        hostRevision: host ? this.#repo.latest(host.id) : undefined,
        hostSaves: host ? this.#repo.history(host.id).map(({ submissionId }) => submissionId) : [],
        canHostScore: !!ctx.session.hostJudging && this.#canScore(ctx, host),
        rows,
        participants,
        round: shown.round,
        finalized: shown.final && !shown.mystery,
        responses: shown.round ? this.#repo.responses(shown.round.id) : [],
        lastRound: this.#repo.lastRound(id),
        stats: guarded ? null : this.#stats(ctx),
        staged: guarded ? null : this.#stats(ctx, true),
        guestPublication: guarded ? null : (shown.publication ?? null),
        story: guarded ? null : this.#story(ctx),
        canPublish:
          !guarded &&
          votingClosed(ctx.party, ctx.session) &&
          shown.flavor &&
          !shown.mystery &&
          (shown.publication?.result?.count ?? 0) >= 3,
        events: beers
          .flatMap(({ party }) => this.#repo.events(party.id))
          .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
        beers: beers.length,
      };
    });
  }

  presentation(id: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      const shown = this.#visible(ctx);
      const count = this.#repo.partyParticipants(id).length;
      const result = shown.flavor ? (shown.publication?.result ?? null) : null;
      const responses = shown.round
        ? this.#repo.responses(shown.round.id).filter(({ status }) => status !== "ineligible")
        : [];
      return {
        open: !votingClosed(ctx.party, ctx.session),
        casualOpen: !ctx.party.endedAt,
        hasCasual: shown.hasCasual,
        /** Nothing is left for the host to decide. */
        isDecided:
          (!!ctx.party.decision || shown.casualCount === 0) && ctx.session.decision !== "pending",
        entryNumber: ctx.session.snapshot.entry?.entryNumber,
        format: ctx.session.snapshot.entry?.format,
        axes: ctx.party.beer ? axes : otherAxes,
        code: ctx.party.code,
        name: shown.identity ? ctx.session.snapshot.name : null,
        count,
        casualCount: shown.casualCount,
        sheets: this.#repo.partyEvaluations(id).length,
        scoring: ctx.session.scoring,
        round: shown.round?.number,
        completed: responses.filter(({ status }) => status !== "pending").length,
        eligible: responses.length,
        result: result && result.count >= 3 ? result : null,
        casual:
          shown.flavor && ctx.party.decision === "approved" && ctx.party.totals
            ? groupComparison(ctx.party.totals, ctx.party.beer ? axes : otherAxes, true)
            : null,
      };
    });
  }

  #closeScoring(ctx: Context) {
    if (ctx.session.scoring !== "open") return;
    ctx.session.scoring = "closed";
    ctx.session.scoringClosedAt = ctx.at;
    this.#repo.closeCorrections(ctx.party.id);
    if (this.#repo.partyEvaluations(ctx.party.id).length === 0)
      ctx.session.decision = "not_applicable";
    this.#repo.event(ctx.party.id, "scoring_closed", ctx.at);
    this.#save(ctx);
  }

  #refreshCasualPublication(ctx: Context) {
    const shown = this.#visible(ctx);
    return !!(
      ctx.party.tastingId &&
      this.#parties.setTastingPublic(
        ctx.party.tastingId,
        ctx.party.isPublic && shown.flavor && (!ctx.session.blind || shown.final) && !shown.mystery,
      )
    );
  }

  decideCasual(
    id: string,
    allowed: Decision,
    ties: Readonly<Record<string, string>>,
    stillGreen: boolean,
    newer: string | undefined,
    expected: number,
  ) {
    let beverage: string | undefined;
    this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      if (ctx.party.isTasting)
        judgingConflict("Save the result of all beers together, on the page of the tasting.");
      this.#version(ctx, expected);
      if (this.#repo.activeRound(id))
        judgingConflict("Finish the discussion before deciding results.");
      this.#casual.decide(id, allowed, ties, stillGreen, newer, false);
      ctx.party = this.#parties.get(id)!;
      this.#repo.event(id, "casual_" + allowed, ctx.at);
      this.#save(ctx);
      if (this.#refreshCasualPublication(ctx)) beverage = ctx.party.beverageId;
    });
    if (beverage) this.#casual.publishTasting(beverage);
  }

  closeCasual(id: string) {
    this.#closeVoting(id, false);
  }

  closeAll(id: string) {
    this.#closeVoting(id, true);
  }

  #closeVoting(id: string, closeStructured: boolean) {
    let beverage: string | undefined;
    this.#db.withTransaction(() => {
      const before = this.#context(id);
      this.#casual.end(id);
      const ctx = this.#context(id);
      if (!before.party.endedAt && ctx.party.endedAt) {
        this.#repo.event(id, "voting_closed", ctx.at);
        if (!closeStructured || ctx.session.scoring !== "open") {
          this.#save(ctx);
          ctx.session.version++;
        }
      }
      if (closeStructured) this.#closeScoring(ctx);
      if (this.#refreshCasualPublication(ctx)) beverage = ctx.party.beverageId;
    });
    if (beverage) this.#casual.publishTasting(beverage);
  }

  #story(ctx: Context) {
    const story = this.#repo.publication(ctx.party.beverageId);
    return story?.partyId === ctx.party.id ? story : null;
  }

  #version(ctx: Context, version: number) {
    const current = ctx.party.isTasting
      ? this.#progress(this.#beers(ctx.party)).version
      : ctx.session.version;
    if (current !== version)
      judgingConflict(
        "Someone changed this first. Review the refreshed information and try again.",
      );
  }

  control(
    id: string,
    version: number,
    command:
      | { act: "override" | "close" | "start_round" | "finish_round" }
      | { act: "reject" | "publish_results" | "publish" | "unpublish"; confirm: boolean }
      | { act: "approve_sheet" | "unapprove_sheet"; evaluation: string }
      | {
          act: "reopen" | "restore" | "exclude";
          evaluation: string;
          confirm: boolean;
          reason?: string;
        }
      | { act: "consensus"; score: number; confirm: boolean }
      | { act: "revoke"; participant: string | null; confirm: boolean },
  ) {
    let publicChange: string | undefined;
    this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      this.#version(ctx, version);
      const { session, party, at } = ctx;
      const round = this.#repo.activeRound(id);
      const staged = this.#stats(ctx, true);
      const guarded = this.#guard(ctx);
      if (
        guarded &&
        command.act !== "close" &&
        command.act !== "override" &&
        command.act !== "revoke"
      )
        judgingConflict("Scores are hidden until you submit or close scoring.");
      switch (command.act) {
        case "override":
          if (!guarded) judgingConflict("The score guard is already released.");
          session.hostOverrideAt = at;
          break;
        case "close":
          this.#closeScoring(ctx);
          if (this.#refreshCasualPublication(ctx)) publicChange = party.beverageId;
          return;
        case "reopen":
          this.#disposition(ctx, command, round);
          break;
        case "restore":
        case "exclude": {
          const published = this.#repo.publishedJudging(id);
          this.#disposition(ctx, command, round);
          if (published) {
            const next = published.members.some(({ id }) => id === command.evaluation)
              ? this.#publicationStats(id, published.members)
              : published.result;
            this.#repo.appendPublication(id, at, {
              ...published,
              version: published.version + 1,
              result: next,
            });
            const story = this.#story(ctx);
            const storySnapshot = story && this.#repo.publishedJudging(id, story.version);
            if (storySnapshot?.members.some(({ id }) => id === command.evaluation)) {
              const nextStory = this.#publicationStats(id, storySnapshot.members);
              if (nextStory && nextStory.count >= 3)
                this.#repo.publish(party.beverageId, id, storySnapshot.version, nextStory, at);
              else this.#repo.hideStory(id);
              publicChange = party.beverageId;
            }
          } else if (command.act === "restore") {
            this.#repo.event(id, "restore", at, undefined, command.evaluation);
            this.#save(ctx, false);
            return;
          }
          break;
        }
        case "approve_sheet":
        case "unapprove_sheet": {
          const record = this.#repo.evaluation(command.evaluation);
          if (!record || record.partyId !== id || record.excludedAt) missingJudging();
          if (session.scoring !== "closed" || session.decision === "rejected" || round)
            judgingConflict("Close scoring before reviewing judging sheets.");
          const approved = command.act === "approve_sheet";
          if (record.approved === Number(approved)) return;
          this.#repo.review(record.id, approved);
          session.consensus = null;
          break;
        }
        case "revoke":
          if (!command.confirm) judgingConflict("Confirm that access should be revoked.");
          this.#revokeGuests(ctx, command.participant, round);
          break;
        case "consensus":
          if (
            !staged ||
            staged.count < 2 ||
            session.scoring !== "closed" ||
            session.decision === "rejected" ||
            round
          )
            judgingConflict("Consensus needs two approved sheets and closed scoring.");
          if (!Number.isInteger(command.score) || command.score < 0 || command.score > 50)
            judgingConflict("Choose a whole score between 0 and 50.");
          if (
            (command.score < staged.minimum || command.score > staged.maximum) &&
            !command.confirm
          )
            judgingConflict("Confirm the consensus score outside the approved range.");
          session.consensus = command.score;
          break;
        case "reject":
          if (
            !command.confirm ||
            session.scoring !== "closed" ||
            session.decision !== "pending" ||
            round ||
            this.#repo.publishedJudging(id)
          )
            judgingConflict("Confirm rejection after scoring is closed and before publishing.");
          session.decision = "rejected";
          break;
        case "publish_results": {
          if (
            !command.confirm ||
            session.scoring !== "closed" ||
            session.decision === "rejected" ||
            !staged ||
            round
          )
            judgingConflict("Confirm publication after closing scoring and approving a sheet.");
          const previous = this.#repo.publishedJudging(id);
          const members = this.#repo
            .partyEvaluations(id)
            .filter(
              ({ evaluation }) =>
                evaluation.approved &&
                (!evaluation.excludedAt ||
                  previous?.members.some(({ id }) => id === evaluation.id)),
            )
            .map(({ evaluation, revision }) => ({
              id: evaluation.id,
              revision: revision.revision,
            }));
          this.#repo.appendPublication(id, at, {
            version: (previous?.version ?? 0) + 1,
            members,
            result: staged,
          });
          session.decision = "approved";
          if (this.#refreshCasualPublication(ctx)) publicChange = party.beverageId;
          break;
        }
        case "publish":
        case "unpublish": {
          if (!command.confirm) judgingConflict("Confirm the Story change.");
          const shown = this.#visible(ctx);
          if (command.act === "publish") {
            if (
              !shown.publication?.result ||
              shown.publication.result.count < 3 ||
              !votingClosed(party, session) ||
              !shown.flavor ||
              shown.mystery
            )
              judgingConflict("This result is not eligible for Story publication.");
            const prior = this.#repo.publication(party.beverageId);
            if (prior && prior.partyId !== id) {
              this.#repo.bumpVersion(prior.partyId);
              this.#repo.event(prior.partyId, "publication_replaced", at);
            }
            this.#repo.publish(
              party.beverageId,
              id,
              shown.publication.version,
              shown.publication.result,
              at,
            );
          } else this.#repo.unpublish(id);
          publicChange = party.beverageId;
          break;
        }
        case "start_round":
          if (round || session.scoring !== "closed" || session.decision !== "pending")
            judgingConflict(
              "Close scoring and finish the current round before starting a discussion.",
            );
          this.#startRound(ctx);
          break;
        case "finish_round":
          if (!round) judgingConflict("The discussion already ended.");
          this.#repo.closeRound(round.id, at, "host");
          break;
      }
      this.#repo.event(
        id,
        command.act,
        at,
        "reason" in command && command.reason ? { reason: command.reason } : undefined,
        "evaluation" in command ? command.evaluation : undefined,
      );
      this.#save(ctx);
    });
    if (publicChange) this.#casual.publishTasting(publicChange);
  }

  #disposition(
    ctx: Context,
    command: {
      act: "reopen" | "restore" | "exclude";
      evaluation: string;
      confirm: boolean;
      reason?: string;
    },
    round?: DiscussionRound,
  ) {
    const record = this.#repo.evaluation(command.evaluation);
    if (!record || record.partyId !== ctx.party.id) missingJudging();
    if (command.act === "reopen") {
      if (!ctx.session.blind || ctx.session.scoring !== "open" || record.excludedAt)
        judgingConflict("This sheet cannot be reopened.");
      this.#repo.correction(record.id, true);
      return;
    }
    const published = this.#repo.publishedJudging(ctx.party.id);
    if ((command.act === "exclude" || published) && !command.confirm)
      judgingConflict("Confirm this moderation change.");
    if (command.act === "exclude") {
      if (record.excludedAt || !command.reason?.trim())
        judgingConflict("A private exclusion reason is required.");
      this.#repo.disposition(record.id, ctx.at);
      if (round) this.#repo.removeResponse(round.id, record.id);
    } else {
      if (!record.excludedAt) judgingConflict("This evaluation is already active.");
      this.#repo.disposition(record.id, null);
    }
    if (!published) this.#repo.review(record.id, false);
    ctx.session.consensus = null;
    this.#panelChanged(ctx, round);
  }

  sheetHistory(id: string, evaluation: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      if (this.#guard(ctx) || this.#repo.evaluation(evaluation)?.partyId !== id) missingJudging();
      return this.#repo.history(evaluation);
    });
  }

  guestPrint(code: string, credential: string | undefined) {
    return this.#db.withTransaction(() => {
      const ctx = this.#byCode(code);
      const p = this.#guestParticipant(ctx, credential);
      const evaluation = p && this.#repo.participantEvaluation(p.id);
      const revision = evaluation && this.#repo.latest(evaluation.id);
      if (!evaluation || !revision || !ctx.session.snapshot.entry) missingJudging();
      const shown = this.#visible(ctx);
      return {
        snapshot: ctx.session.snapshot,
        evaluation,
        revision,
        mystery: shown.mystery,
        hideIdentity: !shown.identity,
      };
    });
  }

  moderationPreview(id: string, evaluationId: string, act: "exclude" | "restore") {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      if (this.#guard(ctx)) missingJudging();
      const row = this.#repo.evaluation(evaluationId);
      const published = this.#repo.publishedJudging(id);
      if (
        !row ||
        row.partyId !== id ||
        (act === "exclude" ? row.excludedAt : !row.excludedAt || !published)
      )
        missingJudging();
      const change = { act, evaluation: row.id };
      const story = this.#story(ctx);
      const storySnapshot = story && this.#repo.publishedJudging(id, story.version);
      const storyChanges = !!storySnapshot?.members.some(({ id }) => id === row.id);
      const storyAfter =
        storyChanges && storySnapshot && this.#publicationStats(id, storySnapshot.members, change);
      const shown = this.#visible(ctx);
      const storyPermitted = shown.final && shown.flavor && !shown.mystery;
      return {
        act,
        row,
        ctx,
        current: published ? published.result : this.#stats(ctx),
        after: published
          ? published.members.some(({ id }) => id === row.id)
            ? this.#publicationStats(id, published.members, change)
            : published.result
          : judgingStatistics(
              this.#accepted(ctx)
                .filter(({ evaluation }) => evaluation.id !== row.id)
                .map(({ revision }) => revision),
              null,
            ),
        published: !!published,
        storyBefore: storyPermitted && !!story && !story.hidden,
        storyAfter:
          storyPermitted &&
          (storyChanges ? !!storyAfter && storyAfter.count >= 3 : !!story && !story.hidden),
        storyResult: storyAfter || null,
      };
    });
  }

  /** Takes access from one guest, or from everybody, at every beer of the tasting. */
  #revokeGuests(ctx: Context, person: string | null, round?: DiscussionRound) {
    const beers = ctx.party.isTasting ? this.#beers(ctx.party) : [ctx];
    const chosen = person === null ? undefined : this.#repo.participant(person);
    if (person !== null && !beers.some(({ party }) => party.id === chosen?.partyId))
      missingJudging();
    for (const beer of beers) {
      const isHere = beer.party.id === ctx.party.id;
      this.#revoke(isHere ? ctx : beer, chosen?.guestId ?? null, round);
      if (!isHere) this.#save(beer);
    }
  }

  #revoke(ctx: Context, guestId: string | null, round?: DiscussionRound) {
    const all = this.#repo.partyParticipants(ctx.party.id);
    const selected = guestId === null ? all : all.filter((p) => p.guestId === guestId);
    if (guestId === null) ctx.session.revokedAt = ctx.at;
    let panelChanged = false;
    for (const p of selected) {
      if (p.revokedAt || p.isHost) continue;
      revokeParticipant(this.#repo, p, ctx.at);
      const evaluation = this.#repo.participantEvaluation(p.id);
      if (evaluation && !evaluation.excludedAt) {
        panelChanged = true;
        if (round) this.#repo.removeResponse(round.id, evaluation.id);
      }
    }
    if (panelChanged) this.#panelChanged(ctx, round);
    this.#parties.cleanupParticipantAnswers(ctx.at);
  }

  #panel(ctx: Context) {
    const people = new Map(this.#repo.partyParticipants(ctx.party.id).map((p) => [p.id, p]));
    return this.#accepted(ctx).filter(({ evaluation }) => {
      const p = people.get(evaluation.participantId!);
      return (
        p?.isHost || participantAccess(p, ctx.session, ctx.at, accessExpiry(ctx.party, ctx.session))
      );
    });
  }

  #panelChanged(ctx: Context, round?: DiscussionRound) {
    this.#repo.resetConsent(ctx.party.id);
    if (
      round &&
      this.#repo.responses(round.id).filter(({ status }) => status !== "ineligible").length < 2
    ) {
      this.#repo.closeRound(round.id, ctx.at, "panel");
      ctx.session.consensus = null;
      this.#repo.event(ctx.party.id, "discussion_panel_ended", ctx.at);
    }
  }

  #startRound(ctx: Context) {
    const panel = this.#panel(ctx);
    if (panel.length < 2) judgingConflict("Two eligible judges are required for discussion.");
    const last = this.#repo.lastRound(ctx.party.id);
    const prior = last
      ? this.#repo.responses(last.id).filter(({ status }) => status !== "ineligible")
      : [];
    const carry =
      panel.length === 2 &&
      prior.length === 2 &&
      prior.every(
        ({ consent, evaluationId }) =>
          consent === 1 && panel.some(({ evaluation }) => evaluation.id === evaluationId),
      );
    const round = {
      id: randomUUID(),
      partyId: ctx.party.id,
      number: (last?.number ?? 0) + 1,
      startedAt: ctx.at,
      endedAt: null,
      endReason: null,
    };
    this.#repo.insertRound(round);
    // UUID order varies by round and never exposes stored identifiers.
    const randomized = panel
      .map(({ evaluation }) => ({ id: evaluation.id, order: randomUUID() }))
      .sort((a, b) => a.order.localeCompare(b.order));
    for (const [index, { id }] of randomized.entries())
      this.#repo.addResponse(round, id, index + 1, carry ? 1 : null);
  }

  #discussion(ctx: Context, round: DiscussionRound, evaluation: Evaluation) {
    const rows = this.#repo.responses(round.id).filter(({ status }) => status !== "ineligible");
    const active = new Map(this.#panel(ctx).map((item) => [item.evaluation.id, item.revision]));
    const eligible = rows.filter(({ evaluationId }) => active.has(evaluationId));
    const own = eligible.find(({ evaluationId }) => evaluationId === evaluation.id);
    if (!own || eligible.length < 2) return null;
    const shared =
      eligible.length >= 3 ||
      (eligible.length === 2 && eligible.every(({ consent }) => consent === 1));
    const allowed = shared && this.#parties.allowsFlavor(ctx.party);
    const compared = allowed
      ? eligible.map(({ evaluationId, label }) => {
          const revision = active.get(evaluationId)!;
          return {
            label:
              evaluationId === evaluation.id
                ? "You"
                : "Judge " + (label <= 26 ? String.fromCharCode(64 + label) : label),
            scores: revision.sheet.scores,
            total: revision.total,
          };
        })
      : [];
    const tallies = new Map<string, number>();
    if (allowed)
      for (const member of eligible) {
        const sheet = active.get(member.evaluationId)!.sheet;
        for (const name of Object.keys(sheet.descriptors))
          tallies.set("Descriptor · " + name, (tallies.get("Descriptor · " + name) ?? 0) + 1);
        for (const name of Object.keys(sheet.faults))
          tallies.set("Fault · " + name, (tallies.get("Fault · " + name) ?? 0) + 1);
      }
    return {
      roundId: round.id,
      number: round.number,
      size: eligible.length,
      consent: own.consent,
      status: own.status,
      submitted: eligible.filter(({ status }) => status !== "pending").length,
      compared,
      tallies: [...tallies].map(([label, count]) => ({ label, count })),
    };
  }

  discussionAction(
    party: { code: string; credential: string | undefined } | { hostParty: string },
    roundId: string,
    action: { consent: boolean } | { save: EvaluationSave; unchanged: boolean },
  ) {
    return this.#db.withTransaction(() => {
      const ctx = "code" in party ? this.#byCode(party.code) : this.#context(party.hostParty);
      const p =
        "code" in party
          ? this.#guestParticipant(ctx, party.credential)
          : this.#repo.host(ctx.party.id);
      const evaluation = p && this.#repo.participantEvaluation(p.id);
      const active = this.#repo.activeRound(ctx.party.id);
      const revokingConsent = "consent" in action && !action.consent;
      const round = active ?? (revokingConsent ? this.#repo.lastRound(ctx.party.id) : undefined);
      const entry = ctx.session.snapshot.entry;
      if (!p || !evaluation || !entry || !round || round.id !== roundId)
        judgingConflict("This discussion is closed or unavailable.");
      const view = this.#discussion(ctx, round, evaluation);
      if (!view) judgingConflict("You are not eligible for this round.");
      if ("consent" in action) {
        if (view.size !== 2) judgingConflict("Mutual consent applies to two-judge panels.");
        if (view.consent === Number(action.consent)) return;
        if (!action.consent) this.#repo.resetConsent(ctx.party.id);
        this.#repo.consent(roundId, evaluation.id, action.consent);
      } else {
        const prior = this.#repo.submission(evaluation.id, action.save.submissionId);
        if (view.status !== "pending" && !prior)
          judgingConflict("Your response for this round is already saved.");
        const last = this.#repo.latest(evaluation.id)!;
        const sheet = action.unchanged
          ? (prior?.sheet ?? last.sheet)
          : readSheet(entry.format, entry.serving, action.save.fields);
        const committed = appendSheet(
          this.#repo,
          evaluation,
          action.save,
          sheet,
          evaluation.judge,
          action.unchanged ? "confirmed" : "discussion",
          ctx.at,
          round.id,
        );
        if (!committed.changed) return;
        if (
          !this.#repo.respond(
            roundId,
            evaluation.id,
            action.unchanged ? "confirmed" : "revised",
            committed.revision.revision,
            ctx.at,
          )
        )
          judgingConflict("Your response for this round is already saved.");
        ctx.session.consensus = null;
      }
      this.#save(ctx);
    });
  }

  publication(beverageId: string) {
    const publication = this.#repo.publication(beverageId);
    if (!publication || publication.hidden) return null;
    const party = this.#parties.get(publication.partyId);
    const session = this.#repo.session(publication.partyId);
    if (!party || !session) return null;
    const shown = this.#visible({ party, session, at: this.#now().toISOString() });
    if (!shown.final || !shown.flavor || shown.mystery) return null;
    return {
      score: publication.score,
      count: publication.count,
      classification: classification(publication.score),
    };
  }
}
