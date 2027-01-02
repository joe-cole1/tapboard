import { actionKey } from "../shared/action-key.ts";
import { isFields, keys, read, remove, write, type Fields } from "../shared/drafts.ts";

/** The host's own scoresheets. Guests' drafts share the storage, but not these keys or dates. */
const SHEETS = /^(?:solo|host):/u;
const KEPT_MS = 30 * 86_400_000;

export interface SheetDraft {
  /** When it was last changed, in milliseconds. */
  at: number;
  values: Fields;
  submissionId: string;
  /** What was last sent as `submissionId`, in case the answer never came. Empty once changed. */
  sent?: string;
}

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

/** Saving or discarding a sheet also settles those from older revisions, or they would replace it. */
export function removeDraft(sheet: string, revision: number): void {
  for (let over = 0; over <= revision; over += 1) remove(`${sheet}:${over}`);
}

/** The save arrived after all, although its answer did not. `saves` has the stored submissions. */
const hasArrived = (draft: SheetDraft, saves: readonly string[]): boolean =>
  saves.includes(draft.submissionId) && isSent(draft.sent, draft.values);

/** What was typed over the latest revision, or else over the one nearest to it. */
function nearestDraft(sheet: string, revision: number, saves: readonly string[]) {
  for (let over = revision; over >= 0; over -= 1) {
    const draft = readDraft(`${sheet}:${over}`);
    if (draft) return { over, draft, isSaved: hasArrived(draft, saves) };
  }
  return undefined;
}

/** Whether `openDraft` would find something. It changes nothing, so an open sheet keeps its own. */
export function hasDraft(sheet: string, revision: number, saves: readonly string[]): boolean {
  return nearestDraft(sheet, revision, saves)?.isSaved === false;
}

/** The sheet to go on with. One from an older revision becomes a change to the latest one. */
export function openDraft(
  sheet: string,
  revision: number,
  saves: readonly string[],
): SheetDraft | undefined {
  const found = nearestDraft(sheet, revision, saves);
  if (found === undefined) return undefined;
  if (found.isSaved) {
    removeDraft(sheet, found.over);
    return undefined;
  }
  if (found.over === revision) return found.draft;
  remove(`${sheet}:${found.over}`);
  const draft = { at: found.draft.at, values: found.draft.values, submissionId: actionKey() };
  write(`${sheet}:${revision}`, draft);
  return draft;
}

export const sentAs = (revision: number, values: Fields): string =>
  `${revision}:${JSON.stringify(values)}`;

/** Whether these are the values that were sent, over whichever revision. */
export const isSent = (sent: string | undefined, values: Fields): boolean =>
  sent?.slice(sent.indexOf(":") + 1) === JSON.stringify(values);

const sheetKeys = (): string[] => keys().filter((key) => SHEETS.test(key));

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
