import assert from "node:assert/strict";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { DEFAULT_DETECTOR_CONFIG } from "../src/features/telemetry/detector-config.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import {
  readOpenTelemetryEpochForTap,
  readTelemetryEpochFlowState,
} from "../src/features/telemetry/repositories/detector.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { validateExternalTelemetryPayload } from "../src/features/telemetry/telemetry-validation.ts";
import type { TelemetrySource } from "../src/features/telemetry/types.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";

const origin = Date.parse("2026-11-20T10:00:00.000Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// Quiet 100 ms (or 2.5 times the gap between readings), hard timeout 5 s, minimum pour 10 ml; fast scale settings.
const config = {
  ...DEFAULT_DETECTOR_CONFIG,
  baselineSamples: 2,
  baselineSpanMs: 50,
  baselineBandMl: 2,
  candidateLossMl: 10,
  candidateSamples: 2,
  candidateSampleWindowMs: 50,
  candidateLookbackMs: 500,
  arbitrationMs: 0,
  arbitrationMinimumMl: 1,
  meaningfulFlowMl: 1,
  quietPeriodMs: 100,
  hardTimeoutMs: 5_000,
  minimumPourMl: 10,
  settledSamples: 1,
  settledSpanMs: 0,
  settledBandMl: 2,
  jumpStableSamples: 1,
  jumpStableSpanMs: 0,
  cooldownMs: 100,
  historyMs: 500,
};

function harness(roles: {
  readonly scale: boolean;
  readonly meter: boolean;
  /** The settings a new Tap has, instead of the fast ones above. */
  readonly shipped?: boolean;
}) {
  let now = origin;
  let nextId = 1;
  const ids = () => uuid(nextId++);
  const clock = () => new Date(now);
  const database = openDatabase(":memory:");
  const completed: (string | undefined)[] = [];
  const ended: { readonly tapIds: readonly string[]; readonly inTransaction: boolean }[] = [];
  const faults = { pourCompleted: false };
  const detector = new DetectorService(database, {
    idFactory: ids,
    now: clock,
    onPourCompleted: (_db, pour) => {
      if (faults.pourCompleted) throw new Error("Injected pour-completed hook failure");
      completed.push(pour.effectKey);
    },
    onPoursEnded: (tapIds) => {
      // BEGIN fails inside an open transaction.
      let inTransaction = false;
      try {
        database.execute("BEGIN");
        database.execute("ROLLBACK");
      } catch {
        inTransaction = true;
      }
      ended.push({ tapIds, inTransaction });
    },
  });
  const machineKeyService = createMachineKeyService(database, { idFactory: ids, now: clock });
  const tapService = createTapService(database, {
    extensionPort: detector,
    idFactory: ids,
    now: clock,
  });
  const kegService = createKegService(database, { idFactory: ids, now: clock });
  const beverageService = createBeverageService(database, { idFactory: ids, now: clock });
  const fillService = createFillService(database, {
    beverageService,
    assignmentPort: tapService.asFillAssignmentPort(),
    idFactory: ids,
    now: clock,
  });
  const telemetryService = new TelemetryService({
    database,
    machineKeyService,
    authorityExtensionPort: detector,
    acceptedExtensionPort: detector,
    idGenerator: ids,
    clock,
  });
  const tap = tapService.createTap({ tapNumber: 1, name: "One" });
  const keg = kegService.createKeg({ kegNumber: 1, capacityMl: 19_000, currentTareG: 4_000 });
  const beverage = beverageService.createCustomBeverage({
    name: "Test beer",
    beverageType: "beer",
    fg: 1.0,
  });
  const fill = fillService.createFill({ beverageId: beverage.beverage.id, kegId: keg.id });
  const scale = telemetryService.createSource({ name: "scale" }).source;
  const meter = telemetryService.createSource({ name: "meter" }).source;
  telemetryService.setTapInputs(tap.id, {
    level: roles.scale ? [scale.id] : [],
    condition: [],
    flow: roles.meter ? [meter.id] : [],
  });
  if (roles.shipped !== true) detector.setTapOverride(tap.id, config);
  tapService.assignFill(tap.id, { fillId: fill.id });

  // `lagMs` is how far the device clock runs behind the server when the reading arrives.
  const send = (source: TelemetrySource, at: number, id: string, reading: object, lagMs = 0) => {
    now = origin + at + lagMs;
    return telemetryService.ingestSingle(
      source,
      1,
      validateExternalTelemetryPayload({
        client_sample_id: id,
        measured_at: new Date(origin + at).toISOString(),
        readings: [reading],
      }),
    );
  };
  return {
    database,
    detector,
    tapService,
    telemetryService,
    tap,
    fill,
    scale,
    meter,
    completed,
    ended,
    faults,
    flow: (at: number, counterMl: number, id = `flow-${at}`, lagMs = 0) =>
      send(meter, at, id, { metric: "dispensed_volume", value: counterMl, unit: "ml" }, lagMs),
    level: (at: number, volumeMl: number, id = `level-${at}`) =>
      send(scale, at, id, { metric: "remaining_volume", value: volumeMl, unit: "ml" }),
    due: (at: number) => {
      now = origin + at;
      return detector.processDue(new Date(origin + at));
    },
    set: (at: number) => {
      now = origin + at;
    },
    pours: () =>
      database
        .prepare<[], { readonly canonical_volume_ml: number; readonly effect_key: string }>(
          "SELECT canonical_volume_ml, effect_key FROM pours ORDER BY completed_at",
        )
        .all()
        .map((pour) => pour.canonical_volume_ml),
    flowState: () =>
      readTelemetryEpochFlowState(database, readOpenTelemetryEpochForTap(database, tap.id)!.id),
    close: () => database.close(),
  };
}

void test("a flow-only Tap records the counter delta as one pour and derives remaining volume", () => {
  const h = harness({ scale: false, meter: true });
  try {
    // Before any flow reading the Tap waits, like a scale before its baseline.
    assert.equal(h.detector.diagnostics(h.tap.id).detector?.waitingForMeasurement, true);
    assert.equal(h.flow(1_000, 5_000).outcome, "accepted");
    const baseline = h.detector.diagnostics(h.tap.id);
    assert.equal(baseline.detector?.phase, "ready");
    assert.equal(baseline.measurement?.publicVolumeMl, 19_000);
    assert.deepEqual(h.pours(), []);

    h.flow(1_100, 5_200);
    h.flow(1_150, 5_250);
    h.flow(1_200, 5_473);
    h.due(1_324);
    assert.deepEqual(h.pours(), []);
    h.due(1_325);
    assert.deepEqual(h.pours(), [473]);
    const after = h.detector.diagnostics(h.tap.id);
    assert.equal(after.measurement?.publicVolumeMl, 19_000 - 473);
    assert.equal(after.measurement?.stabilizedVolumeMl, 19_000 - 473);
    assert.equal(after.measurement?.diagnosticCode, "ok");
    assert.equal(h.completed.length, 1);
    assert.match(h.completed[0]!, /^telemetry-pour:[^:]+:[^:]+:complete$/);

    // A second pour subtracts as well; a heartbeat refreshes the measurement time.
    h.flow(2_000, 5_673);
    h.due(2_250);
    h.flow(60_000, 5_673);
    assert.deepEqual(h.pours(), [473, 200]);
    const latest = h.detector.diagnostics(h.tap.id).measurement;
    assert.equal(latest?.publicVolumeMl, 19_000 - 673);
    assert.equal(latest?.measuredAt, new Date(origin + 60_000).toISOString());
  } finally {
    h.close();
  }
});

void test("a retried sample and repeated maintenance still record one pour", () => {
  const h = harness({ scale: false, meter: true });
  try {
    h.flow(1_000, 0, "a");
    h.flow(1_100, 300, "b");
    assert.equal(h.flow(1_100, 300, "b").duplicate, true);
    h.due(1_300);
    h.due(1_300);
    h.due(5_000);
    assert.equal(h.flow(1_100, 300, "b").duplicate, true);
    assert.deepEqual(h.pours(), [300]);
    assert.equal(h.completed.length, 1);
  } finally {
    h.close();
  }
});

void test("scale and flow on one Tap record exactly one pour per dispense, from the flow meter", () => {
  // The same scale trace on a scale-only Tap records its own pour...
  const control = harness({ scale: true, meter: false });
  try {
    control.level(1_000, 15_000);
    control.level(1_050, 15_000);
    control.level(1_100, 14_980);
    control.level(1_150, 14_970);
    control.due(1_300);
    assert.equal(control.pours().length, 1);
  } finally {
    control.close();
  }

  // ...but with a flow source the scale only keeps remaining volume.
  const h = harness({ scale: true, meter: true });
  try {
    h.flow(1_000, 800);
    h.level(1_000, 15_000);
    h.level(1_050, 15_000);
    h.flow(1_100, 820);
    h.level(1_100, 14_980);
    h.flow(1_150, 840);
    h.level(1_150, 14_970);
    h.due(1_300);
    h.level(1_400, 14_960);
    h.due(2_000);
    assert.deepEqual(h.pours(), [40]);
    const diagnostics = h.detector.diagnostics(h.tap.id);
    assert.equal(diagnostics.epoch?.sourceId, h.scale.id);
    assert.equal(diagnostics.measurement?.publicVolumeMl, 14_960);
  } finally {
    h.close();
  }
});

void test("ingest keeps a dispensed_volume reading only from the Tap's flow source", () => {
  const h = harness({ scale: true, meter: false });
  try {
    // The scale holds level, not flow: its flow reading is dropped and the sample rejected.
    const result = h.level(1_000, 15_000);
    assert.equal(result.outcome, "accepted");
    h.set(1_100);
    const flowFromScale = h.telemetryService.ingestSingle(
      h.scale,
      1,
      validateExternalTelemetryPayload({
        client_sample_id: "flow-from-scale",
        measured_at: new Date(origin + 1_100).toISOString(),
        readings: [{ metric: "dispensed_volume", value: 10, unit: "l" }],
      }),
    );
    assert.equal(flowFromScale.outcome, "rejected");
    assert.equal(flowFromScale.code, "telemetry.not_authoritative");
    assert.equal(h.flow(1_200, 10).code, "telemetry.not_authoritative");
  } finally {
    h.close();
  }
});

void test("changing the flow source needs a fresh baseline; other transitions carry it", () => {
  const h = harness({ scale: false, meter: true });
  try {
    h.flow(1_000, 1_000);
    const firstEpoch = h.detector.diagnostics(h.tap.id).epoch!.id;

    // A detector config change opens a new epoch but keeps the counter baseline, so flow
    // between the last reading before it and the first after it still counts.
    h.set(2_000);
    h.detector.setTapOverride(h.tap.id, { ...config, cooldownMs: 200 });
    assert.notEqual(h.detector.diagnostics(h.tap.id).epoch!.id, firstEpoch);
    assert.equal(h.flowState()?.counterMl, 1_000);
    assert.equal(h.detector.diagnostics(h.tap.id).measurement?.publicVolumeMl, 19_000);
    h.flow(3_000, 1_250);
    h.due(8_000);
    assert.deepEqual(h.pours(), [250]);

    // A new flow source starts from a fresh baseline.
    const meter2 = h.telemetryService.createSource({ name: "meter 2" }).source;
    h.set(9_000);
    const changed = h.telemetryService.setTapInputs(h.tap.id, {
      level: [],
      condition: [],
      flow: [meter2.id],
    });
    assert.equal(changed.requiresFreshBaseline, true);
    assert.equal(changed.authority.flow?.sourceId, meter2.id);
    assert.deepEqual(
      { ...h.flowState(), epochId: undefined, updatedAt: undefined },
      {
        epochId: undefined,
        sourceId: meter2.id,
        counterMl: null,
        counterAtMs: null,
        readingIntervalMs: null,
        pour: null,
        updatedAt: undefined,
      },
    );
    // The old meter is no longer authoritative.
    assert.equal(h.flow(10_000, 9_000).code, "telemetry.not_authoritative");
  } finally {
    h.close();
  }
});

void test("a flow pour open when its epoch ends is recorded", () => {
  const h = harness({ scale: false, meter: true });
  try {
    h.flow(1_000, 0);
    h.flow(1_050, 120);
    h.set(1_080);
    h.tapService.unassign(h.tap.id);
    assert.deepEqual(h.pours(), [120]);
    assert.equal(h.detector.diagnostics(h.tap.id).epoch, null);
  } finally {
    h.close();
  }
});

void test("a meter whose clock runs behind the server still records whole pours", () => {
  const h = harness({ scale: false, meter: true });
  try {
    // Each reading arrives 2 s after its measured time, far longer than the 100 ms quiet
    // period, and each step (6 ml) is below the 10 ml minimum pour.
    const lagMs = 2_000;
    h.flow(1_000, 0, "lag-0", lagMs);
    for (let step = 1; step <= 5; step += 1) {
      const at = 1_000 + step * 50;
      h.flow(at, step * 6, `lag-${step}`, lagMs);
      h.due(at + lagMs + 25);
    }
    assert.deepEqual(h.pours(), []);
    h.due(1_250 + lagMs + 125);
    assert.deepEqual(h.pours(), [30]);
  } finally {
    h.close();
  }
});

void test("changing only the level source keeps the flow baseline", () => {
  const h = harness({ scale: true, meter: true });
  try {
    h.flow(1_000, 1_000);
    h.level(1_000, 15_000);
    h.set(2_000);
    h.telemetryService.setTapInputs(h.tap.id, {
      level: [],
      condition: [],
      flow: [h.meter.id],
    });
    // Now flow-only: the baseline carries over and remaining volume is known at once.
    assert.equal(h.flowState()?.counterMl, 1_000);
    assert.equal(h.detector.diagnostics(h.tap.id).measurement?.publicVolumeMl, 19_000);
    h.flow(3_000, 1_150);
    h.due(8_000);
    assert.deepEqual(h.pours(), [150]);
    assert.equal(h.detector.diagnostics(h.tap.id).measurement?.publicVolumeMl, 19_000 - 150);
  } finally {
    h.close();
  }
});

void test("one save that changes the level and flow sources opens one epoch (#224)", () => {
  const h = harness({ scale: true, meter: true });
  try {
    const epochs = () =>
      h.database
        .prepare<
          [string],
          { readonly source_id: string | null; readonly close_reason: string | null }
        >(
          "SELECT source_id, close_reason FROM telemetry_epochs WHERE tap_id = ? ORDER BY started_at_epoch_ms, rowid",
        )
        .all(h.tap.id);
    const scale2 = h.telemetryService.createSource({ name: "scale 2" }).source;
    const meter2 = h.telemetryService.createSource({ name: "meter 2" }).source;
    h.set(2_000);
    const changed = h.telemetryService.setTapInputs(h.tap.id, {
      level: [scale2.id],
      condition: [],
      flow: [meter2.id],
    });
    assert.equal(changed.requiresFreshBaseline, true);
    assert.deepEqual(epochs(), [
      { source_id: h.scale.id, close_reason: "source_changed" },
      { source_id: scale2.id, close_reason: null },
    ]);
    assert.equal(h.flowState()?.sourceId, meter2.id);
    assert.equal(h.flowState()?.counterMl, null);
  } finally {
    h.close();
  }
});

void test("a corrupt dispensed_volume jump records no pour larger than the keg (#224)", () => {
  const h = harness({ scale: false, meter: true });
  try {
    h.flow(1_000, 1_000);
    assert.equal(h.flow(1_100, 1e15).outcome, "accepted");
    h.flow(1_200, 1_200);
    h.flow(1_300, 1_450);
    h.due(1_550);
    assert.deepEqual(h.pours(), [250]);
    assert.equal(h.detector.diagnostics(h.tap.id).measurement?.publicVolumeMl, 19_000 - 250);
  } finally {
    h.close();
  }
});

void test("removing a scale that never reported keeps the meter's measurement (#217)", () => {
  const h = harness({ scale: true, meter: true });
  try {
    const baseline = h.flow(1_000, 1_000);
    h.set(2_000);
    h.telemetryService.setTapInputs(h.tap.id, {
      level: [],
      condition: [],
      flow: [h.meter.id],
    });
    const diagnostics = h.detector.diagnostics(h.tap.id);
    assert.equal(diagnostics.detector?.waitingForMeasurement, false);
    assert.equal(diagnostics.measurement?.id, baseline.acceptedMeasurementId);
    assert.equal(diagnostics.measurement?.publicVolumeMl, 19_000);
  } finally {
    h.close();
  }
});

void test("a lagging meter's pour just after a transition is recorded (#217)", () => {
  const h = harness({ scale: false, meter: true });
  try {
    // The meter's clock runs 30 s behind the server.
    const lagMs = 30_000;
    h.flow(1_000, 1_000, "lag-baseline", lagMs);
    // A detector config change opens a new epoch at server time 32 s, carrying the baseline.
    h.set(32_000);
    h.detector.setTapOverride(h.tap.id, { ...config, cooldownMs: 200 });
    // A pour measured at device time 2 s arrives after the transition.
    h.flow(2_000, 1_500, "lag-pour", lagMs);
    h.due(2_000 + lagMs + 2_500);
    assert.deepEqual(h.pours(), [500]);
  } finally {
    h.close();
  }
});

void test("maintenance reports a closed flow pour's Tap after its transaction commits", () => {
  const h = harness({ scale: false, meter: true });
  try {
    h.flow(1_000, 0);
    h.flow(1_100, 300);
    assert.deepEqual(h.due(1_150), []);
    assert.deepEqual(h.ended, []);
    assert.deepEqual(h.due(1_350), [h.tap.id]);
    assert.deepEqual(h.pours(), [300]);
    assert.deepEqual(h.ended, [{ tapIds: [h.tap.id], inTransaction: false }]);
    // Nothing more is due, and a pour closed by a reading is ingest's to report.
    assert.deepEqual(h.due(5_000), []);
    h.flow(6_000, 400);
    h.flow(6_600, 500);
    assert.deepEqual(h.pours(), [300, 100]);
    assert.equal(h.ended.length, 1);
  } finally {
    h.close();
  }
});

void test("maintenance reports a closed scale pour's Tap", () => {
  const h = harness({ scale: true, meter: false });
  try {
    h.level(1_000, 15_000);
    h.level(1_050, 15_000);
    h.level(1_100, 14_980);
    h.level(1_150, 14_970);
    assert.deepEqual(h.due(1_300), [h.tap.id]);
    assert.equal(h.pours().length, 1);
    assert.deepEqual(h.ended, [{ tapIds: [h.tap.id], inTransaction: false }]);
  } finally {
    h.close();
  }
});

void test("maintenance reports a discarded pour's Tap, and nothing for a rolled-back run", () => {
  const h = harness({ scale: false, meter: true });
  try {
    // Below the 10 ml minimum: discarded, not recorded, but the display showed it pouring.
    h.flow(1_000, 0);
    h.flow(1_100, 5);
    assert.deepEqual(h.due(1_350), [h.tap.id]);
    assert.deepEqual(h.pours(), []);
    assert.deepEqual(h.ended, [{ tapIds: [h.tap.id], inTransaction: false }]);
    h.ended.length = 0;

    h.flow(2_000, 305);
    h.faults.pourCompleted = true;
    assert.throws(() => h.due(2_500), /Injected pour-completed hook failure/);
    assert.deepEqual(h.pours(), []);
    assert.deepEqual(h.ended, []);

    // The rolled-back pour is still open, so the next run records and reports it once.
    h.faults.pourCompleted = false;
    assert.deepEqual(h.due(2_500), [h.tap.id]);
    assert.deepEqual(h.pours(), [300]);
    assert.deepEqual(h.ended, [{ tapIds: [h.tap.id], inTransaction: false }]);
  } finally {
    h.close();
  }
});

// Through the whole service, with the settings a new Tap has: a meter that reports every second.
for (const { what, pouring, expected } of [
  { what: "a short pour", pouring: (at: number) => at <= 4, expected: [4 * 30] },
  { what: "a 60-second pour", pouring: (at: number) => at <= 60, expected: [60 * 30] },
  {
    what: "a pour with a 3-second pause",
    pouring: (at: number) => at <= 10 || (at > 13 && at <= 20),
    expected: [17 * 30],
  },
]) {
  void test(`${what} from a flow meter is recorded once, in full`, () => {
    const h = harness({ scale: false, meter: true, shipped: true });
    try {
      let counter = 5_000;
      h.flow(0, counter);
      for (let second = 1; second <= 120; second += 1) {
        if (pouring(second)) counter += 30;
        h.flow(second * 1_000, counter);
        h.due(second * 1_000 + 500);
      }
      assert.deepEqual(h.pours(), expected);
    } finally {
      h.close();
    }
  });
}

const isPouring = (h: ReturnType<typeof harness>, tapId = h.tap.id) =>
  h.detector.diagnostics(tapId).pouring;

void test("a Tap pours from the moment its flow meter counts until the pour ends", () => {
  const h = harness({ scale: false, meter: true });
  try {
    assert.equal(isPouring(h), false);
    h.flow(1_000, 0);
    assert.equal(isPouring(h), false);
    h.flow(1_100, 200);
    assert.equal(isPouring(h), true);
    h.due(1_350);
    assert.equal(isPouring(h), false);
    // A drip too small to record ends as well.
    h.flow(2_000, 203);
    assert.equal(isPouring(h), true);
    h.due(5_000);
    assert.equal(isPouring(h), false);
    assert.deepEqual(h.pours(), [200]);
  } finally {
    h.close();
  }
});

/** A scale with the settings a new Tap has, reporting `everyMs`; returns when the next one is due. */
function steadyScale(h: ReturnType<typeof harness>, everyMs: number, volumeMl = 15_000): number {
  for (let sample = 0; sample < 40; sample += 1) h.level(sample * everyMs, volumeMl);
  return 40 * everyMs;
}

void test("a scale's pour shows once it is certain, and not a bump or the wait after it", () => {
  const h = harness({ scale: true, meter: false, shipped: true });
  try {
    let at = steadyScale(h, 500);
    // Somebody leans on the keg: one low reading, then the old level again.
    h.level(at, 14_940);
    assert.equal(isPouring(h), false);
    for (let sample = 1; sample <= 20; sample += 1) {
      h.level(at + sample * 500, 15_000);
      h.due(at + sample * 500);
      assert.equal(isPouring(h), false);
    }
    at += 21 * 500;

    const seen: boolean[] = [];
    for (let sample = 0; sample < 40; sample += 1) {
      // Twelve ounces in six seconds, then a still keg.
      h.level(at + sample * 500, 15_000 - 30 * Math.min(12, sample));
      h.due(at + sample * 500);
      seen.push(isPouring(h));
    }
    const began = seen.indexOf(true);
    assert.ok(began > 0 && began <= 6, `began at reading ${began}`);
    const ended = seen.indexOf(false, began);
    assert.ok(ended > 12, `ended at reading ${ended}`);
    assert.ok(!seen.slice(ended).includes(true));
    assert.equal(h.pours().length, 1);
  } finally {
    h.close();
  }
});

for (const [name, everyMs, silentAfterMs] of [
  ["half a second", 500, 15_000],
  ["ten seconds", 10_000, 30_000],
] as const)
  void test(`a pour stops showing when a scale that reports every ${name} goes silent`, () => {
    const h = harness({ scale: true, meter: false, shipped: true });
    try {
      let at = steadyScale(h, everyMs);
      let volume = 15_000;
      for (let sample = 0; sample < 12 && !isPouring(h); sample += 1) {
        volume -= everyMs === 500 ? 30 : 200;
        h.level(at, volume);
        h.due(at);
        at += everyMs;
      }
      const last = at - everyMs;
      assert.equal(isPouring(h), true);
      h.due(last + silentAfterMs);
      assert.equal(isPouring(h), true);
      h.due(last + silentAfterMs + 1);
      assert.equal(isPouring(h), false);
      // The pour itself still waits for the scale, which may come back.
      assert.equal(h.detector.diagnostics(h.tap.id).detector?.phase, "pouring");
      assert.deepEqual(h.pours(), []);
    } finally {
      h.close();
    }
  });

void test("either sensor of a Tap with a scale and a flow meter can show the pour", () => {
  const h = harness({ scale: true, meter: true });
  try {
    h.flow(1_000, 0);
    h.level(1_000, 15_000);
    h.level(1_050, 15_000);
    h.flow(1_100, 100);
    assert.equal(isPouring(h), true);
    h.due(1_350);
    assert.equal(isPouring(h), false);
  } finally {
    h.close();
  }
});
