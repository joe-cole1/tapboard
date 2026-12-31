import { createHash } from "node:crypto";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import {
  readJudge,
  readSheet,
  scoreTotal,
  type JudgeProfile,
  type Sheet,
} from "../../shared/judging/scoring.ts";
import { JudgingRepository } from "./repository.ts";
import type { Evaluation, JudgingSnapshot, Revision } from "../../shared/judging/types.ts";

export function judgingConflict(message: string): never {
  throw new ApplicationError({
    category: "conflict",
    code: "judging.conflict",
    clientMessage: message,
  });
}

export function missingJudging(): never {
  throw new ApplicationError({
    category: "not_found",
    code: "judging.not_found",
    clientMessage: "This evaluation is unavailable.",
  });
}

export function judgingDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export interface EvaluationSave {
  submissionId: string;
  expectedRevision: number;
  fields: Readonly<Record<string, string>>;
}

export function appendSheet(
  repo: JudgingRepository,
  evaluation: Evaluation,
  input: EvaluationSave,
  sheet: Sheet,
  judge: JudgeProfile,
  kind: Revision["kind"],
  at: string,
  scope?: string,
) {
  const digest = judgingDigest({ sheet, judge, expected: input.expectedRevision, scope });
  const prior = repo.submission(evaluation.id, input.submissionId);
  if (prior) {
    if (prior.submissionDigest !== digest)
      judgingConflict("This submission was already used for different answers.");
    return { revision: prior, changed: false };
  }
  const latest = repo.latest(evaluation.id);
  if ((latest?.revision ?? 0) !== input.expectedRevision)
    judgingConflict("This sheet has changed. Reload the latest revision before saving.");
  const revision: Revision = {
    evaluationId: evaluation.id,
    revision: input.expectedRevision + 1,
    submissionId: input.submissionId,
    submissionDigest: digest,
    createdAt: at,
    kind,
    total: scoreTotal(sheet),
    sheet,
  };
  repo.appendRevision(revision);
  return { revision, changed: true };
}

export class JudgingService {
  readonly #db: DatabaseExecutor;
  readonly #repo: JudgingRepository;
  readonly #now: () => Date;

  constructor(db: DatabaseExecutor, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#repo = new JudgingRepository(db);
    this.#now = now;
  }

  soloHistory() {
    return this.#repo.soloHistory();
  }

  isSaved(id: string) {
    return this.#repo.evaluation(id) !== undefined;
  }

  solo(id: string) {
    const evaluation = this.#repo.evaluation(id);
    if (!evaluation?.snapshot?.entry || evaluation.partyId) missingJudging();
    return { evaluation, snapshot: evaluation.snapshot, history: this.#repo.history(id) };
  }

  saveSolo(
    id: string,
    beverageId: string,
    snapshot: JudgingSnapshot | null,
    input: EvaluationSave,
  ) {
    return this.#db.withTransaction(() => {
      const at = this.#now().toISOString();
      let evaluation = this.#repo.evaluation(id);
      if (evaluation && (evaluation.partyId || evaluation.beverageId !== beverageId))
        missingJudging();
      const entry = (evaluation?.snapshot ?? snapshot)?.entry;
      if (!entry) missingJudging();
      const sheet = readSheet(entry.format, entry.serving, input.fields);
      const judge = evaluation?.judge ?? readJudge(input.fields);
      if (!evaluation) {
        evaluation = {
          id,
          beverageId,
          snapshot,
          judge,
          createdAt: at,
          partyId: null,
          participantId: null,
          provenance: "solo",
          excludedAt: null,
          approved: 0,
          correctionOpen: 0,
        };
        this.#repo.insertEvaluation(evaluation);
      }
      return appendSheet(
        this.#repo,
        evaluation,
        input,
        sheet,
        judge,
        input.expectedRevision === 0 ? "initial" : "edit",
        at,
      );
    });
  }
}
