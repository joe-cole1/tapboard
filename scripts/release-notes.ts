/**
 * Writes a release's notes from the titles of the commits on `main` since the release before it.
 * `node scripts/release-notes.ts` shows what the next release would say.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const REPOSITORY = "https://github.com/joe-cole1/tapboard";
const TITLE = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?: (?<text>.+)$/u;
const PULL = / \((#\d+)\)$/u;
const ACRONYMS = ["api", "mqtt", "ui"];

const SECTIONS = [
  "⚠️ Before you update",
  "✨ New",
  "🐛 Fixed",
  "⚡ Faster",
  "🔒 Security",
] as const;
const SECTION_OF_TYPE: Readonly<Record<string, (typeof SECTIONS)[number]>> = {
  feat: "✨ New",
  fix: "🐛 Fixed",
  perf: "⚡ Faster",
  security: "🔒 Security",
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function releaseNotes(titles: readonly string[], previous: string, next: string): string {
  const sections = new Map<string, string[]>(SECTIONS.map((name) => [name, []]));
  const quiet: string[] = [];
  const dependencies: string[] = [];
  for (const title of titles) {
    const { type, scope, breaking, text } = TITLE.exec(title)?.groups ?? {};
    // Text such as <details> would otherwise change the page around it.
    const safe = (value: string) => value.replaceAll("<", "&lt;");
    if (type === undefined || text === undefined) {
      quiet.push(safe(title));
      continue;
    }
    if (breaking === undefined && scope?.startsWith("deps") === true) {
      dependencies.push(PULL.exec(title)?.[1] ?? safe(text));
      continue;
    }
    const isSecurity = scope === "security" || type === "security";
    const section =
      breaking !== undefined
        ? SECTIONS[0]
        : isSecurity
          ? "🔒 Security"
          : Object.hasOwn(SECTION_OF_TYPE, type)
            ? SECTION_OF_TYPE[type]
            : undefined;
    const area = scope === undefined || isSecurity ? undefined : scope;
    const line =
      area === undefined
        ? safe(capitalize(text))
        : `**${safe(ACRONYMS.includes(area) ? area.toUpperCase() : capitalize(area))}:** ${safe(text)}`;
    (section === undefined ? quiet : sections.get(section)!).push(line);
  }
  if (dependencies.length > 0) quiet.push(`Dependency updates: ${dependencies.join(", ")}`);

  const list = (lines: readonly string[]) => lines.map((line) => `- ${line}`).join("\n");
  const parts = [...sections]
    .filter(([, lines]) => lines.length > 0)
    .map(([name, lines]) => `## ${name}\n\n${list(lines)}`);
  if (parts.length === 0) parts.push("Maintenance only: nothing changes in how Tapboard works.");
  if (quiet.length > 0) {
    parts.push(`<details>\n<summary>🔧 Under the hood</summary>\n\n${list(quiet)}\n\n</details>`);
  }
  parts.push(
    `[How to update](${REPOSITORY}/blob/${next}/docs/operations.md#update) · [All changes](${REPOSITORY}/compare/${previous}...${next})`,
  );
  return parts.join("\n\n");
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  // A full release also tells what its pre-releases already told.
  const skip = version.includes("-") ? [] : ["--exclude=v*-*"];
  const previous = git("describe", "--tags", "--abbrev=0", "--match=v[0-9]*", ...skip);
  const titles = git("log", "--first-parent", "--reverse", "--format=%s", `${previous}..HEAD`);
  process.stdout.write(
    `${releaseNotes(titles === "" ? [] : titles.split("\n"), previous, `v${version}`)}\n`,
  );
}
