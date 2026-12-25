import type { TestContext } from "node:test";

import { createBeverageService } from "../../src/features/beverages/service.ts";
import { createFillService } from "../../src/features/fills/service.ts";
import { createForecastService } from "../../src/features/forecasting/service.ts";
import { createHealthService } from "../../src/features/health/service.ts";
import { createKegService } from "../../src/features/kegs/service.ts";
import { createMachineKeyService } from "../../src/features/machine-keys/service.ts";
import { checkEmptySoon } from "../../src/features/outbound/empty-soon.ts";
import { createOutboundService } from "../../src/features/outbound/service.ts";
import { createSecretsService } from "../../src/features/secrets/service.ts";
import { createTapService } from "../../src/features/taps/service.ts";
import type { TapAssignmentExtensionPort } from "../../src/features/taps/types.ts";
import { DetectorService } from "../../src/features/telemetry/detector-service.ts";
import { TelemetryService } from "../../src/features/telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../../src/features/telemetry/telemetry-validation.ts";
import { openDatabase } from "../../src/infrastructure/database/connection.ts";

export const CAPACITY_ML = 19_000;

/** A Tap with a keg on a scale, wired as the application wires it, with a clock that only the test moves. */
export function weighedTap(context: TestContext, start: string, timeZone = "UTC") {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  let time = Date.parse(start);
  const now = () => new Date(time);
  const outbound = createOutboundService(database, {
    now,
    timeZone: () => timeZone,
    secrets: createSecretsService(database, {
      rootKey: Buffer.alloc(32, 5).toString("base64url"),
    }),
  });
  outbound.create({
    label: "Phone",
    transport: "webhook",
    webhookUrl: "https://phone.example.test/",
    subscriptions: ["keg.low", "keg.empty_soon", "health.transitioned", "pour.completed"],
  });
  const detector = new DetectorService(database, {
    now,
    onPourCompleted: (db, pour) => outbound.pourCompleted(db, pour),
  });
  const forecasts = createForecastService(database, { now });
  const health = createHealthService(database, {
    now,
    timeZone: () => timeZone,
    onHealthTransition: (db, { current: { reason, ...current }, ...change }) =>
      outbound.healthTransitioned(db, {
        ...change,
        current: { ...current, ...(reason === null ? {} : { reason }) },
      }),
    onSweep: (nowMs) => checkEmptySoon(database, { taps, health, forecasts, outbound }, nowMs),
  });
  const extensionPort: TapAssignmentExtensionPort = {
    onAssignmentOpened: (db, about) => {
      detector.onAssignmentOpened(db, about);
      health.onAssignmentOpened(db, about);
    },
    onAssignmentClosed: (db, about) => {
      detector.onAssignmentClosed(db, about);
      health.onAssignmentClosed(db, about);
    },
    onTapCreated: (db, tapId, at) => health.onTapCreated(db, tapId, at),
  };
  const taps = createTapService(database, { extensionPort, now });
  const fills = createFillService(database, {
    beverageService: createBeverageService(database, { now }),
    assignmentPort: taps.asFillAssignmentPort(),
    now,
  });
  const kegs = createKegService(database, { now });
  const { beverage } = createBeverageService(database, { now }).createCustomBeverage({
    name: "Pale",
    beverageType: "beer",
  });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
    authorityExtensionPort: {
      onAuthorityChanged: (db, event) => {
        detector.onAuthorityChanged(db, event);
        health.onAuthorityChanged(db, event);
      },
    },
    pourPort: detector,
    clock: now,
    acceptedExtensionPort: {
      onAcceptedSample: (db, event) => {
        detector.onAcceptedSample(db, event);
        health.onAcceptedSample(db, event);
      },
    },
  });
  const newScale = () => telemetry.createSource({ name: `Scale ${kegNumber}${samples}` }).source;
  const useScale = (tapId: string, source: { readonly id: string }) =>
    telemetry.setTapInputs(tapId, { level: [source.id], condition: [], flow: [] });
  let kegNumber = 0;
  let samples = 0;
  const newKeg = () => {
    kegNumber += 1;
    const keg = kegs.createKeg({ kegNumber, capacityMl: CAPACITY_ML });
    return fills.createFill({ beverageId: beverage.id, kegId: keg.id }).id;
  };
  const tapId = taps.createTap({ tapNumber: 1 }).id;
  let scale = newScale();
  useScale(tapId, scale);
  const fillId = newKeg();
  taps.assignFill(tapId, { fillId });
  let level = CAPACITY_ML;
  let tapNumber = 1;

  /** One reading of the scale, now or from earlier. */
  const send = (ml = level, measuredAt = now().getTime()): void => {
    level = ml;
    samples += 1;
    const sample = validateExternalTelemetryPayload({
      client_sample_id: `s${samples}`,
      measured_at: new Date(measuredAt).toISOString(),
      measurement: { kind: "remaining_volume", value: ml, unit: "ml" },
    });
    telemetry.ingestSingle(scale, tapNumber, sample);
  };
  /** Readings at a steady pace, with the regular check every 30 seconds. */
  const hold = (seconds: number, stepSeconds = 4): void => {
    for (let passed = 0; passed < seconds; passed += stepSeconds) {
      time += stepSeconds * 1_000;
      send();
      if (passed % 30 < stepSeconds) health.runSweepOnce(now());
    }
  };
  return {
    database,
    outbound,
    health,
    telemetry,
    detector,
    forecasts,
    taps,
    fills,
    tapId,
    fillId,
    now,
    send,
    hold,
    newKeg,
    level: () => level,
    /** The clock moves on and the scale says nothing. */
    wait: (seconds: number, sweep = true): void => {
      time += seconds * 1_000;
      if (sweep) health.runSweepOnce(now());
    },
    at: (instant: string | number): void => {
      time = typeof instant === "number" ? instant : Date.parse(instant);
    },
    pour: (ml: number): void => {
      const end = level - ml;
      while (level > end) {
        time += 2_000;
        send(Math.max(end, level - 100));
      }
      hold(120);
    },
    changeScale: (): void => {
      scale = newScale();
      useScale(tapId, scale);
    },
    move: (): string => {
      const other = taps.createTap({ tapNumber: 2 }).id;
      taps.moveFill({ tapId }, { targetTapId: other });
      telemetry.setTapInputs(tapId, { level: [], condition: [], flow: [] });
      useScale(other, scale);
      tapNumber = 2;
      return other;
    },
    /** The queued events, oldest first, without what only one check says while it isn't sure. */
    events: (type: string): readonly Readonly<Record<string, unknown>>[] =>
      database
        .prepare<[string], { readonly body: string }>(
          "SELECT envelope_json AS body FROM outbound_events WHERE event_type = ? ORDER BY rowid",
        )
        .all(type)
        .map(({ body }) => (JSON.parse(body) as { data: Record<string, unknown> }).data),
    incidents: (checkId: string): number =>
      database
        .prepare<[string], { readonly n: number }>(
          "SELECT count(*) AS n FROM health_incidents WHERE check_id = ?",
        )
        .get(checkId)!.n,
    state: (checkId: string, tap = tapId) =>
      health.evaluateTap(tap, now()).checks.find((check) => check.checkId === checkId)!,
  };
}
