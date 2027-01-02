import { vocabulary } from "../story/flavor/server-catalog.ts";
import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { requireUuid } from "../../shared/validation.ts";
import { appendActivity } from "../activity/index.ts";
import type { RecipeFlavor } from "../../shared/story/flavor/recipe-flavor.ts";
import { decide, matchesEdit } from "../../shared/tasting/answers.ts";
import { TastingRepository } from "./repository.ts";
import {
  parseForm,
  revision,
  type Form,
  type TastingError,
} from "../../shared/tasting/tasting-validation.ts";
import type { Tasting, TastingGuidance } from "../../shared/tasting/types.ts";

function conflict(message: string): never {
  throw new ApplicationError({
    category: "conflict",
    code: "tasting.conflict",
    clientMessage: message,
  });
}
export class TastingService {
  readonly #db: DatabaseExecutor;
  readonly #publish: (beverageId: string) => void;
  readonly #clock: () => Date;
  readonly #repo: TastingRepository;
  constructor(
    db: DatabaseExecutor,
    publish: (beverageId: string) => void,
    clock = () => new Date(),
  ) {
    this.#db = db;
    this.#repo = new TastingRepository(db);
    this.#publish = publish;
    this.#clock = clock;
  }
  latest(id: string) {
    return this.#repo.latest(id);
  }
  latestPublic(id: string) {
    return this.#repo.latest(id, true);
  }
  history(id: string) {
    return this.#repo.history(id);
  }
  status(a: { beverageId: string; fillId: string; assignedAt: string }) {
    return this.#repo.status(a);
  }
  count() {
    return this.#repo.count();
  }
  guidanceDefaults() {
    return this.#repo.guidanceDefaults();
  }
  /** Remembers the switches of a solo tasting for the next one. */
  changeGuidanceDefaults(change: Partial<TastingGuidance>) {
    this.#db.withTransaction(() =>
      this.#repo.updateGuidanceDefaults({ ...this.#repo.guidanceDefaults(), ...change }),
    );
  }
  styleOverride(id: string) {
    return this.#repo.styleOverride(id);
  }
  setStyleOverride(id: string, code: string | null) {
    this.#db.withTransaction(() => {
      if (this.#repo.styleOverride(id) === code) return;
      this.#repo.setStyleOverride(id, code, this.#clock().toISOString());
    });
  }
  #requireBeverage(id: string) {
    if (!this.#repo.exists(id))
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
  }
  #record(t: Tasting, operation: "saved" | "changed" | "deleted") {
    appendActivity(this.#db, {
      category: "domain",
      action: operation === "deleted" ? "deletion" : "entity_changed",
      actorType: "admin",
      entityType: "tasting",
      entityId: t.id,
      details: { change: operation, beverage_id: t.beverageId },
    });
  }
  /** Called inside the party decision transaction. Publish only after that transaction commits. */
  writePartyResult(tasting: Tasting): void {
    this.#repo.write(tasting);
    this.#record(tasting, "saved");
  }
  save(
    beverageId: string,
    form: Form,
    beer: boolean,
    editId?: string,
    readCurrentEstimates?: () => RecipeFlavor["axes"],
  ) {
    const p = parseForm(vocabulary, form, beer, editId);
    const result = this.#db.withTransaction(() => {
      this.#requireBeverage(beverageId);
      const prior = this.#repo.get(p.id);
      if (prior && prior.beverageId !== beverageId)
        conflict("This tasting belongs to another beverage.");
      if (!editId && prior) return { id: p.id, publish: false, error: null };
      if (
        editId &&
        (!prior || prior.updatedAt !== p.revision || this.latest(beverageId)?.id !== p.id)
      )
        conflict("This tasting has changed or is no longer the latest. Reload Flavor.");
      if (prior && !matchesEdit(p.opening, prior, beer))
        conflict("Invalid opening selections. Reload Flavor.");
      const owner = p.fillId ? this.#repo.owner(p.fillId) : undefined;
      if (owner && owner !== beverageId) conflict("This Filled Keg belongs to another beverage.");
      if (prior && prior.fillId !== (owner ? p.fillId : null))
        conflict("The Filled Keg has changed.");
      if (p.error) return { id: p.id, publish: false, error: p.error };
      const isPublic = prior?.isPublic ?? p.isPublic ?? true;
      const currentEstimates = beer && p.opening.hidden ? readCurrentEstimates?.() : undefined;
      const answers = decide(p.opening, p.choices, prior, currentEstimates);
      const kept =
        answers.wordsAnswer === "kept" ||
        Object.values(answers.axes).some((row) => row.answer === "kept");
      if (!editId && kept) {
        const latest = this.#repo.latest(beverageId, isPublic);
        if (
          p.prefill === undefined ||
          p.prefill?.id !== latest?.id ||
          p.prefill?.revision !== latest?.updatedAt
        )
          conflict("The previous tasting has changed. Open a new tasting to reload the choices.");
      }
      if (!Object.keys(answers.axes).length && !answers.wordsAnswer) {
        const message = "Nothing to save yet. Answer at least one.";
        const error: TastingError = { field: "answers", message };
        return { id: p.id, publish: false, error };
      }
      const now = this.#clock();
      const tasting: Tasting = {
        ...answers,
        id: p.id,
        beverageId,
        fillId: owner ? p.fillId : null,
        tastedAt: prior?.tastedAt ?? now.toISOString(),
        updatedAt: new Date(
          Math.max(now.getTime(), prior ? Date.parse(prior.updatedAt) + 1 : 0),
        ).toISOString(),
        note: p.note,
        stillGreen: p.stillGreen,
        isPublic,
      };
      this.#repo.write(tasting, prior);
      this.#record(tasting, prior ? "changed" : "saved");
      return { id: p.id, publish: isPublic, error: null };
    });
    if (result.publish) this.#publish(beverageId);
    return result;
  }
  delete(beverageId: string, id: string, updatedAt: string | undefined) {
    requireUuid(id, "id");
    const removed = this.#db.withTransaction(() => {
      this.#requireBeverage(beverageId);
      const t = this.#repo.get(id);
      if (!t) return undefined;
      if (t.beverageId !== beverageId || t.updatedAt !== revision(updatedAt))
        conflict("This tasting has changed. Reload Flavor.");
      this.#repo.remove(id);
      this.#record(t, "deleted");
      return t;
    });
    if (removed?.isPublic) this.#publish(beverageId);
    return !!removed;
  }
}
