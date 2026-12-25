import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { listConnectionLog } from "../src/features/connectors/repository.ts";
import { readBrewingInputs } from "../src/features/beverages/brewing-inputs.ts";
import { BrewingService } from "../src/features/beverages/brewing-service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../src/features/display/index.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import {
  insertSensor,
  listSensors,
  readFillVolume,
  readSensor,
  readSettings,
  setSeeded,
  setFillVolume,
} from "../src/features/simulation/repository.ts";
import {
  SAMPLE_TANK_MAPPING,
  SimulationRunner,
  SIMULATION_OUNCE_ML,
  TANK_SCALE_NAME,
} from "../src/features/simulation/runner.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { seedSimulation, SIMULATION_TIME_ZONE } from "../src/features/simulation/seed.ts";
import { estimateWords } from "../src/features/forecasting/forecast.ts";
import { createForecastService } from "../src/features/forecasting/service.ts";
import { RatingsService } from "../src/features/ratings/service.ts";
import { HISTORY_BEERS } from "../src/features/simulation/history-beers.ts";
import { LEGACY_BEERS } from "../src/features/simulation/legacy-samples.ts";
import type { SimulationDependencies, SimulationSensor } from "../src/features/simulation/types.ts";
import { resolveFlavorProfile } from "../src/features/story/profile.ts";
import { VESSEL_IDS } from "../src/features/story/vessels.ts";
import { createTapService, tapDeletionConfirmationLabel } from "../src/features/taps/service.ts";
import { PollingService } from "../src/features/signals/polling.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { ApplicationError } from "../src/shared/errors.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const ORIGIN = Date.parse("2026-01-01T00:00:00.000Z");

function harness(
  path = ":memory:",
  time = { now: ORIGIN },
  hooks: { onSampleCommitted?: (tapId: string) => void } = {},
) {
  const database = openDatabase(path);
  const clock = () => new Date(time.now);
  const errors: unknown[] = [];
  const faults: { tapId: string | null } = { tapId: null };
  const detectorService = new DetectorService(database, { now: clock });
  const machineKeyService = createMachineKeyService(database, { now: clock });
  const tapService = createTapService(database, { extensionPort: detectorService, now: clock });
  const kegService = createKegService(database, {
    onKegCorrection: (db, event) => detectorService.onKegCorrection(db, event),
    now: clock,
  });
  const beverageService = createBeverageService(database, {
    densityExtensionPort: detectorService,
    now: clock,
  });
  const fillService = createFillService(database, {
    beverageService,
    assignmentPort: tapService.asFillAssignmentPort(),
    now: clock,
  });
  const telemetryService = new TelemetryService({
    database,
    machineKeyService,
    authorityExtensionPort: detectorService,
    acceptedExtensionPort: {
      onAcceptedSample(db, event) {
        detectorService.onAcceptedSample(db, event);
        if (event.tapId === faults.tapId) throw new Error("Injected accepted-sample hook failure");
      },
    },
    clock,
  });
  const equipmentService = equipmentFor(database, telemetryService, clock);
  const signalService = new SignalService({
    database,
    telemetryService,
    detectorService,
    equipmentService,
    clock,
  });
  const pollingService = new PollingService({
    database,
    telemetryService,
    signalService,
    secretsService: createSecretsService(database),
    clock,
    fetch: () => assert.fail("the sample workspace never uses the network"),
  });
  const dependencies = {
    database,
    equipmentService,
    detectorService,
    tapService,
    kegService,
    beverageService,
    fillService,
    telemetryService,
    signalService,
    pollingService,
    displayService: createDisplaySettingsService(database),
  };
  const runner = new SimulationRunner(dependencies, {
    clock,
    autoSchedule: false,
    onError: (error) => errors.push(error),
    onSampleCommitted: (tapId) => hooks.onSampleCommitted?.(tapId),
  });
  return {
    ...dependencies,
    machineKeyService,
    runner,
    errors,
    faults,
    time,
    seed: () => seedSimulation(dependencies, clock),
    advance(milliseconds: number, step = 100) {
      assert.equal(milliseconds % step, 0);
      for (let elapsed = 0; elapsed < milliseconds; elapsed += step) {
        time.now += step;
        runner.tick();
      }
    },
    close() {
      runner.stop();
      database.close();
    },
  };
}

/** The sample data starts with pours in its history; tests look at the ones they make. */
function newPours(database: DatabaseConnection, tapId?: string) {
  return database
    .prepare<[string], { tap_id: string; started_at: string; canonical_volume_ml: number }>(
      "SELECT tap_id, started_at, canonical_volume_ml FROM pours WHERE started_at >= ?",
    )
    .all(new Date(ORIGIN).toISOString())
    .filter((pour) => tapId === undefined || pour.tap_id === tapId);
}

function count(
  database: DatabaseConnection,
  table:
    | "pours"
    | "taps"
    | "beverages"
    | "fills"
    | "kegs"
    | "telemetry_sources"
    | "telemetry_measurements"
    | "telemetry_ingest_receipts"
    | "simulation_fill_volumes"
    | "machine_api_keys",
  tapId?: string,
): number {
  if (table === "pours") return newPours(database, tapId).length;
  return tapId === undefined
    ? database.prepare<[], { n: number }>(`SELECT count(*) AS n FROM ${table}`).get()!.n
    : database
        .prepare<[string], { n: number }>(`SELECT count(*) AS n FROM ${table} WHERE tap_id = ?`)
        .get(tapId)!.n;
}

function warm(h: ReturnType<typeof harness>) {
  h.seed();
  h.runner.start();
  h.advance(2_500);
  // Tap 5's scale reports every 10 s, so its first five readings take 40 s.
  assert.deepEqual(
    h.runner.listSensors().map((sensor) => sensor.status),
    ["ready", "ready", "ready", "ready", "settling", "offline"],
  );
  h.advance(38_000);
  assert.deepEqual(
    h.runner.listSensors().map((sensor) => sensor.status),
    [...Array<string>(5).fill("ready"), "offline"],
  );
}

void test("simulation seeds five ordinary assignments, a quiet one and two On Deck once, with catalog glasses", () => {
  const h = harness();
  try {
    const first = h.seed();
    const sensorTaps = h.tapService
      .listTaps()
      .filter((tap) => first.some((sensor) => sensor.tapId === tap.id));
    const assignments = sensorTaps.map((tap) => tap.activeAssignment);
    assert.equal(first.length, 6);
    assert.equal(new Set(first.map((sensor) => sensor.sourceId)).size, 6);
    assert.equal(new Set(first.map((sensor) => sensor.remainingMl)).size, 6);
    assert.equal(new Set(assignments.map((assignment) => assignment!.fillId)).size, 6);
    assert.equal(new Set(assignments.map((assignment) => assignment!.kegId)).size, 6);
    assert.equal(h.fillService.listFills({ state: "on_deck" }).length, 2);
    assert.equal(count(h.database, "simulation_fill_volumes"), 8);
    // The sample household is in New York, so its Admin dates show EST/EDT, not UTC.
    assert.equal(h.displayService.getSettings().timeZone, "America/New_York");
    for (const tap of sensorTaps)
      assert.equal(
        readFillVolume(h.database, tap.activeAssignment!.fillId),
        first.find((sensor) => sensor.tapId === tap.id)!.remainingMl,
      );
    for (const onDeck of h.fillService.listFills({ state: "on_deck" })) {
      assert.equal(
        readFillVolume(h.database, onDeck.id),
        h.kegService.getKeg(onDeck.kegId).keg.capacityMl,
      );
    }
    const glasses = assignments.map(
      (assignment) =>
        h.beverageService.getBeverage(assignment!.beverageId).effectivePresentation.fillGlass,
    );
    assert.equal(new Set(glasses).size, 6);
    assert.ok(glasses.every((glass) => VESSEL_IDS.some((known) => known === glass)));
    assert.deepEqual(h.seed(), first);
    // Each permanent action has an allowed case: a never-used, hidden spare Tap, a kicked Filled
    // Keg and a sensor no Tap uses.
    const spare = h.tapService.listTaps().find((tap) => tap.name === "Sample Spare Tap");
    assert.ok(spare && spare.firstUsedAt === null && !spare.enabled && !spare.activeAssignment);
    assert.equal(h.tapService.getTapDeletionImpact(spare.id).canDelete, true);
    assert.equal(h.fillService.listFills({ state: "ended" }).length, 1);
    const usedSourceIds = new Set(first.map((sensor) => sensor.sourceId));
    assert.deepEqual(
      h.telemetryService
        .listSources()
        .filter((source) => !usedSourceIds.has(source.id))
        .map((source) => source.name)
        .sort(),
      ["Simulation CO₂ tank scale", "Simulation backup sensor", "Simulation spare sensor"],
    );
    assert.deepEqual(
      h.equipmentService.list().map(({ name, readings }) => [name, readings.length]),
      [["Sample CO₂ tank", 1]],
    );
    assert.equal(count(h.database, "taps"), 7);
    // Nine on Taps, On Deck or without a keg, and five being brewed.
    assert.equal(count(h.database, "beverages"), 14);
    const line = new BrewingService(h.database, {
      beverageService: createBeverageService(h.database),
      timeZone: () => "UTC",
      now: () => new Date(h.time.now),
    }).listPublic({ conditioning: true, cold_crashing: true, fermenting: true });
    assert.deepEqual(
      line.map(({ label, items }) => [label, items.map(({ name, days }) => `${name}, ${days}`)]),
      [
        ["Conditioning", ["Sample Vienna Lager, 41 days"]],
        ["Cold crashing", ["Sample Porch Ale, 2 days left"]],
        ["Fermenting", ["Mystery beer, 9 days left", "Sample Pear Cider, 3 days"]],
      ],
    );
    assert.equal(count(h.database, "pours"), 0);
    // Only the quiet Tap has readings yet, and it stopped five hours ago.
    const quiet = h.tapService.listTaps().find((tap) => tap.name === "Sample Quiet Tap")!;
    assert.equal(count(h.database, "telemetry_measurements"), 80);
    assert.equal(count(h.database, "telemetry_measurements", quiet.id), 80);
    assert.equal(first.find((sensor) => sensor.tapId === quiet.id)?.online, false);
    assert.equal(readSettings(h.database).seeded, true);
  } finally {
    h.close();
  }
});

void test("sample Taps send pressure, and Taps 3 and 4 pour through a flow meter", () => {
  const h = harness();
  try {
    warm(h);
    const sensors = h.runner.listSensors();
    assert.deepEqual(
      sensors.map((sensor) => {
        const authority = h.telemetryService.getTapAuthority(sensor.tapId);
        return [authority.level, authority.condition, authority.flow].map(
          (role) => role?.sourceId === sensor.sourceId,
        );
      }),
      [
        [true, true, false],
        [true, true, false],
        [true, true, true],
        [false, true, true],
        [true, true, false],
        [true, true, false],
      ],
    );
    for (const sensor of sensors) {
      // 11 to 13 psi, stored in kPa.
      const pressure = h.telemetryService.getCurrentTapReading(sensor.tapId, "pressure");
      assert.ok(pressure !== null && pressure.value > 75 && pressure.value < 90);
    }
    const scaleAndFlow = sensors[2]!;
    const flowOnly = sensors[3]!;
    const capacityMl = h.detectorService.diagnostics(flowOnly.tapId).epoch!.snapshots.capacityMl;
    assert.equal(flowOnly.remainingMl, capacityMl);
    h.runner.pour(scaleAndFlow.tapId, 12);
    h.runner.pour(flowOnly.tapId, 12);
    // Both pours have finished flowing, and Tap 4's meter was read since, but the meters' quiet
    // periods have not passed.
    h.advance(10_000);
    assert.equal(count(h.database, "pours"), 0);
    const settling = h.runner.listSensors().find((sensor) => sensor.tapId === flowOnly.tapId)!;
    assert.equal(settling.status, "settling");
    assert.throws(() => h.runner.pour(flowOnly.tapId, 4), /ready/);
    // Tap 4's meter is read every 10 s, so its pour closes after 25 s without flow.
    h.advance(30_000);
    assert.equal(h.errors.length, 0);
    for (const sensor of [scaleAndFlow, flowOnly]) {
      const pours = newPours(h.database, sensor.tapId);
      assert.equal(pours.length, 1);
      assert.ok(Math.abs(pours[0]!.canonical_volume_ml - 12 * SIMULATION_OUNCE_ML) < 1e-6);
      const publicVolumeMl = h.detectorService.diagnostics(sensor.tapId).measurement!
        .publicVolumeMl!;
      // Tap 3's scale gives its volume; Tap 4 has only its recorded pours.
      assert.ok(Math.abs(publicVolumeMl - (sensor.remainingMl - 12 * SIMULATION_OUNCE_ML)) < 1);
    }
    assert.equal(count(h.database, "pours"), 2);
    assert.deepEqual(
      h.runner.listSensors().map((sensor) => sensor.status),
      [...Array<string>(5).fill("ready"), "offline"],
    );
    // A restarted simulator's meters count from zero again, which is a reset, not a pour.
    h.runner.stop();
    h.runner.start();
    h.advance(10_000);
    assert.equal(count(h.database, "pours"), 2);
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
  }
});

void test("Tap 4's flow meter answers with its own JSON, read like a real address", () => {
  const h = harness();
  try {
    warm(h);
    const { tapId, sourceId } = h.runner.listSensors()[3]!;
    assert.equal(h.pollingService.getSettings(sourceId).intervalSeconds, 10);
    assert.deepEqual(
      [...h.signalService.lastMessage(sourceId)!.fields.keys()],
      ["device", "flow.total_ml", "line.temp_c", "line.psi"],
    );
    const read = count(h.database, "telemetry_measurements", tapId);
    h.advance(30_000);
    assert.equal(count(h.database, "telemetry_measurements", tapId), read + 3);
    // 32 seconds of flow is one pour, though the meter was read only every 10 seconds.
    h.runner.pour(tapId, 64);
    h.advance(80_000);
    assert.equal(count(h.database, "pours"), 1);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("Tap 5's scale posts its own JSON, which its mapping turns into readings", () => {
  const h = harness();
  try {
    warm(h);
    const { tapId, sourceId, temperatureC } = h.runner.listSensors()[4]!;
    assert.deepEqual(
      [...h.signalService.lastMessage(sourceId)!.fields.keys()],
      ["device", "ts", "scale.kg", "beer.temp_f", "beer.psi"],
    );
    const temperature = h.telemetryService.getCurrentTapReading(tapId, "temperature")!;
    assert.ok(Math.abs(temperature.value - temperatureC) < 1e-6);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("Tap 2's backup sensor takes over while its first is off, pours included, and gives way again", () => {
  const h = harness();
  warm(h);
  const tap = h.tapService.listTaps().find(({ tapNumber }) => tapNumber === 2)!;
  const inUse = () => {
    const { level } = h.telemetryService.getTapInputs(tap.id);
    const id = level.find((input) => input.inUse)!.sourceId;
    return h.telemetryService.getSourceById(id)!.name;
  };
  // Quiet time passes in longer steps than a pour.
  const minutes = (count: number, step = 5_000) => h.advance(count * 60_000, step);
  minutes(11);
  assert.equal(inUse(), "Simulation sensor 2");
  h.runner.setOnline(tap.id, false);
  minutes(2);
  assert.equal(inUse(), "Simulation backup sensor");
  assert.equal(count(h.database, "pours"), 0, "two scales that disagree are no pour");

  // Back on, the first waits its five minutes; a pour meanwhile is seen by the backup, once.
  h.runner.setOnline(tap.id, true);
  minutes(1);
  h.runner.pour(tap.id, 16);
  minutes(2, 500);
  assert.equal(inUse(), "Simulation backup sensor");
  assert.equal(count(h.database, "pours", tap.id), 1);
  minutes(4);
  assert.equal(inUse(), "Simulation sensor 2");
  assert.equal(count(h.database, "pours", tap.id), 1);
  h.runner.pour(tap.id, 12);
  minutes(1, 500);
  assert.equal(count(h.database, "pours", tap.id), 2);
  assert.deepEqual(h.errors, []);
  h.close();
});

void test("the sample CO₂ tank keeps reporting after its mapping is changed", () => {
  const h = harness();
  warm(h);
  const { signalService } = h;
  const tank = () => h.equipmentService.list()[0]!.readings[0]?.value;
  const source = h.telemetryService.listSources().find(({ name }) => name === TANK_SCALE_NAME)!;
  const before = tank()!;
  const [row] = SAMPLE_TANK_MAPPING.rows;
  signalService.saveMapping(
    source.id,
    { ...SAMPLE_TANK_MAPPING, rows: [{ ...row!, offset: row!.offset + 0.1 }] },
    { revision: signalService.getInput(source.id).revision, taken: {} },
  );
  assert.equal(tank(), undefined);
  for (let step = 0; step < 6; step += 1) {
    h.time.now += 10_000;
    h.runner.tick();
  }
  // 100 g more, less what the minute used, and not 100 g more at every reading.
  assert.ok(tank()! > before + 50 && tank()! < before + 100);
  h.close();
});

void test("the sample CO₂ tank empties, warns before it runs out, and is replaced", () => {
  const h = harness();
  warm(h);
  const tank = () => h.equipmentService.list()[0]!;
  const passes = (minutes: number) => {
    // Its scale reports every ten seconds, whatever the Taps do between.
    for (let step = 0; step < minutes * 6; step += 1) {
      h.time.now += 10_000;
      h.runner.tick();
    }
    h.equipmentService.check(h.time.now);
  };
  assert.equal(tank().name, "Sample CO₂ tank");
  assert.deepEqual(tank().problems, []);
  passes(55);
  assert.deepEqual(tank().problems, ["equipment_weight"]);
  const low = tank().readings[0]!.value;
  assert.ok(low > 0 && low < 500);
  passes(20);
  assert.ok(tank().readings[0]!.value > 1_000, "a full tank replaced it");
  assert.deepEqual(tank().problems, []);
  h.close();
});

void test("a pour while Tap 5 is offline is found from the readings it sends late", () => {
  const h = harness();
  try {
    warm(h);
    const sensor = h.runner.listSensors()[4]!;
    h.runner.pour(sensor.tapId, 32);
    h.runner.setOnline(sensor.tapId, false);
    const droppedAt = h.time.now;
    const sent = count(h.database, "telemetry_measurements", sensor.tapId);
    h.advance(120_000, 500);
    assert.equal(h.runner.listSensors()[4]!.status, "offline");
    assert.equal(count(h.database, "telemetry_measurements", sensor.tapId), sent);
    assert.equal(count(h.database, "pours"), 0);

    h.runner.setOnline(sensor.tapId, true);
    h.advance(1_000);
    assert.equal(count(h.database, "telemetry_measurements", sensor.tapId), sent + 13);
    h.advance(10_000);
    const pours = newPours(h.database, sensor.tapId);
    assert.equal(pours.length, 1);
    assert.ok(Math.abs(pours[0]!.canonical_volume_ml - 32 * SIMULATION_OUNCE_ML) < 40);
    assert.ok(Date.parse(pours[0]!.started_at) < droppedAt + 30_000, "when it was poured");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("readings Tap 5 stored too long ago are dropped, and it works again", () => {
  const h = harness();
  try {
    warm(h);
    const { tapId } = h.runner.listSensors()[4]!;
    h.runner.setOnline(tapId, false);
    h.advance(60_000, 500);
    // The computer slept: no time passed for the runner, and the stored readings are stale.
    h.time.now += 7 * 60 * 60_000;
    h.runner.setOnline(tapId, true);
    h.advance(60_000);
    assert.equal(h.runner.listSensors()[4]!.error, null);
    assert.equal(h.runner.listSensors()[4]!.status, "ready");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("the sample data starts with a long pour and a dropout", () => {
  const h = harness();
  try {
    const quiet = h.seed().find((sensor) => !sensor.online)!;
    const pours = h.database
      .prepare<[string], { started_at: string; completed_at: string; volume: number }>(
        "SELECT started_at, completed_at, canonical_volume_ml AS volume FROM pours WHERE tap_id = ?",
      )
      .all(quiet.tapId);
    assert.equal(pours.length, 1);
    assert.ok(Date.parse(pours[0]!.completed_at) - Date.parse(pours[0]!.started_at) > 25_000);
    assert.ok(Math.abs(pours[0]!.volume - 64 * SIMULATION_OUNCE_ML) < 60);
    assert.ok(
      listConnectionLog(h.database, quiet.sourceId).some(
        (entry) => entry.code === "readings_resumed",
      ),
    );
  } finally {
    h.close();
  }
});

void test("one sample keg is low and another leaks slowly, at whatever time the data is made", () => {
  // 7 PM, when somebody pours, and 2 AM, when the check looks at the level.
  for (const hour of [0, 7]) {
    const h = harness();
    try {
      h.time.now = ORIGIN + hour * 60 * 60_000;
      h.seed();
      h.runner.start();
      const health = createHealthService(h.database, {
        now: () => new Date(h.time.now),
        timeZone: () => SIMULATION_TIME_ZONE,
      });
      for (let round = 0; round < 4; round += 1) {
        h.advance(40_000, 500);
        health.runSweepOnce(new Date(h.time.now));
      }
      const warnings = h.tapService.listTaps().flatMap(({ id, tapNumber }) =>
        health
          .evaluateTap(id, new Date(h.time.now))
          .checks.filter(
            ({ checkId, state }) =>
              state === "active" && (checkId === "low_keg" || checkId === "slow_leak"),
          )
          .map(({ checkId }) => `${tapNumber} ${checkId}`),
      );
      assert.deepEqual(warnings, ["2 slow_leak", "5 low_keg"], `${hour} h`);
    } finally {
      h.close();
    }
  }
});

void test("the sample data shows estimates, new kegs, a cider and ratings", () => {
  const h = harness();
  try {
    warm(h);
    const forecasts = createForecastService(h.database, { now: () => new Date(h.time.now) });
    const ratings = new RatingsService(h);
    const onTap = new Map(
      h.tapService
        .listTaps()
        .filter((tap) => tap.activeAssignment !== null)
        .map((tap) => [tap.tapNumber, tap.activeAssignment!]),
    );
    const shown = (tapNumber: number) => {
      const { daysRemaining, isNew } = forecasts.getForecast(onTap.get(tapNumber)!.fillId);
      return isNew ? "New!" : daysRemaining === null ? null : estimateWords(daysRemaining);
    };
    assert.deepEqual([1, 2, 3, 4, 5].map(shown), [
      "New!",
      "About 6 weeks",
      "About 5 weeks",
      "New!",
      "About 2 days",
    ]);
    const cider = h.beverageService.getBeverage(onTap.get(4)!.beverageId).effectivePresentation;
    assert.equal(cider.beverageType, "cider");
    assert.notEqual(cider.ibu, null);
    const given = (tapNumber: number) =>
      ratings
        .forFill(onTap.get(tapNumber)!.fillId)
        .reduce((sum, { count, blind }) => [sum[0]! + count, sum[1]! + blind], [0, 0]);
    assert.deepEqual(given(2), [12, 0]);
    assert.deepEqual(given(3), [11, 5]);
    assert.equal(h.tapService.getFillMystery(onTap.get(3)!.fillId).enabled, false);
  } finally {
    h.close();
  }
});

void test("seed is atomic and refuses an unmarked database with existing inventory", () => {
  const h = harness();
  try {
    const create = h.beverageService.createCustomBeverage.bind(h.beverageService);
    let calls = 0;
    h.beverageService.createCustomBeverage = (...args) => {
      if (++calls === 3) throw new Error("Injected seed failure");
      return create(...args);
    };
    assert.throws(() => h.seed(), /Injected seed failure/);
    for (const table of ["taps", "kegs", "beverages", "fills", "telemetry_sources"] as const)
      assert.equal(count(h.database, table), 0);
    assert.equal(readSettings(h.database).seeded, false);
    assert.deepEqual(listSensors(h.database), []);
    assert.equal(count(h.database, "simulation_fill_volumes"), 0);
    h.beverageService.createCustomBeverage = create;
    h.tapService.createTap({ tapNumber: 20 });
    assert.throws(
      () => h.seed(),
      (error: unknown) =>
        error instanceof ApplicationError && error.code === "simulation.database_not_empty",
    );
    assert.equal(count(h.database, "taps"), 1);
    assert.equal(count(h.database, "beverages"), 0);
  } finally {
    h.close();
  }
});

void test("default detector records each sized pour once through real ingestion with physical volume preserved", () => {
  const h = harness();
  try {
    warm(h);
    const before = h.runner.listSensors().filter((sensor) => sensor.online);
    // A 64 oz growler takes 32 seconds; Tap 5 pours past a scale that reports every 10 s.
    const ounces = [64, 12, 16, 1, 32];
    for (const [index, sensor] of before.entries()) h.runner.pour(sensor.tapId, ounces[index]!);
    assert.throws(() => h.runner.pour(before[0]!.tapId, 4), /ready/);
    assert.throws(() => h.runner.pour(before[0]!.tapId, 0), /between 1 and 64/);
    // A delayed scheduler need not hit perfectly spaced 100/200 ms boundaries.
    h.advance(60_000, 125);
    assert.equal(h.errors.length, 0);
    const pours = h.database
      .prepare<
        [],
        { tap_id: string; canonical_volume_ml: number; epoch_id: string; assignment_id: string }
      >(
        `SELECT tap_id, canonical_volume_ml, epoch_id, assignment_id FROM pours
         WHERE started_at >= '${new Date(ORIGIN).toISOString()}'`,
      )
      .all();
    assert.equal(pours.length, 5);
    for (const [index, sensor] of before.entries()) {
      const pour = pours.find((item) => item.tap_id === sensor.tapId)!;
      assert.ok(pour, `pour exists for ${ounces[index]} ounces`);
      assert.ok(
        Math.abs(pour.canonical_volume_ml - ounces[index]! * SIMULATION_OUNCE_ML) <=
          SIMULATION_OUNCE_ML * 0.1,
      );
      assert.equal(
        readFillVolume(h.database, h.tapService.getTap(sensor.tapId).activeAssignment!.fillId),
        readSensor(h.database, sensor.tapId)!.remainingMl,
      );
      assert.equal(pour.assignment_id, h.tapService.getTap(sensor.tapId).activeAssignment!.id);
      assert.equal(pour.epoch_id, h.detectorService.diagnostics(sensor.tapId).epoch!.id);
      assert.ok(
        Math.abs(
          readSensor(h.database, sensor.tapId)!.remainingMl -
            (sensor.remainingMl - ounces[index]! * SIMULATION_OUNCE_ML),
        ) < 1e-6,
      );
    }
    h.advance(10_000);
    assert.equal(count(h.database, "pours"), 5);
    assert.ok(
      h.runner
        .listSensors()
        .every((sensor) => sensor.status === (sensor.online ? "ready" : "offline")),
    );
    const fractionalSensor = h.runner.listSensors()[0]!;
    h.runner.pour(fractionalSensor.tapId, 7.3);
    h.advance(25_000, 125);
    assert.equal(h.errors.length, 0);
    assert.equal(count(h.database, "pours"), 6);
    const fractionalPours = h.database
      .prepare<[string], { canonical_volume_ml: number }>(
        "SELECT canonical_volume_ml FROM pours WHERE tap_id = ? ORDER BY started_at DESC",
      )
      .all(fractionalSensor.tapId);
    assert.equal(fractionalPours.length, 2);
    assert.ok(
      Math.abs(fractionalPours[0]!.canonical_volume_ml - 7.3 * SIMULATION_OUNCE_ML) <=
        SIMULATION_OUNCE_ML * 0.1,
    );
    const fractionalRemaining = readSensor(h.database, fractionalSensor.tapId)!.remainingMl;
    assert.ok(
      Math.abs(fractionalRemaining - (fractionalSensor.remainingMl - 7.3 * SIMULATION_OUNCE_ML)) <
        1e-6,
    );
    assert.equal(
      readFillVolume(
        h.database,
        h.tapService.getTap(fractionalSensor.tapId).activeAssignment!.fillId,
      ),
      fractionalRemaining,
    );
    h.advance(10_000);
    assert.equal(count(h.database, "pours"), 6);
    assert.ok(
      h.runner
        .listSensors()
        .every((sensor) => sensor.status === (sensor.online ? "ready" : "offline")),
    );
    assert.ok(count(h.database, "telemetry_ingest_receipts") > 100);
    // Tap 4's flow meter sends no keg-level reading.
    assert.deepEqual(
      h.database
        .prepare<[], { primary_kind: string | null }>(
          "SELECT DISTINCT primary_kind FROM telemetry_measurements ORDER BY primary_kind",
        )
        .all(),
      [{ primary_kind: null }, { primary_kind: "total_weight" }],
    );
  } finally {
    h.close();
  }
});

void test("deterministic idle noise causes no false pours and stalled ticks stay bounded", () => {
  const h = harness();
  try {
    warm(h);
    // The quiet Tap reports nothing while it is off.
    const online = () => h.runner.listSensors().filter((sensor) => sensor.online);
    const before = online();
    assert.equal(before.length, 5);
    for (const sensor of before) h.runner.setNoise(sensor.tapId, true);
    h.advance(30_000);
    assert.equal(count(h.database, "pours"), 0);
    assert.deepEqual(
      online().map((sensor) => sensor.remainingMl),
      before.map((sensor) => sensor.remainingMl),
    );
    assert.ok(online().every((sensor) => sensor.status === "ready"));
    const acceptedBefore = count(h.database, "telemetry_measurements");
    h.time.now += 60_000;
    assert.equal(h.runner.tick(), 5);
    assert.equal(h.runner.tick(), 0);
    assert.equal(count(h.database, "telemetry_measurements") - acceptedBefore, 5);
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
  }
});

void test("pause, stop and a real-file restart retain hardware state and never repeat a completed pour", () => {
  const directory = mkdtempSync(join("/tmp", "tapboard-simulation-test-"));
  const path = join(directory, "simulation.sqlite3");
  let h = harness(path);
  try {
    warm(h);
    const [pouring, offline] = h.runner.listSensors();
    h.runner.pour(pouring!.tapId, 4);
    h.advance(15_000);
    assert.equal(count(h.database, "pours"), 1);
    h.runner.setOnline(offline!.tapId, false);
    h.runner.setNoise(offline!.tapId, true);
    h.runner.setTemperature(offline!.tapId, 8);
    const sequence = readSensor(h.database, offline!.tapId)!.sequence;
    h.advance(5_000);
    assert.equal(readSensor(h.database, offline!.tapId)!.sequence, sequence);
    const before = listSensors(h.database);
    const keys = new Map(
      h.telemetryService.listSources().map((source) => [source.id, source.currentMachineKeyId]),
    );
    const time = h.time;
    h.runner.stop();
    h.time.now += 30_000;
    assert.equal(h.runner.tick(), 0);
    assert.deepEqual(listSensors(h.database), before);
    h.close();
    h = harness(path, time);
    assert.deepEqual(h.seed(), before);
    h.runner.start();
    const sensorSourceIds = new Set(before.map((sensor) => sensor.sourceId));
    for (const source of h.telemetryService
      .listSources()
      .filter((candidate) => sensorSourceIds.has(candidate.id))) {
      // Tapboard reads Tap 4's address itself, so that one has no key to replace.
      if (source.id === h.runner.listSensors()[3]!.sourceId) continue;
      assert.notEqual(source.currentMachineKeyId, keys.get(source.id));
      assert.ok(h.machineKeyService.get(keys.get(source.id)!)!.revokedAt !== null);
    }
    h.advance(15_000);
    assert.equal(count(h.database, "pours"), 1);
    assert.deepEqual(
      h.equipmentService.list().map(({ name, readings }) => [name, readings.length]),
      [["Sample CO₂ tank", 1]],
    );
    assert.equal(count(h.database, "taps"), 7);
    assert.equal(count(h.database, "beverages"), 14);
    assert.equal(readSensor(h.database, offline!.tapId)!.sequence, sequence);
    assert.equal(readSensor(h.database, offline!.tapId)!.noiseEnabled, true);
    assert.equal(readSensor(h.database, offline!.tapId)!.temperatureC, 8);
    h.runner.setOnline(offline!.tapId, true);
    h.advance(3_000);
    assert.ok(readSensor(h.database, offline!.tapId)!.sequence > sequence);
    assert.equal(count(h.database, "pours"), 1);
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("rotation, revocation and authority changes fail visibly without stealing authority or consuming volume", () => {
  const h = harness();
  try {
    warm(h);
    const [rotated, reassigned, revoked, healthy] = h.runner.listSensors();
    for (const sensor of [rotated!, reassigned!, revoked!]) h.runner.pour(sensor.tapId, 4);
    h.telemetryService.rotateSourceKey(rotated!.sourceId);
    h.telemetryService.setTapInputs(reassigned!.tapId, {
      level: [healthy!.sourceId],
      condition: [healthy!.sourceId],
      flow: [],
    });
    const key = h.telemetryService.getSourceById(revoked!.sourceId)!.currentMachineKeyId;
    h.machineKeyService.revoke(key);
    h.advance(1_000);
    for (const sensor of [rotated!, reassigned!, revoked!]) {
      const current = h.runner.listSensors().find((item) => item.tapId === sensor.tapId)!;
      assert.equal(current.status, "error");
      assert.ok(current.error);
      assert.equal(current.remainingMl, sensor.remainingMl);
    }
    assert.equal(
      h.telemetryService.getTapAuthority(reassigned!.tapId).level?.sourceId,
      healthy!.sourceId,
    );
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === healthy!.tapId)!.status,
      "ready",
    );
    assert.equal(count(h.database, "pours"), 0);
    h.runner.stop();
    h.runner.start();
    assert.equal(h.telemetryService.getSourceById(revoked!.sourceId)!.currentMachineKeyId, key);
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === revoked!.tapId)!.status,
      "error",
    );
  } finally {
    h.close();
  }
});

void test("restarting the simulator doesn't leave replaced sensor keys behind", () => {
  const h = harness();
  try {
    warm(h);
    const restart = () => {
      h.runner.stop();
      h.runner.start();
    };
    // The keys of the last start stay on record as revoked; older ones go.
    restart();
    const keys = count(h.database, "machine_api_keys");
    restart();
    restart();
    assert.equal(count(h.database, "machine_api_keys"), keys);
    h.advance(15_000);
    assert.equal(h.runner.listSensors()[0]!.status, "ready");
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
  }
});

void test("accepted-hook failure rolls back the physical state, receipt, measurement and detector transition together", () => {
  const h = harness();
  try {
    warm(h);
    const sensor = h.runner.listSensors()[0]!;
    const diagnostics = h.detectorService.diagnostics(sensor.tapId);
    const physicalVolume = readFillVolume(h.database, diagnostics.epoch!.fillId);
    const measurements = count(h.database, "telemetry_measurements", sensor.tapId);
    const receipts = count(h.database, "telemetry_ingest_receipts", sensor.tapId);
    h.runner.pour(sensor.tapId, 4);
    h.faults.tapId = sensor.tapId;
    h.advance(100);
    assert.deepEqual(readSensor(h.database, sensor.tapId), {
      tapId: sensor.tapId,
      sourceId: sensor.sourceId,
      remainingMl: sensor.remainingMl,
      temperatureC: sensor.temperatureC,
      online: sensor.online,
      noiseEnabled: sensor.noiseEnabled,
      sequence: sensor.sequence,
    });
    assert.deepEqual(h.detectorService.diagnostics(sensor.tapId), diagnostics);
    assert.equal(readFillVolume(h.database, diagnostics.epoch!.fillId), physicalVolume);
    assert.equal(count(h.database, "telemetry_measurements", sensor.tapId), measurements);
    assert.equal(count(h.database, "telemetry_ingest_receipts", sensor.tapId), receipts);
    assert.equal(h.runner.listSensors()[0]!.status, "error");
  } finally {
    h.close();
  }
});

void test("sample notifications observe a committed physical state from a separate database connection", () => {
  const directory = mkdtempSync(join("/tmp", "tapboard-simulation-commit-test-"));
  const path = join(directory, "simulation.sqlite3");
  const hooks: { onSampleCommitted?: (tapId: string) => void } = {};
  const h = harness(path, { now: ORIGIN }, hooks);
  let reader: DatabaseConnection | undefined;
  try {
    h.seed();
    reader = openDatabase(path);
    let notifications = 0;
    hooks.onSampleCommitted = (tapId) => {
      notifications += 1;
      assert.deepEqual(readSensor(reader!, tapId), readSensor(h.database, tapId));
      assert.ok(readSensor(reader!, tapId)!.sequence > 0);
      const fillId = h.tapService.getTap(tapId).activeAssignment!.fillId;
      assert.equal(readFillVolume(reader!, fillId), readSensor(reader!, tapId)!.remainingMl);
      assert.equal(
        count(reader!, "telemetry_measurements", tapId),
        count(h.database, "telemetry_measurements", tapId),
      );
    };
    h.runner.start();
    h.advance(100);
    assert.equal(notifications, 5);
    const failed = h.runner.listSensors()[0]!;
    h.faults.tapId = failed.tapId;
    notifications = 0;
    h.advance(500);
    // Taps 4 and 5 give readings every 10 s, so only Taps 2 and 3 do in this half second.
    assert.equal(notifications, 2);
    assert.equal(h.errors.length, 1);
  } finally {
    reader?.close();
    h.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("hidden taps keep measuring; stopping a mid-pour cancels future physical loss", () => {
  const h = harness();
  try {
    warm(h);
    const tap = h.runner.listSensors()[0]!;
    h.tapService.updateTap(tap.tapId, { enabled: false });
    h.runner.pour(tap.tapId, 16);
    h.advance(1_000);
    const partial = readSensor(h.database, tap.tapId)!;
    assert.ok(partial.remainingMl < tap.remainingMl);
    assert.ok(partial.remainingMl > tap.remainingMl - 16 * SIMULATION_OUNCE_ML);
    h.runner.stop();
    h.advance(20_000);
    assert.deepEqual(readSensor(h.database, tap.tapId), partial);
    h.runner.start();
    h.advance(20_000);
    assert.equal(readSensor(h.database, tap.tapId)!.remainingMl, partial.remainingMl);
    assert.ok(readSensor(h.database, tap.tapId)!.sequence > partial.sequence);
    assert.equal(h.runner.listSensors()[0]!.status, "ready");
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
  }
});

void test("normal renumber, move, kick and unused-tap deletion do not leave stale pour plans", async () => {
  const h = harness();
  try {
    warm(h);
    const [renumbered, moved, kicked, , destination] = h.runner.listSensors();
    h.tapService.updateTap(renumbered!.tapId, {
      tapNumber: 40,
      acknowledgeTelemetryEndpointImpact: true,
    });
    h.runner.pour(renumbered!.tapId, 4);
    h.runner.pour(moved!.tapId, 16);
    h.runner.pour(kicked!.tapId, 16);
    h.advance(1_000);
    const movedRemaining = readSensor(h.database, moved!.tapId)!.remainingMl;
    const kickedRemaining = readSensor(h.database, kicked!.tapId)!.remainingMl;
    h.tapService.unassign(destination!.tapId);
    h.tapService.moveFill({ tapId: moved!.tapId }, { targetTapId: destination!.tapId });
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === destination!.tapId)!.remainingMl,
      movedRemaining,
    );
    assert.equal(readSensor(h.database, destination!.tapId)!.remainingMl, destination!.remainingMl);
    await h.fillService.kickFill(h.tapService.getTap(kicked!.tapId).activeAssignment!.fillId);
    const unused = h.tapService.createTap({ tapNumber: 50 });
    insertSensor(h.database, {
      ...readSensor(h.database, renumbered!.tapId)!,
      tapId: unused.id,
      sequence: 0,
    });
    h.tapService.deleteTap(unused.id, { confirmation: tapDeletionConfirmationLabel(unused) });
    h.advance(15_000);
    assert.equal(h.errors.length, 0);
    assert.equal(h.runner.listSensors().length, 6);
    assert.equal(readSensor(h.database, unused.id), undefined);
    assert.equal(readSensor(h.database, moved!.tapId)!.remainingMl, movedRemaining);
    assert.equal(readSensor(h.database, kicked!.tapId)!.remainingMl, kickedRemaining);
    assert.equal(readSensor(h.database, destination!.tapId)!.remainingMl, movedRemaining);
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === moved!.tapId)!.status,
      "unassigned",
    );
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === kicked!.tapId)!.status,
      "unassigned",
    );
    // The renumbered Tap's pour, and the kicked Tap 3's partial pour: its flow meter records a
    // pour still open when the Fill ends.
    assert.equal(count(h.database, "pours"), 2);
    assert.equal(count(h.database, "pours", kicked!.tapId), 1);
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === renumbered!.tapId)!.tapNumber,
      40,
    );
  } finally {
    h.close();
  }
});

void test("Fill volume follows moves and replacement switches, and survives a runner restart", () => {
  const directory = mkdtempSync(join("/tmp", "tapboard-simulation-fill-test-"));
  const path = join(directory, "simulation.sqlite3");
  let h = harness(path);
  try {
    warm(h);
    const original = h.runner.listSensors()[0]!;
    const destination = h.runner.listSensors()[1]!;
    const assignment = h.tapService.getTap(original.tapId).activeAssignment!;
    h.runner.pour(original.tapId, 4);
    h.advance(15_000);
    const originalRemaining = readFillVolume(h.database, assignment.fillId)!;
    assert.ok(
      Math.abs(originalRemaining - (original.remainingMl - 4 * SIMULATION_OUNCE_ML)) < 1e-6,
    );
    assert.equal(count(h.database, "pours"), 1);

    h.tapService.unassign(destination.tapId);
    h.tapService.moveFill({ tapId: original.tapId }, { targetTapId: destination.tapId });
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === destination.tapId)!.remainingMl,
      originalRemaining,
    );
    assert.equal(readSensor(h.database, destination.tapId)!.remainingMl, destination.remainingMl);
    h.advance(2_500);
    assert.equal(readSensor(h.database, destination.tapId)!.remainingMl, originalRemaining);

    const replacementKeg = h.kegService.createKeg({
      kegNumber: 20,
      capacityMl: 12_000,
      currentTareG: 3_000,
    });
    const replacement = h.fillService.createFill({
      beverageId: assignment.beverageId,
      kegId: replacementKeg.id,
    });
    h.tapService.unassign(destination.tapId);
    h.tapService.assignFill(destination.tapId, { fillId: replacement.id });
    const rowsBeforeRead = count(h.database, "simulation_fill_volumes");
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === destination.tapId)!.remainingMl,
      replacementKeg.capacityMl,
    );
    assert.equal(count(h.database, "simulation_fill_volumes"), rowsBeforeRead);
    assert.equal(readFillVolume(h.database, replacement.id), undefined);
    assert.equal(readSensor(h.database, destination.tapId)!.remainingMl, originalRemaining);

    // A failed first sample does not persist the provisional full-Keg volume or its cache.
    h.faults.tapId = destination.tapId;
    h.advance(500);
    assert.equal(readFillVolume(h.database, replacement.id), undefined);
    assert.equal(readSensor(h.database, destination.tapId)!.remainingMl, originalRemaining);
    h.faults.tapId = null;
    h.runner.setOnline(destination.tapId, false);
    h.runner.setOnline(destination.tapId, true);
    h.advance(2_500);
    assert.equal(readFillVolume(h.database, replacement.id), replacementKeg.capacityMl);
    h.runner.pour(destination.tapId, 4);
    h.advance(15_000);
    const replacementRemaining = readFillVolume(h.database, replacement.id)!;
    assert.ok(
      Math.abs(replacementRemaining - (replacementKeg.capacityMl - 4 * SIMULATION_OUNCE_ML)) < 1e-6,
    );
    assert.equal(count(h.database, "pours"), 2);

    h.tapService.unassign(destination.tapId);
    h.tapService.assignFill(destination.tapId, { fillId: assignment.fillId });
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === destination.tapId)!.remainingMl,
      originalRemaining,
    );
    h.advance(2_500);
    const time = h.time;
    h.close();
    time.now += 30_000;
    h = harness(path, time);
    h.seed();
    assert.equal(
      h.runner.listSensors().find((sensor) => sensor.tapId === destination.tapId)!.remainingMl,
      originalRemaining,
    );
    h.runner.start();
    h.advance(15_000);
    assert.equal(readFillVolume(h.database, assignment.fillId), originalRemaining);
    assert.equal(readFillVolume(h.database, replacement.id), replacementRemaining);
    assert.equal(readSensor(h.database, destination.tapId)!.remainingMl, originalRemaining);
    assert.equal(count(h.database, "pours"), 2);
    assert.equal(count(h.database, "simulation_fill_volumes"), 9);
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Seed only a new, dedicated simulation database, through ordinary domain services. */
function seedLegacySimulation(dependencies: SimulationDependencies): readonly SimulationSensor[] {
  const { database, tapService, kegService, beverageService, fillService, telemetryService } =
    dependencies;
  return database.withTransaction(() => {
    if (readSettings(database).seeded) return listSensors(database);
    // A forgotten marker is never permission to mix examples into an existing installation.
    if (
      tapService.listTaps().length > 0 ||
      kegService.listKegs().length > 0 ||
      beverageService.listBeverages().length > 0 ||
      fillService.listFills().length > 0 ||
      telemetryService.listSources().length > 0 ||
      listSensors(database).length > 0
    ) {
      throw new ApplicationError({
        category: "conflict",
        code: "simulation.database_not_empty",
        clientMessage: "Simulation can only be initialized in an empty, separate database.",
      });
    }

    const actor = { actorType: "system" } as const;
    for (const [index, beer] of LEGACY_BEERS.entries()) {
      const { fraction, ...profile } = beer;
      const tapNumber = index + 1;
      const tap = tapService.createTap({ tapNumber, name: `Sample Tap ${tapNumber}` }, actor);
      const beverage = beverageService.createCustomBeverage(
        {
          ...profile,
          beverageType: "beer",
          fg: 1.012,
          description: "Fictional sample beer for the built-in Simulation workspace.",
        },
        actor,
      );
      const keg = kegService.createKeg(
        {
          kegNumber: tapNumber,
          label: `Sample Keg ${tapNumber}`,
          capacityMl: 19_000,
          currentTareG: 4_200,
        },
        actor,
      );
      const fill = fillService.createFill(
        { beverageId: beverage.beverage.id, kegId: keg.id },
        actor,
      );
      setFillVolume(database, fill.id, keg.capacityMl * fraction);
      // Initial plaintext is deliberately discarded. Each runner lifecycle rotates it in memory.
      const { source } = telemetryService.createSource(
        { name: `Simulation sensor ${tapNumber}` },
        actor,
      );
      telemetryService.setTapInputs(
        tap.id,
        { level: [source.id], condition: [source.id], flow: [] },
        actor,
      );
      tapService.assignFill(tap.id, { fillId: fill.id }, actor);
      insertSensor(database, {
        tapId: tap.id,
        sourceId: source.id,
        remainingMl: keg.capacityMl * fraction,
        temperatureC: 4 + index * 0.2,
        online: true,
        noiseEnabled: false,
        sequence: 0,
      });
    }

    const onDeckBeer = beverageService.createCustomBeverage(
      {
        name: "Harvest Märzen",
        beverageType: "beer",
        style: "Märzen",
        abv: 5.7,
        ibu: 24,
        srm: 12,
        fg: 1.013,
        fillGlass: "mug",
        description: "Fictional sample beer waiting On Deck in Simulation.",
      },
      actor,
    );
    const onDeckKeg = kegService.createKeg(
      { kegNumber: 7, label: "Sample On Deck Keg", capacityMl: 19_000, currentTareG: 4_200 },
      actor,
    );
    const onDeckFill = fillService.createFill(
      { beverageId: onDeckBeer.beverage.id, kegId: onDeckKeg.id },
      actor,
    );
    setFillVolume(database, onDeckFill.id, onDeckKeg.capacityMl);
    fillService.markOnDeck(onDeckFill.id, actor);
    setSeeded(database);
    return listSensors(database);
  });
}

void test("history snapshots retain selected batch values and real brewing/barrel inputs", () => {
  const h = harness();
  try {
    h.seed();
    const details = h.beverageService
      .listBeverages()
      .map(({ beverage }) => h.beverageService.getBeverage(beverage.id));
    assert.deepEqual(
      new Set(details.map((d) => d.effectivePresentation.name)),
      // Plus the cider on Tap 4, which has a custom recipe instead of a snapshot, and the
      // quiet Tap's long-named stout, which has no recipe.
      new Set([
        ...HISTORY_BEERS.map((b) => b.profile.name),
        "Sample Orchard Cider",
        "Grandpa Ferdinand's Bourbon Barrel-Aged Russian Imperial Stout",
        // Still being brewed.
        "Sample Vienna Lager",
        "Sample Porch Ale",
        "Sample Festbier",
        "Sample Pear Cider",
        "Sample Test Batch",
      ]),
    );
    for (const beer of HISTORY_BEERS) {
      const detail = details.find((d) => d.effectivePresentation.name === beer.profile.name)!;
      assert.equal(detail.effectivePresentation.fg, beer.profile.fg);
      assert.equal(detail.recipeSnapshot!.recipeJson, beer.snapshotJson);
      assert.equal(detail.recipeSnapshot!.sourceBatchId, beer.caseId);
      assert.equal(detail.recipeSnapshot!.state, "detached");
      assert.equal(detail.customRecipe, undefined);
      assert.equal(detail.sensoryOverrides, undefined);
      const snapshot = readBrewingInputs(JSON.parse(detail.recipeSnapshot!.recipeJson));
      assert.ok(snapshot);
      assert.equal(snapshot.format, "brewfather-export-v3");
      assert.ok(snapshot.ingredients.fermentables.items.length > 0);
      const flavor = resolveFlavorProfile({ brewingInputs: snapshot });
      assert.ok(flavor.axes.bitterness.value !== null);
      assert.ok(flavor.axes.body.value !== null);
      if (beer.caseId === "B026") {
        assert.ok(snapshot.processFacts.length > 0);
        assert.ok(flavor.processTags.includes("Bourbon barrel-aged"));
      }
    }
    assert.equal(h.telemetryService.listSources().length, 9);
  } finally {
    h.close();
  }
});

void test("legacy upgrade preserves IDs, pours, physical volumes, controls and five assignment lifecycles", () => {
  const h = harness();
  try {
    seedLegacySimulation(h);
    h.runner.start();
    h.advance(2500);
    const sensors = h.runner.listSensors();
    h.runner.pour(sensors[0]!.tapId, 4);
    h.advance(15000);
    h.runner.setNoise(sensors[5]!.tapId, true);
    h.runner.setTemperature(sensors[5]!.tapId, 8);
    h.runner.setOnline(sensors[5]!.tapId, false);
    h.runner.stop();
    const beforeSensors = listSensors(h.database);
    const beforeFills = h.fillService.listFills();
    const beforeTaps = h.tapService.listTaps();
    const physical = h.database
      .prepare("SELECT * FROM simulation_fill_volumes ORDER BY fill_id")
      .all();
    const pours = h.database.prepare("SELECT * FROM pours").all();
    const settings = readSettings(h.database);
    h.seed();
    assert.deepEqual(listSensors(h.database), beforeSensors);
    assert.deepEqual(
      h.database.prepare("SELECT * FROM simulation_fill_volumes ORDER BY fill_id").all(),
      physical,
    );
    assert.deepEqual(h.database.prepare("SELECT * FROM pours").all(), pours);
    assert.deepEqual(readSettings(h.database), settings);
    assert.deepEqual(
      new Set(h.fillService.listFills().map((f) => f.id)),
      new Set(beforeFills.map((f) => f.id)),
    );
    for (const tap of beforeTaps.slice(0, 5))
      assert.equal(h.tapService.getTap(tap.id).activeAssignment!.id, tap.activeAssignment!.id);
    assert.equal(h.tapService.getTap(beforeTaps[5]!.id).enabled, false);
    assert.equal(h.tapService.getTap(beforeTaps[5]!.id).activeAssignment, null);
    assert.deepEqual(
      h.fillService
        .listFills({ state: "on_deck" })
        .toSorted((a, b) => a.onDeckOrder! - b.onDeckOrder!)
        .map((f) => f.beverageName),
      ["Hefeweizen", "Spiced Lager"],
    );
    const writes = h.database.prepare<[], { n: number }>("SELECT total_changes() AS n").get()!.n;
    h.seed();
    assert.equal(
      h.database.prepare<[], { n: number }>("SELECT total_changes() AS n").get()!.n,
      writes,
    );
    h.runner.start();
    h.advance(2500);
    h.runner.pour(sensors[0]!.tapId, 4);
    h.advance(15000);
    assert.equal(count(h.database, "pours"), 2);
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
  }
});

void test("legacy customization and changed topology remain authoritative", () => {
  for (const customization of ["rename", "scalar", "recipe", "manual", "topology"] as const) {
    const h = harness();
    try {
      seedLegacySimulation(h);
      const tap = h.tapService.listTaps()[0]!;
      const id = tap.activeAssignment!.beverageId;
      const current = h.beverageService.getBeverage(id);
      if (customization === "rename")
        h.beverageService.updateCustomBeverage(id, current.beverage.updatedAt, { name: "My beer" });
      if (customization === "scalar")
        h.beverageService.updateCustomBeverage(id, current.beverage.updatedAt, { og: 1.05 });
      if (customization === "recipe")
        h.beverageService.updateCustomBeverage(id, current.beverage.updatedAt, {
          recipe: { notes: "My recipe" },
        });
      if (customization === "manual") h.beverageService.updateSensoryOverrides(id, { roast: 0 });
      if (customization === "topology") h.tapService.updateTap(tap.id, { name: "My tap" });
      const before = h.beverageService.getBeverage(id);
      const assignments = h.tapService.listTaps().map((t) => t.activeAssignment!.id);
      h.seed();
      assert.deepEqual(
        h.tapService.listTaps().map((t) => t.activeAssignment!.id),
        assignments,
      );
      assert.equal(h.fillService.listFills({ state: "on_deck" }).length, 1);
      const after = h.beverageService.getBeverage(id);
      if (customization !== "topology") assert.deepEqual(after, before);
      else assert.equal(after.effectivePresentation.name, "Oktoberfest");
      assert.equal(
        h.beverageService.getBeverage(h.tapService.listTaps()[1]!.activeAssignment!.beverageId)
          .effectivePresentation.name,
        "Saison",
      );
    } finally {
      h.close();
    }
  }
});

void test("legacy import failure rolls back profiles, snapshots, topology and density epochs", () => {
  const h = harness();
  try {
    seedLegacySimulation(h);
    h.runner.start();
    h.advance(2500);
    h.runner.stop();
    const before = h.database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[];
    const snapshot = () =>
      before.map(({ name }) => [name, h.database.prepare(`SELECT * FROM ${name}`).all()]);
    const rows = snapshot();
    const attach = h.beverageService.attachOfflineRecipeSnapshot.bind(h.beverageService);
    let calls = 0;
    h.beverageService.attachOfflineRecipeSnapshot = (...args) => {
      if (++calls === 3) throw new Error("Injected history import failure");
      return attach(...args);
    };
    assert.throws(() => h.seed(), /Injected history import failure/);
    assert.deepEqual(snapshot(), rows);
  } finally {
    h.close();
  }
});
