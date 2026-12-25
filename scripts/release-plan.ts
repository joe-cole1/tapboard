/**
 * Decides whether the commit on `main` may become a release, and under which tags. The release
 * workflow runs this first. It only reads.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const REQUIRED_CHECKS = ["check", "e2e", "production-container"];
const GITHUB_ACTIONS_APP = 15_368;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/u;
export const IMAGE = "ghcr.io/joe-cole1/tapboard";

export interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly conclusion: string | null;
  readonly app: { readonly id: number } | null;
}

export interface ReleaseFacts {
  readonly ref: string;
  readonly commit: string;
  readonly version: string;
  readonly composeExample: string;
  /** Names of all tags and releases, such as v1.0.0. */
  readonly published: readonly string[];
  readonly commitTree: string;
  /** The merged pull request that made this commit. */
  readonly pull:
    | { readonly tree: string; readonly mergeCommit: string; readonly checks: readonly CheckRun[] }
    | undefined;
  readonly approvalRequired: boolean;
}

export interface ReleasePlan {
  readonly version: string;
  readonly prerelease: boolean;
  readonly tags: readonly string[];
}

function parse(version: string): (number | string)[] | undefined {
  const match = VERSION.exec(version);
  if (match === null) return undefined;
  const [, major, minor, patch, stage, count] = match;
  // A version without a stage comes after all of its pre-releases.
  return [Number(major), Number(minor), Number(patch), stage ?? "stable", Number(count ?? 0)];
}

/** Whether `left` is newer. The stage names sort in the right order as text. */
function isNewer(left: readonly (number | string)[], right: readonly (number | string)[]): boolean {
  const index = left.findIndex((part, at) => part !== right[at]);
  return index !== -1 && left[index]! > right[index]!;
}

function requirement(holds: boolean, message: string): asserts holds {
  if (!holds) throw new Error(message);
}

export function planRelease(facts: ReleaseFacts): ReleasePlan {
  const { version } = facts;
  requirement(facts.ref === "refs/heads/main", "Releases are made only from main.");
  const parts = parse(version);
  requirement(
    parts !== undefined,
    "The version in package.json must look like 1.2.3 or 1.2.3-beta.1.",
  );
  requirement(
    facts.composeExample.includes(`:-${IMAGE}:${version}}`),
    `compose.production.example.yaml must name ${IMAGE}:${version}.`,
  );
  for (const name of facts.published) {
    const other = name.startsWith("v") ? parse(name.slice(1)) : undefined;
    requirement(
      other === undefined || isNewer(parts, other),
      `${name} exists, so version ${version} is taken or too low. Raise it in package.json.`,
    );
  }
  requirement(
    facts.approvalRequired,
    'The "release" environment must require a reviewer and allow only selected branches (Settings, Environments).',
  );

  // Pull requests must be up to date with main, so a squash holds exactly the files that were
  // tested. A commit pushed straight to main has no such proof.
  requirement(
    facts.pull?.mergeCommit === facts.commit && facts.pull.tree === facts.commitTree,
    "This commit isn't the unchanged result of a merged pull request, so nothing proves its checks.",
  );
  const { checks } = facts.pull;
  for (const name of REQUIRED_CHECKS) {
    const latest = checks
      .filter((run) => run.name === name && run.app?.id === GITHUB_ACTIONS_APP)
      .sort((left, right) => right.id - left.id)[0];
    requirement(
      latest?.conclusion === "success",
      `The check "${name}" didn't pass on the pull request.`,
    );
  }

  const prerelease = parts[3] !== "stable";
  const [major, minor] = parts;
  return {
    version,
    prerelease,
    tags: prerelease ? [version] : [version, `${major}.${minor}`, `${major}`, "latest"],
  };
}

function required(name: string): string {
  const value = process.env[name];
  requirement(value !== undefined && value !== "", `${name} is not set.`);
  return value;
}

async function get(path: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(
    `https://api.github.com/repos/${required("GITHUB_REPOSITORY")}/${path}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${required("GITHUB_TOKEN")}`,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(20_000),
    },
  );
  requirement(
    response.ok || response.status === 404,
    `GitHub answered ${response.status} for ${path}.`,
  );
  return { status: response.status, body: response.ok ? await response.json() : undefined };
}

/** Every page of a list, so an old version can't hide on a later one. */
async function list<Item>(path: string): Promise<Item[]> {
  const items: Item[] = [];
  for (let page = 1; ; page += 1) {
    const { body } = await get(`${path}?per_page=100&page=${page}`);
    requirement(Array.isArray(body), `GitHub has no list at ${path}.`);
    items.push(...(body as Item[]));
    if (body.length < 100) return items;
  }
}

async function treeOf(commit: string): Promise<string> {
  const { body } = await get(`git/commits/${commit}`);
  const tree = (body as { tree?: { sha?: string } } | undefined)?.tree?.sha;
  requirement(tree !== undefined, "GitHub doesn't know the commit.");
  return tree;
}

async function mergedPull(commit: string): Promise<ReleaseFacts["pull"]> {
  const pulls = await list<{
    merged_at: string | null;
    merge_commit_sha: string | null;
    base: { ref: string };
    head: { sha: string };
  }>(`commits/${commit}/pulls`);
  const pull = pulls.find(
    ({ merged_at, merge_commit_sha, base }) =>
      merged_at !== null && merge_commit_sha === commit && base.ref === "main",
  );
  if (pull === undefined) return undefined;
  const { body } = await get(`commits/${pull.head.sha}/check-runs?per_page=100`);
  return {
    tree: await treeOf(pull.head.sha),
    mergeCommit: commit,
    checks: (body as { check_runs?: CheckRun[] } | undefined)?.check_runs ?? [],
  };
}

/** GitHub creates a missing environment without any protection, so its rules are checked here. */
async function approvalRequired(): Promise<boolean> {
  const { body } = await get("environments/release");
  const environment = body as
    | {
        protection_rules?: { type: string; reviewers?: unknown[] }[];
        deployment_branch_policy?: unknown;
      }
    | undefined;
  return (
    environment?.deployment_branch_policy != null &&
    environment.protection_rules?.some(
      ({ type, reviewers }) => type === "required_reviewers" && (reviewers?.length ?? 0) > 0,
    ) === true
  );
}

async function main(): Promise<void> {
  const commit = required("GITHUB_SHA");
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const [tags, releases, commitTree, pull, approval] = await Promise.all([
    list<{ name: string }>("tags"),
    list<{ tag_name: string }>("releases"),
    treeOf(commit),
    mergedPull(commit),
    approvalRequired(),
  ]);
  const plan = planRelease({
    ref: required("GITHUB_REF"),
    commit,
    version: (JSON.parse(read("package.json")) as { version: string }).version,
    composeExample: read("compose.production.example.yaml"),
    published: [...tags.map(({ name }) => name), ...releases.map(({ tag_name }) => tag_name)],
    commitTree,
    pull,
    approvalRequired: approval,
  });
  appendFileSync(
    required("GITHUB_OUTPUT"),
    `version=${plan.version}\nprerelease=${plan.prerelease}\ntags=${plan.tags.join(" ")}\n`,
  );
  process.stdout.write(`Version ${plan.version} may be released as: ${plan.tags.join(", ")}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Release check failed."}\n`);
    process.exitCode = 1;
  }
}
