import { randomUUID } from "node:crypto";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { axes, otherAxes } from "../tasting/answers.ts";
import { readAnswer, tally } from "../tasting-parties/answers.ts";
import { groupComparison } from "../tasting-parties/comparison.ts";
import { PartyRepository, type Party } from "../tasting-parties/repository.ts";
import { type TastingPartyService, validPartyToken } from "../tasting-parties/service.ts";
import { accessExpiry, judgingGuard, revealEligible } from "./lifecycle.ts";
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
import { classification, judgingStatistics, readJudge, readSheet } from "./scoring.ts";
import {
  appendSheet,
  judgingConflict,
  judgingDigest,
  missingJudging,
  type EvaluationSave,
} from "./service.ts";
import type { DiscussionRound, Evaluation, JudgingSession, JudgingSnapshot } from "./types.ts";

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
          judgingConflict("Reload the tasting party setup.");
        return party.id;
      }
      const blind = snapshot.blind && !!snapshot.entry;
      const id = this.#casual.start({
        ...input,
        participantVersion: 2,
        ...(blind
          ? {
              showBeer: false,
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
        hostJudging: Number(hostJudging && !!snapshot.entry),
        hostOverrideAt: null,
        scoring: snapshot.entry ? "open" : "disabled",
        decision: snapshot.entry ? "pending" : "not_applicable",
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
      if (session.scoring === "open") {
        this.#closeScoring({ party, session, at });
        session.version++;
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

  #stats(context: Context, except?: string) {
    return judgingStatistics(
      this.#accepted(context)
        .filter(({ evaluation }) => evaluation.id !== except)
        .map(({ revision }) => revision),
      except ? null : context.session.consensus,
    );
  }

  #save(context: Context) {
    if (!this.#repo.saveSession(context.session, this.#stats(context)))
      judgingConflict("The party changed. Review the current information.");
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
    const final = revealEligible(party, session, !!round, casualCount);
    return {
      mystery,
      final,
      round,
      casualCount,
      identity: mysteryAllowsIdentity && (session.blind ? final : party.showBeer),
      flavor: this.#parties.allowsFlavor(party) && (!session.blind || final),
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
      const result =
        p && shown.flavor && shown.final && session.decision === "approved"
          ? this.#stats(context)
          : null;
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
        discussion:
          p && evaluation && shown.round
            ? this.#discussion(context, shown.round, evaluation)
            : null,
        withdrawal,
        expectedRevision: revision?.revision ?? 0,
        phase:
          party.decision === "approved" && shown.final
            ? "approved"
            : party.endedAt
              ? "review"
              : "voting",
      };
    });
  }

  submitCasual(code: string, identity: SubmitIdentity, fields: Readonly<Record<string, string>>) {
    return this.#db.withTransaction(() => {
      const ctx = this.#byCode(code);
      const answer = readAnswer(fields, ctx.party.beer ? axes : otherAxes);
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
        guarded,
        host,
        hostRevision: host ? this.#repo.latest(host.id) : undefined,
        canHostScore: !!ctx.session.hostJudging && this.#canScore(ctx, host),
        rows,
        participants,
        round: shown.round,
        finalized: shown.final,
        responses: shown.round ? this.#repo.responses(shown.round.id) : [],
        lastRound: this.#repo.lastRound(id),
        stats: guarded ? null : this.#stats(ctx),
        publication: this.#repo.publication(ctx.party.beverageId)?.partyId === id,
        canPublish:
          !guarded &&
          shown.final &&
          shown.flavor &&
          !shown.mystery &&
          ctx.session.decision === "approved" &&
          rows.filter(({ evaluation }) => !evaluation.excludedAt).length >= 3,
        events: this.#repo.events(id),
      };
    });
  }

  presentation(id: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      const shown = this.#visible(ctx);
      const count = this.#repo.partyParticipants(id).length;
      const result =
        shown.final && shown.flavor && ctx.session.decision === "approved"
          ? this.#stats(ctx)
          : null;
      const responses = shown.round
        ? this.#repo.responses(shown.round.id).filter(({ status }) => status !== "ineligible")
        : [];
      return {
        open: !ctx.party.endedAt,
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
          shown.final && shown.flavor && ctx.party.decision === "approved" && ctx.party.totals
            ? groupComparison(ctx.party.totals, ctx.party.beer ? axes : otherAxes, true)
            : null,
      };
    });
  }

  #closeScoring(ctx: Context) {
    if (ctx.session.scoring !== "open") return;
    ctx.session.scoring = "closed";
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

  closeAll(id: string) {
    this.#db.withTransaction(() => {
      const before = this.#context(id);
      this.#casual.end(id);
      const after = this.#context(id);
      if (!before.party.endedAt && after.party.endedAt && before.session.scoring !== "open") {
        this.#repo.event(id, "voting_closed", after.at);
        this.#save(after);
      }
    });
  }

  #version(ctx: Context, version: number) {
    if (ctx.session.version !== version)
      judgingConflict("This party changed. Review the refreshed information and try again.");
  }

  control(
    id: string,
    version: number,
    command:
      | { act: "override" | "close" | "start_round" | "finish_round" }
      | { act: "approve" | "reject" | "publish" | "unpublish"; confirm: boolean }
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
      const stats = this.#stats(ctx);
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
          return;
        case "reopen":
        case "restore":
        case "exclude":
          this.#disposition(ctx, command, round);
          if (
            command.act === "exclude" &&
            this.#repo.publication(party.beverageId)?.partyId === id
          ) {
            const next = this.#stats(ctx);
            if (next && next.count >= 3) this.#repo.publish(party.beverageId, id, next, at);
            else this.#repo.unpublish(id);
            publicChange = party.beverageId;
          }
          break;
        case "revoke":
          if (!command.confirm) judgingConflict("Confirm that access should be revoked.");
          this.#revoke(ctx, command.participant, round);
          break;
        case "consensus":
          if (
            !stats ||
            stats.count < 2 ||
            session.scoring !== "closed" ||
            session.decision !== "pending" ||
            round
          )
            judgingConflict(
              "Consensus needs two accepted sheets, closed scoring and no active discussion.",
            );
          if (!Number.isInteger(command.score) || command.score < 0 || command.score > 50)
            judgingConflict("Choose a whole score between 0 and 50.");
          if ((command.score < stats.minimum || command.score > stats.maximum) && !command.confirm)
            judgingConflict("Confirm the consensus score outside the accepted range.");
          session.consensus = command.score;
          break;
        case "approve":
        case "reject":
          if (
            !command.confirm ||
            session.scoring !== "closed" ||
            session.decision !== "pending" ||
            round
          )
            judgingConflict("Confirm the decision after scoring and discussion are closed.");
          if (command.act === "approve" && !stats)
            judgingConflict("Approval needs at least one accepted evaluation.");
          session.decision = command.act === "approve" ? "approved" : "rejected";
          if (this.#refreshCasualPublication(ctx)) publicChange = party.beverageId;
          break;
        case "publish":
        case "unpublish": {
          if (!command.confirm) judgingConflict("Confirm the Story change.");
          const shown = this.#visible(ctx);
          if (command.act === "publish") {
            if (
              !stats ||
              stats.count < 3 ||
              session.decision !== "approved" ||
              !shown.final ||
              !shown.flavor ||
              shown.mystery
            )
              judgingConflict("This party is not eligible for Story publication.");
            const prior = this.#repo.publication(party.beverageId);
            if (prior && prior.partyId !== id) {
              this.#repo.bumpVersion(prior.partyId);
              this.#repo.event(prior.partyId, "publication_replaced", at);
            }
            this.#repo.publish(party.beverageId, id, stats, at);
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
    if (!command.confirm) judgingConflict("Confirm this moderation change.");
    if (command.act === "exclude") {
      if (record.excludedAt || !command.reason?.trim())
        judgingConflict("A private exclusion reason is required.");
      this.#repo.disposition(record.id, ctx.at);
      if (round) this.#repo.removeResponse(round.id, record.id);
    } else {
      if (!record.excludedAt || ctx.session.decision !== "pending")
        judgingConflict("This evaluation can no longer be restored.");
      this.#repo.disposition(record.id, null);
    }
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

  exclusionPreview(id: string, evaluationId: string) {
    return this.#db.withTransaction(() => {
      const ctx = this.#context(id);
      if (this.#guard(ctx)) missingJudging();
      const row = this.#repo.evaluation(evaluationId);
      if (!row || row.partyId !== id || row.excludedAt) missingJudging();
      return {
        row,
        ctx,
        current: this.#stats(ctx),
        after: this.#stats(ctx, row.id),
        published: this.#repo.publication(ctx.party.beverageId)?.partyId === id,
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
    if (!publication) return null;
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
