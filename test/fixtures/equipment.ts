import { EquipmentService } from "../../src/features/equipment/service.ts";
import { createHealthService } from "../../src/features/health/service.ts";
import type { TelemetryService } from "../../src/features/telemetry/service.ts";
import type { DatabaseConnection } from "../../src/infrastructure/database/connection.ts";

/** Equipment for a test that is about something else. */
export const equipmentFor = (
  database: DatabaseConnection,
  telemetryService: TelemetryService,
  clock: () => Date = () => new Date(),
): EquipmentService =>
  new EquipmentService({
    database,
    healthService: createHealthService(database, { now: clock }),
    telemetryService,
    clock,
  });

/** Stands in for the service where a test has no database. */
export const NO_EQUIPMENT = {
  list: () => [],
  listForConnection: () => [],
  readingAges: () => ({ oldAfterMs: 300_000, missingAfterMs: 1_800_000 }),
};
