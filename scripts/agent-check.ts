import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ParsedArgs {
  readonly help: boolean;
  readonly preflight: boolean;
  readonly fix: boolean;
  readonly fullUnit: boolean;
  readonly fullE2e: boolean;
  readonly skipStatic: boolean;
  readonly noRetry: boolean;
  readonly explicitUnitFiles: readonly string[];
  readonly explicitE2eSpecs: readonly string[];
  readonly logDir?: string;
  readonly staticTimeoutMs: number;
  readonly unitTimeoutMs: number;
  readonly e2eTimeoutMs: number;
}

export interface UnitSelection {
  readonly mode: "targeted" | "full";
  readonly files: readonly string[];
  readonly reason: string;
}

export interface E2ePlan {
  readonly mode: "skip" | "targeted" | "full";
  readonly specs: readonly string[];
  readonly maxFailures?: number;
  readonly retryOnFailure: boolean;
  readonly reason: string;
}

export interface TapSummary {
  readonly tests: number;
  readonly pass: number;
  readonly fail: number;
  readonly skipped: number;
  readonly cancelled: number;
  readonly todo: number;
}

export interface PlaywrightFailure {
  readonly title: string;
  readonly location: string;
  readonly errorMessage: string;
  readonly consoleOutput: string;
}

export interface PlaywrightSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly flaky: number;
  readonly skipped: number;
  readonly failures: readonly PlaywrightFailure[];
}

interface CommandResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly output: string;
}

interface StepReport {
  readonly name: string;
  readonly status: "PASS" | "FAIL" | "SKIP";
  readonly detail: string;
  readonly exitCode: number;
  readonly logPath?: string;
  readonly diagnostics?: string;
}

const DEFAULT_STATIC_TIMEOUT_MS = 180_000;
const DEFAULT_UNIT_TIMEOUT_MS = 300_000;
const DEFAULT_E2E_TIMEOUT_MS = 900_000;
const MAX_DIAGNOSTIC_LINES = 75;

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function formatSeconds(ms: number): string {
  return `${(ms / 1_000).toFixed(1)}s`;
}

function normalizeRepoPath(rawPath: string): string {
  return rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
}

function normalizeE2eSpecPath(rawPath: string): string {
  const normalized = normalizeRepoPath(rawPath);
  if (normalized.startsWith("test/e2e/")) return normalized;
  return `test/e2e/${normalized}`;
}

export function parseCliArgs(argv: readonly string[]): ParsedArgs {
  let help = false;
  let preflight = false;
  let fix = false;
  let fullUnit = false;
  let fullE2e = false;
  let skipStatic = false;
  let noRetry = false;
  let logDir: string | undefined;
  let staticTimeoutMs = DEFAULT_STATIC_TIMEOUT_MS;
  let unitTimeoutMs = DEFAULT_UNIT_TIMEOUT_MS;
  let e2eTimeoutMs = DEFAULT_E2E_TIMEOUT_MS;
  const explicitUnitFiles: string[] = [];
  const explicitE2eSpecs: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--preflight") {
      preflight = true;
    } else if (arg === "--fix") {
      fix = true;
    } else if (arg === "--full") {
      fullUnit = true;
    } else if (arg === "--full-e2e") {
      fullE2e = true;
    } else if (arg === "--skip-static") {
      skipStatic = true;
    } else if (arg === "--no-retry") {
      noRetry = true;
    } else if (arg === "--log-dir") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("--log-dir requires a directory path.");
      }
      logDir = next;
      index += 1;
    } else if (arg === "--timeout-ms") {
      const next = argv[index + 1];
      const parsed = next === undefined ? Number.NaN : Number.parseInt(next, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1_000) {
        throw new Error("--timeout-ms requires an integer >= 1000.");
      }
      staticTimeoutMs = parsed;
      unitTimeoutMs = parsed;
      e2eTimeoutMs = parsed;
      index += 1;
    } else if (arg === "--unit") {
      let consumed = 0;
      while (index + 1 < argv.length && !argv[index + 1]!.startsWith("-")) {
        index += 1;
        explicitUnitFiles.push(normalizeRepoPath(argv[index]!));
        consumed += 1;
      }
      if (consumed === 0) {
        throw new Error("--unit requires at least one test file path.");
      }
    } else if (arg === "--e2e") {
      let consumed = 0;
      while (index + 1 < argv.length && !argv[index + 1]!.startsWith("-")) {
        index += 1;
        explicitE2eSpecs.push(normalizeE2eSpecPath(argv[index]!));
        consumed += 1;
      }
      if (consumed === 0) {
        throw new Error("--e2e requires at least one Playwright spec path.");
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (arg.endsWith(".spec.ts")) {
      explicitE2eSpecs.push(normalizeE2eSpecPath(arg));
    } else {
      explicitUnitFiles.push(normalizeRepoPath(arg));
    }
  }

  return {
    help,
    preflight,
    fix,
    fullUnit,
    fullE2e,
    skipStatic,
    noRetry,
    explicitUnitFiles,
    explicitE2eSpecs,
    ...(logDir === undefined ? {} : { logDir }),
    staticTimeoutMs,
    unitTimeoutMs,
    e2eTimeoutMs,
  };
}

const FULL_UNIT_TRIGGER_PATHS = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "tsconfig.base.json",
  "tsconfig.client.json",
  "tsconfig.server.json",
  "tsconfig.shared.json",
  "vite.config.ts",
  ".oxlintrc.json",
  "src/application.ts",
  "src/config.ts",
  "src/main.ts",
]);

function isFullUnitTrigger(file: string): boolean {
  if (FULL_UNIT_TRIGGER_PATHS.has(file)) return true;
  return (
    file.startsWith("src/infrastructure/") ||
    file.startsWith("src/shared/") ||
    file.startsWith("test/fixtures/")
  );
}

const FEATURE_TEST_TOKENS: Readonly<Record<string, readonly string[]>> = {
  beverages: ["beverage", "beverages", "brewfather", "recipe"],
  taps: ["tap-", "taps"],
  "tap-wars": ["tap-wars"],
  fills: ["fill-", "fills"],
  kegs: ["keg-", "kegs"],
  story: ["story", "flavor"],
  telemetry: ["telemetry", "pour", "flow", "detector"],
  signals: ["signal", "polling", "webhook", "mqtt", "home-assistant"],
  outbound: ["outbound", "live-state"],
  outbox: ["outbox"],
  "tasting-parties": ["tasting", "party", "parties"],
  "machine-keys": ["machine-key", "machine-keys", "read-api"],
  "read-api": ["read-api", "public-api"],
  web: ["-web.test.ts", "admin-", "public-", "dashboard-", "display-"],
};

function stemsForChangedFile(file: string): readonly string[] {
  const stems = new Set<string>();
  const featureMatch = /^src\/features\/([^/]+)\/(.+)$/.exec(file);
  if (featureMatch !== null) {
    const feature = featureMatch[1]!;
    const rest = featureMatch[2]!;
    stems.add(feature);
    if (feature.endsWith("s") && feature.length > 3) {
      stems.add(feature.slice(0, -1));
    }
    const mapped = FEATURE_TEST_TOKENS[feature];
    if (mapped !== undefined) {
      for (const token of mapped) stems.add(token);
    }
    if (rest.includes("flavor")) stems.add("flavor");
    if (rest.includes("brewfather")) stems.add("brewfather");
    const fileStem = basename(rest).replace(/\.[^.]+$/, "");
    if (
      fileStem.length >= 4 &&
      !["index", "types", "service", "repository", "routes"].includes(fileStem)
    ) {
      stems.add(fileStem);
    }
  } else if (file.startsWith("public/")) {
    stems.add("-web.test.ts");
    const fileStem = basename(file).replace(/\.[^.]+$/, "");
    if (fileStem.length >= 4) stems.add(fileStem);
  } else if (file === "scripts/check-architecture.sh") {
    stems.add("architecture.test.ts");
  } else if (file === "scripts/check-css.ts") {
    stems.add("css-check.test.ts");
  } else if (file.startsWith("scripts/agent-check")) {
    stems.add("agent-check.test.ts");
  } else if (file.startsWith("scripts/release-")) {
    stems.add("release");
  } else if (file.startsWith("scripts/flavor-")) {
    stems.add("flavor");
  } else if (file.startsWith(".github/workflows/")) {
    stems.add("ci-workflow.test.ts");
  }
  return [...stems];
}

export function selectUnitTests(
  changedFiles: readonly string[],
  allUnitTests: readonly string[],
  importGraph: ReadonlyMap<string, readonly string[]>,
): UnitSelection {
  if (allUnitTests.length === 0) {
    throw new Error("No unit test files found under test/*.test.ts.");
  }

  const normalizedChanged = changedFiles.map(normalizeRepoPath).filter((entry) => entry.length > 0);
  if (normalizedChanged.length === 0) {
    return { mode: "full", files: allUnitTests, reason: "no changed files detected" };
  }

  for (const file of normalizedChanged) {
    if (isFullUnitTrigger(file)) {
      return {
        mode: "full",
        files: allUnitTests,
        reason: `shared/config/schema file changed (${file})`,
      };
    }
  }

  const allUnitSet = new Set(allUnitTests);
  const matched = new Set<string>();
  const changedFeatureDirs = new Set<string>();

  for (const file of normalizedChanged) {
    if (allUnitSet.has(file)) {
      matched.add(file);
    }

    const featureMatch = /^(src\/features\/[^/]+)\//.exec(file);
    if (featureMatch !== null) {
      changedFeatureDirs.add(featureMatch[1]!);
    }

    const stems = stemsForChangedFile(file);
    for (const candidate of allUnitTests) {
      const name = basename(candidate);
      if (stems.some((stem) => name.includes(stem))) {
        matched.add(candidate);
      }
    }
  }

  for (const [testFile, imports] of importGraph.entries()) {
    if (!allUnitSet.has(testFile)) continue;
    for (const imported of imports) {
      if (
        normalizedChanged.includes(imported) ||
        [...changedFeatureDirs].some((dir) => imported.startsWith(`${dir}/`))
      ) {
        matched.add(testFile);
        break;
      }
    }
  }

  if (matched.size === 0) {
    return { mode: "full", files: allUnitTests, reason: "no direct test match" };
  }

  const selected = allUnitTests.filter((testFile) => matched.has(testFile));
  return {
    mode: "targeted",
    files: selected,
    reason: `matched ${selected.length} of ${allUnitTests.length} unit test files from git diff`,
  };
}

const FULL_E2E_TRIGGER_PATHS = new Set([
  "package.json",
  "package-lock.json",
  "playwright.config.ts",
  "tsconfig.base.json",
  "tsconfig.client.json",
  "tsconfig.server.json",
  "tsconfig.shared.json",
  "vite.config.ts",
  "client/admin/main.tsx",
  "client/public/main.tsx",
  "src/application.ts",
  "src/config.ts",
  "src/main.ts",
  "src/features/web/routes.ts",
  "src/features/web/contracts.ts",
  "src/features/web/authentication-routes.ts",
  "src/features/web/public-routes.ts",
  "test/e2e/server.ts",
  "test/e2e/helpers.ts",
  "test/e2e/run.ts",
  "test/e2e/display-server.ts",
]);

function isFullE2eTrigger(file: string): boolean {
  if (FULL_E2E_TRIGGER_PATHS.has(file)) return true;
  return (
    file.startsWith("client/shared/") ||
    file.startsWith("public/css/") ||
    file.startsWith("src/features/auth/") ||
    file.startsWith("src/infrastructure/")
  );
}

function isUiOrRouteChange(file: string): boolean {
  return (
    file.startsWith("client/") ||
    file.startsWith("public/") ||
    file.startsWith("src/features/web/") ||
    /^src\/features\/[^/]+\/routes\.ts$/.test(file) ||
    /^test\/e2e\/.*\.spec\.ts$/.test(file)
  );
}

function stemsForE2e(file: string): readonly string[] {
  const stems = new Set<string>();
  const base = basename(file).replace(/\.[^.]+$/, "");
  if (base.length >= 4 && !["index", "routes", "types", "helpers", "layout"].includes(base)) {
    stems.add(base);
    for (const part of base.split("-")) {
      if (
        part.length >= 4 &&
        !["admin", "public", "page", "pages", "view", "routes"].includes(part)
      ) {
        stems.add(part);
      }
    }
  }
  const featureMatch = /^src\/features\/([^/]+)\//.exec(file);
  if (featureMatch !== null) {
    const feature = featureMatch[1]!;
    stems.add(feature);
    if (feature.endsWith("s") && feature.length > 3) {
      stems.add(feature.slice(0, -1));
    }
  }
  return [...stems];
}

export function planE2eRun(options: {
  readonly preflight: boolean;
  readonly fullE2e: boolean;
  readonly explicitSpecs: readonly string[];
  readonly changedFiles: readonly string[];
  readonly allE2eSpecs: readonly string[];
}): E2ePlan {
  const { preflight, fullE2e, explicitSpecs, allE2eSpecs } = options;
  const normalizedChanged = options.changedFiles
    .map(normalizeRepoPath)
    .filter((entry) => entry.length > 0);

  if (fullE2e) {
    return {
      mode: "full",
      specs: allE2eSpecs,
      retryOnFailure: preflight,
      reason: "--full-e2e requested",
    };
  }

  if (explicitSpecs.length > 0) {
    const suffix = explicitSpecs.length === 1 ? "" : "s";
    return {
      mode: "targeted",
      specs: explicitSpecs,
      ...(preflight ? {} : { maxFailures: 3 }),
      retryOnFailure: preflight,
      reason: `explicit --e2e (${explicitSpecs.length} spec${suffix})`,
    };
  }

  if (!preflight) {
    return {
      mode: "skip",
      specs: [],
      retryOnFailure: false,
      reason: "iteration mode (pass --e2e <spec...> or --preflight)",
    };
  }

  for (const file of normalizedChanged) {
    if (isFullE2eTrigger(file)) {
      return {
        mode: "full",
        specs: allE2eSpecs,
        retryOnFailure: true,
        reason: `shared layout/routing/auth/schema/deps changed (${file})`,
      };
    }
  }

  const uiChanges = normalizedChanged.filter(isUiOrRouteChange);
  if (uiChanges.length === 0) {
    return {
      mode: "skip",
      specs: [],
      retryOnFailure: false,
      reason: "no UI/route/schema/dep changes (use --full-e2e to force)",
    };
  }

  const allSpecSet = new Set(allE2eSpecs);
  const matched = new Set<string>();
  for (const file of uiChanges) {
    if (allSpecSet.has(file)) {
      matched.add(file);
    }
    const stems = stemsForE2e(file);
    for (const spec of allE2eSpecs) {
      const name = basename(spec);
      if (stems.some((stem) => name.includes(stem))) {
        matched.add(spec);
      }
    }
  }

  if (matched.size === 0) {
    return {
      mode: "full",
      specs: allE2eSpecs,
      retryOnFailure: true,
      reason: "UI/route changes did not map to specific E2E specs",
    };
  }

  const selected = allE2eSpecs.filter((spec) => matched.has(spec));
  return {
    mode: "targeted",
    specs: selected,
    retryOnFailure: true,
    reason: `matched ${selected.length} of ${allE2eSpecs.length} E2E specs from git diff`,
  };
}

/** How many parts a run of every browser spec is split into. CI uses as many. */
const E2E_PARTS = 3;

export interface E2ePart {
  /** Goes behind the step's name and its log files; empty when there is one part. */
  readonly suffix: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The Playwright runs of a plan. All specs run in parts at the same time, each with a server,
 * database and output folder of its own. Chosen specs run in one.
 */
export function planE2eParts(
  plan: E2ePlan,
  logDir: string,
  basePort: number,
  outputRoot: string,
): readonly E2ePart[] {
  const args = plan.maxFailures === undefined ? [] : [`--max-failures=${plan.maxFailures}`];
  if (plan.mode !== "full") return [{ suffix: "", args: [...args, ...plan.specs], env: {} }];
  return Array.from({ length: E2E_PARTS }, (_, index) => {
    const part = index + 1;
    return {
      suffix: `-part-${part}`,
      args: [...args, `--shard=${part}/${E2E_PARTS}`],
      env: {
        // A fixture server uses its port and the one two above it.
        TAPBOARD_E2E_PORT: String(basePort + index * 10),
        TAPBOARD_E2E_DATABASE_PATH: join(logDir, `e2e-part-${part}.sqlite3`),
        TAPBOARD_E2E_OUTPUT_DIR: join(outputRoot, `part-${part}`),
      },
    };
  });
}

export function parseTapSummary(tapText: string): TapSummary | null {
  const lines = tapText.split(/\r?\n/);
  let tests: number | undefined;
  let pass: number | undefined;
  let fail: number | undefined;
  let skipped = 0;
  let cancelled = 0;
  let todo = 0;

  for (const line of lines) {
    const match = /^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$/.exec(line.trim());
    if (match === null) continue;
    const key = match[1]!;
    const value = Number.parseInt(match[2]!, 10);
    if (key === "tests") tests = value;
    else if (key === "pass") pass = value;
    else if (key === "fail") fail = value;
    else if (key === "skipped") skipped = value;
    else if (key === "cancelled") cancelled = value;
    else if (key === "todo") todo = value;
  }

  if (tests === undefined || pass === undefined || fail === undefined) {
    return null;
  }
  return { tests, pass, fail, skipped, cancelled, todo };
}

function capLines(lines: readonly string[], maxLines: number, logPath?: string): string {
  if (lines.length <= maxLines) {
    return lines.join("\n").trimEnd();
  }
  const head = lines.slice(0, maxLines);
  const remaining = lines.length - maxLines;
  const suffix =
    logPath === undefined
      ? `... (${remaining} more lines truncated)`
      : `... (${remaining} more lines; see ${logPath})`;
  return [...head, suffix].join("\n");
}

export function extractUnitFailureDiagnostics(
  specText: string,
  stdioText: string,
  maxLines = MAX_DIAGNOSTIC_LINES,
  logPath?: string,
): string {
  const cleanSpec = stripAnsi(specText).trim();
  const cleanStdio = stripAnsi(stdioText).trim();

  if (cleanSpec.length > 0) {
    const specLines = cleanSpec.split(/\r?\n/);
    const failingIndex = specLines.findIndex((line) => /failing tests:/i.test(line));
    if (failingIndex >= 0) {
      return capLines(specLines.slice(failingIndex), maxLines, logPath);
    }

    const failLines: string[] = [];
    for (let index = 0; index < specLines.length; index += 1) {
      const line = specLines[index]!;
      if (line.includes("✖") || /^\s*(not ok|Error|AssertionError|TypeError)/.test(line)) {
        const end = Math.min(specLines.length, index + 12);
        for (let cursor = index; cursor < end; cursor += 1) {
          failLines.push(specLines[cursor]!);
        }
        index = end - 1;
      }
    }
    if (failLines.length > 0) {
      return capLines(failLines, maxLines, logPath);
    }
  }

  const fallback = cleanStdio.length > 0 ? cleanStdio : cleanSpec;
  if (fallback.length === 0) {
    return "No diagnostic output captured.";
  }
  const fallbackLines = fallback.split(/\r?\n/);
  if (fallbackLines.length > maxLines) {
    const tail = fallbackLines.slice(-maxLines);
    return capLines(
      [`... (showing last ${maxLines} of ${fallbackLines.length} lines)`, ...tail],
      maxLines + 1,
      logPath,
    );
  }
  return fallbackLines.join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readOutputEntries(value: unknown): string {
  if (!isUnknownArray(value)) return "";
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      parts.push(item);
    } else if (isRecord(item) && typeof item.text === "string") {
      parts.push(item.text);
    }
  }
  return stripAnsi(parts.join("")).trim();
}

export function parsePlaywrightJsonReport(jsonText: string): PlaywrightSummary | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isUnknownArray(parsed.suites)) {
    return null;
  }

  let total = 0;
  let passed = 0;
  let failed = 0;
  let flaky = 0;
  let skipped = 0;
  const failures: PlaywrightFailure[] = [];

  const visitSuite = (suite: unknown, titles: readonly string[]): void => {
    if (!isRecord(suite)) return;
    const suiteTitle = readString(suite.title).trim();
    const nextTitles = suiteTitle.length > 0 ? [...titles, suiteTitle] : titles;

    if (isUnknownArray(suite.specs)) {
      for (const spec of suite.specs) {
        if (!isRecord(spec)) continue;
        const specTitle = readString(spec.title).trim();
        const specFile = readString(spec.file);
        const specLine = typeof spec.line === "number" ? spec.line : undefined;
        const fullTitle = [...nextTitles, specTitle].filter((part) => part.length > 0).join(" > ");
        const location =
          specFile.length > 0
            ? specLine === undefined
              ? specFile
              : `${specFile}:${specLine}`
            : "(unknown location)";

        if (!isUnknownArray(spec.tests)) continue;
        for (const testEntry of spec.tests) {
          if (!isRecord(testEntry)) continue;
          total += 1;
          const status = readString(testEntry.status);
          if (status === "expected") {
            passed += 1;
          } else if (status === "flaky") {
            flaky += 1;
          } else if (status === "skipped") {
            skipped += 1;
          } else {
            failed += 1;
            const results = isUnknownArray(testEntry.results) ? testEntry.results : [];
            const lastResult = results.length > 0 ? results[results.length - 1] : undefined;
            let errorMessage = "";
            let consoleOutput = "";
            if (isRecord(lastResult)) {
              const errorObj = isRecord(lastResult.error) ? lastResult.error : undefined;
              const message = errorObj === undefined ? "" : readString(errorObj.message);
              const stack = errorObj === undefined ? "" : readString(errorObj.stack);
              errorMessage = stripAnsi(stack.length > 0 ? stack : message).trim();
              const stdout = readOutputEntries(lastResult.stdout);
              const stderr = readOutputEntries(lastResult.stderr);
              consoleOutput = [stdout, stderr].filter((chunk) => chunk.length > 0).join("\n");
            }
            failures.push({
              title: fullTitle.length > 0 ? fullTitle : "(unnamed spec)",
              location,
              errorMessage:
                errorMessage.length > 0 ? errorMessage : `Test failed with status "${status}".`,
              consoleOutput,
            });
          }
        }
      }
    }

    if (isUnknownArray(suite.suites)) {
      for (const child of suite.suites) {
        visitSuite(child, nextTitles);
      }
    }
  };

  for (const suite of parsed.suites) {
    visitSuite(suite, []);
  }

  return { total, passed, failed, flaky, skipped, failures };
}

export function formatPlaywrightFailures(
  failures: readonly PlaywrightFailure[],
  maxLines = 80,
  logPath?: string,
): string {
  const lines: string[] = [];
  for (const failure of failures) {
    lines.push(`FAIL: ${failure.title} (${failure.location})`);
    for (const line of failure.errorMessage.split(/\r?\n/).slice(0, 20)) {
      lines.push(`  ${line}`);
    }
    if (failure.consoleOutput.length > 0) {
      lines.push("  [console/stdio]");
      for (const line of failure.consoleOutput.split(/\r?\n/).slice(0, 10)) {
        lines.push(`    ${line}`);
      }
    }
  }
  return capLines(lines, maxLines, logPath);
}

function runCommand(
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
  },
): Promise<CommandResult> {
  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const chunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));

    let killTimer: NodeJS.Timeout | undefined;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
        }
      }, 3_000);
    }, options.timeoutMs);

    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      resolvePromise({
        exitCode: timedOut ? 124 : exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        output: Buffer.concat(chunks).toString("utf8"),
      });
    };

    child.once("error", (error) => {
      chunks.push(Buffer.from(`${error.message}\n`, "utf8"));
      finish(1);
    });
    child.once("close", (code) => {
      finish(code ?? 1);
    });
  });
}

function listFiles(dir: string, suffix: string, repoRoot: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(suffix))
    .sort()
    .map((entry) => normalizeRepoPath(relative(repoRoot, join(dir, entry))));
}

function buildTestImportGraph(
  repoRoot: string,
  unitTestFiles: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const graph = new Map<string, readonly string[]>();
  const importPattern = /(?:from|import)\s*(?:\(\s*)?["'](\.\.?\/[^"']+)["']/g;

  for (const testFile of unitTestFiles) {
    const absPath = join(repoRoot, testFile);
    let source: string;
    try {
      source = readFileSync(absPath, "utf8");
    } catch {
      continue;
    }
    const imports = new Set<string>();
    const baseDir = resolve(absPath, "..");
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      const resolved = normalizeRepoPath(relative(repoRoot, resolve(baseDir, specifier)));
      if (!resolved.startsWith("..")) {
        imports.add(resolved);
      }
    }
    graph.set(testFile, [...imports]);
  }
  return graph;
}

function resolveBaseSha(repoRoot: string): string {
  const refs = ["origin/refactor/preact-admin", "refactor/preact-admin", "origin/main", "main"];
  for (const ref of refs) {
    const baseRef = spawnSync("git", ["merge-base", ref, "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (baseRef.status === 0) {
      const sha = baseRef.stdout.trim();
      if (sha.length > 0) return sha;
    }
  }
  return "";
}

function detectChangedFiles(repoRoot: string): readonly string[] {
  const changed = new Set<string>();
  const addLines = (stdout: string): void => {
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) changed.add(normalizeRepoPath(trimmed));
    }
  };

  // Unstaged + staged changes against HEAD
  const worktreeDiff = spawnSync("git", ["diff", "--name-only", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (worktreeDiff.status === 0) addLines(worktreeDiff.stdout);

  // Untracked non-ignored files
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (untracked.status === 0) addLines(untracked.stdout);

  // Branch commits ahead of origin/main (or main) so committed work is still covered
  const baseSha = resolveBaseSha(repoRoot);
  if (baseSha.length > 0) {
    const branchDiff = spawnSync("git", ["diff", "--name-only", `${baseSha}...HEAD`], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (branchDiff.status === 0) addLines(branchDiff.stdout);
  }

  return [...changed].sort();
}

function formatStaticFailure(output: string, timedOut: boolean, logPath: string): string {
  const clean = stripAnsi(output).trim();
  const lines = clean.length > 0 ? clean.split(/\r?\n/) : [];
  if (timedOut) {
    lines.unshift("Command timed out before completing.");
  }
  if (lines.length === 0) {
    return `Command failed with no output. See ${logPath}`;
  }
  return capLines(lines, MAX_DIAGNOSTIC_LINES, logPath);
}

function printUsage(): void {
  process.stdout.write(
    [
      "Usage: bash scripts/agent-check.sh [options] [test-files...]",
      "",
      "Tiers:",
      "  (default)             Fast static gates + git-diff targeted unit tests (falls back to full).",
      "  --e2e <spec...>       Static gates + unit tests + specified Playwright specs (--max-failures=3).",
      "  --preflight           All static gates + whitespace + all unit tests + relevant E2E (with 1 retry).",
      "  --preflight --full-e2e  Same as --preflight, forcing all Playwright specs (three parts at once).",
      "",
      "Options:",
      "  --fix                 Run `npm run format` (Prettier --write) before checking.",
      "  --full                Run all unit tests under test/*.test.ts.",
      "  --unit <file...>      Run specific unit test file(s).",
      "  --skip-static         Skip format/lint/typecheck/architecture/css gates (marked SKIP).",
      "  --no-retry            Disable internal --last-failed Playwright retry in --preflight.",
      "  --timeout-ms <ms>     Override per-step timeout in milliseconds.",
      "  --log-dir <dir>       Write logs into a specific directory.",
      "  -h, --help            Show this help.",
      "",
    ].join("\n"),
  );
}

async function runFormatFix(
  repoRoot: string,
  logDir: string,
  timeoutMs: number,
): Promise<StepReport> {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const logPath = join(logDir, "format-fix.log");
  const result = await runCommand(npmBin, ["run", "format"], { cwd: repoRoot, timeoutMs });
  writeFileSync(logPath, result.output, "utf8");
  if (result.exitCode === 0) {
    return {
      name: "format:fix",
      status: "PASS",
      detail: formatSeconds(result.durationMs),
      exitCode: 0,
      logPath,
    };
  }
  return {
    name: "format:fix",
    status: "FAIL",
    detail: result.timedOut
      ? `TIMEOUT (${formatSeconds(result.durationMs)})`
      : `exit ${result.exitCode}, ${formatSeconds(result.durationMs)}`,
    exitCode: result.exitCode,
    logPath,
    diagnostics: formatStaticFailure(result.output, result.timedOut, logPath),
  };
}

async function runWhitespaceCheck(
  repoRoot: string,
  logDir: string,
  timeoutMs: number,
): Promise<StepReport> {
  const logPath = join(logDir, "whitespace.log");
  const baseSha = resolveBaseSha(repoRoot);
  const gitArgs = baseSha.length > 0 ? ["diff", "--check", baseSha] : ["diff", "--check"];
  const result = await runCommand("git", gitArgs, { cwd: repoRoot, timeoutMs });
  writeFileSync(logPath, result.output, "utf8");
  if (result.exitCode === 0) {
    return {
      name: "whitespace",
      status: "PASS",
      detail: formatSeconds(result.durationMs),
      exitCode: 0,
      logPath,
    };
  }
  return {
    name: "whitespace",
    status: "FAIL",
    detail: `exit ${result.exitCode}, ${formatSeconds(result.durationMs)}`,
    exitCode: result.exitCode,
    logPath,
    diagnostics: formatStaticFailure(result.output, result.timedOut, logPath),
  };
}

async function runStaticGates(
  repoRoot: string,
  logDir: string,
  preflight: boolean,
  timeoutMs: number,
): Promise<readonly StepReport[]> {
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const gates: readonly {
    readonly name: string;
    readonly cmd: string;
    readonly args: readonly string[];
    readonly logFile: string;
  }[] = [
    { name: "format:check", cmd: npmBin, args: ["run", "format:check"], logFile: "format.log" },
    { name: "lint", cmd: npmBin, args: ["run", "lint"], logFile: "lint.log" },
    { name: "typecheck", cmd: npmBin, args: ["run", "typecheck"], logFile: "typecheck.log" },
    {
      name: "check:architecture",
      cmd: "bash",
      args: ["scripts/check-architecture.sh"],
      logFile: "architecture.log",
    },
    {
      name: "check:css",
      cmd: process.execPath,
      args: ["scripts/check-css.ts"],
      logFile: "css.log",
    },
  ];

  const tasks: Promise<StepReport>[] = gates.map(async (gate): Promise<StepReport> => {
    const logPath = join(logDir, gate.logFile);
    const result = await runCommand(gate.cmd, gate.args, { cwd: repoRoot, timeoutMs });
    writeFileSync(logPath, result.output, "utf8");
    if (result.exitCode === 0) {
      return {
        name: gate.name,
        status: "PASS",
        detail: formatSeconds(result.durationMs),
        exitCode: 0,
        logPath,
      };
    }
    return {
      name: gate.name,
      status: "FAIL",
      detail: result.timedOut
        ? `TIMEOUT (${formatSeconds(result.durationMs)})`
        : `exit ${result.exitCode}, ${formatSeconds(result.durationMs)}`,
      exitCode: result.exitCode,
      logPath,
      diagnostics: formatStaticFailure(result.output, result.timedOut, logPath),
    };
  });

  if (preflight) {
    tasks.push(runWhitespaceCheck(repoRoot, logDir, timeoutMs));
  }

  const readOnlyReports = await Promise.all(tasks);

  // Run check:bundle-size after read-only gates so Vite output in dist/ never races with Prettier.
  const bundleLogPath = join(logDir, "bundle-size.log");
  const bundleResult = await runCommand(npmBin, ["run", "check:bundle-size"], {
    cwd: repoRoot,
    timeoutMs,
  });
  writeFileSync(bundleLogPath, bundleResult.output, "utf8");
  const bundleReport: StepReport =
    bundleResult.exitCode === 0
      ? {
          name: "check:bundle-size",
          status: "PASS",
          detail: formatSeconds(bundleResult.durationMs),
          exitCode: 0,
          logPath: bundleLogPath,
        }
      : {
          name: "check:bundle-size",
          status: "FAIL",
          detail: bundleResult.timedOut
            ? `TIMEOUT (${formatSeconds(bundleResult.durationMs)})`
            : `exit ${bundleResult.exitCode}, ${formatSeconds(bundleResult.durationMs)}`,
          exitCode: bundleResult.exitCode,
          logPath: bundleLogPath,
          diagnostics: formatStaticFailure(
            bundleResult.output,
            bundleResult.timedOut,
            bundleLogPath,
          ),
        };

  return [...readOnlyReports, bundleReport];
}

async function runUnitTestsStep(
  repoRoot: string,
  logDir: string,
  selection: UnitSelection,
  timeoutMs: number,
): Promise<StepReport> {
  const specLogPath = join(logDir, "unit.spec.log");
  const tapLogPath = join(logDir, "unit.tap.log");
  const stdioLogPath = join(logDir, "unit.stdio.log");

  const nodeArgs = [
    "--test",
    "--test-reporter=spec",
    `--test-reporter-destination=${specLogPath}`,
    "--test-reporter=tap",
    `--test-reporter-destination=${tapLogPath}`,
    ...selection.files,
  ];

  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;

  const result = await runCommand(process.execPath, nodeArgs, {
    cwd: repoRoot,
    env: childEnv,
    timeoutMs,
  });
  writeFileSync(stdioLogPath, result.output, "utf8");

  const tapText = existsSync(tapLogPath) ? readFileSync(tapLogPath, "utf8") : "";
  const specText = existsSync(specLogPath) ? readFileSync(specLogPath, "utf8") : "";
  const summary = parseTapSummary(tapText);

  const fileSuffix = selection.files.length === 1 ? "" : "s";
  const label = `unit (${selection.mode}: ${selection.files.length} file${fileSuffix})`;
  const failedCounts =
    summary === null || summary.tests === 0 || summary.fail > 0 || summary.cancelled > 0;
  const effectiveExit = result.exitCode !== 0 ? result.exitCode : failedCounts ? 1 : 0;

  if (effectiveExit === 0 && summary !== null) {
    const skippedPart = summary.skipped > 0 ? `, ${summary.skipped} skipped` : "";
    const duration = formatSeconds(result.durationMs);
    return {
      name: label,
      status: "PASS",
      detail: `${summary.pass}/${summary.tests} passed${skippedPart}, ${duration}`,
      exitCode: 0,
      logPath: specLogPath,
    };
  }

  const countText =
    summary === null
      ? "TAP summary missing"
      : summary.tests === 0
        ? "0 tests executed"
        : `${summary.pass}/${summary.tests} passed, ${summary.fail} failed`;

  const extracted = extractUnitFailureDiagnostics(
    specText,
    result.output,
    MAX_DIAGNOSTIC_LINES,
    specLogPath,
  );
  const diagnostics = result.timedOut
    ? `Unit test run timed out after ${formatSeconds(result.durationMs)}.\n${extracted}`
    : extracted;

  return {
    name: label,
    status: "FAIL",
    detail: `${countText}, exit ${effectiveExit}, ${formatSeconds(result.durationMs)}`,
    exitCode: effectiveExit,
    logPath: specLogPath,
    diagnostics,
  };
}

async function runSinglePlaywrightPass(
  repoRoot: string,
  jsonPath: string,
  stdioPath: string,
  extraArgs: readonly string[],
  env: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<{ readonly result: CommandResult; readonly summary: PlaywrightSummary | null }> {
  const result = await runCommand(
    process.execPath,
    ["test/e2e/run.ts", "--reporter=json", ...extraArgs],
    {
      cwd: repoRoot,
      timeoutMs,
      env: {
        ...process.env,
        ...env,
        PLAYWRIGHT_JSON_OUTPUT_NAME: jsonPath,
      },
    },
  );
  writeFileSync(stdioPath, result.output, "utf8");
  const jsonText = existsSync(jsonPath) ? readFileSync(jsonPath, "utf8") : "";
  const summary = jsonText.length > 0 ? parsePlaywrightJsonReport(jsonText) : null;
  return { result, summary };
}

async function runE2eStep(
  repoRoot: string,
  logDir: string,
  plan: E2ePlan,
  noRetry: boolean,
  buildClientFirst: boolean,
  timeoutMs: number,
): Promise<readonly StepReport[]> {
  if (plan.mode === "skip") {
    return [
      {
        name: "e2e",
        status: "SKIP",
        detail: plan.reason,
        exitCode: 0,
      },
    ];
  }

  const specSuffix = plan.specs.length === 1 ? "" : "s";
  const label = `e2e (${plan.mode}: ${plan.specs.length} spec${specSuffix})`;

  if (buildClientFirst) {
    const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
    const buildLogPath = join(logDir, "build-client.log");
    const buildResult = await runCommand(npmBin, ["run", "build:client"], {
      cwd: repoRoot,
      timeoutMs,
    });
    writeFileSync(buildLogPath, buildResult.output, "utf8");
    if (buildResult.exitCode !== 0) {
      const duration = formatSeconds(buildResult.durationMs);
      return [
        {
          name: label,
          status: "FAIL",
          detail: `build:client failed (exit ${buildResult.exitCode}, ${duration})`,
          exitCode: buildResult.exitCode,
          logPath: buildLogPath,
          diagnostics: formatStaticFailure(buildResult.output, buildResult.timedOut, buildLogPath),
        },
      ];
    }
  }

  const parts = planE2eParts(
    plan,
    logDir,
    Number(process.env.TAPBOARD_E2E_PORT ?? "4176"),
    process.env.TAPBOARD_E2E_OUTPUT_DIR ?? "test-results",
  );
  return Promise.all(
    parts.map((part) =>
      runE2ePart(repoRoot, logDir, label, part, plan.retryOnFailure && !noRetry, timeoutMs),
    ),
  );
}

async function runE2ePart(
  repoRoot: string,
  logDir: string,
  planLabel: string,
  { suffix, args, env }: E2ePart,
  retryOnFailure: boolean,
  timeoutMs: number,
): Promise<StepReport> {
  const label = `${planLabel}${suffix.replaceAll("-", " ")}`;
  const jsonPath = join(logDir, `e2e${suffix}.json`);
  const stdioPath = join(logDir, `e2e${suffix}.stdio.log`);

  const pass1 = await runSinglePlaywrightPass(repoRoot, jsonPath, stdioPath, args, env, timeoutMs);
  const pass1Failed =
    pass1.result.exitCode !== 0 ||
    pass1.summary === null ||
    pass1.summary.total === 0 ||
    pass1.summary.failed > 0;

  if (!pass1Failed && pass1.summary !== null) {
    const extra = [
      pass1.summary.flaky > 0 ? `${pass1.summary.flaky} flaky` : "",
      pass1.summary.skipped > 0 ? `${pass1.summary.skipped} skipped` : "",
    ]
      .filter((item) => item.length > 0)
      .join(", ");
    const extraPart = extra.length > 0 ? `, ${extra}` : "";
    const duration = formatSeconds(pass1.result.durationMs);
    return {
      name: label,
      status: "PASS",
      detail: `${pass1.summary.passed}/${pass1.summary.total} passed${extraPart}, ${duration}`,
      exitCode: 0,
      logPath: jsonPath,
    };
  }

  if (retryOnFailure && !pass1.result.timedOut) {
    const pass1Backup = join(logDir, `e2e${suffix}-pass1.json`);
    if (existsSync(jsonPath)) {
      copyFileSync(jsonPath, pass1Backup);
    }
    const retryJsonPath = join(logDir, `e2e${suffix}-retry.json`);
    const retryStdioPath = join(logDir, `e2e${suffix}-retry.stdio.log`);
    const pass2 = await runSinglePlaywrightPass(
      repoRoot,
      retryJsonPath,
      retryStdioPath,
      ["--last-failed"],
      env,
      timeoutMs,
    );
    const totalMs = pass1.result.durationMs + pass2.result.durationMs;
    const pass2Failed =
      pass2.result.exitCode !== 0 ||
      pass2.summary === null ||
      pass2.summary.total === 0 ||
      pass2.summary.failed > 0;

    if (!pass2Failed && pass2.summary !== null) {
      const flakyNames = (pass1.summary?.failures ?? []).map((item) => item.location);
      const flakyLabel =
        flakyNames.length > 0
          ? `flaky on pass 1: ${[...new Set(flakyNames)].slice(0, 4).join(", ")}`
          : `retried ${pass2.summary.total} spec(s)`;
      return {
        name: label,
        status: "PASS",
        detail: `PASS on --last-failed retry (${flakyLabel}), ${formatSeconds(totalMs)}`,
        exitCode: 0,
        logPath: retryJsonPath,
      };
    }

    const effectiveExit = pass2.result.exitCode !== 0 ? pass2.result.exitCode : 1;
    const diagnostics =
      pass2.summary !== null && pass2.summary.failures.length > 0
        ? formatPlaywrightFailures(pass2.summary.failures, 80, retryJsonPath)
        : formatStaticFailure(pass2.result.output, pass2.result.timedOut, retryStdioPath);
    const failedCount = pass2.summary?.failed ?? "?";
    const retryDuration = formatSeconds(totalMs);
    return {
      name: label,
      status: "FAIL",
      detail: `failed after retry (${failedCount} failed, exit ${effectiveExit}, ${retryDuration})`,
      exitCode: effectiveExit,
      logPath: retryJsonPath,
      diagnostics,
    };
  }

  const effectiveExit = pass1.result.exitCode !== 0 ? pass1.result.exitCode : 1;
  const diagnostics =
    pass1.summary !== null && pass1.summary.failures.length > 0
      ? formatPlaywrightFailures(pass1.summary.failures, 80, jsonPath)
      : formatStaticFailure(pass1.result.output, pass1.result.timedOut, stdioPath);
  const countDetail =
    pass1.summary === null
      ? "Playwright JSON missing"
      : pass1.summary.total === 0
        ? "0 specs executed"
        : `${pass1.summary.passed}/${pass1.summary.total} passed, ${pass1.summary.failed} failed`;

  return {
    name: label,
    status: "FAIL",
    detail: `${countDetail}, exit ${effectiveExit}, ${formatSeconds(pass1.result.durationMs)}`,
    exitCode: effectiveExit,
    logPath: jsonPath,
    diagnostics,
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  const startedAt = Date.now();
  let args: ParsedArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`agent-check: ${message}\nRun with --help for usage.\n`);
    return 2;
  }

  if (args.help) {
    printUsage();
    return 0;
  }

  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const allUnitTests = listFiles(join(repoRoot, "test"), ".test.ts", repoRoot);
  const allE2eSpecs = listFiles(join(repoRoot, "test", "e2e"), ".spec.ts", repoRoot);

  for (const unitFile of args.explicitUnitFiles) {
    if (!existsSync(resolve(repoRoot, unitFile))) {
      process.stderr.write(`agent-check: unit test file not found: ${unitFile}\n`);
      return 2;
    }
  }
  for (const specFile of args.explicitE2eSpecs) {
    if (!existsSync(resolve(repoRoot, specFile))) {
      process.stderr.write(`agent-check: E2E spec file not found: ${specFile}\n`);
      return 2;
    }
  }

  const logDir =
    args.logDir === undefined
      ? mkdtempSync(join(tmpdir(), "tapboard-check-"))
      : resolve(args.logDir);
  mkdirSync(logDir, { recursive: true });

  const changedFiles = detectChangedFiles(repoRoot);
  let unitSelection: UnitSelection;
  if (args.explicitUnitFiles.length > 0) {
    unitSelection = {
      mode: "targeted",
      files: args.explicitUnitFiles,
      reason: "explicit unit test arguments",
    };
  } else if (args.preflight || args.fullUnit) {
    unitSelection = {
      mode: "full",
      files: allUnitTests,
      reason: args.preflight ? "preflight requires full unit suite" : "--full requested",
    };
  } else {
    const importGraph = buildTestImportGraph(repoRoot, allUnitTests);
    unitSelection = selectUnitTests(changedFiles, allUnitTests, importGraph);
  }

  const e2ePlan = planE2eRun({
    preflight: args.preflight,
    fullE2e: args.fullE2e,
    explicitSpecs: args.explicitE2eSpecs,
    changedFiles,
    allE2eSpecs,
  });

  const reports: StepReport[] = [];

  if (args.fix) {
    reports.push(await runFormatFix(repoRoot, logDir, args.staticTimeoutMs));
  }

  if (args.skipStatic) {
    reports.push({
      name: "static gates",
      status: "SKIP",
      detail: "--skip-static",
      exitCode: 0,
    });
  } else {
    const staticReports = await runStaticGates(
      repoRoot,
      logDir,
      args.preflight,
      args.staticTimeoutMs,
    );
    reports.push(...staticReports);
  }

  reports.push(await runUnitTestsStep(repoRoot, logDir, unitSelection, args.unitTimeoutMs));
  reports.push(
    ...(await runE2eStep(
      repoRoot,
      logDir,
      e2ePlan,
      args.noRetry,
      args.skipStatic,
      args.e2eTimeoutMs,
    )),
  );

  const failedReports = reports.filter((report) => report.status === "FAIL");
  const exitCode = failedReports.length === 0 ? 0 : (failedReports[0]?.exitCode ?? 1);
  const modeLabel = args.preflight
    ? args.fullE2e
      ? "preflight+full-e2e"
      : "preflight"
    : args.explicitE2eSpecs.length > 0
      ? "e2e"
      : args.fullUnit
        ? "full"
        : "iteration";

  const lines: string[] = [
    `AGENT CHECK SUMMARY (${modeLabel})`,
    "----------------------------------------",
  ];

  const width = Math.max(...reports.map((report) => report.name.length), 20);
  for (const report of reports) {
    lines.push(`${report.name.padEnd(width)}  ${report.status.padEnd(4)}  (${report.detail})`);
  }

  const resultLabel = exitCode === 0 ? "PASS" : "FAIL";
  const wallTime = formatSeconds(Date.now() - startedAt);
  lines.push("");
  lines.push(`Result: ${resultLabel} (exit ${exitCode}) | Wall time: ${wallTime}`);
  lines.push(`Full logs: ${logDir}`);

  for (const failed of failedReports) {
    lines.push("");
    lines.push(`=== FAILURE: ${failed.name} (log: ${failed.logPath ?? logDir}) ===`);
    if (failed.diagnostics !== undefined && failed.diagnostics.length > 0) {
      lines.push(failed.diagnostics);
    }
  }

  process.stdout.write(`${lines.join("\n")}\n`);
  return exitCode;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = await main(process.argv.slice(2));
}
