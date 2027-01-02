/**
 * Unfinished scoresheets, guests' tasting answers and the judge's profile stay in this browser,
 * because they take long to fill in. ADR-0009 allows this for them only; every other form keeps
 * its text in memory.
 */
const PREFIX = "tapboard-judging:";
const PROFILE = "profile";

export type Fields = Record<string, string>;

/** What the browser refused to store, so it is newer than what is stored. It ends with the page. */
const memory = new Map<string, string>();

/** Whether what is written here will still be there after the page closes. */
export function isStored(): boolean {
  if (memory.size > 0) return false;
  try {
    localStorage.setItem(PREFIX + "test", "");
    localStorage.removeItem(PREFIX + "test");
    return true;
  } catch {
    return false;
  }
}

export function read(key: string): unknown {
  try {
    const text = memory.get(key) ?? localStorage.getItem(PREFIX + key) ?? "null";
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Whether it will still be there after the page closes. */
export function write(key: string, value: unknown): boolean {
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

export function remove(key: string): void {
  memory.delete(key);
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // Nothing was stored there.
  }
}

export function keys(): string[] {
  const found = new Set(memory.keys());
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX)) found.add(key.slice(PREFIX.length));
  } catch {
    // Only what this page keeps itself.
  }
  return Array.from(found);
}

export const isFields = (value: unknown): value is Fields =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((field) => typeof field === "string");

export function readProfile(): Fields {
  const profile = read(PROFILE);
  return isFields(profile) ? profile : {};
}

export function writeProfile(profile: Fields | null): void {
  if (profile === null) remove(PROFILE);
  else write(PROFILE, profile);
}
