import { vocabulary } from "../story/flavor/server-catalog.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { axes, otherAxes } from "../../shared/tasting/answers.ts";
import { readAnswer, tally } from "../../shared/tasting-parties/answers.ts";
import { groupComparison } from "../../shared/tasting-parties/comparison.ts";
import { PartyRepository, type Party } from "../tasting-parties/repository.ts";
import { type TastingPartyService, validPartyToken } from "../tasting-parties/service.ts";
import { accessExpiry, judgingGuard, revealEligible, votingClosed } from "./lifecycle.ts";
import {
  allocateParticipant,
  findParticipant,
  participantAccess,
  redeemParticipant,
  replaceRecovery,
  revokeParticipant,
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
  PublishedMember,
} from "../../shared/judging/types.ts";

type Context = { party: Party; session: JudgingSession; at: string };
type PartyStart = Parameters<TastingPartyService["start"]>[0];
type Decision = "approved" | "rejected";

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

  /** Starts a casual tasting party, or a BJCP judging session when the snapshot has an entry. */
  start(
    input: PartyStart,
    snapshot: JudgingSnapshot,
    hostJudging: boolean,
    retentionDays: number | null,
  ) {
    return this.#db.withTransaction(() => {
      if (this.#parties.get(input.id)) {
        const party = this.#parties.get(input.id)!;
        if (party.beverageId !== input.beverageId || party.participantVersion !== 2)
          judgingConflict("Reload the setup page and try again.");
        return party.id;
      }
      const judged = !!snapshot.entry;
      if (judged && this.openSession(input.beverageId, input.fillId))
        judgingConflict("This drink already has BJCP judging open.");
      const blind = snapshot.blind && judged;
      const id = this.#casual.start({
        ...input,
        participantVersion: 2,
        casual: !judged,
        ...(judged
          ? {
              showBeer: input.showBeer && !blind,
              showPredictions: false,
              showGroupImmediately: false,
              showStyle: false,
            }
          : {}),
      });
      const party = this.#parties.get(id)!;
      this.#repo.insertSession({
        partyId: id,
        snapshot: { ...snapshot, evaluatedAt: party.startedAt, blind },
        blind: Number(blind),
        hostJudging: Number(hostJudging && judged),
        hostOverrideAt: null,
        scoring: judged ? "open" : "disabled",
        scoringClosedAt: null,
        decision: judged ? "pending" : "not_applicable",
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

  /** What changes while guests answer, for a host's page to notice that it is behind. */
  status(id: string): PartyStatus {
    return this.#db.withTransaction(() => {
      if (!this.isUnifiedId(id)) return { ...this.#casual.status(id), version: null };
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
      identity: mysteryAllowsIdentity && (session.blind ? final : party.showBeer),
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
        styleCode: !session.blind && shown.identity ? party.styleCode : null,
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

  submitCasual(code: string, identity: SubmitIdentity, fields: Readonly<Record<string, string>>) {
    return this.#db.withTransaction(() => {
      const ctx = this.#byCode(code);
      const answer = readAnswer(vocabulary, fields, ctx.party.beer ? axes : otherAxes);
      const available = () => {
        if (ctx.party.endedAt) judgingConflict("Casual voting has closed. Your draft was kept.");
      };
      const allocated = allocateParticipant(
        this.#repo,
        ctx.party,
        ctx.session,
        identity,
        judgingDigest({ casual: answer }),
        ctx.at,
        available,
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
      const ctx = this.#context(p.partyId);
      if (!participantAccess(p, ctx.session, ctx.at, accessExpiry(ctx.party, ctx.session)))
        missingJudging();
      const token = redeemParticipant(this.#repo, p);
      return { code: ctx.party.code, token };
    });
  }

  switch(code: string, credential: string | undefined) {
    return this.#db.withTransaction(() => {
      const ctx = this.#byCode(code);
      const p = this.#guestParticipant(ctx, credential);
      if (p) this.#repo.credentials({ ...p, sessionDigest: null, initialBrowserDigest: null });
    });
  }

  newRecovery(code: string, credential: string | undefined) {
    return this.#db.withTransaction(() => {
      const ctx = this.#byCode(code);
      const p = this.#guestParticipant(ctx, credential);
      if (!p) missingJudging();
      return { receipt: p.receipt, recovery: replaceRecovery(this.#repo, p) };
    });
  }

  host(id: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      const guarded = this.#guard(ctx);
      const shown = this.#visible(ctx);
      const host = this.#hostSheet(ctx);
      const rows = guarded ? [] : this.#repo.partyEvaluations(id);
      const participants = this.#repo
        .partyParticipants(id)
        .map(({ id, receipt, isHost, revokedAt, expiresAt }) => ({
          id,
          receipt,
          isHost: !!isHost,
          revoked: !!revokedAt || !!ctx.session.revokedAt || !!(expiresAt && expiresAt <= ctx.at),
        }));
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
        events: this.#repo.events(id),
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
        shown.flavor && (!ctx.session.blind || shown.final) && !shown.mystery,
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
    if (ctx.session.version !== version)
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
          this.#revoke(ctx, command.participant, round);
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

  #revoke(ctx: Context, person: string | null, round?: DiscussionRound) {
    const all = this.#repo.partyParticipants(ctx.party.id);
    const selected = person === null ? all : all.filter(({ id }) => person === id);
    if (person && !selected.length) missingJudging();
    if (!person) ctx.session.revokedAt = ctx.at;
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
