import { predictRecipeFlavor } from "../story/flavor/server-catalog.ts";
import { LIVE_JUDGING_DISCUSSION } from "../judging/lifecycle.ts";
import { readEntry } from "../../shared/judging/entry.ts";
import type { PartyJudgingService } from "../judging/party-service.ts";
import { PartyRepository } from "../tasting-parties/repository.ts";
import { TastingRepository } from "../tasting/repository.ts";

import { readBrewingInputs } from "../beverages/brewing-inputs.ts";
import { upsertSensoryOverrides } from "../beverages/repository.ts";
import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../shared/errors.ts";
import { calendarDay, zonedInstant } from "../../shared/time-zone.ts";
import { saveBrewingStatus, saveBrewingVisibility } from "../beverages/repositories/brewing.ts";
import { DAY_MS } from "../../shared/forecasting/forecast.ts";
import { createHealthService } from "../health/service.ts";
import { createMachineKeyService } from "../machine-keys/service.ts";
import { RatingsService } from "../ratings/service.ts";
import { randomPartyToken } from "../tasting-parties/service.ts";
import type { Rating } from "../ratings/types.ts";
import { createTapService } from "../taps/service.ts";
import { DetectorService } from "../telemetry/detector-service.ts";
import { insertCompletedPourIdempotently } from "../telemetry/repositories/detector.ts";
import { mergeTelemetryRollup } from "../telemetry/repository.ts";
import { TelemetryService } from "../telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../telemetry/telemetry-validation.ts";
import { HISTORY_BEERS } from "./history-beers.ts";
import { insertSensor, listSensors, readSettings, setFillVolume, setSeeded } from "./repository.ts";
import {
  BACKUP_SENSOR_NAME,
  FLOW_ONLY_TAP,
  SAMPLE_POLLING_MAPPING,
  SAMPLE_TANK_MAPPING,
  SAMPLE_TANK_NAME,
  SAMPLE_WEBHOOK_MAPPING,
  SIMULATION_OUNCE_ML,
  SLOW_SAMPLE_MS,
  SLOW_SCALE_TAP,
  sampleTankMessage,
  TANK_SCALE_NAME,
} from "./runner.ts";
import type { SimulationDependencies, SimulationSensor } from "./types.ts";

/** Tap 3 has a scale and a flow meter (flow pours, scale truth); Tap 4 has only a flow meter. */
const SCALE_AND_FLOW_TAP = 3;
/** Tap 2 has a second scale that takes over while its first is switched off. */
const FALLBACK_TAP = 2;
/** Shown on Tap 4's connection. The sample workspace never reads it: the runner answers for it. */
const SAMPLE_POLLING_SETTINGS = {
  url: "http://192.168.1.50/status",
  intervalSeconds: SLOW_SAMPLE_MS / 1000,
  allowPrivateNetwork: true,
  headerName: "",
  headerValue: "",
};
// A flow-only Tap reads its Fill as full until pours are recorded, so Tap 4's keg starts full.
// Tap 5's is low and will be empty in a few days.
const FRACTIONS = [0.93, 0.78, 0.6, 1, 0.15, 1, 1] as const;
/** Kegs that have been on their Tap for so many days show an estimate; the others are new. */
const DAYS_ON_TAP: Readonly<Record<number, number>> = { 2: 12, 3: 20, 5: 13 };
/** This Tap's keg has lost beer slowly for the last nights. */
const LEAKING_TAP = 2;
const LEAK_ML_PER_HOUR = 50;
/** Somebody pours at 7 PM, so never in the hours that the slow leak check looks at. */
const EVENING_MINUTE = 19 * 60;
const HOUR_MS = 60 * 60_000;
/** The flow meter's Tap pours the cider; the beer from the history stays without a keg. */
const CIDER_TAP = FLOW_ONLY_TAP;

/** Tap 7's scale reports every 10 seconds. */
const QUIET_SAMPLE_MS = 10_000;
const GROWLER_SAMPLES = 20;
const DROPOUT_SAMPLES = 60;
const GROWLER_ML = 64 * SIMULATION_OUNCE_ML;

/**
 * Tap 7 pours a beer with a very long name, and its scale went quiet five hours ago: the services
 * here run on a clock set back that far. Switching the sensor on in the simulator revives it.
 * Before that it saw one growler filled, then lost its network for ten minutes and sent the
 * readings it had stored late.
 * The spare sensor, which no Tap uses, once sent a reading for Tap 1, so its history on
 * Connections shows a refusal.
 */
function seedQuietSensors(dependencies: SimulationDependencies, startedAt: Date): void {
  const { database, beverageService, kegService, fillService } = dependencies;
  const actor = { actorType: "system" } as const;
  const quietSince = startedAt.getTime() - 5 * 60 * 60_000;
  const sampleCount = GROWLER_SAMPLES + DROPOUT_SAMPLES;
  let clock = quietSince - (sampleCount - 1) * QUIET_SAMPLE_MS;
  const now = () => new Date(clock);
  const detector = new DetectorService(database, { now });
  const tapService = createTapService(database, { extensionPort: detector, now });
  const telemetryService = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
    authorityExtensionPort: detector,
    acceptedExtensionPort: detector,
    readingFreshnessMs: (tapId) => createHealthService(database).readingFreshnessMs(tapId),
    clock: now,
  });
  const stout = beverageService.createCustomBeverage(
    {
      name: "Grandpa Ferdinand's Bourbon Barrel-Aged Russian Imperial Stout",
      beverageType: "beer",
      style: "Russian Imperial Stout / Specialty Wood-Aged Beer",
      abv: 12.5,
      ibu: 85,
      og: 1.112,
      fg: 1.024,
      srm: 40,
      fillGlass: "goblet",
      description:
        "Fictional sample beer for the built-in Simulation workspace, with a name, a style and a " +
        "description that are longer than a Tap card can show in full.",
    },
    actor,
  );
  const keg = kegService.createKeg(
    {
      kegNumber: HISTORY_BEERS.length + 3,
      label: "Sample Quiet Keg",
      capacityMl: 19_000,
      currentTareG: 4_200,
    },
    actor,
  );
  const fill = fillService.createFill({ beverageId: stout.beverage.id, kegId: keg.id }, actor);
  const remainingMl = keg.capacityMl * 0.63;
  const tap = tapService.createTap({ tapNumber: 7, name: "Sample Quiet Tap" }, actor);
  const { source } = telemetryService.createSource({ name: "Simulation sensor 7" }, actor);
  telemetryService.setTapInputs(
    tap.id,
    { level: [source.id], condition: [source.id], flow: [] },
    actor,
  );
  tapService.assignFill(tap.id, { fillId: fill.id }, actor);
  const { tareG, densityGPerMl } = detector.diagnostics(tap.id).epoch!.snapshots;
  const firstAt = clock;
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const measuredAt = firstAt + sample * QUIET_SAMPLE_MS;
    // Everything measured during the dropout arrives together at its end.
    clock = sample < GROWLER_SAMPLES ? measuredAt : quietSince;
    // The growler fills over four readings, from the seventh to the tenth.
    const leftToPour = GROWLER_ML * (1 - Math.min(1, Math.max(0, (sample - 6) / 3.2)));
    telemetryService.ingestSingle(
      source,
      7,
      validateExternalTelemetryPayload({
        measured_at: new Date(measuredAt).toISOString(),
        readings: [
          {
            metric: "total_weight",
            value: tareG + (remainingMl + leftToPour) * densityGPerMl,
            unit: "g",
          },
          { metric: "temperature", value: 5, unit: "c" },
          { metric: "pressure", value: 12, unit: "psi" },
        ],
      }),
    );
  }
  setFillVolume(database, fill.id, remainingMl);
  const spare = telemetryService.createSource({ name: "Simulation spare sensor" }, actor);
  telemetryService.ingestSingle(
    spare.source,
    1,
    validateExternalTelemetryPayload({
      measured_at: now().toISOString(),
      readings: [{ metric: "temperature", value: 5, unit: "c" }],
    }),
  );
  insertSensor(database, {
    tapId: tap.id,
    sourceId: source.id,
    remainingMl,
    temperatureC: 5,
    online: false,
    noiseEnabled: false,
    sequence: 0,
  });
}

/** Puts a keg on its Tap some days ago and pours a few glasses from it every evening since. */
function assignDaysAgo(
  { database }: SimulationDependencies,
  tapId: string,
  fillId: string,
  { days, pouredMl, now }: { days: number; pouredMl: number; now: Date },
): void {
  const glasses = Math.max(1, Math.round(pouredMl / days / (12 * SIMULATION_OUNCE_ML)));
  const eveningMs = glasses * 30 * 60_000;
  // The last evening that is over; the keg came early enough for the first one.
  const lastDay = calendarDay(
    new Date(now.getTime() - eveningMs - EVENING_MINUTE * 60_000),
    SIMULATION_TIME_ZONE,
  );
  const evening = (day: number) =>
    zonedInstant(lastDay - days + 1 + day, EVENING_MINUTE, SIMULATION_TIME_ZONE).getTime();
  const assignedAt = Math.min(now.getTime() - days * DAY_MS, evening(0) - HOUR_MS);
  const clock = () => new Date(assignedAt);
  const detector = new DetectorService(database, { now: clock });
  const { assignment } = createTapService(database, {
    extensionPort: detector,
    now: clock,
  }).assignFill(tapId, { fillId }, { actorType: "system" });
  const epochId = detector.diagnostics(tapId).epoch!.id;
  for (let glass = 0; glass < days * glasses; glass += 1) {
    const startedAt = evening(Math.floor(glass / glasses)) + (glass % glasses) * 30 * 60_000;
    const completedAt = new Date(startedAt + 20_000).toISOString();
    const id = randomUUID();
    insertCompletedPourIdempotently(database, {
      id,
      effectKey: id,
      fillId,
      tapId,
      assignmentId: assignment.id,
      epochId,
      detectorSessionId: id,
      canonicalVolumeMl: pouredMl / (days * glasses),
      startedAt: new Date(startedAt).toISOString(),
      completedAt,
      createdAt: completedAt,
    });
  }
}

/** The hourly history of a scale whose keg drips, up to an hour ago. */
function seedSlowLeak(
  { database }: SimulationDependencies,
  tapId: string,
  remainingMl: number,
  now: Date,
): void {
  const { tareG, densityGPerMl } = new DetectorService(database).diagnostics(tapId).epoch!
    .snapshots;
  // Long enough for two whole nights at any time of the day.
  for (let hoursAgo = 60; hoursAgo >= 1; hoursAgo -= 1) {
    const reading = {
      tapId,
      metric: "total_weight",
      value: tareG + (remainingMl + hoursAgo * LEAK_ML_PER_HOUR) * densityGPerMl,
      measuredAtEpochMs: now.getTime() - hoursAgo * HOUR_MS,
    };
    mergeTelemetryRollup(database, "hourly", reading);
    mergeTelemetryRollup(database, "daily", reading);
  }
}

/** Ratings for two kegs; the second was a mystery during its first ones. */
function seedRatings({ database, tapService }: SimulationDependencies): void {
  const actor = { actorType: "system" } as const;
  const ratings = new RatingsService({ database, tapService });
  const tap = (tapNumber: number) =>
    tapService.listTaps().find((candidate) => candidate.tapNumber === tapNumber)!;
  const rate = (tapNumber: number, given: Readonly<Record<Rating, number>>) => {
    for (const [rating, count] of Object.entries(given))
      for (let index = 0; index < count; index += 1) ratings.rate(tap(tapNumber).id, rating);
  };
  rate(2, { not_for_me: 1, good: 4, love_it: 7 });
  const { fillId } = tap(3).activeAssignment!;
  tapService.setFillMystery(fillId, { mystery: true }, actor);
  rate(3, { not_for_me: 0, good: 2, love_it: 3 });
  tapService.setFillMystery(fillId, { mystery: false }, actor);
  rate(3, { not_for_me: 2, good: 3, love_it: 1 });
}

/** What the sample guests pick: bitterness, body, finish, and a word. */
type SampleAnswer = readonly [number, number, number, string];

/**
 * Three group tastings: one is open with four beverages, one of them a mystery and one with a long
 * name; one waits for its host, with a tie; and one is finished.
 */
function seedGroupTastings(
  { tapService, beverageService }: SimulationDependencies,
  judging: PartyJudgingService,
): void {
  const taps = tapService.listTaps();
  const onTap = (tapNumber: number) => {
    const tap = taps.find((candidate) => candidate.tapNumber === tapNumber)!;
    const { beverageId, fillId } = tap.activeAssignment!;
    return { beverageId, fillId, tapNumber };
  };
  const nameOf = (beverageId: string) =>
    beverageService.getBeverage(beverageId).effectivePresentation.name;
  const start = (
    beers: readonly { beverageId: string; fillId: string | null; tapNumber: number | null }[],
  ) =>
    judging.startTasting(
      randomUUID(),
      beers.map(({ beverageId, fillId, tapNumber }) => ({
        beverageId,
        fillId,
        snapshot: {
          name: nameOf(beverageId),
          evaluatedAt: "",
          fillId,
          kegNumber: null,
          tapNumber,
          daysSinceBrew: null,
          daysSinceFill: null,
          daysSinceTap: null,
          entry: null,
          blind: false,
          mystery: false,
        },
      })),
      {
        showBeer: true,
        showGroupImmediately: true,
        showStyle: true,
        showPredictions: false,
        isPublic: true,
      },
      judging.defaults(),
    );
  /** One guest, with an answer for each beer from the first one on. */
  const taste = (id: string, answers: readonly SampleAnswer[]) => {
    const { linkCode, beers } = judging.tasting(id);
    const browser = randomPartyToken();
    let credential: string | undefined;
    for (const [index, [bitterness, body, finish, word]] of answers.entries()) {
      const saved = judging.submitCasual(
        linkCode,
        { browser, credential, submissionId: randomUUID() },
        {
          body: String(body),
          finish: String(finish),
          ...(beers[index]!.party.beer ? { bitterness: String(bitterness) } : {}),
          [`word_${word}`]: "1",
        },
        index + 1,
      );
      credential = saved.sessionToken ?? credential;
    }
  };

  const mystery = onTap(CIDER_TAP);
  tapService.setFillMystery(mystery.fillId, { mystery: true }, { actorType: "system" });
  const open = start([onTap(1), onTap(2), mystery, onTap(7)]);
  taste(open, [
    [1, 2, 2, "bready"],
    [2, 1, 0, "spicy"],
    [0, 1, 1, "apple"],
  ]);
  taste(open, [
    [1, 2, 1, "toasty"],
    [1, 1, 0, "citrus"],
  ]);
  taste(open, [[2, 3, 2, "bready"]]);

  const ended = start([onTap(3), onTap(5)]);
  taste(ended, [
    [2, 3, 1, "chocolate"],
    [2, 4, 3, "roast"],
  ]);
  taste(ended, [
    [2, 2, 2, "coffee"],
    [3, 4, 3, "chocolate"],
  ]);
  judging.endTasting(ended);

  const wheat = beverageService
    .listBeverages()
    .find(({ effectivePresentation }) => effectivePresentation.name === "Hefeweizen")!;
  const finished = start([{ beverageId: wheat.beverage.id, fillId: null, tapNumber: null }]);
  taste(finished, [[0, 2, 2, "banana"]]);
  taste(finished, [[1, 2, 1, "clove"]]);
  taste(finished, [[0, 1, 2, "banana"]]);
  judging.endTasting(finished);
  const { beers, version } = judging.tasting(finished);
  judging.saveTasting(
    finished,
    new Map(
      beers.map(({ party }) => [
        party.id,
        { isLeftOut: false, ties: {}, stillGreen: false, newer: undefined },
      ]),
    ),
    version!,
  );
}

function seedJudgingParty(
  dependencies: SimulationDependencies,
  judging: PartyJudgingService,
  now: Date,
) {
  const { tapService, beverageService, fillService, database } = dependencies;
  const tap = tapService.listTaps().find(({ tapNumber }) => tapNumber === 3);
  const assignment = tap?.activeAssignment;
  if (!tap || !assignment) throw new Error("Sample judging requires the porter on Tap 3.");
  const { name } = beverageService.getBeverage(assignment.beverageId).effectivePresentation;
  const fill = fillService.getFill(assignment.fillId);
  const id = randomUUID();
  const entry = readEntry({ format: "beer", styleId: "13C", serving: "Draft", entryNumber: "003" });
  judging.start(
    {
      id,
      beverageId: assignment.beverageId,
      fillId: assignment.fillId,
      showPredictions: false,
      showBeer: false,
    },
    {
      name,
      evaluatedAt: now.toISOString(),
      fillId: fill.id,
      kegNumber: fill.kegNumber,
      tapNumber: tap.tapNumber,
      daysSinceBrew: null,
      daysSinceFill: Math.floor((now.getTime() - Date.parse(fill.fillDate)) / DAY_MS),
      daysSinceTap: Math.floor((now.getTime() - Date.parse(assignment.assignedAt)) / DAY_MS),
      entry,
      blind: true,
      mystery: false,
    },
    false,
    null,
  );
  const code = new PartyRepository(database).get(id)!.code;
  for (const [index, flavor] of [11, 15, 20].entries()) {
    const submissionId = randomUUID();
    judging.submitSheet(
      { code },
      { browser: randomPartyToken(), submissionId },
      {
        submissionId,
        expectedRevision: 0,
        fields: {
          displayName: "Sample Judge " + (index + 1),
          "score.aroma": "8",
          "score.appearance": "2",
          "score.flavor": String(flavor),
          "score.mouthfeel": "4",
          "score.overall": "7",
          "observation.overall": "Toasted malt carries through the finish.",
          "descriptor.Toast": "Present",
        },
      },
    );
  }
  judging.control(id, judging.host(id).session.version, { act: "close" });
  if (LIVE_JUDGING_DISCUSSION)
    judging.control(id, judging.host(id).session.version, { act: "start_round" });
}

/** Two lines cleaned lately; Tap 1 also has a reminder, so its next cleaning has a date. */
function seedLineCleanings({ database, tapService }: SimulationDependencies, now: Date): void {
  const actor = { actorType: "system" } as const;
  const health = createHealthService(database);
  const taps = tapService.listTaps();
  for (const [tapNumber, days] of [
    [1, 5],
    [2, 9],
  ] as const) {
    const tap = taps.find((candidate) => candidate.tapNumber === tapNumber)!;
    if (tapNumber === 1)
      health.updateTapOverride(
        tap.id,
        { line_cleaning_due: { enabled: true, intervalDays: 14 } },
        actor,
      );
    health.recordMaintenance(
      tap.id,
      {
        maintenanceType: "line_cleaned",
        performedAt: new Date(now.getTime() - days * DAY_MS).toISOString(),
      },
      actor,
    );
  }
}

/** A CO₂ tank on a scale that belongs to no Tap, with a warning before it runs out. */
function seedTank({ equipmentService, signalService }: SimulationDependencies): void {
  const actor = { actorType: "system" } as const;
  const tank = equipmentService.create({ name: SAMPLE_TANK_NAME, kind: "co2_tank" }, actor);
  equipmentService.setLimits(
    tank.id,
    "total_weight",
    { low: 500, high: null, durationMs: 10 * 60_000 },
    tank.updatedAt,
    actor,
  );
  const { source } = signalService.createWebhook(
    { name: TANK_SCALE_NAME, keyInAddress: false },
    actor,
  );
  signalService.saveMapping(
    source.id,
    SAMPLE_TANK_MAPPING,
    { revision: signalService.getInput(source.id).revision, taken: {} },
    actor,
  );
  signalService.receive(source, sampleTankMessage());
}

/** Seed only a new, dedicated simulation database, through ordinary domain services. */
/** The sample household's zone, so its Admin dates show a zone other than UTC. */
export const SIMULATION_TIME_ZONE = "America/New_York";

/**
 * Batches in every group of the bottom line: with Brewfather's steps, set by hand, one a mystery
 * and one that only Admin shows.
 */
function seedBrewing(dependencies: SimulationDependencies, now: Date): void {
  const { beverageService, database, displayService } = dependencies;
  const daysFromNow = (days: number) => new Date(now.getTime() + days * DAY_MS).toISOString();
  const step = (temperatureC: number, from: number, to: number) => ({
    name: "Primary",
    temperatureC,
    startsAt: daysFromNow(from),
    endsAt: daysFromNow(to),
  });
  const batches = [
    ["Sample Vienna Lager", "Vienna Lager", "Conditioning", 41, []],
    ["Sample Porch Ale", "Blonde Ale", "Fermenting", 12, [step(19, -12, -2), step(2, -2, 2)]],
    ["Sample Festbier", "Festbier", "Fermenting", 5, [step(11, -5, 9), step(1, 9, 14)]],
    ["Sample Pear Cider", "Perry", "Fermenting", 3, []],
    ["Sample Test Batch", "Experimental Beer", "Conditioning", 6, []],
  ] as const;
  for (const [name, style, status, days, steps] of batches) {
    const { beverage } = beverageService.createCustomBeverage(
      { name, style, beverageType: name.endsWith("Cider") ? "cider" : "beer" },
      { actorType: "system" },
    );
    saveBrewingStatus(
      database,
      beverage.id,
      { status, since: daysFromNow(-days), steps },
      now.toISOString(),
    );
    saveBrewingVisibility(
      database,
      beverage.id,
      { hidden: name === "Sample Test Batch", mystery: name === "Sample Festbier" },
      now.toISOString(),
    );
  }
  displayService.updateBottomLineSettings({
    expectedRevision: displayService.getBottomLineSettings().revision,
    showOnDeck: true,
    showConditioning: true,
    showColdCrashing: true,
    showFermenting: true,
  });
}

export function seedSimulation(
  dependencies: SimulationDependencies,
  now: () => Date = () => new Date(),
  judgingParties?: PartyJudgingService,
): readonly SimulationSensor[] {
  const {
    database,
    tapService,
    kegService,
    beverageService,
    fillService,
    telemetryService,
    signalService,
    pollingService,
    displayService,
  } = dependencies;
  return database.withTransaction(() => {
    if (readSettings(database).seeded) return listSensors(database);
    if (
      tapService.listTaps().length ||
      kegService.listKegs().length ||
      beverageService.listBeverages().length ||
      fillService.listFills().length ||
      telemetryService.listSources().length ||
      listSensors(database).length
    ) {
      throw new ApplicationError({
        category: "conflict",
        code: "simulation.database_not_empty",
        clientMessage: "Simulation can only be initialized in an empty, separate database.",
      });
    }
    const actor = { actorType: "system" } as const;
    const display = displayService.getSettings();
    displayService.updateSettings({
      expectedRevision: display.revision,
      tapboardName: display.tapboardName,
      theme: display.theme,
      font: display.font,
      accent: display.accent,
      unitSystem: display.unitSystem,
      showServingTemperature: display.showServingTemperature,
      layoutMode: display.layoutMode,
      timeZone: SIMULATION_TIME_ZONE,
    });
    // The runner sends readings every half second, so an hour of them is plenty.
    telemetryService.updateSettings(
      {
        rawRetentionSeconds: 3_600,
        receiptRetentionSeconds: 3_600,
        reconnectHorizonSeconds: 3_600,
      },
      actor,
    );
    // A cider with its own recipe and a tasting, for the Beverage page's tabs. Somebody
    // filled in an IBU, which guests don't see for a cider.
    const cider = beverageService.createCustomBeverage(
      {
        name: "Sample Orchard Cider",
        beverageType: "cider",
        abv: 6.2,
        ibu: 4,
        og: 1.05,
        fg: 1.003,
        displayColor: "#E3B04B",
        fillGlass: "stange",
        description: "Fictional sample cider for the built-in Simulation workspace.",
        recipe: {
          notes: "Pressed dessert apples, fermented cool and dry.",
          ingredients: [
            { name: "Apple juice", amount: 20, unit: "L" },
            { name: "Cider yeast", amount: 1, unit: "packet" },
            { name: "Cinnamon stick", amount: 1, unit: "items" },
          ],
          steps: [{ name: "Ferment", temperatureC: 16, timeMinutes: 20_160 }],
        },
      },
      actor,
    );
    for (const [index, beer] of HISTORY_BEERS.entries()) {
      const number = index + 1;
      const beverage = beverageService.createCustomBeverage(beer.profile, actor);
      beverageService.attachOfflineRecipeSnapshot(
        beverage.beverage.id,
        { sourceKey: beer.caseId, recipeJson: beer.snapshotJson },
        actor,
      );
      const keg = kegService.createKeg(
        {
          kegNumber: number,
          label: index < 5 ? `Sample Keg ${number}` : `Sample On Deck Keg ${number - 5}`,
          capacityMl: 19_000,
          currentTareG: 4_200,
        },
        actor,
      );
      const filled = number === CIDER_TAP ? cider : beverage;
      const daysOnTap = DAYS_ON_TAP[number] ?? 0;
      const fill = fillService.createFill(
        {
          beverageId: filled.beverage.id,
          kegId: keg.id,
          ...(daysOnTap === 0
            ? {}
            : {
                fillDate: new Date(now().getTime() - daysOnTap * DAY_MS).toISOString().slice(0, 10),
              }),
        },
        actor,
      );
      // Seed history inside the workspace transaction, without publishing live changes.
      const beverageId = filled.beverage.id;
      const tastings = new TastingRepository(database);
      if (number === CIDER_TAP) {
        const at = now().toISOString();
        tastings.write({
          id: randomUUID(),
          beverageId,
          fillId: fill.id,
          tastedAt: at,
          updatedAt: at,
          stillGreen: false,
          isPublic: true,
          note: null,
          wordsAnswer: "tapped",
          words: ["apple", "cinnamon"],
          axes: {
            body: { answer: "tapped", stop: 1, recipeStop: null },
            finish: { answer: "tapped", stop: 1, recipeStop: null },
            tartness: { answer: "tapped", stop: 2, recipeStop: null },
          },
        });
      } else if (number === 2 || number === 3) {
        if (number === 3) tastings.setStyleOverride(beverageId, "20A", now().toISOString());
        const r = predictRecipeFlavor(readBrewingInputs(JSON.parse(beer.snapshotJson))!);
        for (const days of number === 2 ? [8, 2] : [4]) {
          const at = new Date(now().getTime() - days * DAY_MS).toISOString();
          tastings.write({
            id: randomUUID(),
            beverageId,
            fillId: fill.id,
            tastedAt: at,
            updatedAt: at,
            stillGreen: false,
            isPublic: days !== 8,
            note: null,
            wordsAnswer: "tapped",
            words: number === 2 ? [] : ["chocolate", "coffee"],
            axes: {
              body: {
                answer: "tapped",
                stop: days === 8 ? 1 : 2,
                recipeStop: r.axes.body.stop,
                ...(number === 3 ? { styleGuided: true } : {}),
              },
              ...(number === 2 && days === 8 && r.axes.bitterness.stop !== null
                ? {
                    bitterness: {
                      answer: "blind",
                      stop: r.axes.bitterness.stop,
                      recipeStop: r.axes.bitterness.stop,
                    },
                  }
                : {}),
              ...(number === 2
                ? { tartness: { answer: "tapped", stop: 1, recipeStop: null } }
                : {}),
            },
          });
        }
      } else if (number === 5) {
        // Represent a pre-v2 beverage. No Admin mutation writes legacy values.
        upsertSensoryOverrides(database, beverageId, { body: 9, tartness: 0 }, now().toISOString());
      }
      const remainingMl = keg.capacityMl * FRACTIONS[index]!;
      setFillVolume(database, fill.id, remainingMl);
      if (index >= 5) {
        // The last On Deck keg is a mystery before it is ever assigned.
        if (index === HISTORY_BEERS.length - 1)
          tapService.setFillMystery(fill.id, { mystery: true }, actor);
        fillService.markOnDeck(fill.id, actor);
        continue;
      }
      const tap = tapService.createTap({ tapNumber: number, name: `Sample Tap ${number}` }, actor);
      const name = `Simulation sensor ${number}`;
      const mapping =
        number === SLOW_SCALE_TAP
          ? SAMPLE_WEBHOOK_MAPPING
          : number === FLOW_ONLY_TAP
            ? SAMPLE_POLLING_MAPPING
            : undefined;
      const source =
        number === SLOW_SCALE_TAP
          ? signalService.createWebhook({ name, keyInAddress: false }, actor).source
          : number === FLOW_ONLY_TAP
            ? pollingService.create({ name, ...SAMPLE_POLLING_SETTINGS }, actor)
            : telemetryService.createSource({ name }, actor).source;
      if (mapping !== undefined)
        // Saving the mapping also makes it the Tap's sensor.
        signalService.saveMapping(
          source.id,
          mapping,
          { revision: signalService.getInput(source.id).revision, taken: {} },
          actor,
        );
      else {
        const choices = [source.id];
        if (number === FALLBACK_TAP)
          choices.push(
            telemetryService.createSource({ name: BACKUP_SENSOR_NAME }, actor).source.id,
          );
        telemetryService.setTapInputs(
          tap.id,
          {
            level: choices,
            condition: choices,
            flow: number === SCALE_AND_FLOW_TAP ? [source.id] : [],
          },
          actor,
        );
      }
      if (daysOnTap === 0) tapService.assignFill(tap.id, { fillId: fill.id }, actor);
      else
        assignDaysAgo(dependencies, tap.id, fill.id, {
          days: daysOnTap,
          pouredMl: keg.capacityMl - remainingMl,
          now: now(),
        });
      if (number === LEAKING_TAP) seedSlowLeak(dependencies, tap.id, remainingMl, now());
      if (number === 1) {
        // Take the first keg off once and put it back (a line clean), so the Tap page's History
        // tab has an ended Fill to show beside the one on tap.
        tapService.unassign(tap.id, actor);
        tapService.assignFill(tap.id, { fillId: fill.id }, actor);
      }
      insertSensor(database, {
        tapId: tap.id,
        sourceId: source.id,
        remainingMl,
        temperatureC: 4 + index * 0.2,
        online: true,
        noiseEnabled: false,
        sequence: 0,
      });
    }
    // An empty keg to fill: a Physical Keg without a Fill.
    kegService.createKeg(
      {
        kegNumber: HISTORY_BEERS.length + 1,
        label: "Sample Spare Keg",
        capacityMl: 19_000,
        currentTareG: 4_200,
      },
      actor,
    );
    // The other side of every permanent action: a never-used Tap that can be deleted or retired
    // (switched on, it is the dashboard's empty Tap),
    // a kicked Filled Keg that can be deleted, and a sensor no Tap uses, which can be removed.
    tapService.createTap({ tapNumber: 6, name: "Sample Spare Tap", enabled: false }, actor);
    const kickedKeg = kegService.createKeg(
      {
        kegNumber: HISTORY_BEERS.length + 2,
        label: "Sample Kicked Keg",
        capacityMl: 19_000,
        currentTareG: 4_200,
      },
      actor,
    );
    const kicked = fillService.createFill(
      { beverageId: cider.beverage.id, kegId: kickedKeg.id },
      actor,
    );
    // A custom beverage has no Brewfather batch, so the kick completes synchronously inside this
    // transaction; the check below makes a failure roll the seed back.
    fillService.kickFill(kicked.id, { reason: "Sample kicked keg" }, actor).catch(() => undefined);
    if (fillService.getFill(kicked.id).state !== "ended") {
      throw new Error("The sample kicked keg could not be ended.");
    }
    seedQuietSensors(dependencies, now());
    seedRatings(dependencies);
    if (judgingParties) {
      seedGroupTastings(dependencies, judgingParties);
      seedJudgingParty(dependencies, judgingParties, now());
    }
    seedTank(dependencies);
    seedLineCleanings(dependencies, now());
    seedBrewing(dependencies, now());
    setSeeded(database);
    return listSensors(database);
  });
}
