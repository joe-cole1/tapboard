import type { TestContext } from "node:test";

import { createBeverageService } from "../../src/features/beverages/service.ts";
import type { ConnectorDependencies } from "../../src/features/connectors/registry.ts";
import { ConnectionService } from "../../src/features/connectors/service.ts";
import { createFillService } from "../../src/features/fills/service.ts";
import { createHealthService } from "../../src/features/health/service.ts";
import { createKegService } from "../../src/features/kegs/service.ts";
import { createMachineKeyService } from "../../src/features/machine-keys/service.ts";
import { createSecretsService } from "../../src/features/secrets/service.ts";
import type { MappingRow } from "../../src/features/signals/mapping.ts";
import { SignalService } from "../../src/features/signals/service.ts";
import { createTapService } from "../../src/features/taps/service.ts";
import { DetectorService } from "../../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../../src/features/telemetry/service.ts";
import { openDatabase } from "../../src/infrastructure/database/connection.ts";

/** A full keg on a scale that reports kg, unless a test says otherwise. */
export const row = (values: Partial<MappingRow>): MappingRow => ({
  field: "weight",
  metric: "total_weight",
  unit: "kg",
  scale: 1,
  offset: 0,
  tapNumber: 1,
  ...values,
});

/**
 * One Tap with a full keg, and the services a mapped connection feeds; time moves only when a test
 * says so.
 */
export function signalTaproom(
  context: TestContext,
  connectors: Partial<ConnectorDependencies> = {},
) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  let time = Date.parse("2026-12-24T15:00:00.000Z");
  const now = () => new Date(time);
  const detector = new DetectorService(database, { now });
  const health = createHealthService(database, { now });
  const taps = createTapService(database, { extensionPort: detector, now });
  const kegs = createKegService(database, { now });
  const beverages = createBeverageService(database, { now });
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
    now,
  });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
    authorityExtensionPort: detector,
    acceptedExtensionPort: detector,
    readingFreshnessMs: (tapId) => health.readingFreshnessMs(tapId),
    clock: now,
  });
  const signals = new SignalService({
    database,
    telemetryService: telemetry,
    detectorService: detector,
    clock: now,
  });
  const secrets = createSecretsService(database, {
    rootKey: Buffer.alloc(32, 7).toString("base64url"),
  });
  const connections = new ConnectionService({
    database,
    telemetryService: telemetry,
    signalService: signals,
    tapService: taps,
    healthService: health,
    beverageService: beverages,
    outboundService: { list: () => [] },
    now,
    ...connectors,
  });
  const { beverage } = beverages.createCustomBeverage({ name: "Beer", beverageType: "beer" });
  const tap = taps.createTap({ tapNumber: 1 });
  const keg = kegs.createKeg({ kegNumber: 1, capacityMl: 19_000, currentTareG: 4_000 });
  taps.assignFill(tap.id, {
    fillId: fills.createFill({ beverageId: beverage.id, kegId: keg.id }).id,
  });
  return {
    database,
    detector,
    telemetry,
    signals,
    secrets,
    connections,
    now,
    tapId: tap.id,
    /** Moves time on in steps of a second, as the application's own timers do. */
    pass: async (seconds: number, tick: () => void | Promise<void>) => {
      for (let step = 0; step < seconds; step += 1) {
        time += 1_000;
        await tick();
        detector.processDue();
      }
    },
    pours: () =>
      database
        .prepare<[], { ml: number }>("SELECT canonical_volume_ml AS ml FROM pours ORDER BY rowid")
        .all()
        .map(({ ml }) => Math.round(ml)),
  };
}
