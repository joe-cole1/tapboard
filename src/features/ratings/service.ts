import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError, isApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import type { TapService } from "../taps/service.ts";
import { validateRating } from "./ratings-validation.ts";
import {
  addRating,
  countRatingsByFillId,
  deleteRatingsByFillId,
  listRatingsByBeverageId,
  listRatingsByFillId,
  type RatingRow,
} from "./repository.ts";
import { RATINGS, type RatingCount } from "./types.ts";

export interface RatingsServiceDependencies {
  readonly database: DatabaseExecutor;
  readonly tapService: Pick<TapService, "getTap" | "getAssignmentMystery">;
  readonly now?: () => Date;
}

/** All three ratings, also the ones nobody gave. */
function summary(rows: readonly RatingRow[]): readonly RatingCount[] {
  return RATINGS.map((rating) => {
    const given = rows.filter((row) => row.rating === rating);
    return {
      rating,
      count: given.reduce((sum, row) => sum + row.count, 0),
      blind: given.find((row) => row.blind === 1)?.count ?? 0,
    };
  });
}

/** What guests think of a keg. Guests see how many liked it; the rest is for the operator only. */
export class RatingsService {
  readonly #database: DatabaseExecutor;
  readonly #tapService: RatingsServiceDependencies["tapService"];
  readonly #now: () => Date;

  constructor(dependencies: RatingsServiceDependencies) {
    this.#database = dependencies.database;
    this.#tapService = dependencies.tapService;
    this.#now = dependencies.now ?? (() => new Date());
  }

  /** Counts one tap on a button for the keg that is on this Tap now. */
  rate(tapId: string, value: unknown): void {
    const rating = validateRating(value);
    this.#database.withTransaction(() => {
      const fillId = this.#publicFillId(tapId);
      const { enabled: blind } = this.#tapService.getAssignmentMystery(tapId);
      addRating(this.#database, fillId, rating, blind);
    });
  }

  /**
   * How often guests said "Good" or "Love it" about the keg on this Tap. For a mystery that is only
   * what was said since it became one: a number seen beside the name would give it away.
   */
  publicLikes(tapId: string): number {
    const fillId = this.#publicFillId(tapId);
    const { enabled: mystery } = this.#tapService.getAssignmentMystery(tapId);
    return this.forFill(fillId)
      .filter(({ rating }) => rating !== "not_for_me")
      .reduce((sum, { count, blind }) => sum + (mystery ? blind : count), 0);
  }

  forFill(fillId: string): readonly RatingCount[] {
    return summary(listRatingsByFillId(this.#database, fillId));
  }

  forBeverage(beverageId: string): readonly RatingCount[] {
    return summary(listRatingsByBeverageId(this.#database, beverageId));
  }

  clear(fillId: string, actor: { readonly sessionId?: string }): void {
    this.#database.withTransaction(() => {
      const count = countRatingsByFillId(this.#database, fillId);
      if (count === 0) return;
      deleteRatingsByFillId(this.#database, fillId);
      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: "admin",
        ...actor,
        entityType: "fill",
        entityId: fillId,
        details: { change: "ratings_cleared", count },
        occurredAt: this.#now().toISOString(),
      });
    });
  }

  /** The same Taps that have a Story; which of the reasons applies is nobody's business. */
  #publicFillId(tapId: string): string {
    try {
      const tap = this.#tapService.getTap(tapId);
      if (tap.enabled && !tap.isRetired && tap.activeAssignment !== null)
        return tap.activeAssignment.fillId;
    } catch (error) {
      if (!isApplicationError(error)) throw error;
    }
    throw new ApplicationError({
      category: "not_found",
      code: "rating.nothing_on_tap",
      clientMessage: "There is nothing to rate on this Tap.",
    });
  }
}
