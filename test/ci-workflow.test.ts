import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL("../.github/workflows/rebuild-guardrails.yml", import.meta.url),
  "utf8",
);

// The `main` ruleset requires these jobs on an up-to-date PR, so each must run on every pull
// request.
const requiredJobs = ["check", "e2e", "production-container"];

function topLevelBlock(name: string): string {
  const match = new RegExp(`^${name}:\\n((?:[ #].*\\n|\\n)*)`, "m").exec(workflow);
  assert.ok(match, `workflow has a top-level ${name}: block`);
  return match[1] ?? "";
}

void test("CI runs on pull requests", () => {
  const triggers = topLevelBlock("on")
    .split("\n")
    .map((line) => /^ {2}([a-z_]+):/.exec(line)?.[1])
    .filter((trigger) => trigger !== undefined);
  assert.ok(triggers.includes("pull_request"));
});

void test("every required job runs for every trigger", () => {
  const jobs = topLevelBlock("jobs");
  for (const job of requiredJobs) {
    const body = new RegExp(`^ {2}${job}:\\n((?: {4}.*\\n|\\n)*)`, "m").exec(jobs)?.[1];
    assert.ok(body !== undefined, `workflow defines the ${job} job`);
    assert.doesNotMatch(body, /^ {4}if:/m, `${job} has no job-level condition that could skip it`);
  }
});

const directory = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(directory).map((name) => ({
  name,
  text: readFileSync(new URL(name, directory), "utf8"),
}));

void test("workflows use pinned actions and no event that gives a pull request more rights", () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /pull_request_target|workflow_run/u, name);
    for (const [, action = ""] of text.matchAll(/uses: (\S+)/gu)) {
      assert.match(action, /@[0-9a-f]{40}$/u, `${name}: ${action}`);
    }
  }
});

void test("only the release workflow writes, and each right belongs to one job", () => {
  const release = workflows.find(({ name }) => name === "release.yml")!.text;
  assert.match(release, /^on:\n {2}workflow_dispatch:\n\npermissions: \{\}$/mu);
  const jobs = release.slice(release.indexOf("\njobs:\n")).split(/^ {2}(?=[a-z]+:$)/mu);
  const writes = jobs.flatMap((job) =>
    [...job.matchAll(/^ {6}([a-z-]+): write/gmu)].map(
      (match) => `${job.split(":")[0]} ${match[1]}`,
    ),
  );
  assert.deepEqual(writes, [
    "publish packages",
    "publish id-token",
    "publish attestations",
    "release contents",
  ]);
  assert.match(
    jobs.find((job) => job.startsWith("publish:"))!,
    /^ {4}environment: release$/mu,
  );
  for (const { name, text } of workflows) {
    if (name !== "release.yml" && name !== "dependabot-merge.yml") {
      assert.doesNotMatch(text, /: write/u, name);
    }
  }
});

void test("only Dependabot's own pull requests merge by themselves, and never a major version", () => {
  const merge = workflows.find(({ name }) => name === "dependabot-merge.yml")!.text;
  assert.match(merge, /^permissions: \{\}$/mu);
  assert.match(merge, /pull_request\.user\.login == 'dependabot\[bot\]'/u);
  assert.match(merge, /head\.repo\.full_name == github\.repository/u);
  assert.match(merge, /update-type != 'version-update:semver-major'/u);
  // Nothing from the pull request runs beside the token that may write.
  assert.doesNotMatch(merge, /actions\/checkout|npm /u);
  assert.match(merge, /gh pr merge --auto --squash/u);
  assert.match(merge, /== 'version-update:semver-major'[^]*gh pr merge --disable-auto/u);
  // A person reads every change to the workflows, the release among them.
  assert.match(merge, /!startsWith\(github\.head_ref, 'dependabot\/github_actions\/'\)/u);
});

void test("release scripts read values from the environment, never pasted into the shell", () => {
  const release = workflows.find(({ name }) => name === "release.yml")!.text;
  for (const [, script = ""] of release.matchAll(/ {8}run: (.*(?:\n {10}.*)*)/gu)) {
    assert.doesNotMatch(script, /\$\{\{/u);
  }
});

void test("the example runs the version of this checkout", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { version } = JSON.parse(read("package.json")) as { version: string };
  assert.ok(
    read("compose.production.example.yaml").includes(`:-ghcr.io/joe-cole1/tapboard:${version}}`),
  );
});
