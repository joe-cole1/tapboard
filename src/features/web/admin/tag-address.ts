export const tapTag = (number: number): string => `/t/${number}`;
export const kegTag = (number: number): string => `/k/${number}`;

export const originOf = (canonicalOrigin: string | undefined): string =>
  (canonicalOrigin ?? "http://localhost:3000").replace(/\/+$/u, "");

/** What to write on a tag. */
export const tagAddress = (
  canonicalOrigin: string | undefined,
  kind: "tap" | "keg",
  number: number,
): string => `${originOf(canonicalOrigin)}${kind === "tap" ? tapTag(number) : kegTag(number)}`;
