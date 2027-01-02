import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type {
  PartyAnswer,
  PartyPredictions,
  PartyTotals,
} from "../../shared/tasting-parties/answers.ts";

export type EndReason = "host" | "unavailable" | "mystery" | "timeout";
export type Decision = "approved" | "rejected" | "expired";

export interface Party {
  id: string;
  participantVersion: 1 | 2;
  code: string;
  /** The guests' link. The beers of one tasting share it, in the order of `position`. */
  linkCode: string;
  position: number;
  /** A tasting. False for a party that has BJCP judging, or is from before guests had recovery links. */
  isTasting: boolean;
  fillId: string | null;
  startedOffTap: boolean;
  beverageId: string;
  beer: boolean;
  showPredictions: boolean;
  showBeer: boolean;
  showGroupImmediately: boolean;
  showStyle: boolean;
  /** Recipe hints were on at some time, so the result is not blind. */
  hintsShown: boolean;
  isPublic: boolean;
  hideGroupAfterFillDeletion: boolean;
  predictions: PartyPredictions;
  startedAt: string;
  endedAt: string | null;
  endReason: EndReason | null;
  decidedAt: string | null;
  decision: Decision | null;
  totals: PartyTotals | null;
  tastingId: string | null;
}

/** What the host can change until the tasting ends. */
export type TastingSettings = Pick<
  Party,
  "showBeer" | "showPredictions" | "showStyle" | "showGroupImmediately" | "isPublic"
>;

export type Serving = {
  assignmentId: string;
  fillId: string;
  beverageId: string;
  tapId: string;
  tapNumber: number;
  enabled: number;
  mystery: number;
  revealSensory: number | null;
  openPartyId: string | null;
};

type Row = Omit<
  Party,
  | "beer"
  | "isTasting"
  | "showStyle"
  | "hintsShown"
  | "isPublic"
  | "startedOffTap"
  | "showPredictions"
  | "showBeer"
  | "showGroupImmediately"
  | "hideGroupAfterFillDeletion"
  | "predictions"
  | "totals"
> & {
  beer: number;
  isTasting: number;
  showStyle: number;
  hintsShown: number;
  isPublic: number;
  startedOffTap: number;
  showPredictions: number;
  showBeer: number;
  showGroupImmediately: number;
  hideGroupAfterFillDeletion: number;
  predictions: string;
  totals: string | null;
};

const columns = `SELECT id, participant_version AS participantVersion, code, link_code AS linkCode, position,
  EXISTS (SELECT 1 FROM party_judging_sessions j WHERE j.party_id = tasting_parties.id
    AND j.scoring = 'disabled') AS isTasting, fill_id AS fillId, started_off_tap AS startedOffTap, beverage_id AS beverageId, beer,
  show_predictions AS showPredictions, show_beer AS showBeer, predictions,
  show_group_immediately AS showGroupImmediately, show_style AS showStyle,
  hints_shown AS hintsShown, is_public AS isPublic,
  hide_group_after_fill_deletion AS hideGroupAfterFillDeletion,
  started_at AS startedAt, ended_at AS endedAt, end_reason AS endReason,
  decided_at AS decidedAt, decision, coalesce(totals,casual_frozen_totals) AS totals, tasting_id AS tastingId FROM tasting_parties`;

const serving = `SELECT a.id AS assignmentId, f.id AS fillId, f.beverage_id AS beverageId,
  t.id AS tapId, t.tap_number AS tapNumber, t.enabled, m.fill_id IS NOT NULL AS mystery,
  m.reveal_sensory AS revealSensory, p.id AS openPartyId
  FROM tap_assignment_lifecycles a JOIN taps t ON t.id = a.tap_id JOIN fills f ON f.id = a.fill_id
  LEFT JOIN fill_mystery m ON m.fill_id = f.id
  LEFT JOIN tasting_parties p ON p.fill_id = f.id AND p.ended_at IS NULL
  WHERE a.ended_at IS NULL AND f.ended_at IS NULL AND t.retired_at IS NULL`;

function decode(row: Row): Party {
  return {
    ...row,
    beer: row.beer === 1,
    isTasting: row.isTasting === 1,
    showStyle: row.showStyle === 1,
    hintsShown: row.hintsShown === 1,
    isPublic: row.isPublic === 1,
    startedOffTap: row.startedOffTap === 1,
    showPredictions: row.showPredictions === 1,
    showBeer: row.showBeer === 1,
    showGroupImmediately: row.showGroupImmediately === 1,
    hideGroupAfterFillDeletion: row.hideGroupAfterFillDeletion === 1,
    predictions: JSON.parse(row.predictions) as PartyPredictions,
    totals: row.totals === null ? null : (JSON.parse(row.totals) as PartyTotals),
  };
}

export class PartyRepository {
  readonly #db: DatabaseExecutor;

  constructor(db: DatabaseExecutor) {
    this.#db = db;
  }

  serving(fillId: string | null) {
    return this.#db.prepare<[string | null], Serving>(serving + " AND f.id = ?").get(fillId);
  }

  servings(beverageId: string) {
    return this.#db
      .prepare<[string], Serving>(
        serving + " AND t.enabled = 1 AND f.beverage_id = ? ORDER BY t.tap_number",
      )
      .all(beverageId);
  }

  openOffTapParty(beverageId: string) {
    return this.#db
      .prepare<[string], { id: string }>(
        "SELECT id FROM tasting_parties WHERE beverage_id = ? AND started_off_tap = 1 AND ended_at IS NULL",
      )
      .get(beverageId)?.id;
  }

  allowsFlavor({
    fillId,
    hideGroupAfterFillDeletion,
  }: Pick<Party, "fillId" | "hideGroupAfterFillDeletion">) {
    if (fillId === null) return !hideGroupAfterFillDeletion;
    return (
      this.#db
        .prepare<[string], { allowed: number }>(
          `SELECT m.fill_id IS NULL OR m.reveal_sensory = 1 AS allowed
         FROM fills f LEFT JOIN fill_mystery m ON m.fill_id = f.id WHERE f.id = ?`,
        )
        .get(fillId)?.allowed === 1
    );
  }

  preserveMysteryOnFillDeletion(fillId: string) {
    this.#db
      .prepare<[string]>(
        `UPDATE tasting_parties SET hide_group_after_fill_deletion = 1
       WHERE fill_id = ? AND EXISTS (
         SELECT 1 FROM fill_mystery WHERE fill_id = tasting_parties.fill_id AND reveal_sensory = 0
       )`,
      )
      .run(fillId);
    // The host can switch Mystery during a tasting, so what counts is how the keg ended.
    this.#db
      .prepare<[string, string]>(
        `UPDATE party_judging_sessions SET snapshot = json_set(snapshot, '$.mystery',
         json(CASE WHEN EXISTS (SELECT 1 FROM fill_mystery WHERE fill_id = ?) THEN 'true' ELSE 'false' END))
       WHERE scoring = 'disabled' AND party_id IN (SELECT id FROM tasting_parties WHERE fill_id = ?)`,
      )
      .run(fillId, fillId);
  }

  /** The first party of a guests' link. */
  byCode(code: string) {
    return this.byLink(code)[0];
  }

  byLink(code: string) {
    return this.#db
      .prepare<[string], Row>(columns + " WHERE link_code = ? ORDER BY position")
      .all(code)
      .map(decode);
  }

  get(id: string) {
    const row = this.#db.prepare<[string], Row>(columns + " WHERE id = ?").get(id);
    return row ? decode(row) : undefined;
  }

  list(beverageId: string) {
    return this.#db
      .prepare<
        [string],
        { id: string; startedAt: string; endedAt: string | null; decision: Decision | null }
      >(
        `SELECT id, started_at AS startedAt, ended_at AS endedAt, decision
       FROM tasting_parties WHERE beverage_id = ? ORDER BY started_at DESC, id DESC`,
      )
      .all(beverageId);
  }

  dashboard() {
    return this.#db
      .prepare<
        [],
        {
          id: string;
          linkCode: string;
          beverageId: string;
          startedAt: string;
          endedAt: string | null;
          decision: Decision | null;
          /** Everybody who answered for any beer of the link. */
          guests: number;
          casualCount: number;
          participants: number;
          sheets: number;
          scoring: "disabled" | "open" | "closed" | null;
          judgingDecision: "pending" | "approved" | "rejected" | "not_applicable" | null;
          historicalName: string | null;
          daysSinceFill: number | null;
          accepted: number | null;
          score: number | null;
          scoreSource: string | null;
          spread: number | null;
        }
      >(
        `
        SELECT p.id, p.link_code AS linkCode, p.beverage_id AS beverageId, p.started_at AS startedAt, p.ended_at AS endedAt, p.decision,
          coalesce(json_extract(coalesce(p.totals,p.casual_frozen_totals), '$.responses'), a.count, 0) AS casualCount,
          coalesce(g.count, json_extract(coalesce(p.totals,p.casual_frozen_totals), '$.responses'), a.count, 0) AS guests,
          coalesce(u.count, json_extract(coalesce(p.totals,p.casual_frozen_totals), '$.responses'), a.count, 0) AS participants,
          coalesce(e.count, 0) AS sheets, j.scoring, j.decision AS judgingDecision,
          json_extract(j.snapshot,'$.name') AS historicalName,
          json_extract(j.snapshot,'$.daysSinceFill') AS daysSinceFill,
          CASE WHEN j.scoring <> 'open' OR j.host_judging=0 OR j.host_override_at IS NOT NULL OR e.host_scored > 0
            THEN json_extract(CASE WHEN published.version IS NULL THEN j.result ELSE published.result END,'$.count') END AS accepted,
          CASE WHEN j.scoring <> 'open' OR j.host_judging=0 OR j.host_override_at IS NOT NULL OR e.host_scored > 0
            THEN json_extract(CASE WHEN published.version IS NULL THEN j.result ELSE published.result END,'$.headline') END AS score,
          CASE WHEN j.scoring <> 'open' OR j.host_judging=0 OR j.host_override_at IS NOT NULL OR e.host_scored > 0
            THEN CASE WHEN json_extract(CASE WHEN published.version IS NULL THEN j.result ELSE published.result END,'$.consensus') IS NULL
              THEN 'Average' ELSE 'Consensus' END END AS scoreSource,
          CASE WHEN j.scoring <> 'open' AND p.ended_at IS NOT NULL
            THEN json_extract(published.result,'$.spread') END AS spread
        FROM tasting_parties p
        LEFT JOIN party_judging_sessions j ON j.party_id = p.id
        LEFT JOIN judging_party_publications published ON published.party_id = p.id
          AND published.version = (SELECT max(version) FROM judging_party_publications WHERE party_id = p.id)
        LEFT JOIN (SELECT party_id, count(*) AS count FROM tasting_party_answers GROUP BY party_id) a ON a.party_id = p.id
        LEFT JOIN (SELECT party_id, count(*) AS count FROM tasting_party_participants GROUP BY party_id) u ON u.party_id = p.id
        LEFT JOIN (SELECT q.link_code, count(DISTINCT t.guest_id) AS count FROM tasting_party_participants t
          JOIN tasting_parties q ON q.id = t.party_id GROUP BY q.link_code) g ON g.link_code = p.link_code
        LEFT JOIN (SELECT party_id, count(*) AS count,
          sum(provenance IN ('host','host_override')) AS host_scored FROM judging_evaluations GROUP BY party_id) e ON e.party_id = p.id
        ORDER BY p.started_at DESC, p.link_code, p.position
      `,
      )
      .all();
  }

  insert(party: Omit<Party, "hideGroupAfterFillDeletion" | "isTasting" | "hintsShown">) {
    this.#db
      .prepare(
        `INSERT INTO tasting_parties
       (id, code, fill_id, beverage_id, beer, show_predictions, show_beer, predictions, started_at,
        show_group_immediately, show_style, hints_shown, is_public, started_off_tap,
        participant_version, ended_at, end_reason, link_code, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        party.id,
        party.code,
        party.fillId,
        party.beverageId,
        Number(party.beer),
        Number(party.showPredictions),
        Number(party.showBeer),
        JSON.stringify(party.predictions),
        party.startedAt,
        Number(party.showGroupImmediately),
        Number(party.showStyle),
        Number(party.showPredictions),
        Number(party.isPublic),
        Number(party.startedOffTap),
        party.participantVersion,
        party.endedAt,
        party.endReason,
        party.linkCode,
        party.position,
      );
  }

  /** Recipe hints and style ranges are for beer. Hints that were on once stay on record. */
  change(id: string, settings: TastingSettings) {
    this.#db
      .prepare(
        `UPDATE tasting_parties SET show_beer = ?, show_predictions = beer AND ?,
           show_style = beer AND ?, show_group_immediately = ?, is_public = ?,
           hints_shown = hints_shown OR (beer AND ?)
         WHERE id = ? AND ended_at IS NULL`,
      )
      .run(
        Number(settings.showBeer),
        Number(settings.showPredictions),
        Number(settings.showStyle),
        Number(settings.showGroupImmediately),
        Number(settings.isPublic),
        Number(settings.showPredictions),
        id,
      );
  }

  end(id: string, reason: EndReason, at: string) {
    this.#db
      .prepare(
        "UPDATE tasting_parties SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL",
      )
      .run(at, reason, id);
  }

  endOverdue(at: string) {
    this.#db
      .prepare(
        `UPDATE tasting_parties SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', started_at, '+1 day'),
       end_reason = 'timeout' WHERE ended_at IS NULL
       AND started_at <= strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-1 day')`,
      )
      .run(at);
  }

  endForFill(id: string, at: string) {
    this.endOverdue(at);
    this.#db
      .prepare(
        "UPDATE tasting_parties SET ended_at = ?, end_reason = 'unavailable' WHERE fill_id = ? AND ended_at IS NULL",
      )
      .run(at, id);
  }

  /** A tasting goes on, and hides what Mystery hides. */
  endForMystery(assignmentId: string, at: string) {
    this.endOverdue(at);
    this.#db
      .prepare(
        `UPDATE tasting_parties SET ended_at = ?, end_reason = 'mystery'
       WHERE ended_at IS NULL AND NOT EXISTS (
         SELECT 1 FROM party_judging_sessions j
         WHERE j.party_id = tasting_parties.id AND j.scoring = 'disabled'
       ) AND EXISTS (
         SELECT 1 FROM tap_assignment_lifecycles a JOIN fill_mystery m ON m.fill_id = a.fill_id
         WHERE a.id = ? AND a.fill_id = tasting_parties.fill_id
           AND (show_beer = 1 OR (m.reveal_sensory = 0
             AND (show_predictions = 1 OR show_group_immediately = 1)))
       )`,
      )
      .run(at, assignmentId);
  }

  pendingEndedBy(endedBy: string) {
    return this.#db
      .prepare<[string], { id: string }>(
        "SELECT id FROM tasting_parties WHERE participant_version=1 AND decision IS NULL AND ended_at <= ?",
      )
      .all(endedBy);
  }

  receiptKey(id: string) {
    return (
      this.#db
        .prepare<[string], { key: string | null }>(
          "SELECT receipt_signing_key AS key FROM tasting_parties WHERE id = ?",
        )
        .get(id)?.key ?? null
    );
  }

  setReceiptKey(id: string, key: string) {
    this.#db
      .prepare("UPDATE tasting_parties SET receipt_signing_key = ? WHERE id = ?")
      .run(key, id);
  }

  answer(id: string, browserDigest: string) {
    const row = this.#db
      .prepare<[string, string], { id: string; choices: string }>(
        "SELECT answer_id AS id, choices FROM tasting_party_answers WHERE party_id = ? AND browser_digest = ?",
      )
      .get(id, browserDigest);
    return row ? { id: row.id, choices: JSON.parse(row.choices) as PartyAnswer } : undefined;
  }

  hasAnswerId(id: string, answerId: string) {
    return (
      this.#db
        .prepare("SELECT 1 FROM tasting_party_answers WHERE party_id = ? AND answer_id = ?")
        .get(id, answerId) !== undefined
    );
  }

  count(id: string) {
    return this.#db
      .prepare<[string], { n: number }>(
        "SELECT count(*) AS n FROM tasting_party_answers WHERE party_id = ?",
      )
      .get(id)!.n;
  }

  answers(id: string) {
    return this.#db
      .prepare<[string], { choices: string }>(
        "SELECT choices FROM tasting_party_answers WHERE party_id = ?",
      )
      .all(id)
      .map(({ choices }) => JSON.parse(choices) as PartyAnswer);
  }

  saveAnswer(id: string, answerId: string, browserDigest: string, answer: PartyAnswer) {
    this.#db
      .prepare(
        `INSERT INTO tasting_party_answers (party_id, answer_id, browser_digest, choices) VALUES (?, ?, ?, ?)
      ON CONFLICT (party_id, browser_digest) DO UPDATE SET choices = excluded.choices`,
      )
      .run(id, answerId, browserDigest, JSON.stringify(answer));
  }

  decide(
    id: string,
    decision: Decision,
    totals: PartyTotals,
    tastingId: string | null,
    at: string,
  ) {
    this.#db
      .prepare(
        "UPDATE tasting_parties SET decision = ?, totals = ?, tasting_id = ?, decided_at = ? WHERE id = ?",
      )
      .run(decision, JSON.stringify(totals), tastingId, at, id);
    this.#db
      .prepare(`DELETE FROM tasting_party_answers WHERE party_id = ? AND participant_id IS NULL`)
      .run(id);
    this.cleanupParticipantAnswers(at);
  }

  participantAnswer(id: string) {
    const row = this.#db
      .prepare<[string], { id: string; choices: string }>(
        "SELECT answer_id AS id, choices FROM tasting_party_answers WHERE participant_id=?",
      )
      .get(id);
    return row && { id: row.id, choices: JSON.parse(row.choices) as PartyAnswer };
  }

  saveParticipantAnswer(
    partyId: string,
    participantId: string,
    id: string,
    digest: string,
    answer: PartyAnswer,
  ) {
    this.#db
      .prepare(
        `INSERT INTO tasting_party_answers (party_id,answer_id,browser_digest,choices,participant_id)
      VALUES (?,?,?,?,?) ON CONFLICT(party_id,browser_digest) DO UPDATE SET choices=excluded.choices`,
      )
      .run(partyId, id, digest, JSON.stringify(answer), participantId);
  }

  freezeCasualTotals(id: string, totals: PartyTotals) {
    this.#db
      .prepare(
        `UPDATE tasting_parties SET casual_frozen_totals=? WHERE id=?
      AND participant_version=2 AND ended_at IS NOT NULL AND totals IS NULL AND casual_frozen_totals IS NULL`,
      )
      .run(JSON.stringify(totals), id);
  }

  cleanupParticipantAnswers(at: string) {
    this.#db
      .prepare(
        `DELETE FROM tasting_party_answers AS answer
      WHERE answer.participant_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM tasting_parties p
        JOIN tasting_participant_credentials c ON c.participant_id=answer.participant_id
        WHERE p.id=answer.party_id AND coalesce(p.totals,p.casual_frozen_totals) IS NOT NULL
          AND (c.expires_at <= ? OR (c.revoked_at IS NOT NULL AND p.decision IS NOT NULL))
      )`,
      )
      .run(at);
  }

  setTastingPublic(id: string, isPublic: boolean) {
    return (
      this.#db
        .prepare("UPDATE beverage_tastings SET is_public=? WHERE id=? AND is_public<>?")
        .run(Number(isPublic), id, Number(isPublic)).changes === 1
    );
  }

  mystery(party: Party) {
    if (!party.fillId) return party.hideGroupAfterFillDeletion;
    return !!this.#db.prepare("SELECT 1 FROM fill_mystery WHERE fill_id=?").get(party.fillId);
  }

  countForFill(id: string) {
    return this.#db
      .prepare<[string], { n: number }>(
        "SELECT count(*) AS n FROM tasting_parties WHERE fill_id = ?",
      )
      .get(id)!.n;
  }

  countForBeverage(id: string) {
    return this.#db
      .prepare<[string], { n: number }>(
        "SELECT count(*) AS n FROM tasting_parties WHERE beverage_id = ?",
      )
      .get(id)!.n;
  }
}
