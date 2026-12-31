import { rmSync } from "node:fs";

import { createApplication, createDefaultOutboundRuntime } from "../../src/application.ts";
import { createAuthService } from "../../src/features/auth/service.ts";
import { createBeverageService } from "../../src/features/beverages/service.ts";
import { createFillService } from "../../src/features/fills/service.ts";
import { createKegService } from "../../src/features/kegs/service.ts";
import { createMachineKeyService } from "../../src/features/machine-keys/service.ts";
import { createSecretsService } from "../../src/features/secrets/service.ts";
import { createTapService } from "../../src/features/taps/service.ts";
import { DetectorService } from "../../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../../src/features/telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../../src/features/telemetry/telemetry-validation.ts";
import { openDatabase } from "../../src/infrastructure/database/connection.ts";
import { createLogger } from "../../src/infrastructure/logging.ts";
import { startFakeBroker, toFakeBroker } from "../fixtures/fake-broker.ts";
import { startFakeHomeAssistant } from "../fixtures/fake-home-assistant.ts";

const databasePath = process.env.TAPBOARD_E2E_DATABASE_PATH ?? "/tmp/tapboard-issue-76-e2e.sqlite3";
const port = Number.parseInt(process.env.TAPBOARD_E2E_PORT ?? "4176", 10);
if (!Number.isSafeInteger(port) || port < 1 || port > 65_535)
  throw new Error("TAPBOARD_E2E_PORT must be a valid TCP port.");
const origin = `http://127.0.0.1:${port}`;
const secretKey = Buffer.alloc(32, 7).toString("base64url");
const LIVE_MYSTERY_SECRET = "LIVE_MYSTERY_SECRET_77";
rmSync(databasePath, { force: true });
for (const suffix of ["", "-wal", "-shm"])
  rmSync(`${databasePath}.simulation.sqlite3${suffix}`, { force: true });

const database = openDatabase(databasePath);
const auth = createAuthService(database, { canonicalOrigin: origin });
await auth.resetPin("1234", { actorType: "system" });
const secrets = createSecretsService(database, { rootKey: secretKey });
const beverages = createBeverageService(database, { secretsService: secrets });
const detector = new DetectorService(database);
const taps = createTapService(database, { extensionPort: detector });
const kegs = createKegService(database);
const fills = createFillService(database, {
  beverageService: beverages,
  assignmentPort: taps.asFillAssignmentPort(),
});
const telemetry = new TelemetryService({
  database,
  machineKeyService: createMachineKeyService(database),
  authorityExtensionPort: detector,
  acceptedExtensionPort: detector,
});
const source = telemetry.createSource({ name: "Private fixture source" }).source;
beverages.setBrewfatherAccount({
  userId: "PRIVATE_BREWFATHER_USER",
  apiKey: "PRIVATE_BREWFATHER_API_KEY",
});
beverages.setBrewfatherSyncEnabled(false);
// Batches from an earlier sync: one is added as a beverage, and one waits to be.
for (const [id, batch] of [
  ["fixture-lager", "Fixture Linked Lager"],
  ["fixture-bock", "Fixture Waiting Bock"],
] as const)
  database
    .prepare(
      `INSERT INTO brewfather_candidate_cache
       (id, account_id, source_batch_id, batch_name, status, raw_summary_json,
        summary_fingerprint, synced_at)
       VALUES (?, 'default', ?, ?, 'Completed', ?, ?, ?)`,
    )
    .run(
      crypto.randomUUID(),
      id,
      batch,
      '{"beverageType":"beer","style":"Munich Helles","measuredAbv":4.8}',
      id.padEnd(64, "0"),
      "2026-08-15T12:00:00.000Z",
    );
beverages.linkBrewfatherCandidate({ sourceBatchId: "fixture-lager" });

const beverage = beverages.createCustomBeverage({
  name: "E2E Pale Ale",
  beverageType: "beer",
  style: "American Pale Ale",
  abv: 5.4,
  displayColor: "#D97706",
  description: "A bright test fixture with a bounded description.",
});
const keg = kegs.createKeg({
  kegNumber: 1,
  label: "On Deck",
  capacityMl: 19_000,
  currentTareG: 4_200,
});
const fill = fills.createFill({
  beverageId: beverage.beverage.id,
  kegId: keg.id,
  fillDate: "2026-08-15",
});
fills.markOnDeck(fill.id);
for (let number = 1; number <= 6; number += 1)
  taps.createTap({
    tapNumber: number,
    name: `Fixture Tap ${number}`,
    enabled: true,
    ...(number === 1 ? { notes: "PRIVATE_MAINTENANCE_NOTE" } : {}),
  });
const measuredBeverage = beverages.createCustomBeverage({
  name: `Measured fixture beer (${LIVE_MYSTERY_SECRET})`,
  beverageType: "beer",
  style: `Pale Ale (${LIVE_MYSTERY_SECRET})`,
  abv: 5,
  description: `Measured fixture description ${LIVE_MYSTERY_SECRET}`,
  recipe: {
    notes: `Bounded fixture recipe <safe-note> ${LIVE_MYSTERY_SECRET}\nMash | hold & café`,
    ingredients: [
      {
        name: `Pale <malt> | 二 ${LIVE_MYSTERY_SECRET}`,
        amount: 4.5,
        unit: "kg | bag",
        note: "safe & measured\n& <ingredient-note>",
      },
    ],
    steps: [
      {
        name: "Mash & hold | rest",
        temperatureC: 66,
        timeMinutes: 60,
        note: `step <note> & café\n${LIVE_MYSTERY_SECRET}`,
      },
    ],
  },
});
beverages.updateSensoryOverrides(measuredBeverage.beverage.id, {
  bitterness: 3,
  sweetness: 2,
  body: 3,
  roast: 0,
  tartness: 1,
  alcohol: 2,
});
const measuredKeg = kegs.createKeg({
  kegNumber: 2,
  label: "Measured fixture keg",
  capacityMl: 19_000,
  currentTareG: 4_200,
});
const measuredFill = fills.createFill({
  beverageId: measuredBeverage.beverage.id,
  kegId: measuredKeg.id,
  fillDate: "2026-08-15",
});
const measuredTap = taps.listTaps().find((tap) => tap.tapNumber === 1)!;
telemetry.setTapInputs(measuredTap.id, {
  level: [source.id],
  condition: [source.id],
  flow: [],
});
taps.assignFill(measuredTap.id, { fillId: measuredFill.id });
const mysteryBeverage = beverages.createCustomBeverage({
  name: "MYSTERY_SECRET_DO_NOT_LEAK_77 name",
  beverageType: "beer",
  style: "MYSTERY_SECRET_DO_NOT_LEAK_77 style",
  abv: 7.1,
  displayColor: "#8B5CF6",
  description: "MYSTERY_SECRET_DO_NOT_LEAK_77 description",
  recipe: {
    notes: "MYSTERY_SECRET_DO_NOT_LEAK_77 recipe notes",
    ingredients: [
      {
        name: "MYSTERY_SECRET_DO_NOT_LEAK_77 ingredient",
        amount: 1,
        unit: "kg",
        note: "MYSTERY_SECRET_DO_NOT_LEAK_77 ingredient note",
      },
    ],
    steps: [
      {
        name: "MYSTERY_SECRET_DO_NOT_LEAK_77 step",
        temperatureC: 66,
        timeMinutes: 60,
        note: "MYSTERY_SECRET_DO_NOT_LEAK_77 step note",
      },
    ],
  },
});
const mysteryKeg = kegs.createKeg({
  kegNumber: 3,
  label: "Mystery fixture keg",
  capacityMl: 19_000,
  currentTareG: 4_200,
});
const mysteryFill = fills.createFill({
  beverageId: mysteryBeverage.beverage.id,
  kegId: mysteryKeg.id,
  fillDate: "2026-08-15",
});
const mysteryTap = taps.listTaps().find((tap) => tap.tapNumber === 3)!;
taps.assignFill(mysteryTap.id, { fillId: mysteryFill.id });
taps.updateAssignmentMystery(mysteryTap.id, {
  enabled: true,
  revealBeverageType: false,
  revealStyle: false,
  revealAbv: false,
  revealIbu: false,
  revealOg: false,
  revealFg: false,
  revealSrm: false,
  revealDescription: false,
  revealRecipe: false,
  revealSensory: false,
  revealHistory: false,
});
// Stable, ordinary public competitors reserved for the Issue #78 Tap Wars E2E
// lifecycle. Tap 1 and Tap 3 remain the Issue #77 measured/Mystery fixtures.
for (const [tapNumber, kegNumber, name] of [
  [4, 4, "Tap Wars Amber"],
  [5, 5, "Tap Wars Lager"],
] as const) {
  const competitorBeverage = beverages.createCustomBeverage({
    name,
    beverageType: "beer",
    style: "Fixture style",
    abv: 5,
    description: `Dedicated Tap Wars fixture for Tap ${tapNumber}.`,
  });
  const competitorKeg = kegs.createKeg({
    kegNumber,
    label: `Tap Wars keg ${tapNumber}`,
    capacityMl: 19_000,
    currentTareG: 4_200,
  });
  const competitorFill = fills.createFill({
    beverageId: competitorBeverage.beverage.id,
    kegId: competitorKeg.id,
    fillDate: "2026-08-15",
  });
  const competitorTap = taps.listTaps().find((tap) => tap.tapNumber === tapNumber);
  if (competitorTap === undefined) throw new Error(`Expected fixture Tap ${tapNumber}.`);
  taps.assignFill(competitorTap.id, { fillId: competitorFill.id });
}
const measurementStart = Date.now();
for (let index = 0; index < 5; index += 1) {
  telemetry.ingestSingle(
    source,
    1,
    validateExternalTelemetryPayload({
      client_sample_id: `fixture-measurement-${index}`,
      measured_at: new Date(measurementStart + index * 250).toISOString(),
      measurement: { kind: "remaining_volume", value: 12_000, unit: "ml" },
      temperature: { value: 4, unit: "c" },
    }),
  );
}
const measuredAssignment = taps.getTap(measuredTap.id).activeAssignment;
const measuredEpoch = database
  .prepare<[string], { id: string }>(
    "SELECT id FROM telemetry_epochs WHERE fill_id = ? AND ended_at IS NULL ORDER BY started_at_epoch_ms DESC LIMIT 1",
  )
  .get(measuredFill.id);
if (measuredAssignment === null || measuredEpoch === undefined) {
  throw new Error("Expected the measured fixture assignment and telemetry epoch.");
}
database
  .prepare<unknown[]>(
    `INSERT INTO pours (
      id, effect_key, fill_id, tap_id, assignment_id, epoch_id, detector_session_id,
      canonical_volume_ml, started_at, completed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(
    "00000000-0000-4000-8000-000000000077",
    "issue-77-e2e-history-pour",
    measuredFill.id,
    measuredTap.id,
    measuredAssignment.id,
    measuredEpoch.id,
    "issue-77-e2e-history-session",
    500,
    "2026-08-15T11:59:00.000Z",
    "2026-08-15T11:59:30.000Z",
    "2026-08-15T11:59:30.000Z",
  );
const now = "2026-08-15T12:00:00.000Z";
const insertPrivateTap = database.prepare(`
  INSERT INTO taps (
    id, tap_number, name, enabled, first_used_at, retired_at,
    gas_type, serving_pressure_kpa, line_length_mm, line_diameter_mm,
    notes, created_at, updated_at
  ) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, NULL, ?, ?, ?)
`);
insertPrivateTap.run(
  "00000000-0000-4000-8000-000000000008",
  8,
  "Disabled fixture",
  0,
  null,
  "PRIVATE_DISABLED_NOTE",
  now,
  now,
);
insertPrivateTap.run(
  "00000000-0000-4000-8000-000000000009",
  9,
  "Retired fixture",
  1,
  now,
  "PRIVATE_RETIRED_NOTE",
  now,
  now,
);
database.close();

// A home with as many entities as a real one, at an address the tests know.
const homeAssistant = await startFakeHomeAssistant(port + 2);
for (let number = 1; number <= 1_000; number += 1)
  homeAssistant.set(`sensor.room_${number}`, {
    state: String(number / 10),
    name: `Room ${number} temperature`,
    unit: "°C",
  });
homeAssistant.set("sensor.keg_1_weight", { state: "23.5", name: "Keg 1 weight", unit: "kg" });
homeAssistant.set("sensor.keg_1_temperature", {
  state: "39.2",
  name: "Keg 1 temperature",
  unit: "°F",
});

// One broker behind every mqtt:// address, with a scale that sends every second.
const broker = await startFakeBroker();
broker.publish("cellar/keg-9", '{"kg":12.5}', true);
const brokerScale = setInterval(
  () => broker.publish("cellar/keg-1", '{"kg":23.5,"line":{"temperature":4.1}}', true),
  1_000,
);

const application = createApplication({
  mqttListenMs: 1_200,
  createOutboundRuntime: (options) =>
    createDefaultOutboundRuntime(options, { mqtt: toFakeBroker(broker) }),
  // Fake devices behind every JSON address: the browser tests never read a real one.
  fetchJson: ({ url }) =>
    Promise.resolve(
      url.includes("broken")
        ? { problem: "polling.http_404" }
        : { text: '{"flow":{"liters":12.5},"line":{"temperature":4.1},"door":"closed"}' },
    ),
  config: {
    host: "127.0.0.1",
    port,
    requireClientBuild: true,
    databasePath,
    shutdownGraceMs: 2_000,
    canonicalExternalOrigin: origin,
    trustedProxies: [],
    sessionInactivityMs: 86_400_000,
    sessionAbsoluteMs: 86_400_000,
    secretKey,
    secretKeyState: "available",
  },
  logger: createLogger({ sink: () => undefined }),
});

await application.start();
async function stop(): Promise<void> {
  await application.stop();
  clearInterval(brokerScale);
  await broker.close();
  await homeAssistant.close();
  process.exit(0);
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
