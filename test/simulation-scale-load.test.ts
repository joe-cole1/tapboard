import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createHealthService } from "../src/features/health/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { listSensors } from "../src/features/simulation/repository.ts";
import type { SimulationDependencies } from "../src/features/simulation/types.ts";
import { SimulationRunner } from "../src/features/simulation/runner.ts";
import { seedSimulation } from "../src/features/simulation/seed.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../src/features/display/index.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { PollingService } from "../src/features/signals/polling.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const ORIGIN = Date.parse("2026-01-01T00:00:00.000Z");

function workspace(context: TestContext) {
  const time = { now: ORIGIN };
  const faults: { tapId: string | null } = { tapId: null };
  const committed: string[] = [];
  const now = () => new Date(time.now);
  const database = openDatabase(":memory:");
  const detectorService = new DetectorService(database, { now });
  const tapService = createTapService(database, { extensionPort: detectorService, now });
  const kegService = createKegService(database, { now });
  const beverageService = createBeverageService(database, { now });
  const fillService = createFillService(database, {
    beverageService,
    assignmentPort: tapService.asFillAssignmentPort(),
    now,
  });
  const telemetryService = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database, { now }),
    authorityExtensionPort: detectorService,
    acceptedExtensionPort: {
      onAcceptedSample(db, event) {
        if (event.tapId === faults.tapId) throw new Error("Injected failure");
        detectorService.onAcceptedSample(db, event);
      },
    },
    clock: now,
  });
  const equipmentService = equipmentFor(database, telemetryService, now);
  const signalService = new SignalService({
    database,
    telemetryService,
    detectorService,
    equipmentService,
    clock: now,
  });
  const dependencies: SimulationDependencies = {
    database,
    detectorService,
    tapService,
    kegService,
    beverageService,
    fillService,
    telemetryService,
    equipmentService,
    signalService,
    pollingService: new PollingService({
      database,
      telemetryService,
      signalService,
      secretsService: createSecretsService(database),
      clock: now,
      fetch: () => assert.fail("the sample workspace never uses the network"),
    }),
    displayService: createDisplaySettingsService(database),
  };
  seedSimulation(dependencies, now);
  const runner = new SimulationRunner(dependencies, {
    clock: now,
    autoSchedule: false,
    onSampleCommitted: (id) => committed.push(id),
  });
  context.after(() => {
    runner.stop();
    database.close();
  });
  runner.start();
  const tapId = (number: number) =>
    tapService.listTaps().find((tap) => tap.tapNumber === number)!.id;
  return {
    ...dependencies,
    runner,
    faults,
    committed,
    tapId,
    now,
    advance(ms: number) {
      for (let passed = 0; passed < ms; passed += 100) {
        time.now += 100;
        runner.tick();
      }
    },
    weight: (number: number) =>
      telemetryService
        .listRecentWeights(tapId(number), sourceOf(tapId(number)), 5)
        .map(({ grams }) => grams),
  };
  function sourceOf(id: string): string {
    return listSensors(database).find((sensor) => sensor.tapId === id)!.sourceId;
  }
}

void test("anything can stand on a sample scale, also on a Tap without a keg", (context) => {
  const w = workspace(context);
  w.advance(3_000);
  w.runner.setLoad(w.tapId(1), "empty_keg");
  w.advance(3_000);
  assert.ok(w.weight(1).every((grams) => Math.abs(grams - 4_310) < 3));
  assert.throws(() => w.runner.pour(w.tapId(1), 4), /back on its scale/u);
  w.tapService.unassign(w.tapId(1));
  w.runner.setLoad(w.tapId(1), "known_weight");
  w.advance(3_000);
  assert.ok(w.weight(1).every((grams) => Math.abs(grams - 11_339.8) < 3));
  // Tap 5's scale sends its own JSON, and Tap 4 has no scale.
  w.runner.setLoad(w.tapId(5), "nothing");
  w.advance(3_000);
  assert.ok(w.weight(5).every((grams) => grams < 3));
  assert.throws(() => w.runner.setLoad(w.tapId(4), "nothing"), /no scale/u);
});

void test("a sample scale that fails stops no other, and one that works updates open pages", (context) => {
  const w = workspace(context);
  w.advance(3_000);
  w.runner.setLoad(w.tapId(1), "nothing");
  w.committed.length = 0;
  w.advance(2_000);
  assert.ok(w.committed.includes(w.tapId(1)));
  w.faults.tapId = w.tapId(1);
  w.advance(2_000);
  w.committed.length = 0;
  w.advance(3_000);
  assert.ok(w.committed.includes(w.tapId(2)));
  assert.equal(w.committed.includes(w.tapId(1)), false);
  assert.notEqual(w.runner.listSensors().find(({ tapNumber }) => tapNumber === 1)!.error, null);
});

void test("checking a sample scale under a keg records no pour", (context) => {
  const w = workspace(context);
  w.advance(3_000);
  const pours = () =>
    w.database.prepare<[], { n: number }>("SELECT count(*) AS n FROM pours").get()!.n;
  const before = pours();
  w.detectorService.pauseLevel(w.tapId(1));
  for (const load of ["nothing", "known_weight", "keg"] as const) {
    w.runner.setLoad(w.tapId(1), load);
    w.advance(3_000);
  }
  w.detectorService.resumeLevel(w.tapId(1));
  w.advance(6_000);
  assert.equal(pours(), before);
  assert.equal(w.runner.listSensors().find(({ tapNumber }) => tapNumber === 1)!.status, "ready");
});

void test("the sample data has cleaned lines and a kicked keg that isn't clean", (context) => {
  const w = workspace(context);
  const health = createHealthService(w.database, { now: w.now });
  const cleaning = health.getLineCleaning(w.tapId(1));
  assert.equal(cleaning.cleanedAt, "2025-12-27T00:00:00.000Z");
  assert.equal(cleaning.dueAt, "2026-01-10T00:00:00.000Z");
  assert.equal(health.getLineCleaning(w.tapId(2)).dueAt, null);
  assert.equal(createKegService(w.database).listUncleaned().length, 1);
});
