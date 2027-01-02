import { createHash } from "node:crypto";
import {
  cleanText,
  sanitizeBatchToSourceProfile,
  sanitizeRecipeSnapshot,
  type SanitizedRecipeSnapshot,
  type SanitizedSourceProfile,
} from "../brewfather/sanitizer.ts";
import type { BrewingInputFormat } from "../../../shared/beverages/brewing-types.ts";
import { beerJsonRecipe, beerJsonRecipes, isBeerJson } from "./beerjson.ts";
import { beerXmlRecipe, beerXmlRecipes } from "./beerxml.ts";
import { invalidRecipeFile, oneRecipe } from "./problem.ts";
import { parseXml, XmlSyntaxError } from "./xml.ts";

/** Account marker on every offline (imported) detached snapshot. */
export const OFFLINE_RECIPE_ACCOUNT_ID = "offline-history";

/** Raw file text accepted from Admin. Only the sanitized snapshot (at most 256 KiB) is kept. */
export const MAX_RECIPE_FILE_BYTES = 5_242_880;

/** Recipes shown for one file. */
export const MAX_RECIPES_PER_FILE = 500;

export type RecipeFileFormat = Extract<
  BrewingInputFormat,
  "brewfather-export-v3" | "beerjson" | "beerxml-1"
>;

export const RECIPE_FILE_FORMAT_NAMES: Readonly<Record<RecipeFileFormat, string>> = {
  "brewfather-export-v3": "Brewfather",
  beerjson: "BeerJSON",
  "beerxml-1": "BeerXML",
};

export interface ParsedRecipeFile {
  readonly format: RecipeFileFormat;
  /** Content-derived, so re-importing the identical file is idempotent. */
  readonly sourceKey: string;
  readonly recipeJson: string;
}

const UNRECOGNISED =
  "Tapboard couldn't recognise this file. Use a Brewfather batch or recipe JSON export, a BeerJSON file or a BeerXML file.";

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return invalidRecipeFile("The file is not valid JSON.");
  }
}

interface RecipeSource {
  readonly recipe: Record<string, unknown>;
  readonly batch?: Record<string, unknown>;
}

/** Brewfather exports one batch or recipe as an object; a multi-item export is an array. */
function brewfather(value: unknown): RecipeSource | null {
  const item = object(value);
  const recipe = object(item?.recipe);
  if (item?._type === "batch" && recipe) return { recipe, batch: item };
  return item?._type === "recipe" ? { recipe: item } : null;
}

/** Every recipe in a file, each still to be read; throws when the file itself can't be. */
function openRecipeFile(text: string): {
  readonly format: RecipeFileFormat;
  readonly recipes: readonly (() => RecipeSource | null)[];
} {
  if (typeof text !== "string" || text.trim() === "")
    invalidRecipeFile("Paste or choose a recipe file first.");
  if (Buffer.byteLength(text, "utf8") > MAX_RECIPE_FILE_BYTES)
    invalidRecipeFile("The recipe file is larger than 5 MiB.");
  const body = text.replace(/^\ufeff/u, "").trimStart();
  if (body.startsWith("<")) {
    let root;
    try {
      root = parseXml(body);
    } catch (error) {
      if (!(error instanceof XmlSyntaxError)) throw error;
      return invalidRecipeFile(
        "The file is not well-formed XML. Files with a DOCTYPE or custom entities are not accepted.",
      );
    }
    return {
      format: "beerxml-1",
      recipes: beerXmlRecipes(root).map((element) => () => ({ recipe: beerXmlRecipe(element) })),
    };
  }
  if (!body.startsWith("{") && !body.startsWith("[")) return invalidRecipeFile(UNRECOGNISED);
  const document = parseJson(body);
  if (isBeerJson(document))
    return {
      format: "beerjson",
      recipes: beerJsonRecipes(document).map((value) => () => ({ recipe: beerJsonRecipe(value) })),
    };
  const items: readonly unknown[] = Array.isArray(document) ? document : [document];
  if (items.length > 0 && !items.some((item) => brewfather(item) !== null))
    return invalidRecipeFile(UNRECOGNISED);
  return {
    format: "brewfather-export-v3",
    recipes: items.map((item) => () => brewfather(item)),
  };
}

/** The cleaned copy Tapboard keeps: without the brewer's name or the recipe's own words. */
function snapshotOf(
  { recipe, batch }: RecipeSource,
  format: RecipeFileFormat,
): SanitizedRecipeSnapshot | null {
  return sanitizeRecipeSnapshot({ ...recipe, author: null, description: null }, batch, { format });
}

const TOO_MUCH_DATA = "This recipe has more data than Tapboard keeps (256 KiB after cleanup).";

export function parseRecipeFile(text: string): ParsedRecipeFile {
  const { format, recipes } = openRecipeFile(text);
  const source = oneRecipe(recipes)();
  if (source === null) return invalidRecipeFile(UNRECOGNISED);
  const snapshot = snapshotOf(source, format);
  if (snapshot === null) return invalidRecipeFile(TOO_MUCH_DATA);
  const digest = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
  return { format, sourceKey: `${format}:${digest}`, recipeJson: snapshot.recipeJson };
}

/** A recipe of a file, ready to become a beverage. */
export interface RecipeFileRecipe {
  readonly name: string;
  readonly profile: Pick<
    SanitizedSourceProfile,
    "beverageType" | "style" | "abv" | "ibu" | "og" | "fg" | "srm"
  >;
  readonly sourceKey: string;
  readonly recipeJson: string;
  readonly recipeFingerprint: string;
  /** The Brewfather batch this is an export of. */
  readonly sourceBatchId: string | null;
}

/** One entry of a file: a recipe, or why this one can't be used. */
export type RecipeFileEntry =
  | { readonly recipe: RecipeFileRecipe }
  | { readonly name: string | null; readonly problem: string };

function readEntry(read: () => RecipeSource | null, format: RecipeFileFormat): RecipeFileEntry {
  const source = read();
  if (source === null)
    return { name: null, problem: "This isn't a Brewfather batch or recipe export." };
  const { recipe, batch } = source;
  const name = cleanText(recipe.name, 160);
  if (name === null) return { name, problem: "This recipe has no name." };
  const snapshot = snapshotOf(source, format);
  const profile = sanitizeBatchToSourceProfile({ ...batch, recipe });
  if (snapshot === null || profile === null) return { name, problem: TOO_MUCH_DATA };
  const { beverageType, style, abv, ibu, og, fg, srm } = profile;
  return {
    recipe: {
      name,
      profile: { beverageType, style, abv, ibu, og, fg, srm },
      sourceKey: `${format}:${snapshot.recipeFingerprint.slice(0, 32)}`,
      recipeJson: snapshot.recipeJson,
      recipeFingerprint: snapshot.recipeFingerprint,
      sourceBatchId: cleanText(batch?._id, 256),
    },
  };
}

/** Everything in a file. One broken recipe doesn't stop the others. */
export function readRecipeFile(text: string): {
  readonly format: RecipeFileFormat;
  readonly entries: readonly RecipeFileEntry[];
} {
  const { format, recipes } = openRecipeFile(text);
  if (recipes.length === 0) invalidRecipeFile("This file has no recipe.");
  if (recipes.length > MAX_RECIPES_PER_FILE)
    invalidRecipeFile(
      `This file has ${recipes.length} recipes. Tapboard reads up to ${MAX_RECIPES_PER_FILE} at once, so export it in parts.`,
    );
  return { format, entries: recipes.map((read) => readEntry(read, format)) };
}
