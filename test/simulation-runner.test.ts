import { predictRecipeFlavor } from "../src/features/story/flavor/server-catalog.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { listConnectionLog } from "../src/features/connectors/repository.ts";
import { readBrewingInputs } from "../src/features/beverages/brewing-inputs.ts";
import {
  insertSensor,
  listSensors,
  readFillVolume,
  readSensor,
  readSettings,
} from "../src/features/simulation/repository.ts";
import { SIMULATION_OUNCE_ML } from "../src/features/simulation/runner.ts";
import { createHealthService } from "../src/features/health/service.ts";
import { SIMULATION_TIME_ZONE } from "../src/features/simulation/seed.ts";
import { estimateWords } from "../src/shared/forecasting/forecast.ts";
import { createForecastService } from "../src/features/forecasting/service.ts";
import { RatingsService } from "../src/features/ratings/service.ts";
import { HISTORY_BEERS } from "../src/features/simulation/history-beers.ts";
import { effective } from "../src/shared/story/profile.ts";
import { TastingRepository } from "../src/features/tasting/repository.ts";
import { tapDeletionConfirmationLabel } from "../src/features/taps/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { ApplicationError } from "../src/shared/errors.ts";
import { count, harness, ORIGIN, warm } from "./fixtures/simulation-harness.ts";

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
      if (beer.caseId === "B026") assert.equal(detail.sensoryOverrides?.tartness, 0);
      else assert.equal(detail.sensoryOverrides, undefined);
      const repo = new TastingRepository(h.database);
      if (beer.caseId === "B058") {
        assert.equal(repo.history(detail.beverage.id).length, 2);
        assert.deepEqual(repo.latest(detail.beverage.id)?.words, []);
      }

      const snapshot = readBrewingInputs(JSON.parse(detail.recipeSnapshot!.recipeJson));
      assert.ok(snapshot);
      assert.equal(snapshot.format, "brewfather-export-v3");
      assert.ok(snapshot.ingredients.fermentables.items.length > 0);
      const flavor = predictRecipeFlavor(snapshot);
      assert.ok(flavor.axes.bitterness.stop !== null);
      assert.ok(flavor.axes.body.stop !== null);
      if (beer.caseId === "B026") {
        assert.ok(snapshot.processFacts.length > 0);
        assert.ok(effective(flavor, snapshot).flavor.processTags.includes("Bourbon barrel-aged"));
      }
    }
    assert.equal(h.telemetryService.listSources().length, 9);
  } finally {
    h.close();
  }
});
