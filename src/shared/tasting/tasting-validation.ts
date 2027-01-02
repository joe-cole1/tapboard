import { utf8ByteLength } from "../utf8.ts";
import { requireUuid, validationError } from "../validation.ts";
import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";
import { axes, otherAxes } from "./answers.ts";
import type { Choices, Opening } from "./types.ts";
export type Form = Readonly<Record<string, string>>;
export interface TastingError {
  field: "words" | "note" | "answers";
  message: string;
}
function invalid(): never {
  throw validationError("tasting", "Invalid tasting fields.");
}
export function tastingStop(v: string): Stop {
  return /^[0-4]$/.test(v) ? (Number(v) as Stop) : invalid();
}
export function tastingWord(key: string, value: string, vocabulary: readonly string[]): string {
  const word = key.slice(5);
  if (!key.startsWith("word_") || value !== "1" || !vocabulary.includes(word)) invalid();
  return word;
}
export function tastingWordError(words: readonly string[], none: boolean): TastingError | null {
  if (words.length > 3) return { field: "words", message: "Choose three at most." };
  if (none && words.length)
    return { field: "words", message: "Choose words or None of these, not both." };
  return null;
}
function list(v: string | undefined, allowed: readonly string[]) {
  if (v === undefined) invalid();
  const items = v ? v.split(",") : [];
  if (
    items.length > 3 ||
    new Set(items).size !== items.length ||
    items.some((w) => !allowed.includes(w))
  )
    invalid();
  return items;
}
export function revision(v: string | undefined) {
  if (!v || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString() !== v) invalid();
  return v;
}
export function parseForm(vocabulary: readonly string[], f: Form, beer: boolean, editId?: string) {
  const id = requireUuid(f.id, "id");
  const fillId = f.fill === "" ? null : requireUuid(f.fill, "fill");
  if (editId !== undefined ? editId !== id || f.hidden !== "0" : f.revision !== undefined)
    invalid();
  if (f.hidden !== "1" && f.hidden !== "0") invalid();
  if (f.public !== undefined && f.public !== "0" && f.public !== "1") invalid();
  const hidden = f.hidden === "1";
  if (f.hinted !== undefined && ((f.hinted !== "0" && f.hinted !== "1") || !hidden)) invalid();
  const styleCode = f.style || null;
  if (styleCode && (!beer || !/^[1-9][0-9]?[A-Z]$/.test(styleCode))) invalid();
  if (f.prefillId === undefined ? f.prefillRevision !== undefined : !!editId) invalid();
  const prefill =
    f.prefillId === undefined
      ? undefined
      : f.prefillId === "" && f.prefillRevision === ""
        ? null
        : { id: requireUuid(f.prefillId, "prefillId"), revision: revision(f.prefillRevision) };
  const folded = list(f.more ?? "", ["hopAroma", "roast", "tartness"]) as TastingAxis[];
  const top = list(f.top, vocabulary);
  const selectedWords =
    f.initial === "" ? null : f.initial === "none" ? [] : list(f.initial, vocabulary);
  const order = list(f.order, vocabulary);
  if ((hidden && (selectedWords || folded.length)) || (!beer && (top.length || folded.length)))
    invalid();
  const shown: Opening["shown"] = {},
    selected: Opening["selected"] = {},
    stops: Choices["stops"] = {};
  const cleared: TastingAxis[] = [];
  const fields = new Set([
    "_csrf",
    "id",
    "fill",
    "revision",
    "prefillId",
    "prefillRevision",
    "hidden",
    "hinted",
    "public",
    "style",
    // Forms opened before the six-bar layout still post this field.
    "more",
    "top",
    "initial",
    "order",
    "green",
    "note",
    "none",
    "tap",
  ]);
  for (const a of beer ? axes : otherAxes) {
    for (const [prefix, target] of [
      ["shown_", shown],
      ["initial_", selected],
      ["", stops],
    ] as const) {
      if (hidden && prefix === "shown_") continue;
      const k = prefix + a;
      fields.add(k);
      if (prefix === "" && f[k] === "clear") cleared.push(a);
      else if (f[k] !== undefined) target[a] = tastingStop(f[k]);
    }
    if (
      ((!beer || a === "tartness") && shown[a] !== undefined) ||
      (hidden && selected[a] !== undefined)
    )
      invalid();
  }
  const checked: string[] = [];
  for (const [key, value] of Object.entries(f)) {
    if (fields.has(key) || (hidden && key.startsWith("shown_"))) continue;
    checked.push(tastingWord(key, value, vocabulary));
  }
  const words = [
    ...order.filter((w) => checked.includes(w)),
    ...checked.filter((w) => !order.includes(w)),
  ];
  const none = f.none !== undefined,
    stillGreen = f.green !== undefined;
  if (
    (none && f.none !== "1") ||
    (stillGreen && (f.green !== "1" || !beer || (!editId && !hidden && (shown.hopAroma ?? 0) < 3)))
  )
    invalid();
  if (f.tap && !/^[1-9]\d{0,8}$/.test(f.tap)) invalid();
  const note = f.note?.trim() ? f.note : null;
  const error: TastingError | null =
    tastingWordError(words, none) ??
    (note && utf8ByteLength(note) > 2000
      ? { field: "note", message: "Keep your note within 2,000 bytes." }
      : null);
  return {
    id,
    fillId,
    revision: editId ? revision(f.revision) : null,
    prefill,
    note,
    stillGreen,
    isPublic: f.public === undefined ? undefined : f.public === "1",
    none,
    error,
    styleCode,
    opening: {
      shown,
      selected,
      hidden,
      top,
      selectedWords,
      ...(folded.length ? { folded } : {}),
      ...(f.hinted === "1"
        ? { hinted: true as const }
        : hidden && styleCode
          ? { styleGuided: true as const }
          : {}),
    },
    choices: { stops, words: words.length || none ? words : null, cleared },
  };
}
