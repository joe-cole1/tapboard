import assert from "node:assert/strict";
import test from "node:test";

import { planRelease, type CheckRun, type ReleaseFacts } from "../scripts/release-plan.ts";

const run = (name: string, change: Partial<CheckRun> = {}): CheckRun => ({
  id: 1,
  name,
  conclusion: "success",
  app: { id: 15_368 },
  ...change,
});
const passed = ["check", "e2e", "production-container"].map((name) => run(name));

function facts(version = "1.2.3", change: Partial<ReleaseFacts> = {}): ReleaseFacts {
  return {
    ref: "refs/heads/main",
    commit: "main-commit",
    version,
    composeExample: `image: \${TAPBOARD_IMAGE:-ghcr.io/joe-cole1/tapboard:${version}}`,
    published: [],
    commitTree: "files",
    pull: { tree: "files", mergeCommit: "main-commit", checks: passed },
    approvalRequired: true,
    ...change,
  };
}

const pull = (change: Partial<NonNullable<ReleaseFacts["pull"]>>) => ({
  pull: { tree: "files", mergeCommit: "main-commit", checks: passed, ...change },
});

void test("a release gets its exact tag and the moving ones", () => {
  assert.deepEqual(planRelease(facts("1.2.3", { published: ["v1.2.2", "v1.2.3-rc.1", "note"] })), {
    version: "1.2.3",
    prerelease: false,
    tags: ["1.2.3", "1.2", "1", "latest"],
  });
});

void test("a pre-release gets only its exact tag", () => {
  assert.deepEqual(planRelease(facts("2.0.0-beta.2", { published: ["v1.9.0", "v2.0.0-beta.1"] })), {
    version: "2.0.0-beta.2",
    prerelease: true,
    tags: ["2.0.0-beta.2"],
  });
});

void test("a version that is taken or lower than a published one is refused", () => {
  for (const [version, published] of [
    ["1.2.3", "v1.2.3"],
    ["1.2.3", "v1.10.0"],
    ["1.2.3-rc.1", "v1.2.3"],
    ["1.2.3-beta.9", "v1.2.3-rc.1"],
    ["1.2.3-beta.9", "v1.2.3-beta.10"],
  ] as const) {
    assert.throws(() => planRelease(facts(version, { published: [published] })), /exists/u);
  }
});

void test("only a plain version is accepted", () => {
  for (const version of [
    "1.2",
    "v1.2.3",
    "01.2.3",
    "1.2.3-x",
    "1.2.3+4",
    "1.2.3 latest",
    "1.2.3\n",
  ])
    assert.throws(() => planRelease(facts(version)), /must look like/u);
});

void test("only a commit on main that a tested pull request made is released", () => {
  const refused: [Partial<ReleaseFacts>, RegExp][] = [
    [{ ref: "refs/heads/feature" }, /only from main/u],
    [{ pull: undefined }, /nothing proves/u],
    [pull({ tree: "other files" }), /nothing proves/u],
    [pull({ mergeCommit: "another-commit" }), /nothing proves/u],
    [pull({ checks: passed.slice(1) }), /"check" didn't pass/u],
    [pull({ checks: [...passed, run("e2e", { id: 2, conclusion: "failure" })] }), /"e2e"/u],
    [pull({ checks: [...passed, run("e2e", { id: 2, conclusion: null })] }), /"e2e"/u],
    // Another app can report a check with the same name.
    [
      pull({ checks: [...passed.slice(0, 2), run("production-container", { app: { id: 7 } })] }),
      /"production-container"/u,
    ],
  ];
  for (const [change, reason] of refused)
    assert.throws(() => planRelease(facts("1.2.3", change)), reason);
  const rerun = [run("e2e", { id: 0, conclusion: "failure" }), ...passed];
  assert.equal(planRelease(facts("1.2.3", pull({ checks: rerun }))).version, "1.2.3");
});

void test("a release needs an approval step and an example with its version", () => {
  assert.throws(() => planRelease(facts("1.2.3", { approvalRequired: false })), /reviewer/u);
  const composeExample = "image: ${TAPBOARD_IMAGE:-ghcr.io/joe-cole1/tapboard:1.2.30}";
  assert.throws(() => planRelease(facts("1.2.3", { composeExample })), /must name/u);
});
