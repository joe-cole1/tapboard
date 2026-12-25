import { randomUUID } from "node:crypto";
import type { DatabaseExecutor } from "../../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { listRecipeOwners, readBeverageLinkByBatch } from "../repository.ts";
import type { BeverageService } from "../service.ts";
import type { BeverageActorOptions } from "../types.ts";
import { readRecipeFile, type RecipeFileEntry, type RecipeFileFormat } from "./import.ts";

/** How long a file waits for the choice of recipes. */
const WAIT_MS = 15 * 60_000;

interface WaitingFile {
  readonly id: string;
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly format: RecipeFileFormat;
  readonly entries: readonly RecipeFileEntry[];
}

export type RecipeChoice = RecipeFileEntry & {
  /** Its place in the file, which the form posts. */
  readonly row: number;
  /** The beverage that already has this recipe or batch. */
  readonly addedAs: { readonly id: string; readonly name: string } | null;
  /** The same recipe came earlier in this file. */
  readonly repeated: boolean;
};

/**
 * Adds beverages from a recipe file in two steps: read the file, then choose. In between the
 * cleaned recipes wait in memory, one file at a time and only for the session that sent it, so
 * nothing half-finished is stored.
 */
export class RecipeLibraryService {
  readonly #database: DatabaseExecutor;
  readonly #beverages: BeverageService;
  readonly #now: () => Date;
  #waiting: WaitingFile | undefined;

  constructor(
    database: DatabaseExecutor,
    options: { readonly beverageService: BeverageService; readonly now?: () => Date },
  ) {
    this.#database = database;
    this.#beverages = options.beverageService;
    this.#now = options.now ?? (() => new Date());
  }

  /** Reads a file and keeps its recipes for a while; the ID leads to the list of them. */
  open(text: string, sessionId: string): string {
    const { format, entries } = readRecipeFile(text);
    const id = randomUUID();
    this.#waiting = {
      id,
      sessionId,
      expiresAt: this.#now().getTime() + WAIT_MS,
      format,
      entries,
    };
    return id;
  }

  /** The recipes of a waiting file, or undefined when it is gone or belongs to someone else. */
  list(
    id: string,
    sessionId: string,
  ): { readonly format: RecipeFileFormat; readonly choices: readonly RecipeChoice[] } | undefined {
    const file = this.#find(id, sessionId);
    if (file === undefined) return undefined;
    const owners = listRecipeOwners(this.#database);
    const seen = new Set<string>();
    return {
      format: file.format,
      choices: file.entries.map((entry, row) => {
        if ("problem" in entry) return { ...entry, row, addedAs: null, repeated: false };
        const { recipeFingerprint, sourceBatchId } = entry.recipe;
        const owner =
          (sourceBatchId === null
            ? undefined
            : readBeverageLinkByBatch(this.#database, sourceBatchId)?.beverageId) ??
          owners.get(recipeFingerprint);
        const repeated = seen.has(recipeFingerprint);
        seen.add(recipeFingerprint);
        return {
          ...entry,
          row,
          addedAs:
            owner === undefined
              ? null
              : {
                  id: owner,
                  name: this.#beverages.getBeverage(owner).effectivePresentation.name,
                },
          repeated,
        };
      }),
    };
  }

  /** Makes a beverage of each chosen recipe, all of them or none, and lets the file go. */
  add(
    id: string,
    sessionId: string,
    rows: readonly number[],
    actor: BeverageActorOptions = {},
  ): readonly string[] {
    const file = this.#find(id, sessionId);
    if (file === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.recipe_file_gone",
        clientMessage: "This file is no longer waiting. Choose it again.",
      });
    const recipes = [...new Set(rows)].map((row) => {
      const entry = file.entries[row];
      if (entry === undefined || "problem" in entry)
        throw new ApplicationError({
          category: "validation",
          code: "beverage.recipe_choice_invalid",
          clientMessage: "Choose recipes from the list.",
        });
      return entry.recipe;
    });
    if (recipes.length === 0)
      throw new ApplicationError({
        category: "validation",
        code: "beverage.recipe_choice_empty",
        clientMessage: "Choose at least one recipe to add.",
      });
    const added = this.#database.withTransaction(() =>
      recipes.map(({ name, profile, sourceKey, recipeJson }) => {
        const { beverage } = this.#beverages.createCustomBeverage({ name, ...profile }, actor);
        this.#beverages.attachOfflineRecipeSnapshot(beverage.id, { sourceKey, recipeJson }, actor);
        return beverage.id;
      }),
    );
    this.#waiting = undefined;
    return added;
  }

  #find(id: string, sessionId: string): WaitingFile | undefined {
    if (this.#waiting !== undefined && this.#waiting.expiresAt <= this.#now().getTime())
      this.#waiting = undefined;
    const file = this.#waiting;
    return file?.id === id && file.sessionId === sessionId ? file : undefined;
  }
}
