import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { Rating } from "./types.ts";

export interface RatingRow {
  readonly rating: Rating;
  readonly blind: 0 | 1;
  readonly count: number;
}

export function addRating(
  database: DatabaseExecutor,
  fillId: string,
  rating: Rating,
  blind: boolean,
): void {
  database
    .prepare<[string, number, Rating]>(
      `INSERT INTO fill_ratings (fill_id, blind, rating, count) VALUES (?, ?, ?, 1)
       ON CONFLICT (fill_id, blind, rating) DO UPDATE SET count = count + 1`,
    )
    .run(fillId, blind ? 1 : 0, rating);
}

export function listRatingsByFillId(database: DatabaseExecutor, fillId: string): RatingRow[] {
  return database
    .prepare<[string], RatingRow>("SELECT rating, blind, count FROM fill_ratings WHERE fill_id = ?")
    .all(fillId);
}

/** Over every keg this beverage was ever in. */
export function listRatingsByBeverageId(
  database: DatabaseExecutor,
  beverageId: string,
): RatingRow[] {
  return database
    .prepare<[string], RatingRow>(
      `SELECT ratings.rating, ratings.blind, SUM(ratings.count) AS count
       FROM fill_ratings AS ratings JOIN fills ON fills.id = ratings.fill_id
       WHERE fills.beverage_id = ?
       GROUP BY ratings.rating, ratings.blind`,
    )
    .all(beverageId);
}

export function countRatingsByFillId(database: DatabaseExecutor, fillId: string): number {
  return listRatingsByFillId(database, fillId).reduce((sum, { count }) => sum + count, 0);
}

export function deleteRatingsByFillId(database: DatabaseExecutor, fillId: string): void {
  database.prepare<[string]>("DELETE FROM fill_ratings WHERE fill_id = ?").run(fillId);
}
