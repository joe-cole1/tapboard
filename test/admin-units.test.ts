// Admin asks for and shows values in the Units setting, and stores the same metric values as before.
import assert from "node:assert/strict";
import test from "node:test";

import { createDisplaySettingsService } from "../src/features/display/service.ts";
import { DEFAULT_DETECTOR_CONFIG } from "../src/shared/telemetry/detector-config.ts";
import {
  measurementFromForm,
  measurementInput,
  measurementText,
  unitLabel,
  type Measurement,
  type UnitSystem,
} from "../src/features/web/admin/units.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { newTap, tapTab } from "./fixtures/tap-views.ts";

const PSI = 6.894757293168;

void test("a stored value reads in the chosen units", () => {
  const cases: readonly (readonly [Measurement, number, string, string])[] = [
    ["kegVolume", 18_927, "5 gal", "18.927 L"],
    ["pourVolume", 354.88235475, "12 fl oz", "354.88 mL"],
    ["weight", 4_082, "9 lb", "4.082 kg"],
    ["pressure", 12 * PSI, "12 psi", "82.74 kPa"],
    ["lineLength", 3_048, "10 ft", "3.048 m"],
    ["lineDiameter", 4.7625, "0.1875 in", "4.76 mm"],
    ["temperature", 3.3333333333333335, "38 °F", "3.33 °C"],
    ["seconds", 1_500, "1.5 seconds", "1.5 seconds"],
    ["minutes", 60_000, "1 minute", "1 minute"],
    ["hours", 21_600, "6 hours", "6 hours"],
  ];
  for (const [kind, stored, us, metric] of cases) {
    assert.equal(measurementText(kind, stored, "us"), us);
    assert.equal(measurementText(kind, stored, "metric"), metric);
  }
  assert.equal(measurementInput("pressure", null, "us"), "");
  assert.equal(unitLabel("kegVolume", "us"), "gal");
});

void test("a field left as shown keeps the exact stored value, and a typed one converts", () => {
  const stored: readonly (readonly [Measurement, number])[] = [
    ["kegVolume", 19_000],
    ["kegVolume", 18_927],
    ["pourVolume", 236.5882365],
    ["pourVolume", 5.9147059125],
    ["weight", 4_123],
    ["pressure", 68.94757293168],
    ["lineLength", 3_001],
    ["lineDiameter", 4.7625],
    ["temperature", 1.1111111111111112],
    ["temperature", -1.1111111111111112],
    ["seconds", 400],
    ["hours", 300],
  ];
  for (const system of ["us", "metric"] as const satisfies readonly UnitSystem[])
    for (const [kind, value] of stored)
      assert.equal(
        measurementFromForm(kind, measurementInput(kind, value, system), system, value),
        value,
        `${kind} ${value} ${system}`,
      );
  assert.equal(measurementFromForm("kegVolume", "5", "us", 19_000), 18_927);
  assert.equal(measurementFromForm("kegVolume", "19", "metric"), 19_000);
  assert.equal(measurementFromForm("pressure", "12", "us"), 12 * PSI);
  assert.equal(measurementFromForm("temperature", "38", "us"), (6 * 5) / 9);
  assert.ok(Number.isNaN(measurementFromForm("weight", "", "us")));
});

function useUnits(database: DatabaseConnection, unitSystem: "us" | "metric"): void {
  const display = createDisplaySettingsService(database);
  const { revision, ...settings } = display.getSettings();
  const input: Record<string, unknown> = { ...settings, unitSystem, expectedRevision: revision };
  delete input.updatedAt;
  display.updateSettings(input);
}

/** The value and hidden `units` of the form that holds `name`. */
function field(html: string, name: string): { value: string; units: string } {
  const form = (html.match(/<form[\s\S]*?<\/form>/gu) ?? []).find((candidate) =>
    candidate.includes(`name="${name}"`),
  );
  assert.ok(form, name);
  const input = new RegExp(`<input[^>]*name="${name.replaceAll(".", "\\.")}"[^>]*>`, "u").exec(
    form,
  )?.[0];
  assert.ok(input, name);
  return {
    value: /\bvalue="([^"]*)"/u.exec(input)?.[1] ?? "",
    units: /name="units" value="([^"]*)"/u.exec(form)?.[1] ?? "",
  };
}

void test("Keg forms ask in the chosen units and never shift a value they did not change", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const kegs = createKegService(database);
  assert.match(await admin.get("/admin/keg-room/kegs/new"), /Capacity \(gal\)/u);
  await admin.post("/admin/kegs/create", {
    kegNumber: "6",
    capacityMl: "5",
    currentTareG: "9",
    units: "us",
  });
  const keg = kegs.listKegs().find((item) => item.kegNumber === 6)!;
  assert.equal(keg.capacityMl, 18_927);
  assert.equal(keg.currentTareG, 4_082);

  const other = kegs.createKeg({ kegNumber: 7, capacityMl: 19_000, currentTareG: 4_123 });
  const page = `/admin/keg-room/kegs/${other.id}`;
  for (const units of ["us", "metric"] as const) {
    useUnits(database, units);
    const html = await admin.get(page);
    const capacity = field(html, "capacityMl");
    const tare = field(html, "currentTareG");
    assert.deepEqual(
      [capacity.value, tare.value, capacity.units],
      units === "us" ? ["5.02", "9.09", "us"] : ["19", "4.123", "metric"],
    );
    // A new Keg number saves the whole form; the capacity it shows is rounded, the stored one is not.
    await admin.post(`/admin/kegs/${other.id}/update`, {
      kegNumber: units === "us" ? "8" : "9",
      capacityMl: capacity.value,
      isActive: "true",
      units,
    });
    assert.equal(kegs.getKeg(other.id).keg.capacityMl, 19_000);
    const saved = await admin.autosave(`/admin/kegs/${other.id}/update`, {
      currentTareG: tare.value,
      reason: "",
      units,
    });
    assert.equal(saved.status, 200);
    assert.equal(kegs.getKeg(other.id).keg.currentTareG, 4_123);
  }
  // The setting is metric now; a form drawn before that still means gallons.
  await admin.post(`/admin/kegs/${other.id}/update`, {
    kegNumber: "9",
    capacityMl: "5",
    isActive: "true",
    units: "us",
  });
  assert.equal(kegs.getKeg(other.id).keg.capacityMl, 18_927);
  // A form that does not say what its numbers mean saves nothing.
  const unnamed = await admin.post(`/admin/kegs/${other.id}/update`, { capacityMl: "19" });
  assert.match(unnamed, /error=/u);
  assert.equal(kegs.getKeg(other.id).keg.capacityMl, 18_927);
  useUnits(database, "us");
  const history = await admin.get(page);
  assert.doesNotMatch(history, /\d g\b/u);
});

void test("Tap forms ask for psi, feet and inches, and store kPa and mm", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const taps = createTapService(database);
  const units = { system: "us", pressure: "psi", lineLength: "ft", lineDiameter: "in" };
  assert.deepEqual((await newTap(admin)).units, units);
  await admin.post("/admin/taps/create", {
    tapNumber: "1",
    enabled: "true",
    servingPressureKpa: "12",
    lineLengthMm: "10",
    lineDiameterMm: "0.1875",
    units: "us",
  });
  const tap = taps.listTaps()[0]!;
  assert.deepEqual([tap.servingPressureKpa, tap.lineLengthMm], [12 * PSI, 3_048]);
  assert.ok(Math.abs(tap.lineDiameterMm! - 4.7625) < 1e-9);
  const { configuration } = (await tapTab(admin, tap.id, "identity")).tap;
  assert.deepEqual(configuration.units, units);
  assert.deepEqual(
    [configuration.servingPressure, configuration.lineLength, configuration.lineDiameter],
    ["12", "10", "0.1875"],
  );
  const saved = await admin.autosave(`/admin/taps/${tap.id}/update`, {
    tapNumber: "1",
    enabled: "true",
    gasType: "CO2",
    servingPressureKpa: "12",
    lineLengthMm: "",
    lineDiameterMm: "0.1875",
    notes: "",
    units: "us",
  });
  assert.equal(saved.status, 200);
  const after = taps.getTap(tap.id);
  assert.deepEqual(
    [after.gasType, after.servingPressureKpa, after.lineLengthMm, after.lineDiameterMm],
    ["CO2", 12 * PSI, null, tap.lineDiameterMm],
  );
});

void test("pour detection and health rules use fl oz, seconds, minutes, °F and psi", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const tap = createTapService(database).createTap({ tapNumber: 1 });
  const sensors = async () => (await tapTab(admin, tap.id, "sensors")).tap;
  const before = await sensors();
  assert.doesNotMatch(JSON.stringify(before), /\((?:ms|mL|kPa|°C)\)| ms\b|\d mL\b|kPa/u);
  const detector = before.detector.groups.flatMap(({ fields }) => fields);
  assert.equal(
    detector.find(({ name }) => name === "minimumPourMl")?.placeholder,
    "Automatic: 1 fl oz",
  );
  await admin.post(`/admin/taps/${tap.id}/detector-config`, {
    "detector.minimumPourMl": "2",
    "detector.quietPeriodMs": "4.5",
    units: "us",
  });
  await admin.post(`/admin/taps/${tap.id}/health-config`, {
    "health.serving_temperature.normalMaxC": "45",
    "health.serving_temperature.durationMs": "10",
    "health.serving_pressure.normalMin": "8",
    "health.low_keg.fixedThresholdMl": "64",
    units: "us",
  });
  const saved = await sensors();
  const fields = [
    ...saved.detector.groups.flatMap((group) =>
      group.fields.map(({ name, override }) => ({ name: `detector.${name}`, override })),
    ),
    ...saved.health.sections.flatMap((group) =>
      group.fields.map(({ name, override }) => ({ name: `health.${group.id}.${name}`, override })),
    ),
  ];
  const names = {
    "detector.minimumPourMl": "2",
    "detector.quietPeriodMs": "4.5",
    "health.serving_temperature.normalMaxC": "45",
    "health.serving_temperature.durationMs": "10",
    "health.serving_pressure.normalMin": "8",
    "health.low_keg.fixedThresholdMl": "64",
  };
  for (const [name, value] of Object.entries(names))
    assert.equal(String(fields.find((field) => field.name === name)?.override), value, name);
  const rows = database
    .prepare<[], { minimum_pour_ml: number; quiet_period_ms: number }>(
      "SELECT minimum_pour_ml, quiet_period_ms FROM detector_tap_overrides",
    )
    .all();
  assert.deepEqual({ ...rows[0] }, { minimum_pour_ml: 59.147059125, quiet_period_ms: 4_500 });
  assert.equal(DEFAULT_DETECTOR_CONFIG.minimumPourMl, 29.5735295625);
});

void test("System asks for the serving size in fl oz, and Retention for hours", async (context) => {
  const database = openDatabase(":memory:");
  const admin = await adminApp(context, database);
  const system = await admin.get("/admin/system");
  assert.match(system, /Default serving size \(fl oz\)/u);
  assert.equal(field(system, "servingSizeMl").value, "12");
  const kept = await admin.autosave("/admin/system/calculation", {
    fallbackFg: "1.012",
    servingSizeMl: "12",
    units: "us",
  });
  assert.equal(kept.status, 200);
  assert.deepEqual(kept.body.resource, { fallbackFg: 1.012, servingSizeMl: "12" });
  const stored = database
    .prepare<[], { serving_size_ml: number }>("SELECT serving_size_ml FROM forecast_settings")
    .get();
  assert.equal(stored?.serving_size_ml, 354.88235475);

  const retention = await admin.get("/admin/logs/retention");
  assert.doesNotMatch(retention, /\(seconds\)/u);
  const values = Object.fromEntries(
    [
      "activityDays",
      "rawSeconds",
      "receiptSeconds",
      "reconnectSeconds",
      "hourlyRollupDays",
      "dailyRollupDays",
      "outboxDays",
    ].map((name) => [name, field(retention, name).value]),
  );
  assert.deepEqual(
    [values.rawSeconds, values.receiptSeconds, values.reconnectSeconds],
    ["6", "6", "6"],
  );
  const saved = await admin.autosave("/admin/logs/retention", { ...values, rawSeconds: "1.5" });
  assert.equal(saved.status, 200);
  assert.equal((saved.body.resource as Record<string, unknown>).rawSeconds, "1.5");
  const settings = database
    .prepare<[], { raw_retention_seconds: number }>(
      "SELECT raw_retention_seconds FROM telemetry_settings",
    )
    .get();
  assert.equal(settings?.raw_retention_seconds, 5_400);
});
