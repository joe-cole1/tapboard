import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  extractUnitFailureDiagnostics,
  formatPlaywrightFailures,
  parseCliArgs,
  parsePlaywrightJsonReport,
  parseTapSummary,
  planE2eParts,
  planE2eRun,
  selectUnitTests,
  stripAnsi,
} from "../scripts/agent-check.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const agentCheckScript = join(repoRoot, "scripts/agent-check.sh");
const setupCloudEnvScript = join(repoRoot, "scripts/setup-cloud-env.sh");
const sessionStartHook = join(repoRoot, ".claude/hooks/session-start.sh");

void test("shell wrapper and cloud setup scripts pass bash syntax validation", () => {
  execFileSync("bash", ["-n", agentCheckScript]);
  execFileSync("bash", ["-n", setupCloudEnvScript]);
  execFileSync("bash", ["-n", sessionStartHook]);
});

void test("parseCliArgs handles 3-tier flags and rejects malformed inputs", () => {
  const defaults = parseCliArgs([]);
  assert.equal(defaults.preflight, false);
  assert.equal(defaults.fix, false);
  assert.equal(defaults.fullUnit, false);
  assert.equal(defaults.fullE2e, false);
  assert.deepEqual(defaults.explicitUnitFiles, []);
  assert.deepEqual(defaults.explicitE2eSpecs, []);

  const e2eArgs = parseCliArgs([
    "--e2e",
    "judging.spec.ts",
    "test/e2e/kegs-and-tags.spec.ts",
    "--skip-static",
  ]);
  assert.equal(e2eArgs.skipStatic, true);
  assert.deepEqual(e2eArgs.explicitE2eSpecs, [
    "test/e2e/judging.spec.ts",
    "test/e2e/kegs-and-tags.spec.ts",
  ]);

  const preflightArgs = parseCliArgs(["--preflight", "--fix", "--full-e2e", "--no-retry"]);
  assert.equal(preflightArgs.preflight, true);
  assert.equal(preflightArgs.fix, true);
  assert.equal(preflightArgs.fullE2e, true);
  assert.equal(preflightArgs.noRetry, true);

  assert.throws(() => parseCliArgs(["--unknown-flag"]), /Unknown option/);
  assert.throws(() => parseCliArgs(["--e2e"]), /at least one Playwright spec/);
  assert.throws(() => parseCliArgs(["--unit"]), /at least one test file/);
  assert.throws(() => parseCliArgs(["--timeout-ms", "100"]), />= 1000/);
});

void test("selectUnitTests targets direct and imported tests and falls back safely to full", () => {
  const allTests = [
    "test/architecture.test.ts",
    "test/kegs.test.ts",
    "test/fills.test.ts",
    "test/judging.test.ts",
  ];
  const importGraph = new Map<string, readonly string[]>([
    ["test/kegs.test.ts", ["src/features/kegs/service.ts"]],
    ["test/fills.test.ts", ["src/features/fills/service.ts", "src/features/kegs/service.ts"]],
    ["test/judging.test.ts", ["src/features/judging/service.ts"]],
  ]);

  // Direct + reverse-imported tests run for a feature edit
  const kegsEdit = selectUnitTests(["src/features/kegs/service.ts"], allTests, importGraph);
  assert.equal(kegsEdit.mode, "targeted");
  assert.deepEqual(kegsEdit.files, ["test/kegs.test.ts", "test/fills.test.ts"]);

  // Empty diff never runs 0 tests
  const emptyDiff = selectUnitTests([], allTests, importGraph);
  assert.equal(emptyDiff.mode, "full");
  assert.deepEqual(emptyDiff.files, allTests);

  // Unmapped docs-only diff never runs 0 tests
  const unmappedDiff = selectUnitTests(["README.md"], allTests, importGraph);
  assert.equal(unmappedDiff.mode, "full");
  assert.deepEqual(unmappedDiff.files, allTests);

  // Shared/config/schema edits force full suite even alongside a feature file
  for (const trigger of [
    "package.json",
    "vite.config.ts",
    "tsconfig.client.json",
    "src/application.ts",
    "src/infrastructure/database/migrations.ts",
    "src/shared/errors.ts",
    "test/fixtures/fake-broker.ts",
  ]) {
    const escalated = selectUnitTests(
      ["src/features/kegs/service.ts", trigger],
      allTests,
      importGraph,
    );
    assert.equal(escalated.mode, "full", `expected full fallback for ${trigger}`);
    assert.deepEqual(escalated.files, allTests);
  }
});

void test("every browser spec runs in parts that share nothing, and chosen specs in one", () => {
  const plan = { retryOnFailure: true, reason: "" };
  const specs = ["test/e2e/judging.spec.ts"];
  assert.deepEqual(
    planE2eParts({ ...plan, mode: "targeted", specs, maxFailures: 3 }, "/l", 4176, "out"),
    [{ suffix: "", args: ["--max-failures=3", ...specs], env: {} }],
  );

  const parts = planE2eParts({ ...plan, mode: "full", specs }, "/logs", 4176, "out");
  assert.deepEqual(
    parts.map(({ args }) => args),
    parts.map((_, index) => [`--shard=${index + 1}/${parts.length}`]),
  );
  assert.ok(parts.length > 1);
  // A server uses its port and the one two above it.
  const ports = parts.flatMap(({ env }) =>
    [0, 2].map((more) => String(Number(env.TAPBOARD_E2E_PORT) + more)),
  );
  const own = parts.flatMap(({ suffix, env }) => [
    suffix,
    env.TAPBOARD_E2E_DATABASE_PATH,
    env.TAPBOARD_E2E_OUTPUT_DIR,
  ]);
  for (const values of [ports, own]) assert.equal(new Set(values).size, values.length);
  // Two full runs at the same time each choose an output folder, and every part stays inside it.
  assert.deepEqual(
    parts.map(({ env }) => env.TAPBOARD_E2E_OUTPUT_DIR),
    parts.map((_, index) => `out/part-${index + 1}`),
  );
});

void test("planE2eRun implements 3-tier targeting, fail-fast, and auto-escalation", () => {
  const allSpecs = [
    "test/e2e/judging.spec.ts",
    "test/e2e/kegs-and-tags.spec.ts",
    "test/e2e/public-display.spec.ts",
  ];

  // Default iteration skips E2E
  const iteration = planE2eRun({
    preflight: false,
    fullE2e: false,
    explicitSpecs: [],
    changedFiles: ["client/admin/kegs.tsx"],
    allE2eSpecs: allSpecs,
  });
  assert.equal(iteration.mode, "skip");

  // Explicit --e2e iteration uses --max-failures=3 and no automatic retry
  const e2eIteration = planE2eRun({
    preflight: false,
    fullE2e: false,
    explicitSpecs: ["test/e2e/judging.spec.ts"],
    changedFiles: [],
    allE2eSpecs: allSpecs,
  });
  assert.equal(e2eIteration.mode, "targeted");
  assert.equal(e2eIteration.maxFailures, 3);
  assert.equal(e2eIteration.retryOnFailure, false);

  // Preflight with non-UI changes skips E2E cleanly
  const backendPreflight = planE2eRun({
    preflight: true,
    fullE2e: false,
    explicitSpecs: [],
    changedFiles: ["scripts/agent-check.ts", "docs/development.md"],
    allE2eSpecs: allSpecs,
  });
  assert.equal(backendPreflight.mode, "skip");

  // Preflight with targeted UI or Preact client change selects matching E2E spec and enables retry
  for (const uiFile of ["src/features/web/admin/kegs.ts", "client/admin/kegs.tsx"]) {
    const targetedPreflight = planE2eRun({
      preflight: true,
      fullE2e: false,
      explicitSpecs: [],
      changedFiles: [uiFile],
      allE2eSpecs: allSpecs,
    });
    assert.equal(targetedPreflight.mode, "targeted", `expected targeted E2E for ${uiFile}`);
    assert.deepEqual(targetedPreflight.specs, ["test/e2e/kegs-and-tags.spec.ts"]);
    assert.equal(targetedPreflight.maxFailures, undefined);
    assert.equal(targetedPreflight.retryOnFailure, true);
  }

  // Preflight with shared layout/CSS/auth/schema/deps/Vite/shared-client escalates to all specs
  for (const trigger of [
    "public/css/tokens.css",
    "client/shared/mount.tsx",
    "client/admin/main.tsx",
    "vite.config.ts",
    "src/features/auth/pin.ts",
    "src/infrastructure/database/migrations.ts",
    "package.json",
    "test/e2e/server.ts",
  ]) {
    const fullPreflight = planE2eRun({
      preflight: true,
      fullE2e: false,
      explicitSpecs: [],
      changedFiles: [trigger],
      allE2eSpecs: allSpecs,
    });
    assert.equal(fullPreflight.mode, "full", `expected full E2E for ${trigger}`);
    assert.deepEqual(fullPreflight.specs, allSpecs);
    assert.equal(fullPreflight.retryOnFailure, true);
  }
});

void test("parseTapSummary reads the final top-level counts and rejects incomplete TAP", () => {
  const tap = [
    "TAP version 13",
    "    # tests 2",
    "    # pass 2",
    "    # fail 0",
    "ok 1 - suite one",
    "not ok 2 - broken test",
    "1..2",
    "# tests 12",
    "# suites 2",
    "# pass 10",
    "# fail 1",
    "# cancelled 0",
    "# skipped 1",
    "# todo 0",
  ].join("\n");

  assert.deepEqual(parseTapSummary(tap), {
    tests: 12,
    pass: 10,
    fail: 1,
    skipped: 1,
    cancelled: 0,
    todo: 0,
  });
  assert.equal(parseTapSummary("TAP version 13\nok 1 - incomplete"), null);
});

void test("extractUnitFailureDiagnostics strips ANSI and extracts failing blocks cleanly", () => {
  const specOutput = [
    "\u001b[32m✔ passing test 1 (2ms)\u001b[0m",
    "\u001b[32m✔ passing test 2 (1ms)\u001b[0m",
    "\u001b[31m✖ failing tests:\u001b[0m",
    "",
    "test at test/example.test.ts:42:1",
    "\u001b[31m✖ rejects invalid payload (3.1ms)\u001b[0m",
    "  AssertionError [ERR_ASSERTION]: Expected 400, got 500",
    "      at TestContext.<anonymous> (test/example.test.ts:45:10)",
  ].join("\n");

  const extracted = extractUnitFailureDiagnostics(specOutput, "", 40, "/tmp/unit.spec.log");
  assert.doesNotMatch(extracted, /passing test 1/);
  assert.doesNotMatch(extracted, /\u001b\[/);
  assert.match(extracted, /test\/example\.test\.ts:42:1/);
  assert.match(extracted, /rejects invalid payload/);
  assert.match(extracted, /Expected 400, got 500/);

  // Falls back to stdio when crash happens before spec summary
  const crashOutput = extractUnitFailureDiagnostics("", "SyntaxError: Unexpected token }", 20);
  assert.match(crashOutput, /SyntaxError: Unexpected token/);
  assert.equal(stripAnsi("\u001b[31mhello\u001b[0m"), "hello");
});

void test("parsePlaywrightJsonReport extracts exact counts and actionable failure details", () => {
  const report = JSON.stringify({
    suites: [
      {
        title: "test/e2e/kegs-and-tags.spec.ts",
        specs: [
          {
            title: "creates a keg",
            file: "kegs-and-tags.spec.ts",
            line: 14,
            tests: [{ status: "expected", results: [] }],
          },
          {
            title: "edits keg tare weight",
            file: "kegs-and-tags.spec.ts",
            line: 48,
            tests: [
              {
                status: "unexpected",
                results: [
                  {
                    error: {
                      message: "\u001b[31mExpected text '4.2 kg', received '0 kg'\u001b[0m",
                    },
                    stdout: [{ text: "page console error: 500 Internal Server Error\n" }],
                    stderr: [],
                  },
                ],
              },
            ],
          },
          {
            title: "flaky check",
            file: "kegs-and-tags.spec.ts",
            line: 90,
            tests: [{ status: "flaky", results: [] }],
          },
        ],
      },
    ],
  });

  const summary = parsePlaywrightJsonReport(report);
  assert.ok(summary !== null);
  assert.equal(summary.total, 3);
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.flaky, 1);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.failures.length, 1);

  const formatted = formatPlaywrightFailures(summary.failures, 40, "/tmp/e2e.json");
  assert.match(formatted, /edits keg tare weight/);
  assert.match(formatted, /kegs-and-tags\.spec\.ts:48/);
  assert.match(formatted, /Expected text '4\.2 kg', received '0 kg'/);
  assert.match(formatted, /500 Internal Server Error/);
  assert.doesNotMatch(formatted, /\u001b\[/);

  assert.equal(parsePlaywrightJsonReport("{invalid"), null);
});

void test("scripts/agent-check.sh runs quietly, prints errors, and enforces timeouts", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "tapboard-agent-check-test-"));
  const passLogDir = join(sandbox, "pass-logs");
  const failLogDir = join(sandbox, "fail-logs");
  const timeoutLogDir = join(sandbox, "timeout-logs");
  try {
    const passingTestFile = join(sandbox, "passing.test.mjs");
    const passingSource = [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'test("checks first invariant", () => { assert.equal(1 + 1, 2); });',
      'test("checks second invariant", () => { assert.equal(2 + 2, 4); });',
      "",
    ].join("\n");
    writeFileSync(passingTestFile, passingSource);
    const passArgs = [
      agentCheckScript,
      "--skip-static",
      "--unit",
      passingTestFile,
      "--log-dir",
      passLogDir,
    ];
    const passRun = spawnSync("bash", passArgs, { cwd: repoRoot, encoding: "utf8" });
    assert.equal(passRun.status, 0, passRun.stdout + passRun.stderr);
    const outputLines = passRun.stdout.trim().split("\n");
    assert.ok(outputLines.length <= 15, `expected concise output, got ${outputLines.length} lines`);
    assert.match(passRun.stdout, /unit \(targeted: 1 file\)\s+PASS\s+\(2\/2 passed/);
    assert.match(passRun.stdout, /Result: PASS \(exit 0\)/);
    assert.ok(existsSync(join(passLogDir, "unit.spec.log")));
    assert.ok(existsSync(join(passLogDir, "unit.tap.log")));
    assert.ok(existsSync(join(passLogDir, "unit.stdio.log")));

    // Failing unit test must exit non-zero and surface test name + diff directly to stdout
    const failingTestFile = join(sandbox, "failing.test.mjs");
    const failingSource = [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'test("passes cleanly", () => { assert.equal(1, 1); });',
      'test("reports broken invariant", () => { assert.equal(2 + 2, 5); });',
      "",
    ].join("\n");
    writeFileSync(failingTestFile, failingSource);
    const failArgs = [
      agentCheckScript,
      "--skip-static",
      "--unit",
      failingTestFile,
      "--log-dir",
      failLogDir,
    ];
    const failRun = spawnSync("bash", failArgs, { cwd: repoRoot, encoding: "utf8" });
    assert.equal(failRun.status, 1, failRun.stdout + failRun.stderr);
    assert.match(failRun.stdout, /1\/2 passed, 1 failed/);
    assert.match(failRun.stdout, /reports broken invariant/);
    assert.match(failRun.stdout, /=== FAILURE:/);
    assert.doesNotMatch(failRun.stdout, /passes cleanly/);

    // Timed-out unit test must exit with standard timeout code 124
    const slowTestFile = join(sandbox, "slow.test.mjs");
    const slowSource = [
      'import test from "node:test";',
      'test("hangs past timeout", async () => {',
      "  await new Promise((r) => setTimeout(r, 10_000));",
      "});",
      "",
    ].join("\n");
    writeFileSync(slowTestFile, slowSource);
    const timeoutArgs = [
      agentCheckScript,
      "--skip-static",
      "--timeout-ms",
      "1000",
      "--unit",
      slowTestFile,
      "--log-dir",
      timeoutLogDir,
    ];
    const timeoutRun = spawnSync("bash", timeoutArgs, { cwd: repoRoot, encoding: "utf8" });
    assert.equal(timeoutRun.status, 124, timeoutRun.stdout + timeoutRun.stderr);
    assert.match(timeoutRun.stdout, /timed out/i);

    // Nonexistent unit test must fail fast with exit code 2 (never silently pass 0 tests)
    const missingArgs = [
      agentCheckScript,
      "--skip-static",
      "--unit",
      "test/does-not-exist-9999.test.ts",
    ];
    const missingRun = spawnSync("bash", missingArgs, { cwd: repoRoot, encoding: "utf8" });
    assert.equal(missingRun.status, 2);
    assert.match(missingRun.stderr, /unit test file not found/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

void test("scripts/setup-cloud-env.sh persists env idempotently and stamps npm ci", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "tapboard-cloud-setup-test-"));
  try {
    const fakeRepo = join(sandbox, "repo");
    const fakeHome = join(sandbox, "home");
    const fakeBin = join(sandbox, "bin");
    const claudeEnv = join(sandbox, "claude.env");
    const fakeChromium = join(sandbox, "chromium");
    const npmInvocations = join(sandbox, "npm-calls.log");

    mkdirSync(fakeRepo, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeRepo, "package-lock.json"), '{"lockfileVersion":3}\n');
    writeFileSync(fakeChromium, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeChromium, 0o755);

    // Stub node (reporting v24.1.0) and npm (recording invocations) so the test stays offline
    const fakeNodeScript = [
      "#!/bin/sh",
      'if [ "$1" = "-v" ]; then echo "v24.1.0"; exit 0; fi',
      'if [ "$1" = "-p" ]; then echo "24"; exit 0; fi',
      "exit 0",
      "",
    ].join("\n");
    writeFileSync(join(fakeBin, "node"), fakeNodeScript);
    chmodSync(join(fakeBin, "node"), 0o755);

    const fakeNpmScript = [
      "#!/bin/sh",
      `echo "$@" >> "${npmInvocations}"`,
      "mkdir -p node_modules",
      "exit 0",
      "",
    ].join("\n");
    writeFileSync(join(fakeBin, "npm"), fakeNpmScript);
    chmodSync(join(fakeBin, "npm"), 0o755);

    const env = {
      ...process.env,
      HOME: fakeHome,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      CLAUDE_PROJECT_DIR: fakeRepo,
      CLAUDE_ENV_FILE: claudeEnv,
      TAPBOARD_E2E_CHROMIUM_PATH: fakeChromium,
    };

    // First run installs dependencies and writes profile + CLAUDE_ENV_FILE blocks
    const first = spawnSync("bash", [setupCloudEnvScript], {
      cwd: fakeRepo,
      env,
      encoding: "utf8",
    });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.equal(readFileSync(npmInvocations, "utf8").trim().split("\n").length, 1);

    // Second run must skip npm ci (stamp matches) and must NOT duplicate managed blocks
    const second = spawnSync("bash", [setupCloudEnvScript], {
      cwd: fakeRepo,
      env,
      encoding: "utf8",
    });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.equal(readFileSync(npmInvocations, "utf8").trim().split("\n").length, 1);

    for (const filePath of [join(fakeHome, ".bashrc"), join(fakeHome, ".profile"), claudeEnv]) {
      const content = readFileSync(filePath, "utf8");
      const markers = content.match(/# >>> tapboard-cloud-env >>>/g) ?? [];
      assert.equal(markers.length, 1, `expected exactly one managed block in ${filePath}`);
      assert.match(content, new RegExp(`export PATH="${fakeBin}:\\$PATH"`));
      assert.match(content, new RegExp(`export TAPBOARD_E2E_CHROMIUM_PATH="${fakeChromium}"`));
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
