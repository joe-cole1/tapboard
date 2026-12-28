import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { PartyAnswer, PartyPredictions, PartyTotals } from "./answers.ts";

export type EndReason = "host" | "unavailable" | "mystery" | "timeout";
export type Decision = "approved" | "rejected" | "expired";

export interface Party {
  id: string;
  code: string;
  fillId: string | null;
  startedOffTap: boolean;
  beverageId: string;
  beer: boolean;
  showPredictions: boolean;
  showBeer: boolean;
  showGroupImmediately: boolean;
  styleCode: string | null;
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
  | "startedOffTap"
  | "showPredictions"
  | "showBeer"
  | "showGroupImmediately"
  | "hideGroupAfterFillDeletion"
  | "predictions"
  | "totals"
> & {
  beer: number;
  startedOffTap: number;
  showPredictions: number;
  showBeer: number;
  showGroupImmediately: number;
  hideGroupAfterFillDeletion: number;
  predictions: string;
  totals: string | null;
};

const columns = `SELECT id, code, fill_id AS fillId, started_off_tap AS startedOffTap, beverage_id AS beverageId, beer,
  show_predictions AS showPredictions, show_beer AS showBeer, predictions,
  show_group_immediately AS showGroupImmediately, bjcp_style_code AS styleCode,
  hide_group_after_fill_deletion AS hideGroupAfterFillDeletion,
  started_at AS startedAt, ended_at AS endedAt, end_reason AS endReason,
  decided_at AS decidedAt, decision, totals, tasting_id AS tastingId FROM tasting_parties`;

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
  }

  byCode(code: string) {
    const row = this.#db.prepare<[string], Row>(columns + " WHERE code = ?").get(code);
    return row ? decode(row) : undefined;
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

  insert(party: Omit<Party, "hideGroupAfterFillDeletion">) {
    this.#db
      .prepare(
        `INSERT INTO tasting_parties
       (id, code, fill_id, beverage_id, beer, show_predictions, show_beer, predictions, started_at,
        show_group_immediately, bjcp_style_code, started_off_tap)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        party.styleCode,
        Number(party.startedOffTap),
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

  endForMystery(assignmentId: string, at: string) {
    this.endOverdue(at);
    this.#db
      .prepare(
        `UPDATE tasting_parties SET ended_at = ?, end_reason = 'mystery'
       WHERE ended_at IS NULL AND EXISTS (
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
        "SELECT id FROM tasting_parties WHERE decision IS NULL AND ended_at <= ?",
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
    this.#db.prepare("DELETE FROM tasting_party_answers WHERE party_id = ?").run(id);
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
