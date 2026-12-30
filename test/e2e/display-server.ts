/**
 * A dashboard of its own for public-display.spec.ts, which stops and restarts it and fills it with
 * beers the shared fixture server does not have. Fake data only.
 *
 * node test/e2e/display-server.ts <port> <database path>
 * Prints one JSON line when it is ready. An existing database is opened as it is.
 */
import { existsSync } from "node:fs";
import { mock } from "node:test";

import { createApplication } from "../../src/application.ts";
import { createBeverageService } from "../../src/features/beverages/service.ts";
import { createFillService } from "../../src/features/fills/service.ts";
import { createHealthService } from "../../src/features/health/service.ts";
import { createKegService } from "../../src/features/kegs/service.ts";
import { createMachineKeyService } from "../../src/features/machine-keys/service.ts";
import { createTapService } from "../../src/features/taps/service.ts";
import { DetectorService } from "../../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../../src/features/telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../../src/features/telemetry/telemetry-validation.ts";
import { openDatabase } from "../../src/infrastructure/database/connection.ts";
import { createLogger } from "../../src/infrastructure/logging.ts";

const HOUR_MS = 3_600_000;
const port = Number(process.argv[2]);
const databasePath = process.argv[3];
if (!Number.isSafeInteger(port) || databasePath === undefined)
  throw new Error("Usage: display-server.ts <port> <database path>");

const DESCRIPTION =
  "Roast, vanilla, bourbon, coconut and dark cherry, with a long description that keeps going " +
  "well past what a card can show, then goes on about the barrel, the yeast and the weather.";
/** Name, style, level, age of the last reading in hours; a null level is a keg without a scale. */
const BEERS: readonly (readonly [string, string, number | null, number] | null)[] = [
  [
    "Grandpa Ferdinand's Bourbon Barrel-Aged Russian Imperial Stout",
    "Russian Imperial Stout / Specialty Wood-Aged Beer",
    0.79,
    0,
  ],
  ["Donaudampfschifffahrtsgesellschaftskapitänsbräu", "Munich Dunkel", 0.47, 0],
  ["Low Keg Lager", "Pilsner", 0.05, 0],
  ["Quiet Sensor Saison", "Saison", 0.63, 5],
  ["No Sensor Porter", "American Porter", null, 0],
  null,
  ["Oktoberfest", "Märzen", 0.9, 0],
  ["The Neighbour's Very Hoppy Harvest Pale Ale", "American Pale Ale", 0.3, 0],
  ["Hazy IPA", "New England IPA", 1, 0],
  ["Cream Ale", "Cream Ale", 0.5, 0],
  ["Citra Pale", "Pale Ale", 0.5, 0],
  ["Spiced Winter Warmer", "Winter Warmer", 0.6, 0],
];

function seed(path: string): string {
  const database = openDatabase(path);
  const started = Date.now();
  let clock = started - 6 * HOUR_MS;
  const now = () => new Date(clock);
  const detector = new DetectorService(database, { now });
  const taps = createTapService(database, { extensionPort: detector, now });
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const machineKeyService = createMachineKeyService(database);
  const telemetry = new TelemetryService({
    database,
    machineKeyService,
    authorityExtensionPort: detector,
    acceptedExtensionPort: detector,
    clock: now,
  });
  for (const [index, beer] of BEERS.entries()) {
    clock = started - 6 * HOUR_MS;
    const tapNumber = index + 1;
    const tap = taps.createTap({ tapNumber, enabled: true });
    if (beer === null) continue;
    const [name, style, level, ageHours] = beer;
    const beverage = beverages.createCustomBeverage({
      name,
      style,
      beverageType: "beer",
      abv: 12.5,
      ibu: 85,
      og: 1.112,
      fg: 1.024,
      srm: 12,
      description: DESCRIPTION,
    });
    const keg = kegs.createKeg({ kegNumber: tapNumber, capacityMl: 19_000, currentTareG: 4_200 });
    const fill = fills.createFill({ beverageId: beverage.beverage.id, kegId: keg.id });
    if (level === null) {
      taps.assignFill(tap.id, { fillId: fill.id });
      continue;
    }
    const { source } = telemetry.createSource({ name: `Fake scale ${tapNumber}` });
    telemetry.setTapInputs(tap.id, {
      level: [source.id],
      condition: [source.id],
      flow: [],
    });
    taps.assignFill(tap.id, { fillId: fill.id });
    clock = started - ageHours * HOUR_MS - 4_000;
    for (let sample = 0; sample < 8; sample += 1) {
      clock += 300;
      telemetry.ingestSingle(
        source,
        tapNumber,
        validateExternalTelemetryPayload({
          client_sample_id: `display-${tapNumber}-${sample}`,
          measured_at: now().toISOString(),
          readings: [
            { metric: "remaining_volume", value: 19_000 * level, unit: "ml" },
            { metric: "temperature", value: 4, unit: "c" },
          ],
        }),
      );
    }
    // Tap 3's reading grows old within a test; every other limit is far away.
    createHealthService(database).updateTapOverride(tap.id, {
      scale_availability:
        tapNumber === 3
          ? { degradedAfterMs: 20_000, activeAfterMs: 24 * HOUR_MS }
          : { degradedAfterMs: HOUR_MS, activeAfterMs: 24 * HOUR_MS },
    });
  }
  const story = taps.listTaps()[0]!.id;
  database.close();
  return story;
}

// The fixture's readings age only when a test advances the server clock.
mock.timers.enable({ apis: ["Date"], now: Date.now() });
process.on("message", (advance: unknown) => {
  if (typeof advance !== "number") return;
  mock.timers.setTime(Date.now() + advance);
  process.send?.("clock advanced");
});

const story = existsSync(databasePath) ? null : seed(databasePath);
const application = createApplication({
  config: {
    host: "127.0.0.1",
    port,
    databasePath,
    shutdownGraceMs: 500,
    canonicalExternalOrigin: `http://127.0.0.1:${port}`,
  },
  logger: createLogger({ sink: () => undefined }),
});
await application.start();
process.stdout.write(`${JSON.stringify({ story })}\n`);
async function stop(): Promise<void> {
  await application.stop();
  process.exit(0);
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
