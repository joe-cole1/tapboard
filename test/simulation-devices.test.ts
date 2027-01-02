import assert from "node:assert/strict";
import test from "node:test";

import { BrewingService } from "../src/features/beverages/brewing-service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { readFillVolume, readSettings } from "../src/features/simulation/repository.ts";
import {
  SAMPLE_POLLING_MAPPING,
  SAMPLE_TANK_MAPPING,
  SIMULATION_OUNCE_ML,
  TANK_SCALE_NAME,
} from "../src/features/simulation/runner.ts";
import { VESSEL_IDS } from "../src/features/story/vessels.ts";
import { count, harness, newPours, warm } from "./fixtures/simulation-harness.ts";

void test("simulation seeds five ordinary assignments, a quiet one and two On Deck once, with catalog glasses", () => {
  const h = harness();
  try {
    const first = h.seed();
    const sensorTaps = h.tapService
      .listTaps()
      .filter((tap) => first.some((sensor) => sensor.tapId === tap.id));
    const assignments = sensorTaps.map((tap) => tap.activeAssignment);
    assert.equal(first.length, 6);
    assert.equal(new Set(first.map((sensor) => sensor.sourceId)).size, 6);
    assert.equal(new Set(first.map((sensor) => sensor.remainingMl)).size, 6);
    assert.equal(new Set(assignments.map((assignment) => assignment!.fillId)).size, 6);
    assert.equal(new Set(assignments.map((assignment) => assignment!.kegId)).size, 6);
    assert.equal(h.fillService.listFills({ state: "on_deck" }).length, 2);
    assert.equal(count(h.database, "simulation_fill_volumes"), 8);
    // The sample household is in New York, so its Admin dates show EST/EDT, not UTC.
    assert.equal(h.displayService.getSettings().timeZone, "America/New_York");
    for (const tap of sensorTaps)
      assert.equal(
        readFillVolume(h.database, tap.activeAssignment!.fillId),
        first.find((sensor) => sensor.tapId === tap.id)!.remainingMl,
      );
    for (const onDeck of h.fillService.listFills({ state: "on_deck" })) {
      assert.equal(
        readFillVolume(h.database, onDeck.id),
        h.kegService.getKeg(onDeck.kegId).keg.capacityMl,
      );
    }
    const glasses = assignments.map(
      (assignment) =>
        h.beverageService.getBeverage(assignment!.beverageId).effectivePresentation.fillGlass,
    );
    assert.equal(new Set(glasses).size, 6);
    assert.ok(glasses.every((glass) => VESSEL_IDS.some((known) => known === glass)));
    assert.deepEqual(h.seed(), first);
    // Each permanent action has an allowed case: a never-used, hidden spare Tap, a kicked Filled
    // Keg and a sensor no Tap uses.
    const spare = h.tapService.listTaps().find((tap) => tap.name === "Sample Spare Tap");
    assert.ok(spare && spare.firstUsedAt === null && !spare.enabled && !spare.activeAssignment);
    assert.equal(h.tapService.getTapDeletionImpact(spare.id).canDelete, true);
    assert.equal(h.fillService.listFills({ state: "ended" }).length, 1);
    const usedSourceIds = new Set(first.map((sensor) => sensor.sourceId));
    assert.deepEqual(
      h.telemetryService
        .listSources()
        .filter((source) => !usedSourceIds.has(source.id))
        .map((source) => source.name)
        .sort(),
      ["Simulation CO₂ tank scale", "Simulation backup sensor", "Simulation spare sensor"],
    );
    assert.deepEqual(
      h.equipmentService.list().map(({ name, readings }) => [name, readings.length]),
      [["Sample CO₂ tank", 1]],
    );
    assert.equal(count(h.database, "taps"), 7);
    // Nine on Taps, On Deck or without a keg, and five being brewed.
    assert.equal(count(h.database, "beverages"), 14);
    const line = new BrewingService(h.database, {
      beverageService: createBeverageService(h.database),
      timeZone: () => "UTC",
      now: () => new Date(h.time.now),
    }).listPublic({ conditioning: true, cold_crashing: true, fermenting: true });
    assert.deepEqual(
      line.map(({ label, items }) => [label, items.map(({ name, days }) => `${name}, ${days}`)]),
      [
        ["Conditioning", ["Sample Vienna Lager, 41 days"]],
        ["Cold crashing", ["Sample Porch Ale, 2 days left"]],
        ["Fermenting", ["Mystery beer, 9 days left", "Sample Pear Cider, 3 days"]],
      ],
    );
    assert.equal(count(h.database, "pours"), 0);
    // Only the quiet Tap has readings yet, and it stopped five hours ago.
    const quiet = h.tapService.listTaps().find((tap) => tap.name === "Sample Quiet Tap")!;
    assert.equal(count(h.database, "telemetry_measurements"), 80);
    assert.equal(count(h.database, "telemetry_measurements", quiet.id), 80);
    assert.equal(first.find((sensor) => sensor.tapId === quiet.id)?.online, false);
    assert.equal(readSettings(h.database).seeded, true);
  } finally {
    h.close();
  }
});

void test("sample Taps send pressure, and Taps 3 and 4 pour through a flow meter", () => {
  const h = harness();
  try {
    warm(h);
    const sensors = h.runner.listSensors();
    assert.deepEqual(
      sensors.map((sensor) => {
        const authority = h.telemetryService.getTapAuthority(sensor.tapId);
        return [authority.level, authority.condition, authority.flow].map(
          (role) => role?.sourceId === sensor.sourceId,
        );
      }),
      [
        [true, true, false],
        [true, true, false],
        [true, true, true],
        [false, true, true],
        [true, true, false],
        [true, true, false],
      ],
    );
    for (const sensor of sensors) {
      // 11 to 13 psi, stored in kPa.
      const pressure = h.telemetryService.getCurrentTapReading(sensor.tapId, "pressure");
      assert.ok(pressure !== null && pressure.value > 75 && pressure.value < 90);
    }
    const scaleAndFlow = sensors[2]!;
    const flowOnly = sensors[3]!;
    const capacityMl = h.detectorService.diagnostics(flowOnly.tapId).epoch!.snapshots.capacityMl;
    assert.equal(flowOnly.remainingMl, capacityMl);
    h.runner.pour(scaleAndFlow.tapId, 12);
    h.runner.pour(flowOnly.tapId, 12);
    // Both pours have finished flowing, and Tap 4's meter was read since, but the meters' quiet
    // periods have not passed.
    h.advance(10_000);
    assert.equal(count(h.database, "pours"), 0);
    const settling = h.runner.listSensors().find((sensor) => sensor.tapId === flowOnly.tapId)!;
    assert.equal(settling.status, "settling");
    assert.throws(() => h.runner.pour(flowOnly.tapId, 4), /ready/);
    // Tap 4's meter is read every 10 s, so its pour closes after 25 s without flow.
    h.advance(30_000);
    assert.equal(h.errors.length, 0);
    // Tap 4's meter counts whole pulses, so its pour can be off by one.
    for (const [sensor, offMl] of [
      [scaleAndFlow, 1e-6],
      [flowOnly, 0.2],
    ] as const) {
      const pours = newPours(h.database, sensor.tapId);
      assert.equal(pours.length, 1);
      assert.ok(Math.abs(pours[0]!.canonical_volume_ml - 12 * SIMULATION_OUNCE_ML) < offMl);
      const publicVolumeMl = h.detectorService.diagnostics(sensor.tapId).measurement!
        .publicVolumeMl!;
      // Tap 3's scale gives its volume; Tap 4 has only its recorded pours.
      assert.ok(Math.abs(publicVolumeMl - (sensor.remainingMl - 12 * SIMULATION_OUNCE_ML)) < 1);
    }
    assert.equal(count(h.database, "pours"), 2);
    assert.deepEqual(
      h.runner.listSensors().map((sensor) => sensor.status),
      [...Array<string>(5).fill("ready"), "offline"],
    );
    // A restarted simulator's meters count from zero again, which is a reset, not a pour.
    h.runner.stop();
    h.runner.start();
    h.advance(10_000);
    assert.equal(count(h.database, "pours"), 2);
    assert.equal(h.errors.length, 0);
  } finally {
    h.close();
  }
});

void test("Tap 4's flow meter answers with its own JSON, read like a real address", () => {
  const h = harness();
  try {
    warm(h);
    const { tapId, sourceId } = h.runner.listSensors()[3]!;
    assert.equal(h.pollingService.getSettings(sourceId).intervalSeconds, 10);
    assert.deepEqual(
      [...h.signalService.lastMessage(sourceId)!.fields.keys()],
      ["device", "flow.pulses", "flow.total_ml", "line.temp_c", "line.psi"],
    );
    assert.deepEqual(h.signalService.lastValues(sourceId).get(1)?.reading.target, {
      kind: "line",
      tapId,
    });
    assert.deepEqual(
      h.signalService.discoverChannels(sourceId).map(({ channel }) => channel),
      ["device", "flow.total_ml"],
    );
    const read = count(h.database, "telemetry_measurements", tapId);
    h.advance(30_000);
    assert.equal(count(h.database, "telemetry_measurements", tapId), read + 3);
    // 32 seconds of flow is one pour, though the meter was read only every 10 seconds.
    h.runner.pour(tapId, 64);
    h.advance(80_000);
    assert.equal(count(h.database, "pours"), 1);
    assert.deepEqual(h.errors, []);
    // The meter counts pulses, and the mapping gives each one its volume.
    const flow = h.signalService.lastValues(sourceId).get(0)!;
    const poured = newPours(h.database, tapId)[0]!.canonical_volume_ml;
    assert.ok(Math.abs(poured - 64 * SIMULATION_OUNCE_ML) < 1, `${poured} ml`);
    assert.ok(Math.abs(flow.input - poured / 0.2) < 1, `${flow.input} pulses`);
    assert.ok(Math.abs(flow.reading.value - poured) < 0.01);
  } finally {
    h.close();
  }
});

void test("a sample workspace from before the pulses still records Tap 4's pours", () => {
  const h = harness();
  try {
    h.seed();
    const { tapId, sourceId } = h.runner.listSensors()[3]!;
    h.signalService.saveMapping(
      sourceId,
      {
        timeField: null,
        rows: SAMPLE_POLLING_MAPPING.rows.map((row) =>
          row.metric === "pulses"
            ? { ...row, field: "flow.total_ml", metric: "dispensed_volume", scale: 1 }
            : row,
        ),
      },
      { revision: h.signalService.getInput(sourceId).revision, taken: {} },
      { actorType: "system" },
    );
    h.runner.start();
    h.advance(40_500);
    h.runner.pour(tapId, 16);
    h.advance(60_000);
    const poured = newPours(h.database, tapId).map((pour) => pour.canonical_volume_ml);
    assert.equal(poured.length, 1);
    assert.ok(Math.abs(poured[0]! - 16 * SIMULATION_OUNCE_ML) < 1, `${poured[0]} ml`);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("Tap 5's scale posts its own JSON, which its mapping turns into readings", () => {
  const h = harness();
  try {
    warm(h);
    const { tapId, sourceId, temperatureC } = h.runner.listSensors()[4]!;
    assert.deepEqual(
      [...h.signalService.lastMessage(sourceId)!.fields.keys()],
      ["device", "ts", "scale.kg", "beer.temp_f", "beer.psi"],
    );
    const temperature = h.telemetryService.getCurrentTapReading(tapId, "temperature")!;
    assert.ok(Math.abs(temperature.value - temperatureC) < 1e-6);
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("Tap 2's backup sensor takes over while its first is off, pours included, and gives way again", () => {
  const h = harness();
  warm(h);
  const tap = h.tapService.listTaps().find(({ tapNumber }) => tapNumber === 2)!;
  const inUse = () => {
    const { level } = h.telemetryService.getTapInputs(tap.id);
    const id = level.find((input) => input.inUse)!.sourceId;
    return h.telemetryService.getSourceById(id)!.name;
  };
  // Quiet time passes in longer steps than a pour.
  const minutes = (count: number, step = 5_000) => h.advance(count * 60_000, step);
  minutes(11);
  assert.equal(inUse(), "Simulation sensor 2");
  h.runner.setOnline(tap.id, false);
  minutes(2);
  assert.equal(inUse(), "Simulation backup sensor");
  assert.equal(count(h.database, "pours"), 0, "two scales that disagree are no pour");

  // Back on, the first waits its five minutes; a pour meanwhile is seen by the backup, once.
  h.runner.setOnline(tap.id, true);
  minutes(1);
  h.runner.pour(tap.id, 16);
  minutes(2, 500);
  assert.equal(inUse(), "Simulation backup sensor");
  assert.equal(count(h.database, "pours", tap.id), 1);
  minutes(4);
  assert.equal(inUse(), "Simulation sensor 2");
  assert.equal(count(h.database, "pours", tap.id), 1);
  h.runner.pour(tap.id, 12);
  minutes(1, 500);
  assert.equal(count(h.database, "pours", tap.id), 2);
  assert.deepEqual(h.errors, []);
  h.close();
});

void test("the sample CO₂ tank keeps reporting after its mapping is changed", () => {
  const h = harness();
  warm(h);
  const { signalService } = h;
  const tank = () => h.equipmentService.list()[0]!.readings[0]?.value;
  const source = h.telemetryService.listSources().find(({ name }) => name === TANK_SCALE_NAME)!;
  const before = tank()!;
  const battery = signalService
    .discoverChannels(source.id)
    .find(({ channel }) => channel === "battery_mv");
  assert.equal(battery?.field.number, 2980);
  assert.equal(battery?.reading, null);
  const [row] = SAMPLE_TANK_MAPPING.rows;
  signalService.saveMapping(
    source.id,
    { ...SAMPLE_TANK_MAPPING, rows: [{ ...row!, offset: row!.offset + 0.1 }] },
    { revision: signalService.getInput(source.id).revision, taken: {} },
  );
  assert.equal(tank(), undefined);
  for (let step = 0; step < 6; step += 1) {
    h.time.now += 10_000;
    h.runner.tick();
  }
  // 100 g more, less what the minute used, and not 100 g more at every reading.
  assert.ok(tank()! > before + 50 && tank()! < before + 100);
  h.close();
});

void test("the sample CO₂ tank empties, warns before it runs out, and is replaced", () => {
  const h = harness();
  warm(h);
  const tank = () => h.equipmentService.list()[0]!;
  const passes = (minutes: number) => {
    // Its scale reports every ten seconds, whatever the Taps do between.
    for (let step = 0; step < minutes * 6; step += 1) {
      h.time.now += 10_000;
      h.runner.tick();
    }
    h.equipmentService.check(h.time.now);
  };
  assert.equal(tank().name, "Sample CO₂ tank");
  assert.deepEqual(tank().problems, []);
  passes(55);
  assert.deepEqual(tank().problems, ["equipment_weight"]);
  const low = tank().readings[0]!.value;
  assert.ok(low > 0 && low < 500);
  passes(20);
  assert.ok(tank().readings[0]!.value > 1_000, "a full tank replaced it");
  assert.deepEqual(tank().problems, []);
  h.close();
});

void test("a pour while Tap 5 is offline is found from the readings it sends late", () => {
  const h = harness();
  try {
    warm(h);
    const sensor = h.runner.listSensors()[4]!;
    h.runner.pour(sensor.tapId, 32);
    h.runner.setOnline(sensor.tapId, false);
    const droppedAt = h.time.now;
    const sent = count(h.database, "telemetry_measurements", sensor.tapId);
    h.advance(120_000, 500);
    assert.equal(h.runner.listSensors()[4]!.status, "offline");
    assert.equal(count(h.database, "telemetry_measurements", sensor.tapId), sent);
    assert.equal(count(h.database, "pours"), 0);

    h.runner.setOnline(sensor.tapId, true);
    h.advance(1_000);
    assert.equal(count(h.database, "telemetry_measurements", sensor.tapId), sent + 13);
    h.advance(10_000);
    const pours = newPours(h.database, sensor.tapId);
    assert.equal(pours.length, 1);
    assert.ok(Math.abs(pours[0]!.canonical_volume_ml - 32 * SIMULATION_OUNCE_ML) < 40);
    assert.ok(Date.parse(pours[0]!.started_at) < droppedAt + 30_000, "when it was poured");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

void test("readings Tap 5 stored too long ago are dropped, and it works again", () => {
  const h = harness();
  try {
    warm(h);
    const { tapId } = h.runner.listSensors()[4]!;
    h.runner.setOnline(tapId, false);
    h.advance(60_000, 500);
    // The computer slept: no time passed for the runner, and the stored readings are stale.
    h.time.now += 7 * 60 * 60_000;
    h.runner.setOnline(tapId, true);
    h.advance(60_000);
    assert.equal(h.runner.listSensors()[4]!.error, null);
    assert.equal(h.runner.listSensors()[4]!.status, "ready");
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});
