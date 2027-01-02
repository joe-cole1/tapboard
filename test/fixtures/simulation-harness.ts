import assert from "node:assert/strict";

import { createBeverageService } from "../../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../../src/features/display/index.ts";
import { createFillService } from "../../src/features/fills/service.ts";
import { createKegService } from "../../src/features/kegs/service.ts";
import { createMachineKeyService } from "../../src/features/machine-keys/service.ts";
import { SimulationRunner } from "../../src/features/simulation/runner.ts";
import { seedSimulation } from "../../src/features/simulation/seed.ts";
import { createTapService } from "../../src/features/taps/service.ts";
import { PollingService } from "../../src/features/signals/polling.ts";
import { createSecretsService } from "../../src/features/secrets/service.ts";
import { SignalService } from "../../src/features/signals/service.ts";
import { DetectorService } from "../../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../../src/features/telemetry/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../../src/infrastructure/database/connection.ts";
import { equipmentFor } from "./equipment.ts";

export const ORIGIN = Date.parse("2026-01-01T00:00:00.000Z");

export function harness(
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
export function newPours(database: DatabaseConnection, tapId?: string) {
  return database
    .prepare<[string], { tap_id: string; started_at: string; canonical_volume_ml: number }>(
      "SELECT tap_id, started_at, canonical_volume_ml FROM pours WHERE started_at >= ?",
    )
    .all(new Date(ORIGIN).toISOString())
    .filter((pour) => tapId === undefined || pour.tap_id === tapId);
}

export function count(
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

export function warm(h: ReturnType<typeof harness>) {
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
