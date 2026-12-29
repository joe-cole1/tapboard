import { validationError } from "../../shared/validation.ts";
import { CATALOGS, readDeclarations, type JudgingFormat } from "./catalog.ts";
import { SCORESHEETS, SERVING_FORMATS, textField } from "./scoring.ts";
import type { JudgingEntry } from "./types.ts";

export function formatForBeverage(type: string): JudgingFormat | undefined {
  if (type === "beer" || type === "mead" || type === "cider") return type;
  if (type === "perry") return "cider";
  return undefined;
}

export function readEntry(form: Readonly<Record<string, string>>): JudgingEntry {
  const format = form.format;
  if (format !== "beer" && format !== "mead" && format !== "cider")
    throw validationError("format", "Choose beer, mead or cider and perry.");
  const catalog = CATALOGS[format];
  const style = catalog.styles.find(({ id }) => id === form.styleId);
  if (!style) throw validationError("styleId", "Choose a judging style from the selected format.");
  const serving = SERVING_FORMATS.find((value) => value === form.serving);
  if (!serving) throw validationError("serving", "Choose a serving format.");
  return {
    format,
    edition: catalog.edition,
    definition: SCORESHEETS[format].revision,
    styleId: style.id,
    entryNumber: textField(form.entryNumber, "entryNumber", 40) || "Unknown",
    specialIngredients: textField(form.specialIngredients, "specialIngredients", 1000),
    serving,
    declarations: readDeclarations(style, form),
  };
}

export function entryView(entry: JudgingEntry, mystery = false) {
  const catalog = CATALOGS[entry.format];
  const style = catalog.styles.find(({ id }) => id === entry.styleId);
  return {
    format: entry.format,
    definition: entry.definition,
    serving: entry.serving,
    number: entry.entryNumber,
    edition: mystery ? null : catalog.title,
    style: !mystery && style ? { name: style.name, code: style.code, url: style.url } : null,
    ingredients: mystery ? "" : entry.specialIngredients,
    declarations: mystery
      ? []
      : (style?.declarations ?? []).flatMap(({ key, label }) => {
          const value = entry.declarations[key];
          return value ? [{ label, value }] : [];
        }),
  };
}
