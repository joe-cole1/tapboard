import { actionKey } from "./session.ts";

/**
 * Unfinished BJCP scoresheets and the judge's profile stay in this browser, because a sheet takes
 * long to fill in. ADR-0009 allows this for them only; every other form keeps its text in memory.
 */
const PREFIX = "tapboard-judging:";
/** Guests' pages (`judging.js`) keep the profile under the same key. */
const PROFILE = "profile";
const SHEETS = /^(?:solo|host):/u;
const KEPT_MS = 30 * 86_400_000;

export type Fields = Record<string, string>;

export interface SheetDraft {
  /** When it was last changed, in milliseconds. */
  at: number;
  values: Fields;
  submissionId: string;
  /** What was last sent as `submissionId`, in case the answer never came. */
  sent?: string;
}

/** For a browser that refuses storage. It lasts until the page closes. */
const memory = new Map<string, string>();

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) ?? memory.get(key) ?? "null") as unknown;
  } catch {
    return null;
  }
}

/** Whether it will still be there after the page closes. */
function write(key: string, value: unknown): boolean {
  const text = JSON.stringify(value);
  try {
    localStorage.setItem(PREFIX + key, text);
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, text);
    return false;
  }
}

function remove(key: string): void {
  memory.delete(key);
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // Nothing was stored there.
  }
}

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((field) => typeof field === "string");

export function readDraft(key: string): SheetDraft | undefined {
  const draft = read(key) as Partial<SheetDraft> | null;
  // Before this version a sheet was its fields alone, without a date. Its 30 days start now.
  if (isFields(draft)) {
    const dated = {
      at: Date.now(),
      values: draft,
      submissionId: draft.submissionId ?? actionKey(),
    };
    write(key, dated);
    return dated;
  }
  if (draft === null || typeof draft.at !== "number" || !isFields(draft.values)) return undefined;
  if (typeof draft.submissionId !== "string" || Date.now() - draft.at > KEPT_MS) return undefined;
  return draft as SheetDraft;
}

export const writeDraft = (key: string, draft: SheetDraft): boolean => write(key, draft);
export const removeDraft = remove;

export function readProfile(): Fields {
  const profile = read(PROFILE);
  return isFields(profile) ? profile : {};
}

export function writeProfile(profile: Fields | null): void {
  if (profile === null) remove(PROFILE);
  else write(PROFILE, profile);
}

/** The save arrived after all, although its answer did not. `saves` has the stored submissions. */
const hasArrived = (draft: SheetDraft, over: number, saves: readonly string[]): boolean =>
  saves.includes(draft.submissionId) && draft.sent === sentAs(over, draft.values);

/** Whether `openDraft` would find something. It changes nothing, so an open sheet keeps its own. */
export function hasDraft(sheet: string, revision: number, saves: readonly string[]): boolean {
  for (let over = 0; over <= revision; over += 1) {
    const found = readDraft(`${sheet}:${over}`);
    if (found && !hasArrived(found, over, saves)) return true;
  }
  return false;
}

/** What was typed over a revision, whether or not it is the latest one by now. */
export function openDraft(
  sheet: string,
  revision: number,
  saves: readonly string[],
): SheetDraft | undefined {
  let draft: SheetDraft | undefined;
  for (let older = 0; older <= revision; older += 1) {
    const key = `${sheet}:${older}`;
    const found = readDraft(key);
    if (older === revision) return found ?? draft;
    if (found === undefined) continue;
    remove(key);
    if (hasArrived(found, older, saves)) continue;
    draft = { at: found.at, values: found.values, submissionId: actionKey() };
    write(`${sheet}:${revision}`, draft);
  }
  return draft;
}

export const sentAs = (revision: number, values: Fields): string =>
  JSON.stringify([revision, values]);

function sheetKeys(): string[] {
  const keys = new Set(memory.keys());
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX)) keys.add(key.slice(PREFIX.length));
  } catch {
    // Only what this page keeps itself.
  }
  return Array.from(keys).filter((key) => SHEETS.test(key));
}

export function dropOldSheets(): void {
  for (const key of sheetKeys()) if (readDraft(key) === undefined) remove(key);
}

export interface UnfinishedSheet {
  id: string;
  at: number;
  values: Fields;
}

/** The solo sheets that were started here and never saved, newest first. */
export function unfinishedSheets(): UnfinishedSheet[] {
  return sheetKeys()
    .flatMap((key) => {
      const [kind, id, revision] = key.split(":");
      const draft = kind === "solo" && revision === "0" ? readDraft(key) : undefined;
      return draft ? [{ id: id!, at: draft.at, values: draft.values }] : [];
    })
    .sort((left, right) => right.at - left.at);
}
