import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { DEFAULT_DETECTOR_CONFIG } from "../src/features/telemetry/detector-config.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../src/features/telemetry/telemetry-validation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import {
  MIGRATIONS,
  SCALE_POUR_DETECTION_SCHEMA_VERSION,
} from "../src/infrastructure/database/migrations.ts";

/**
 * Pours at the rates real scales report, through the real ingest path with the shipped detector
 * settings: 100 ms to 60 s between readings, with jitter and noise.
 */
const ORIGIN = Date.parse("2026-12-01T18:00:00.000Z");
const SECOND = 1000;
/** Two US fluid ounces a second, an ordinary faucet. */
const FLOW_ML_PER_S = 59;
const START_ML = 15_000;

/** A small seeded generator, so every run sees the same jitter and noise. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Pour {
  readonly atMs: number;
  readonly seconds: number;
  readonly mlPerSecond?: number;
}
interface Scale {
  readonly intervalMs: number;
  /** Each gap varies by up to this fraction of the interval. */
  readonly jitter?: number;
  /** Each reading is off by up to this many ml. */
  readonly noiseMl?: number;
  readonly seed?: number;
}

const pourVolume = (pour: Pour) => pour.seconds * (pour.mlPerSecond ?? FLOW_ML_PER_S);
const levelAt = (atMs: number, pours: readonly Pour[]) =>
  pours.reduce((level, pour) => {
    const elapsed = Math.min(pour.seconds, Math.max(0, (atMs - pour.atMs) / 1000));
    return level - elapsed * (pour.mlPerSecond ?? FLOW_ML_PER_S);
  }, START_ML);

/** Opens `path`, setting up a scale and its Taps unless an earlier harness already did. */
function harness(tapCount = 1, path = ":memory:", migrations = MIGRATIONS) {
  let now = ORIGIN;
  const clock = () => new Date(now);
  const database = openDatabase(path, { migrations });
  // Today's services also note connections and choices. A database from before those tables gets stand-ins
  // (and v37's, v40's and v43's column) that vanish when it closes, so the upgrade under test starts from the real old schema.
  const older = migrations !== MIGRATIONS;
  if (older)
    database.execute(`
      ALTER TABLE telemetry_epoch_flow_state ADD COLUMN reading_interval_ms INTEGER;
      ALTER TABLE machine_api_keys ADD COLUMN permission TEXT NOT NULL DEFAULT 'write';
      ALTER TABLE taps ADD COLUMN level_paused_at TEXT;
      CREATE TEMP TABLE connections (id TEXT PRIMARY KEY, adapter_id TEXT, created_at TEXT);
      CREATE TEMP TABLE connection_log (
        id INTEGER PRIMARY KEY, connection_id TEXT, kind TEXT, outcome TEXT, code TEXT,
        event_type TEXT, tap_number INTEGER, equipment_id TEXT, repeat_count INTEGER DEFAULT 1,
        first_at TEXT, last_at TEXT
      );
      CREATE TEMP TABLE tap_telemetry_inputs (
        tap_id TEXT, role TEXT, position INTEGER, source_id TEXT, created_at TEXT
      );
      CREATE TEMP TABLE beverage_brewing (
        beverage_id TEXT, status TEXT, since TEXT, steps_json TEXT, hidden INTEGER, mystery INTEGER
      );`);
  const detector = new DetectorService(database, { now: clock });
  const machineKeyService = createMachineKeyService(database, { now: clock });
  const tapService = createTapService(database, { extensionPort: detector, now: clock });
  const kegService = createKegService(database, { now: clock });
  const beverageService = createBeverageService(database, { now: clock });
  const fillService = createFillService(database, {
    beverageService,
    assignmentPort: tapService.asFillAssignmentPort(),
    now: clock,
  });
  const telemetryService = new TelemetryService({
    database,
    machineKeyService,
    authorityExtensionPort: detector,
    acceptedExtensionPort: detector,
    clock,
  });
  if (tapService.listTaps().length === 0) {
    const { source } = telemetryService.createSource({ name: "Scale" });
    const { beverage } = beverageService.createCustomBeverage({
      name: "Beer",
      beverageType: "beer",
    });
    for (let number = 1; number <= tapCount; number += 1) {
      const tap = tapService.createTap({ tapNumber: number });
      const keg = kegService.createKeg({
        kegNumber: number,
        capacityMl: 19_000,
        currentTareG: 4_000,
      });
      const fill = fillService.createFill({ beverageId: beverage.id, kegId: keg.id });
      telemetryService.setTapInputs(tap.id, {
        level: [source.id],
        condition: [],
        flow: [],
      });
      tapService.assignFill(tap.id, { fillId: fill.id });
    }
  }
  const source = telemetryService.listSources()[0]!;
  const taps = tapService.listTaps();

  const send = (
    tapNumber: number,
    atMs: number,
    volumeMl: number,
    receivedAtMs = atMs,
    metric = "remaining_volume",
  ) => {
    now = ORIGIN + receivedAtMs;
    return telemetryService.ingestSingle(
      source,
      tapNumber,
      validateExternalTelemetryPayload({
        measured_at: new Date(ORIGIN + atMs).toISOString(),
        readings: [{ metric, value: Math.max(0, volumeMl), unit: "ml" }],
      }),
    );
  };
  const maintain = (atMs: number) => {
    now = ORIGIN + atMs;
    detector.processDue();
  };
  return {
    database,
    detector,
    source,
    telemetryService,
    taps,
    send,
    maintain,
    /** Plays `level` through one scale, running maintenance between readings as the server does. */
    play(
      scale: Scale,
      fromMs: number,
      toMs: number,
      level: (atMs: number) => number,
      onReading: (atMs: number, volumeMl: number) => void = (atMs, volumeMl) =>
        assert.equal(send(1, atMs, volumeMl).outcome, "accepted"),
    ) {
      const next = random(scale.seed ?? 1);
      const spread = () => next() * 2 - 1;
      for (let at = fromMs; at <= toMs;) {
        const atMs = Math.round(at);
        onReading(atMs, level(atMs) + spread() * (scale.noiseMl ?? 0));
        at += scale.intervalMs * (1 + spread() * (scale.jitter ?? 0));
        const step = Math.max(SECOND, scale.intervalMs / 4);
        for (let tick = atMs + step; tick < Math.min(at, toMs); tick += step) maintain(tick);
        maintain(Math.round(Math.min(at, toMs)) - 1);
      }
    },
    pours: () =>
      database
        .prepare<[], { ml: number; started: string; completed: string }>(
          `SELECT canonical_volume_ml AS ml, started_at AS started, completed_at AS completed
           FROM pours ORDER BY completed_at, rowid`,
        )
        .all(),
    phase: (tapIndex = 0) => detector.diagnostics(taps[tapIndex]!.id).detector!.phase,
    close: () => {
      if (older)
        database.execute(`
          ALTER TABLE telemetry_epoch_flow_state DROP COLUMN reading_interval_ms;
          ALTER TABLE machine_api_keys DROP COLUMN permission;
          ALTER TABLE taps DROP COLUMN level_paused_at;`);
      database.close();
    },
  };
}

/** Readings before the first pour: enough to learn the scale, however slow it is. */
const warmUpMs = (intervalMs: number) => Math.max(20 * SECOND, intervalMs * 12);
/** Readings after the last pour: enough for the level to settle and the Tap to be ready again. */
const coolDownMs = (intervalMs: number) => Math.max(20 * SECOND, intervalMs * 8);

function run(scale: Scale, pours: (startMs: number) => readonly Pour[]) {
  const h = harness();
  try {
    const planned = pours(warmUpMs(scale.intervalMs));
    const last = planned.at(-1);
    const endMs =
      (last === undefined ? warmUpMs(scale.intervalMs) : last.atMs + last.seconds * SECOND) +
      coolDownMs(scale.intervalMs);
    h.play(scale, 0, endMs, (atMs) => levelAt(atMs, planned));
    return { recorded: h.pours().map((pour) => pour.ml), phase: h.phase(), planned };
  } finally {
    h.close();
  }
}

function assertPours(
  recorded: readonly number[],
  expected: readonly number[],
  toleranceMl: number,
  label: string,
) {
  const shown = `${label}: recorded [${recorded.map((ml) => ml.toFixed(0)).join(", ")}]`;
  assert.equal(recorded.length, expected.length, shown);
  for (const [index, ml] of recorded.entries())
    assert.ok(Math.abs(ml - expected[index]!) <= toleranceMl, shown);
}

const INTERVALS_MS = [100, 150, 200, 210, 500, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000];

for (const intervalMs of INTERVALS_MS) {
  void test(`a scale reporting every ${intervalMs} ms records one correct 8-second pour`, () => {
    for (const phase of [0, 0.5]) {
      const pour = { seconds: 8 };
      const result = run({ intervalMs, jitter: 0.1, noiseMl: 2, seed: 2 * phase + 1 }, (start) => [
        { ...pour, atMs: start + phase * intervalMs },
      ]);
      assertPours(result.recorded, [pourVolume({ ...pour, atMs: 0 })], 12, `offset ${phase}`);
      assert.equal(result.phase, "ready");
    }
  });
}

for (const seconds of [8, 12, 14, 18, 25, 40]) {
  void test(`a ${seconds}-second pour is recorded once at its full volume`, () => {
    for (const intervalMs of [200, 1_000, 10_000]) {
      const result = run({ intervalMs, jitter: 0.1, noiseMl: 2 }, (start) => [
        { atMs: start, seconds },
      ]);
      assertPours(result.recorded, [seconds * FLOW_ML_PER_S], 12, `every ${intervalMs} ms`);
      assert.equal(result.phase, "ready");
    }
  });
}

void test("one device reporting six Taps every 200 ms is never rate limited", () => {
  const h = harness(6);
  try {
    let limited = 0;
    for (let atMs = 0; atMs < 60 * SECOND; atMs += 200)
      for (let tapNumber = 1; tapNumber <= 6; tapNumber += 1)
        if (h.send(tapNumber, atMs, START_ML).code === "telemetry.rate_limited") limited += 1;
    assert.equal(limited, 0);
  } finally {
    h.close();
  }
});

for (const [noiseMl, toleranceMl] of [
  [8, 20],
  [30, 75],
] as const) {
  void test(`readings off by up to ${noiseMl} ml still give one pour`, () => {
    for (const intervalMs of [200, 1_000, 10_000, 60_000]) {
      const result = run({ intervalMs, jitter: 0.1, noiseMl }, (start) => [
        { atMs: start + 30 * intervalMs, seconds: 8 },
      ]);
      assertPours(result.recorded, [8 * FLOW_ML_PER_S], toleranceMl, `every ${intervalMs} ms`);
    }
  });
}

for (const intervalMs of [200, 1_000, 5_000, 10_000]) {
  void test(`pours 40 seconds apart on a ${intervalMs} ms scale are recorded separately`, () => {
    const volumes = [8, 5, 6].map((seconds) => seconds * FLOW_ML_PER_S);
    const result = run({ intervalMs, noiseMl: 2 }, (start) => [
      { atMs: start, seconds: 8 },
      { atMs: start + 48 * SECOND, seconds: 5 },
      { atMs: start + 93 * SECOND, seconds: 6 },
    ]);
    assertPours(result.recorded, volumes, 12, `every ${intervalMs} ms`);
  });
}

void test("pours one right after the other lose no beer, however slow the scale", () => {
  for (const intervalMs of [200, 1_000, 2_000, 10_000, 30_000]) {
    const result = run({ intervalMs, noiseMl: 2 }, (start) => [
      { atMs: start, seconds: 8 },
      { atMs: start + 11 * SECOND, seconds: 8 },
      { atMs: start + 25 * SECOND, seconds: 8 },
    ]);
    const total = result.recorded.reduce((sum, ml) => sum + ml, 0);
    const label = `every ${intervalMs} ms: [${result.recorded.map(Math.round).join(", ")}]`;
    assert.ok(result.recorded.length >= 1 && result.recorded.length <= 3, label);
    assert.ok(Math.abs(total - 24 * FLOW_ML_PER_S) <= 20, label);
  }
});

void test("an idle noisy scale records nothing, from its first reading on", () => {
  for (const intervalMs of [200, 1_000, 10_000, 60_000])
    for (const noiseMl of [2, 30])
      for (const seed of [1, 2]) {
        const h = harness();
        try {
          h.play({ intervalMs, jitter: 0.1, noiseMl, seed }, 0, 150 * intervalMs, () => START_ML);
          const label = `every ${intervalMs} ms, ±${noiseMl} ml`;
          assertPours(
            h.pours().map((pour) => pour.ml),
            [],
            0,
            label,
          );
          assert.equal(h.phase(), "ready", label);
        } finally {
          h.close();
        }
      }
});

void test("swapping, lifting or bumping the keg is not a pour", () => {
  for (const intervalMs of [200, 10_000, 60_000]) {
    const at = 20 * Math.max(intervalMs, SECOND);
    const away = 2 * Math.max(intervalMs, SECOND);
    const cases: Record<string, (atMs: number) => number> = {
      "a fuller keg": (atMs) => (atMs < at ? 6_000 : 18_000),
      "an emptier keg": (atMs) => (atMs < at ? 15_000 : 9_000),
      "lifted off and put back": (atMs) => (atMs < at || atMs > at + away ? 15_000 : 0),
      "a bump": (atMs) => (atMs >= at && atMs < at + 2 * SECOND ? 15_600 : 15_000),
    };
    for (const [name, level] of Object.entries(cases)) {
      const h = harness();
      try {
        h.play({ intervalMs, noiseMl: 2 }, 0, 3 * at, level);
        assert.equal(h.pours().length, 0, `${name}, every ${intervalMs} ms`);
        assert.equal(h.phase(), "ready", `${name}, every ${intervalMs} ms`);
      } finally {
        h.close();
      }
    }
  }
});

/** A pour while the scale is offline, which then either sends what it stored or does not. */
function dropout(intervalMs: number, silentMs: number, sendsLate: boolean) {
  const h = harness();
  try {
    const lost = 60 * SECOND;
    const back = lost + silentMs;
    const pours = [{ atMs: lost + 10 * SECOND, seconds: 8 }];
    const level = (atMs: number) => levelAt(atMs, pours);
    const scale = { intervalMs, noiseMl: 2 };
    h.play(scale, 0, lost, level);
    if (sendsLate)
      h.play(scale, lost + intervalMs, back - 1, level, (atMs, volumeMl) =>
        assert.equal(h.send(1, atMs, volumeMl, back).outcome, "accepted"),
      );
    h.play(scale, back, back + 60 * SECOND, level);
    return h.pours().map((pour) => pour.ml);
  } finally {
    h.close();
  }
}

void test("a pour during a dropout is recorded from late readings, or after a short silence", () => {
  const volume = 8 * FLOW_ML_PER_S;
  for (const intervalMs of [1_000, 5_000]) {
    const label = `every ${intervalMs} ms`;
    assertPours(dropout(intervalMs, 90 * SECOND, true), [volume], 12, `${label}, sent late`);
    assertPours(dropout(intervalMs, 90 * SECOND, false), [volume], 12, `${label}, 90 s silent`);
    // After three minutes the keg may have been changed, so the lower level is a new start.
    assertPours(dropout(intervalMs, 240 * SECOND, false), [], 0, `${label}, 4 min silent`);
  }
});

void test("a Tap past its rate limit does not slow the same device's other Taps", () => {
  const h = harness(2);
  try {
    h.telemetryService.updateSettings({
      maxBatchSize: 5,
      rateLimitSamplesPerMinute: 60,
      rateLimitBurstSamples: 5,
    });
    const codes = Array.from({ length: 6 }, (_, index) => h.send(1, index, START_ML).code);
    assert.equal(codes.filter((code) => code === "telemetry.rate_limited").length, 1);
    assert.equal(h.send(2, 6, START_ML).outcome, "accepted");
  } finally {
    h.close();
  }
});

const BEFORE_V33 = MIGRATIONS.slice(0, SCALE_POUR_DETECTION_SCHEMA_VERSION - 1);

function databasePath(context: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "tapboard-real-scales-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "tapboard.sqlite3");
}

void test("upgrade: customized detector settings become automatic and other settings survive", (context) => {
  const path = databasePath(context);
  const old = harness(2, path, BEFORE_V33);
  let revision: number;
  try {
    old.detector.updateGlobalConfig({ ...DEFAULT_DETECTOR_CONFIG, quietPeriodMs: 9_000 });
    old.detector.setTapOverride(old.taps[0]!.id, { minimumPourMl: 700, candidateSamples: 9 });
    old.telemetryService.updateSettings({ rateLimitSamplesPerMinute: 700 });
    old.send(1, 0, START_ML);
    revision = old.detector.getGlobalConfig().revision;
  } finally {
    old.close();
  }

  const h = harness(2, path);
  try {
    h.detector.reconcileActiveAssignments();
    assert.deepEqual(h.detector.getGlobalConfig().config, DEFAULT_DETECTOR_CONFIG);
    // Once for v33, and once for the longer flow pour of v37.
    assert.equal(h.detector.getGlobalConfig().revision, revision + 2);
    for (const tap of h.taps) {
      assert.equal(h.detector.getTapOverride(tap.id), undefined);
      assert.equal(h.detector.scaleDetection(tap.id).typedFields.size, 0);
      assert.deepEqual(
        h.detector.diagnostics(tap.id).epoch!.snapshots.detectorConfig,
        DEFAULT_DETECTOR_CONFIG,
      );
    }
    const settings = h.telemetryService.getSettings();
    assert.equal(settings.rateLimitSamplesPerMinute, 700);
    assert.equal(settings.rateLimitBurstSamples, 600);
    // The 470 ml pour the typed 700 ml minimum would have dropped.
    h.play({ intervalMs: 10_000 }, SECOND, 300 * SECOND, (atMs) =>
      levelAt(atMs, [{ atMs: 150 * SECOND, seconds: 8 }]),
    );
    assertPours(
      h.pours().map((pour) => pour.ml),
      [8 * FLOW_ML_PER_S],
      12,
      "after the upgrade",
    );
  } finally {
    h.close();
  }
});

void test("upgrade: a pour in progress is recorded once, and a finished one is not repeated", (context) => {
  const pour = { atMs: 60 * SECOND, seconds: 8 };
  const level = (atMs: number) => levelAt(atMs, [pour]);
  // Mid-pour, and in the cooldown after the pour was recorded.
  for (const [stopAt, phase, already] of [
    [64 * SECOND, "pouring", 0],
    [75 * SECOND, "cooldown", 1],
  ] as const) {
    const path = databasePath(context);
    const old = harness(1, path, BEFORE_V33);
    try {
      old.play({ intervalMs: 200 }, 0, stopAt, level);
      assert.equal(old.phase(), phase);
      assert.equal(old.pours().length, already);
      // The previous release left the level from before the pour in place during the cooldown.
      old.database
        .prepare<[number]>(
          "UPDATE telemetry_epoch_state SET baseline_volume_ml = ? WHERE phase = 'cooldown'",
        )
        .run(START_ML);
    } finally {
      old.close();
    }
    const h = harness(1, path);
    try {
      h.detector.reconcileActiveAssignments();
      h.play({ intervalMs: 200 }, stopAt + SECOND, 120 * SECOND, level);
      assertPours(
        h.pours().map((recorded) => recorded.ml),
        [8 * FLOW_ML_PER_S],
        12,
        phase,
      );
      assert.equal(h.phase(), "ready");
    } finally {
      h.close();
    }
  }
});

void test("upgrade: an open flow-meter pour on customized settings is recorded", (context) => {
  const path = databasePath(context);
  const old = harness(1, path, BEFORE_V33);
  try {
    old.detector.updateGlobalConfig({ ...DEFAULT_DETECTOR_CONFIG, minimumPourMl: 50 });
    old.telemetryService.setTapInputs(old.taps[0]!.id, {
      level: [],
      condition: [],
      flow: [old.source.id],
    });
    for (const [atMs, ml] of [
      [1_000, 0],
      [2_000, 150],
      [3_000, 300],
    ] as const)
      old.send(1, atMs, ml, atMs, "dispensed_volume");
    assert.equal(old.pours().length, 0);
  } finally {
    old.close();
  }
  const h = harness(1, path);
  try {
    h.detector.reconcileActiveAssignments();
    assertPours(
      h.pours().map((pour) => pour.ml),
      [300],
      0.001,
      "after the upgrade",
    );
  } finally {
    h.close();
  }
});
