import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type {
  DiscussionResponse,
  DiscussionRound,
  Evaluation,
  JudgingSession,
  JudgingSnapshot,
  Participant,
  PublishedJudging,
  PublishedMember,
  Revision,
  Statistics,
} from "../../shared/judging/types.ts";

const sessions = `SELECT party_id AS partyId, snapshot, blind, host_judging AS hostJudging,
  host_override_at AS hostOverrideAt, scoring, scoring_closed_at AS scoringClosedAt, decision, retention_days AS retentionDays,
  revoked_at AS revokedAt, consensus, version FROM party_judging_sessions`;
const evaluations = `SELECT e.id, e.beverage_id AS beverageId, e.party_id AS partyId,
  e.participant_id AS participantId, e.created_at AS createdAt, e.snapshot, e.judge, e.provenance,
  e.excluded_at AS excludedAt, e.approved, e.correction_open AS correctionOpen FROM judging_evaluations e`;
const revisionFields = `r.evaluation_id AS evaluationId,r.revision,r.submission_id AS submissionId,
  r.submission_digest AS submissionDigest,r.created_at AS createdAt,r.kind,r.total,r.sheet`;
const revisions = `SELECT ${revisionFields} FROM judging_evaluation_revisions r`;
const participants = `SELECT p.id, p.party_id AS partyId,p.guest_id AS guestId,p.receipt,p.is_host AS isHost,
  p.first_submission_id AS firstSubmissionId,p.first_submission_digest AS firstSubmissionDigest,
  p.created_at AS createdAt,c.session_digest AS sessionDigest,c.recovery_digest AS recoveryDigest,
  c.initial_browser_digest AS initialBrowserDigest,c.expires_at AS expiresAt,c.revoked_at AS revokedAt
  FROM tasting_party_participants p JOIN tasting_participant_credentials c ON c.participant_id = p.id`;
const rounds = `SELECT id,party_id AS partyId,number,started_at AS startedAt,ended_at AS endedAt,
  end_reason AS endReason FROM judging_discussion_rounds`;
type SessionRow = Omit<JudgingSession, "snapshot"> & { snapshot: string };
type EvaluationRow = Omit<Evaluation, "snapshot" | "judge"> & {
  snapshot: string | null;
  judge: string;
};
type RevisionRow = Omit<Revision, "sheet"> & { sheet: string };
const sheet = (row: RevisionRow): Revision => ({
  ...row,
  sheet: JSON.parse(row.sheet) as Revision["sheet"],
});
const evaluation = (row: EvaluationRow): Evaluation => ({
  ...row,
  snapshot: row.snapshot ? (JSON.parse(row.snapshot) as JudgingSnapshot) : null,
  judge: JSON.parse(row.judge) as Evaluation["judge"],
});

export class JudgingRepository {
  readonly #db: DatabaseExecutor;
  constructor(db: DatabaseExecutor) {
    this.#db = db;
  }

  guestRetention() {
    return this.#db
      .prepare<[], { days: number | null }>(
        "SELECT guest_retention_days AS days FROM tasting_settings WHERE id=1",
      )
      .get()!.days;
  }

  setGuestRetention(days: number | null) {
    this.#db.prepare("UPDATE tasting_settings SET guest_retention_days=? WHERE id=1").run(days);
  }

  insertSession(session: JudgingSession) {
    this.#db
      .prepare(
        `INSERT INTO party_judging_sessions
      (party_id,snapshot,blind,host_judging,scoring,decision,retention_days) VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        session.partyId,
        JSON.stringify(session.snapshot),
        session.blind,
        session.hostJudging,
        session.scoring,
        session.decision,
        session.retentionDays,
      );
  }

  session(id: string): JudgingSession | undefined {
    const row = this.#db.prepare<[string], SessionRow>(sessions + " WHERE party_id=?").get(id);
    return row && { ...row, snapshot: JSON.parse(row.snapshot) as JudgingSnapshot };
  }

  openScoring(beverageId: string, fillId: string | null) {
    return this.#db
      .prepare<[string, string | null], { id: string }>(
        `SELECT p.id FROM tasting_parties p JOIN party_judging_sessions s ON s.party_id=p.id
      WHERE p.beverage_id=? AND p.fill_id IS ? AND s.scoring='open'`,
      )
      .all(beverageId, fillId);
  }

  bumpVersion(id: string) {
    this.#db
      .prepare("UPDATE party_judging_sessions SET version=version+1 WHERE party_id=?")
      .run(id);
  }

  saveSession(session: JudgingSession, result: Statistics | null, bump = true) {
    return (
      this.#db
        .prepare(
          `UPDATE party_judging_sessions SET host_override_at=?,scoring=?,scoring_closed_at=?,decision=?,
      revoked_at=?,consensus=?,result=?,version=version+? WHERE party_id=? AND version=?`,
        )
        .run(
          session.hostOverrideAt,
          session.scoring,
          session.scoringClosedAt,
          session.decision,
          session.revokedAt,
          session.consensus,
          result === null ? null : JSON.stringify(result),
          Number(bump),
          session.partyId,
          session.version,
        ).changes === 1
    );
  }

  insertEvaluation(value: Evaluation) {
    this.#db
      .prepare(
        `INSERT INTO judging_evaluations
      (id,beverage_id,party_id,participant_id,created_at,snapshot,judge,provenance)
      VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        value.id,
        value.beverageId,
        value.partyId,
        value.participantId,
        value.createdAt,
        value.snapshot && JSON.stringify(value.snapshot),
        JSON.stringify(value.judge),
        value.provenance,
      );
  }

  evaluation(id: string) {
    const row = this.#db.prepare<[string], EvaluationRow>(evaluations + " WHERE e.id=?").get(id);
    return row && evaluation(row);
  }

  participantEvaluation(id: string) {
    const row = this.#db
      .prepare<[string], EvaluationRow>(evaluations + " WHERE e.participant_id=?")
      .get(id);
    return row && evaluation(row);
  }

  soloHistory() {
    const rows = this.#db
      .prepare<[], EvaluationRow & { total: number; revision: number }>(
        `${evaluations.replace("SELECT ", "SELECT r.total AS total, r.revision AS revision, ")}
      JOIN judging_evaluation_revisions r ON r.evaluation_id=e.id
       AND r.revision=(SELECT max(rv.revision) FROM judging_evaluation_revisions rv WHERE rv.evaluation_id=e.id)
      WHERE e.party_id IS NULL ORDER BY e.created_at DESC,e.id`,
      )
      .all();
    return rows.map((row) => ({ ...evaluation(row), total: row.total, revision: row.revision }));
  }

  partyEvaluations(id: string) {
    const rows = this.#db
      .prepare<[string], RevisionRow & { record: string }>(
        `
      SELECT ${revisionFields}, json_object('id',e.id,'beverageId',e.beverage_id,'partyId',e.party_id,
        'participantId',e.participant_id,'createdAt',e.created_at,'snapshot',NULL,'judge',e.judge,
        'provenance',e.provenance,'excludedAt',e.excluded_at,'approved',e.approved,'correctionOpen',e.correction_open) AS record
      FROM judging_evaluations e JOIN judging_evaluation_revisions r ON r.evaluation_id=e.id
        AND r.revision=(SELECT max(rv.revision) FROM judging_evaluation_revisions rv WHERE rv.evaluation_id=e.id)
      WHERE e.party_id=? ORDER BY e.created_at,e.id`,
      )
      .all(id);
    return rows.map(({ record, ...row }) => ({
      evaluation: evaluation(JSON.parse(record) as EvaluationRow),
      revision: sheet(row),
    }));
  }

  appendRevision(value: Revision) {
    this.#db
      .prepare(
        `INSERT INTO judging_evaluation_revisions
      (evaluation_id,revision,submission_id,submission_digest,created_at,kind,total,sheet) VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        value.evaluationId,
        value.revision,
        value.submissionId,
        value.submissionDigest,
        value.createdAt,
        value.kind,
        value.total,
        JSON.stringify(value.sheet),
      );
  }

  history(id: string) {
    return this.#db
      .prepare<[string], RevisionRow>(
        revisions + " WHERE r.evaluation_id=? ORDER BY r.revision DESC",
      )
      .all(id)
      .map(sheet);
  }

  latest(id: string) {
    const row = this.#db
      .prepare<[string], RevisionRow>(
        revisions + " WHERE r.evaluation_id=? ORDER BY r.revision DESC LIMIT 1",
      )
      .get(id);
    return row && sheet(row);
  }

  submission(id: string, requestId: string) {
    const row = this.#db
      .prepare<[string, string], RevisionRow>(
        revisions + " WHERE r.evaluation_id=? AND r.submission_id=?",
      )
      .get(id, requestId);
    return row && sheet(row);
  }

  correction(id: string, allowed: boolean) {
    this.#db
      .prepare("UPDATE judging_evaluations SET correction_open=? WHERE id=?")
      .run(Number(allowed), id);
  }

  closeCorrections(partyId: string) {
    this.#db
      .prepare(
        "UPDATE judging_evaluations SET correction_open=0 WHERE party_id=? AND correction_open=1",
      )
      .run(partyId);
  }

  review(id: string, approved: boolean) {
    this.#db
      .prepare("UPDATE judging_evaluations SET approved=? WHERE id=?")
      .run(Number(approved), id);
  }

  publishedJudging(id: string, version?: number): PublishedJudging | undefined {
    const columns =
      "SELECT version,members,result FROM judging_party_publications WHERE party_id=?";
    const row =
      version === undefined
        ? this.#db
            .prepare<[string], { version: number; members: string; result: string | null }>(
              columns + " ORDER BY version DESC LIMIT 1",
            )
            .get(id)
        : this.#db
            .prepare<[string, number], { version: number; members: string; result: string | null }>(
              columns + " AND version=?",
            )
            .get(id, version);
    return (
      row && {
        version: row.version,
        members: JSON.parse(row.members) as PublishedMember[],
        result: row.result === null ? null : (JSON.parse(row.result) as Statistics),
      }
    );
  }

  appendPublication(id: string, at: string, publication: PublishedJudging) {
    this.#db
      .prepare(
        "INSERT INTO judging_party_publications (party_id,version,published_at,members,result) VALUES (?,?,?,?,?)",
      )
      .run(
        id,
        publication.version,
        at,
        JSON.stringify(publication.members),
        publication.result === null ? null : JSON.stringify(publication.result),
      );
  }

  publishedRevisions(id: string, members: readonly PublishedMember[]) {
    return this.#db
      .prepare<[string, string], RevisionRow & { excludedAt: string | null }>(
        `SELECT ${revisionFields},e.excluded_at AS excludedAt FROM json_each(?) member
      JOIN judging_evaluations e ON e.id=json_extract(member.value,'$.id')
      JOIN judging_evaluation_revisions r ON r.evaluation_id=e.id
        AND r.revision=json_extract(member.value,'$.revision')
      WHERE e.party_id=?`,
      )
      .all(JSON.stringify(members), id)
      .map(({ excludedAt, ...row }) => ({ excludedAt, revision: sheet(row) }));
  }

  disposition(id: string, excludedAt: string | null) {
    this.#db
      .prepare("UPDATE judging_evaluations SET excluded_at=?,correction_open=0 WHERE id=?")
      .run(excludedAt, id);
  }

  event(
    partyId: string,
    kind: string,
    occurred: string,
    detail?: Record<string, unknown>,
    evaluationId?: string,
  ) {
    this.#db
      .prepare(
        `INSERT INTO judging_events (party_id,evaluation_id,occurred_at,kind,detail)
      VALUES (?,?,?,?,?)`,
      )
      .run(partyId, evaluationId ?? null, occurred, kind, detail ? JSON.stringify(detail) : null);
  }

  events(partyId: string) {
    return this.#db
      .prepare<[string], { kind: string; occurredAt: string; reason: string | null }>(
        `SELECT kind,occurred_at AS occurredAt,json_extract(detail,'$.reason') AS reason
       FROM judging_events WHERE party_id=? ORDER BY id DESC`,
      )
      .all(partyId);
  }

  participant(id: string) {
    return this.#db.prepare<[string], Participant>(participants + " WHERE p.id=?").get(id);
  }

  partyParticipants(id: string) {
    return this.#db
      .prepare<[string], Participant>(participants + " WHERE p.party_id=? ORDER BY p.receipt")
      .all(id);
  }

  sessionParticipant(partyId: string, digest: string) {
    return this.#db
      .prepare<[string, string], Participant>(
        participants + " WHERE p.party_id=? AND c.session_digest=?",
      )
      .get(partyId, digest);
  }

  /** A browser that answered any beer of the link. */
  browserParticipant(linkCode: string, digest: string) {
    return this.#db
      .prepare<[string, string], Participant>(
        participants +
          ` WHERE p.party_id IN (SELECT id FROM tasting_parties WHERE link_code=?)
            AND c.initial_browser_digest=?`,
      )
      .get(linkCode, digest);
  }

  guestParticipants(guestId: string) {
    return this.#db
      .prepare<[string], Participant>(participants + " WHERE p.guest_id=? ORDER BY p.created_at")
      .all(guestId);
  }

  recoveryParticipant(digest: string) {
    return this.#db
      .prepare<[string], Participant>(participants + " WHERE c.recovery_digest=?")
      .get(digest);
  }

  host(partyId: string) {
    return this.#db
      .prepare<[string], Participant>(participants + " WHERE p.party_id=? AND p.is_host=1")
      .get(partyId);
  }

  firstSubmission(partyId: string, submissionId: string) {
    return this.#db
      .prepare<[string, string], Participant>(
        participants + " WHERE p.party_id=? AND p.first_submission_id=?",
      )
      .get(partyId, submissionId);
  }

  nextReceipt(partyId: string) {
    return this.#db
      .prepare<[string], { receipt: number }>(
        "SELECT coalesce(max(receipt),0)+1 AS receipt FROM tasting_party_participants WHERE party_id=?",
      )
      .get(partyId)!.receipt;
  }

  insertParticipant(p: Participant) {
    this.#db
      .prepare(
        `INSERT INTO tasting_party_participants
      (id,party_id,guest_id,receipt,is_host,first_submission_id,first_submission_digest,created_at)
      VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        p.id,
        p.partyId,
        p.guestId,
        p.receipt,
        p.isHost,
        p.firstSubmissionId,
        p.firstSubmissionDigest,
        p.createdAt,
      );
    this.#db
      .prepare(
        `INSERT INTO tasting_participant_credentials
      (participant_id,session_digest,recovery_digest,initial_browser_digest,expires_at) VALUES (?,?,?,?,?)`,
      )
      .run(p.id, p.sessionDigest, p.recoveryDigest, p.initialBrowserDigest, p.expiresAt);
  }

  credentials(p: Participant) {
    this.#db
      .prepare(
        `UPDATE tasting_participant_credentials SET session_digest=?, recovery_digest=?,
      initial_browser_digest=?, expires_at=?, revoked_at=? WHERE participant_id=?`,
      )
      .run(
        p.sessionDigest,
        p.recoveryDigest,
        p.initialBrowserDigest,
        p.expiresAt,
        p.revokedAt,
        p.id,
      );
  }

  expireAtClosure(partyId: string, at: string) {
    this.#db
      .prepare(
        `UPDATE tasting_participant_credentials SET expires_at=?
      WHERE expires_at IS NULL AND participant_id IN (SELECT id FROM tasting_party_participants WHERE party_id=?)`,
      )
      .run(at, partyId);
  }

  activeRound(id: string) {
    return this.#db
      .prepare<[string], DiscussionRound>(rounds + " WHERE party_id=? AND ended_at IS NULL")
      .get(id);
  }

  lastRound(id: string) {
    return this.#db
      .prepare<[string], DiscussionRound>(rounds + " WHERE party_id=? ORDER BY number DESC LIMIT 1")
      .get(id);
  }

  insertRound(round: DiscussionRound) {
    this.#db
      .prepare(
        "INSERT INTO judging_discussion_rounds (id,party_id,number,started_at) VALUES (?,?,?,?)",
      )
      .run(round.id, round.partyId, round.number, round.startedAt);
  }

  closeRound(id: string, at: string, reason: "host" | "panel") {
    this.#db
      .prepare(
        "UPDATE judging_discussion_rounds SET ended_at=?,end_reason=? WHERE id=? AND ended_at IS NULL",
      )
      .run(at, reason, id);
  }

  addResponse(round: DiscussionRound, id: string, label: number, consent: number | null) {
    this.#db
      .prepare(
        `INSERT INTO judging_discussion_responses
      (party_id,round_id,evaluation_id,label,consent) VALUES (?,?,?,?,?)`,
      )
      .run(round.partyId, round.id, id, label, consent);
  }

  responses(roundId: string) {
    return this.#db
      .prepare<[string], DiscussionResponse>(
        `SELECT evaluation_id AS evaluationId,label,status,consent,revision
      FROM judging_discussion_responses WHERE round_id=? ORDER BY label`,
      )
      .all(roundId);
  }

  removeResponse(roundId: string, id: string) {
    this.#db
      .prepare(
        `UPDATE judging_discussion_responses SET status='ineligible',consent=NULL
      WHERE round_id=? AND evaluation_id=?`,
      )
      .run(roundId, id);
  }

  resetConsent(partyId: string) {
    this.#db
      .prepare(
        "UPDATE judging_discussion_responses SET consent=NULL WHERE party_id=? AND consent IS NOT NULL",
      )
      .run(partyId);
  }

  consent(roundId: string, id: string, share: boolean) {
    this.#db
      .prepare(
        `UPDATE judging_discussion_responses SET consent=? WHERE round_id=? AND evaluation_id=?
      AND status<>'ineligible'`,
      )
      .run(Number(share), roundId, id);
  }

  respond(
    roundId: string,
    id: string,
    status: "revised" | "confirmed",
    revision: number,
    at: string,
  ) {
    return (
      this.#db
        .prepare(
          `UPDATE judging_discussion_responses SET status=?,revision=?,responded_at=?
      WHERE round_id=? AND evaluation_id=? AND status='pending'`,
        )
        .run(status, revision, at, roundId, id).changes === 1
    );
  }

  publication(beverageId: string) {
    return this.#db
      .prepare<
        [string],
        {
          partyId: string;
          score: number;
          count: number;
          version: number;
          hidden: number;
        }
      >(
        `SELECT party_id AS partyId,score,judge_count AS count,snapshot_version AS version,
         moderation_hidden AS hidden FROM judging_story_publications WHERE beverage_id=?`,
      )
      .get(beverageId);
  }

  publish(beverageId: string, partyId: string, version: number, result: Statistics, at: string) {
    this.#db
      .prepare(
        `INSERT INTO judging_story_publications
        (beverage_id,party_id,published_at,score,judge_count,snapshot_version,moderation_hidden)
        VALUES (?,?,?,?,?,?,0) ON CONFLICT(beverage_id) DO UPDATE SET party_id=excluded.party_id,
        published_at=excluded.published_at,score=excluded.score,judge_count=excluded.judge_count,
        snapshot_version=excluded.snapshot_version,moderation_hidden=0`,
      )
      .run(beverageId, partyId, at, result.headline, result.count, version);
  }

  hideStory(id: string) {
    this.#db
      .prepare("UPDATE judging_story_publications SET moderation_hidden=1 WHERE party_id=?")
      .run(id);
  }

  unpublish(partyId: string) {
    this.#db.prepare("DELETE FROM judging_story_publications WHERE party_id=?").run(partyId);
  }
}
