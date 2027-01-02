import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type { TastingAxis } from "../../shared/story/flavor/recipe-flavor.ts";
import type { Tasting, AxisAnswer, TastingGuidance } from "../../shared/tasting/types.ts";

type Parent = Omit<Tasting, "words" | "axes" | "stillGreen" | "isPublic"> & {
  green: number;
  isPublic: number;
  kegNumber: number | null;
};
const columns = `SELECT t.id,t.beverage_id AS beverageId,t.fill_id AS fillId,t.tasted_at AS tastedAt,t.updated_at AS updatedAt,
t.still_green AS green,t.is_public AS isPublic,t.note,t.words_answer AS wordsAnswer,k.keg_number AS kegNumber
FROM beverage_tastings t LEFT JOIN fills f ON f.id=t.fill_id LEFT JOIN kegs k ON k.id=f.keg_id`;
const latest = " ORDER BY t.tasted_at DESC,t.rowid DESC";

type CalibrationTasting = Pick<Tasting, "tastedAt" | "stillGreen" | "axes">;
type CalibrationRow = {
  beverageId: string;
  id: string;
  tastedAt: string;
  green: number;
} & (
  ({ axis: TastingAxis; styleGuided: number } & Omit<AxisAnswer, "styleGuided">) | { axis: null }
);

export class TastingRepository {
  readonly #db: DatabaseExecutor;
  constructor(db: DatabaseExecutor) {
    this.#db = db;
  }
  #load(row: Parent) {
    const { green, isPublic, ...parent } = row;
    const axes: Tasting["axes"] = {};
    for (const { axis, styleGuided, ...answer } of this.#db
      .prepare<
        [string],
        Omit<AxisAnswer, "styleGuided"> & { axis: TastingAxis; styleGuided: number }
      >(
        `SELECT axis, stop, answer, recipe_stop AS recipeStop, style_guided AS styleGuided
         FROM beverage_tasting_axes WHERE tasting_id=?`,
      )
      .all(row.id))
      axes[axis] = styleGuided ? { ...answer, styleGuided: true } : answer;
    const words = this.#db
      .prepare<[string], { word: string }>(
        "SELECT word FROM beverage_tasting_words WHERE tasting_id=? ORDER BY position",
      )
      .all(row.id)
      .map((x) => x.word);
    return { ...parent, stillGreen: green === 1, isPublic: isPublic === 1, axes, words };
  }
  get(id: string) {
    const row = this.#db.prepare<[string], Parent>(columns + " WHERE t.id=?").get(id);
    return row && this.#load(row);
  }
  latest(beverageId: string, publicOnly = false) {
    const row = this.#db
      .prepare<[string], Parent>(
        columns +
          " WHERE t.beverage_id=?" +
          (publicOnly ? " AND t.is_public=1" : "") +
          latest +
          " LIMIT 1",
      )
      .get(beverageId);
    return row && this.#load(row);
  }
  history(beverageId: string) {
    return this.#db
      .prepare<[string], Pick<Parent, "id" | "updatedAt" | "tastedAt" | "kegNumber" | "isPublic">>(
        "SELECT t.id,t.updated_at AS updatedAt,t.tasted_at AS tastedAt,k.keg_number AS kegNumber,t.is_public AS isPublic FROM beverage_tastings t LEFT JOIN fills f ON f.id=t.fill_id LEFT JOIN kegs k ON k.id=f.keg_id WHERE t.beverage_id=?" +
          latest,
      )
      .all(beverageId);
  }
  guidanceDefaults(): TastingGuidance {
    const row = this.#db
      .prepare<[], { show_recipe: number; show_style: number; is_public: number }>(
        "SELECT show_recipe, show_style, is_public FROM tasting_settings WHERE id=1",
      )
      .get()!;
    return {
      showRecipe: row.show_recipe === 1,
      showStyle: row.show_style === 1,
      isPublic: row.is_public === 1,
    };
  }
  updateGuidanceDefaults(defaults: TastingGuidance) {
    this.#db
      .prepare("UPDATE tasting_settings SET show_recipe=?, show_style=?, is_public=? WHERE id=1")
      .run(Number(defaults.showRecipe), Number(defaults.showStyle), Number(defaults.isPublic));
  }
  styleOverride(beverageId: string) {
    return (
      this.#db
        .prepare<[string], { style_code: string }>(
          "SELECT style_code FROM beverage_tasting_styles WHERE beverage_id=?",
        )
        .get(beverageId)?.style_code ?? null
    );
  }
  setStyleOverride(beverageId: string, code: string | null, now: string) {
    // The Beverage's own pages show this choice, so it moves the Beverage's revision.
    this.#db.prepare("UPDATE beverages SET updated_at=? WHERE id=?").run(now, beverageId);
    if (code === null) {
      this.#db.prepare("DELETE FROM beverage_tasting_styles WHERE beverage_id=?").run(beverageId);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO beverage_tasting_styles (beverage_id, style_code) VALUES (?, ?)
      ON CONFLICT(beverage_id) DO UPDATE SET style_code=excluded.style_code`,
      )
      .run(beverageId, code);
  }
  calibrationHistory(): ReadonlyMap<string, readonly CalibrationTasting[]> {
    const rows = this.#db
      .prepare<[], CalibrationRow>(
        `SELECT t.beverage_id AS beverageId, t.id, t.tasted_at AS tastedAt, t.still_green AS green,
              a.axis, a.answer, a.stop, a.recipe_stop AS recipeStop, a.style_guided AS styleGuided
       FROM beverage_tastings t LEFT JOIN beverage_tasting_axes a
         ON a.tasting_id = t.id AND a.axis IN ('bitterness', 'body', 'finish', 'hopAroma', 'roast')
       WHERE t.still_green = 0 OR NOT EXISTS (SELECT 1 FROM tasting_parties p WHERE p.tasting_id = t.id)
       ORDER BY t.beverage_id, t.tasted_at, t.rowid`,
      )
      .all();
    const byBeverage = new Map<string, CalibrationTasting[]>();
    let previousId: string | undefined;
    let tasting: CalibrationTasting | undefined;
    for (const row of rows) {
      if (previousId !== row.id) {
        let history = byBeverage.get(row.beverageId);
        if (!history) {
          history = [];
          byBeverage.set(row.beverageId, history);
        }
        tasting = { tastedAt: row.tastedAt, stillGreen: row.green === 1, axes: {} };
        history.push(tasting);
        previousId = row.id;
      }
      if (row.axis !== null) {
        tasting!.axes[row.axis] = {
          answer: row.answer,
          stop: row.stop,
          recipeStop: row.recipeStop,
          ...(row.styleGuided ? { styleGuided: true } : {}),
        };
      }
    }
    return byBeverage;
  }

  count() {
    return this.#db.prepare<[], { n: number }>("SELECT count(*) AS n FROM beverage_tastings").get()!
      .n;
  }
  status(a: { beverageId: string; fillId: string; assignedAt: string }) {
    const row = this.#db
      .prepare<[string, string, string], { anyTaste: number; tasted: number | null }>(
        "SELECT count(*) AS anyTaste,max(fill_id=? OR (fill_id IS NULL AND tasted_at>?)) AS tasted FROM beverage_tastings WHERE beverage_id=?",
      )
      .get(a.fillId, a.assignedAt, a.beverageId)!;
    return { any: row.anyTaste > 0, tasted: row.tasted === 1 };
  }
  exists(id: string) {
    return !!this.#db.prepare("SELECT 1 FROM beverages WHERE id=?").get(id);
  }
  owner(id: string) {
    return this.#db
      .prepare<[string], { beverage_id: string }>("SELECT beverage_id FROM fills WHERE id=?")
      .get(id)?.beverage_id;
  }
  remove(id: string) {
    this.#db.prepare("DELETE FROM beverage_tastings WHERE id=?").run(id);
  }
  write(t: Tasting, previous?: Tasting) {
    const db = this.#db;
    if (previous)
      db.prepare(
        "UPDATE beverage_tastings SET updated_at=?,note=?,still_green=?,words_answer=? WHERE id=?",
      ).run(t.updatedAt, t.note, Number(t.stillGreen), t.wordsAnswer, t.id);
    else
      db.prepare(
        "INSERT INTO beverage_tastings(id,beverage_id,fill_id,tasted_at,updated_at,still_green,note,words_answer,is_public) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        t.id,
        t.beverageId,
        t.fillId,
        t.tastedAt,
        t.updatedAt,
        Number(t.stillGreen),
        t.note,
        t.wordsAnswer,
        Number(t.isPublic),
      );
    for (const axis of Object.keys(previous?.axes ?? {}) as TastingAxis[]) {
      if (!t.axes[axis])
        db.prepare("DELETE FROM beverage_tasting_axes WHERE tasting_id=? AND axis=?").run(
          t.id,
          axis,
        );
    }
    for (const [axis, row] of Object.entries(t.axes)) {
      if (previous?.axes[axis as TastingAxis] === row) continue;
      db.prepare(
        `INSERT INTO beverage_tasting_axes(tasting_id,axis,stop,answer,recipe_stop,style_guided)
         VALUES(?,?,?,?,?,?) ON CONFLICT(tasting_id,axis) DO UPDATE SET
         stop=excluded.stop, answer=excluded.answer, recipe_stop=excluded.recipe_stop,
         style_guided=excluded.style_guided`,
      ).run(t.id, axis, row.stop, row.answer, row.recipeStop, Number(row.styleGuided === true));
    }
    if (previous?.words !== t.words) {
      if (previous) db.prepare("DELETE FROM beverage_tasting_words WHERE tasting_id=?").run(t.id);
      t.words.forEach((word, i) =>
        db
          .prepare("INSERT INTO beverage_tasting_words(tasting_id,position,word) VALUES(?,?,?)")
          .run(t.id, i + 1, word),
      );
    }
  }
}

export function tastingCount(db: DatabaseExecutor, id: string) {
  return db
    .prepare<[string], { n: number }>(
      "SELECT count(*) AS n FROM beverage_tastings WHERE beverage_id=?",
    )
    .get(id)!.n;
}
