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

function jobBody(job: string): string {
  const jobs = topLevelBlock("jobs");
  const body = new RegExp(`^ {2}${job}:\\n((?: {4}.*\\n|\\n)*)`, "m").exec(jobs)?.[1];
  assert.ok(body !== undefined, `workflow defines the ${job} job`);
  return body;
}

// GitHub counts a skipped required job as passed. A job that needs others is skipped when one of
// them fails, unless it always runs. So these two do, and then look at every result themselves.
const gates: Readonly<Record<string, readonly string[]>> = {
  check: ["static", "unit-part"],
  e2e: ["e2e-part"],
};

void test("every required job runs for every trigger", () => {
  for (const job of requiredJobs) {
    const body = jobBody(job);
    const conditions = [...body.matchAll(/^ {4}if:.*$/gmu)].map(([line]) => line);
    const needs = /^ {4}needs:.*$/mu.exec(body)?.[0];
    const parts = gates[job];
    if (parts === undefined) {
      assert.deepEqual([conditions, needs], [[], undefined], `${job} can't be skipped`);
      continue;
    }
    assert.deepEqual(conditions, ["    if: always()"], `${job} always runs`);
    assert.equal(needs, `    needs: [${parts.join(", ")}]`);
    const results = parts.map((part) => `\${{ needs.${part}.result }}`).join(" ");
    const wanted = parts.map(() => "success").join(" ");
    assert.equal(
      body.slice(body.indexOf("    steps:\n")).trim(),
      `steps:\n      - name: Every part succeeded\n        run: test "${results}" = "${wanted}"`,
      `${job} fails unless every part succeeded`,
    );
    assert.doesNotMatch(body, /continue-on-error/u, job);
  }
});

void test("the parts of the required jobs leave nothing out and can't pass while failing", () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { scripts: Record<string, string> };
  assert.equal(scripts.check, "npm run check:static && npm run test");
  assert.equal(scripts.test, "node --test test/*.test.ts");
  const share = "${{ matrix.part }}/${{ strategy.job-total }}";
  for (const [part, command] of [
    ["static", "- run: npm run check:static\n"],
    ["unit-part", `- run: node --test --test-shard=${share} test/*.test.ts\n`],
    ["e2e-part", `run: npm run test:e2e -- --shard=${share}\n`],
  ] as const) {
    const body = jobBody(part);
    assert.doesNotMatch(body, /^ {4}(?:if|needs|continue-on-error):/mu, part);
    assert.ok(body.includes(command), `${part} runs ${command}`);
    if (part === "static") continue;
    // The parts are numbered from 1, without a gap.
    const numbers = /^ {8}part: \[([\d, ]+)\]$/mu.exec(body)?.[1]?.split(", ").map(Number) ?? [];
    assert.ok(numbers.length > 1, part);
    assert.deepEqual(
      numbers,
      [...numbers.keys()].map((index) => index + 1),
      part,
    );
    assert.match(body, /^ {6}fail-fast: false$/mu, part);
  }
  // Only the first browser run may fail without failing its part: the failed specs run again.
  const browser = jobBody("e2e-part");
  assert.equal([...browser.matchAll(/continue-on-error/gu)].length, 1);
  assert.match(
    browser,
    /name: Rerun failed browser tests once\n {8}if: steps\.browser-tests\.outcome == 'failure'\n {8}run: \|\n.*\n {10}npm run test:e2e -- --last-failed\n/u,
  );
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
