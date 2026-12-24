import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  checkMapping,
  evaluateRow,
  mappingFile,
  parseMappingFile,
  type MappingDraft,
  type MappingRow,
} from "../src/features/signals/mapping.ts";
import { addFlowRate, type FlowRateCounter } from "../src/features/signals/flow-rate.ts";
import { canonicalPath, readMessage } from "../src/features/signals/message.ts";
import { TELEMETRY_METRICS } from "../src/features/telemetry/metrics.ts";

const fields = (value: unknown) => {
  const message = readMessage(JSON.stringify(value));
  assert.ok("fields" in message, JSON.stringify(message));
  return message.fields;
};
const row = (values: Partial<MappingRow>): MappingRow => ({
  field: "v",
  metric: "total_weight",
  unit: "g",
  scale: 1,
  offset: 0,
  tapNumber: 1,
  ...values,
});
const draftRow = (values: Partial<MappingDraft["rows"][number]> = {}) => ({
  field: "v",
  metric: "total_weight",
  unit: "g",
  scale: "1",
  offset: "0",
  tap: "1",
  equipment: "",
  ...values,
});
const TARGETS = {
  tapNumbers: new Set([1, 2]),
  equipmentNames: new Set(["CO₂ tank", "Keezer"]),
};

void test("a message becomes field paths with types, and never keeps text", () => {
  const found = fields({
    weight: 12.4,
    text: "SECRET_TEXT",
    asText: " 12.5 ",
    on: true,
    none: null,
    time: "2026-12-24T10:00:00Z",
    sensors: { keg1: { temp: 38 } },
    readings: [{ value: 1 }, { value: 2 }],
    "my.field": 3,
    "Keg 1": { "°F": 4 },
  });
  assert.deepEqual(
    [...found].map(([path, field]) => [path, field.type, field.number]),
    [
      ["weight", "number", 12.4],
      ["text", "text", null],
      ["asText", "text", 12.5],
      ["on", "true_false", null],
      ["none", "empty", null],
      ["time", "time", null],
      ["sensors.keg1.temp", "number", 38],
      ["readings[0].value", "number", 1],
      ["readings[1].value", "number", 2],
      ['["my.field"]', "number", 3],
      ['["Keg 1"]["°F"]', "number", 4],
    ],
  );
  assert.doesNotMatch(JSON.stringify([...found]), /SECRET_TEXT/u);
});

void test("a path means the same however it is written", () => {
  for (const [typed, canonical] of [
    [" weight ", "weight"],
    ["$.sensors.keg1.temp", "sensors.keg1.temp"],
    ['sensors["keg1"].temp', "sensors.keg1.temp"],
    ["$[0].value", "[0].value"],
    ["readings[007].value", "readings[7].value"],
    ["Keg 1.temp", '["Keg 1"].temp'],
    ['["my.field"]', '["my.field"]'],
    ["$", '["$"]'],
  ] as const)
    assert.equal(canonicalPath(typed), canonical, typed);
  for (const wrong of ["", "  ", "$.", "a..b", ".a", "a.", "a[", "a[x]", 'a["b', "a]b", "a[0]b"])
    assert.equal(canonicalPath(wrong), null, wrong);
  assert.equal(canonicalPath("x".repeat(257)), null);
});

void test("hostile messages are refused before they are used", () => {
  const nested = (depth: number) => `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;
  assert.ok("fields" in readMessage(nested(8)));
  assert.deepEqual(readMessage(nested(9)), { problem: "signal.message_too_large" });
  assert.deepEqual(readMessage("[".repeat(8000) + "]".repeat(8000)), {
    problem: "signal.message_too_large",
  });
  const many = (count: number) =>
    JSON.stringify(Object.fromEntries(Array.from({ length: count }, (_, at) => [`f${at}`, at])));
  assert.ok("fields" in readMessage(many(200)));
  assert.deepEqual(readMessage(many(201)), { problem: "signal.message_too_large" });
  for (const text of ["", "{", "12.4", '"text"', "null", "weight=12"])
    assert.deepEqual(readMessage(text), { problem: "signal.message_unreadable" }, text);

  const found = readMessage('{"__proto__":{"polluted":1},"constructor":{"prototype":2}}');
  assert.ok("fields" in found);
  assert.equal(found.fields.get("__proto__.polluted")?.number, 1);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  // A field with a name too long to map is left out.
  assert.equal(fields({ ["x".repeat(300)]: 1, ok: 2 }).size, 1);
});

void test("every metric and unit converts to the unit Tapboard stores", () => {
  const expected: Record<string, Record<string, number>> = {
    total_weight: { g: 10, kg: 10_000, oz: 283.495231, lb: 4535.9237 },
    remaining_volume: { ml: 10, l: 10_000, us_fl_oz: 295.735296, us_gal: 37_854.11784 },
    fill_percentage: { percent: 10 },
    temperature: { c: 10, f: -12.222222 },
    pressure: { kpa: 10, psi: 68.947573, bar: 1000 },
    dispensed_volume: { ml: 10, l: 10_000, us_fl_oz: 295.735296, us_gal: 37_854.11784 },
    pulses: { ml: 10, l: 10_000, us_fl_oz: 295.735296, us_gal: 37_854.11784 },
    flow_rate: {
      ml_min: 10,
      ml_s: 600,
      l_min: 10_000,
      us_fl_oz_s: 17_744.117738,
      us_gal_min: 37_854.11784,
    },
  };
  for (const [metric, units] of Object.entries(expected))
    for (const [unit, value] of Object.entries(units)) {
      const { mapping, problems } = checkMapping(
        { timeField: "", rows: [draftRow({ metric, unit })] },
        TARGETS,
      );
      assert.deepEqual(problems, [], `${metric} ${unit}`);
      const result = evaluateRow(mapping!.rows[0]!, fields({ v: 10 }));
      assert.equal(result.state, "ok");
      assert.ok(
        result.state === "ok" && Math.abs(result.value - value) < 1e-5,
        `${metric} ${unit}`,
      );
    }
  // A metric added to the telemetry contract can be mapped too.
  for (const [metric, { units }] of Object.entries(TELEMETRY_METRICS))
    assert.deepEqual(Object.keys(expected[metric] ?? {}).sort(), Object.keys(units).sort());
});

void test("value = input x scale + offset, then bounds, then unit conversion", () => {
  const evaluate = (values: Partial<MappingRow>, value: unknown) =>
    evaluateRow(row(values), fields({ v: value }));
  assert.deepEqual(evaluate({ unit: "kg", scale: 0.001, offset: -4.2 }, 12_400), {
    state: "ok",
    input: 12_400,
    value: 8200,
  });
  assert.deepEqual(evaluate({ metric: "pulses", unit: "ml", scale: 0.185 }, 5400), {
    state: "ok",
    input: 5400,
    value: 999,
  });
  // The bounds apply after scale and offset, in the chosen unit.
  assert.deepEqual(evaluate({ metric: "fill_percentage", unit: "percent", scale: 100 }, 0.5), {
    state: "ok",
    input: 0.5,
    value: 50,
  });
  assert.equal(
    evaluate({ metric: "fill_percentage", unit: "percent" }, 100.1).state,
    "out_of_bounds",
  );
  assert.equal(evaluate({}, -1).state, "out_of_bounds");
  assert.equal(evaluate({ metric: "flow_rate", unit: "l_min" }, -0.1).state, "out_of_bounds");
  assert.equal(evaluate({ scale: 1e9 }, 1e308).state, "out_of_bounds");
  assert.deepEqual(evaluate({}, " 12.4 "), { state: "ok", input: 12.4, value: 12.4 });
  for (const bad of [null, true, "unknown", "unavailable", "", "12 kg", "0x10", "Infinity", "NaN"])
    assert.equal(evaluate({}, bad).state, "not_a_number", String(bad));
  assert.equal(evaluateRow(row({ field: "gone" }), fields({ v: 1 })).state, "missing");
});

void test("a time is read from ISO text with an offset, Unix seconds or Unix milliseconds", () => {
  const at = Date.parse("2026-12-24T10:00:00.500Z");
  const timeOf = (value: unknown) => fields({ v: value }).get("v")!.timeMs;
  assert.equal(timeOf("2026-12-24T12:00:00.500+02:00"), at);
  assert.equal(timeOf(at), at);
  assert.equal(timeOf(at / 1000), at);
  assert.equal(timeOf(String(at / 1000)), at);
  for (const bad of ["2026-12-24T10:00:00", "10:00", "2026-02-30T10:00:00Z", -5, 1e300, true, null])
    assert.equal(timeOf(bad), null, String(bad));
});

void test("a flow rate adds the volume since the previous reading, and nothing over a gap", () => {
  let counter: FlowRateCounter | undefined;
  const add = (seconds: number, mlPerMinute: number) => {
    counter = addFlowRate(counter, mlPerMinute, seconds * 1000);
    return counter.totalMl;
  };
  assert.equal(add(0, 600), 0);
  assert.equal(add(1, 1200), 10);
  assert.equal(add(2, 1200), 30);
  assert.equal(add(3, 0), 50);
  assert.equal(add(4, 600), 50);
  // Three usual intervals still count; more is a gap, when nobody knows what flowed.
  assert.equal(add(7, 600), 80);
  assert.equal(add(107, 600), 80);
  assert.equal(add(108, 0), 90);
  // The same or an older time changes nothing.
  assert.equal(add(108, 600), 90);
  assert.equal(add(100, 600), 90);
  assert.equal(counter!.atMs, 108_000);
});

void test("a mapping says what is wrong with each row", () => {
  const problems = (draft: Partial<MappingDraft>) =>
    checkMapping({ timeField: "", rows: [], ...draft }, TARGETS).problems.map(
      ({ row: at, setting }) => `${at ?? "-"} ${setting}`,
    );
  assert.deepEqual(problems({ rows: [draftRow()] }), []);
  assert.deepEqual(problems({ timeField: "a..b" }), ["- timeField"]);
  assert.deepEqual(problems({ rows: [draftRow({ field: "a[" })] }), ["0 field"]);
  assert.deepEqual(problems({ rows: [draftRow({ metric: "constructor" })] }), ["0 metric"]);
  assert.deepEqual(problems({ rows: [draftRow({ unit: "toString" })] }), ["0 metric"]);
  assert.deepEqual(problems({ rows: [draftRow({ scale: "0" })] }), ["0 scale"]);
  assert.deepEqual(problems({ rows: [draftRow({ scale: "1e10" })] }), ["0 scale"]);
  assert.deepEqual(problems({ rows: [draftRow({ offset: "2+2" })] }), ["0 offset"]);
  assert.deepEqual(problems({ rows: [draftRow({ tap: "9" })] }), ["0 belongsTo"]);
  assert.deepEqual(problems({ rows: [draftRow({ scale: "", offset: "" })] }), []);
  // One level, one temperature, one pressure and one flow input for each Tap.
  assert.deepEqual(
    problems({
      rows: [
        draftRow(),
        draftRow({ metric: "fill_percentage", unit: "percent" }),
        draftRow({ metric: "pulses", unit: "ml" }),
        draftRow({ metric: "flow_rate", unit: "l_min" }),
        draftRow({ metric: "temperature", unit: "c" }),
        draftRow({ metric: "pressure", unit: "psi" }),
        draftRow({ tap: "2" }),
      ],
    }),
    ["1 metric", "3 metric"],
  );
  assert.deepEqual(
    problems({ rows: Array.from({ length: 33 }, () => draftRow()) }).at(0),
    "- rows",
  );
});

void test("an exported mapping imports as the same mapping", () => {
  const draft: MappingDraft = {
    timeField: "$.ts",
    rows: [
      draftRow({ field: 'scale["my.field"]', unit: "kg", scale: "0.5", offset: "-1" }),
      draftRow({ field: "[0].temp", metric: "temperature", unit: "f", tap: "2" }),
    ],
  };
  const first = checkMapping(draft, TARGETS);
  assert.deepEqual(first.problems, []);
  const file = mappingFile(first.mapping!);
  assert.deepEqual(JSON.parse(file), {
    tapboard_mapping: 1,
    time_field: "ts",
    rows: [
      {
        field: 'scale["my.field"]',
        metric: "total_weight",
        unit: "kg",
        scale: 0.5,
        offset: -1,
        tap: 1,
      },
      { field: "[0].temp", metric: "temperature", unit: "f", scale: 1, offset: 0, tap: 2 },
    ],
  });
  assert.deepEqual(checkMapping(parseMappingFile(file), TARGETS), first);
  // Only what a row needs has to be there.
  const short = `{"tapboard_mapping":1,"rows":[{"field":"v","metric":"total_weight","unit":"g","tap":1}]}`;
  assert.deepEqual(checkMapping(parseMappingFile(short), TARGETS).mapping, {
    timeField: null,
    rows: [row({})],
  });
});

void test("an imported mapping holds listed settings only, and never a key", () => {
  const file = (values: object, rowValues: object = {}) =>
    JSON.stringify({
      tapboard_mapping: 1,
      rows: [{ field: "v", metric: "total_weight", unit: "g", tap: 1, ...rowValues }],
      ...values,
    });
  const refused = (text: string, message: RegExp) =>
    assert.throws(
      () => parseMappingFile(text),
      (error: Error) => message.test(error.message),
      text.slice(0, 120),
    );
  refused("{", /isn't valid JSON/u);
  refused("[]", /isn't a Tapboard mapping/u);
  refused(`{"rows":[]}`, /isn't a Tapboard mapping/u);
  refused(file({ tapboard_mapping: 2 }), /version 2/u);
  refused(file({ script: "x" }), /doesn't know: "script"/u);
  refused(file({}, { formula: "x * 2" }), /Row 1.*doesn't know: "formula"/u);
  refused(file({}, { condition: true }), /doesn't know: "condition"/u);
  refused(`{"tapboard_mapping":1,"rows":[],"__proto__":{}}`, /doesn't know: "__proto__"/u);
  refused(file({}, { scale: "2" }), /Row 1.*scale.*number/u);
  refused(file({}, { tap: "1" }), /Row 1.*tap.*number/u);
  refused(file({}, { field: 5 }), /Row 1.*field.*text/u);
  refused(file({ time_field: 5 }), /time_field.*text/u);
  refused(file({ rows: {} }), /rows.*list/u);
  refused(file({ rows: [5] }), /Row 1/u);
  refused(file({ rows: Array.from({ length: 33 }, () => ({})) }), /32/u);
  refused(file({}, { field: `tbk_${"a".repeat(16)}_${"b".repeat(43)}` }), /key/u);
  refused(file({ rows: [], time_field: "x".repeat(20_000) }), /too large/u);
});

void test("the example mapping in the client guide loads", () => {
  const guide = readFileSync(new URL("../docs/telemetry-clients.md", import.meta.url), "utf8");
  const example = /```json\n(\{\s*"tapboard_mapping"[\s\S]*?)```/u.exec(guide)![1]!;
  assert.deepEqual(checkMapping(parseMappingFile(example), TARGETS).problems, []);
});

void test("a row belongs to a Tap or to Equipment, and says what is wrong with either", () => {
  const check = (...rows: MappingDraft["rows"]) =>
    checkMapping({ timeField: "", rows }, TARGETS).problems.map(({ message }) => message);
  const tank = (values = {}) => draftRow({ tap: "", equipment: "CO₂ tank", ...values });
  assert.deepEqual(check(tank()), []);
  assert.deepEqual(check(tank({ equipment: "Gas" })), ["There is no Equipment called Gas."]);
  assert.deepEqual(check(tank({ tap: "1" })), ["Choose a Tap or Equipment, not both."]);
  assert.deepEqual(check(tank({ equipment: "" })), ["Choose the Tap or Equipment it belongs to."]);
  assert.deepEqual(check(draftRow({ tap: "9" })), ["There is no Tap 9."]);
  assert.deepEqual(check(draftRow({ tap: "-1" })), ["Choose the Tap or Equipment it belongs to."]);
  // It can have a weight and a percentage at once, but each only from one field.
  assert.deepEqual(
    check(tank(), tank({ metric: "fill_percentage", unit: "percent" }), tank({ field: "b" })),
    ["v already gives CO₂ tank this reading."],
  );
  // Beer is poured from a Tap.
  for (const [metric, unit] of [
    ["pulses", "ml"],
    ["flow_rate", "l_min"],
    ["remaining_volume", "ml"],
  ] as const)
    assert.deepEqual(check(tank({ metric, unit })), [
      "Equipment takes a weight, a percentage, a temperature or a pressure.",
    ]);
});

void test("a mapping file names Equipment, and a file from before it still imports", () => {
  const draft: MappingDraft = {
    timeField: "",
    rows: [draftRow({ tap: "", equipment: "CO₂ tank", unit: "kg", offset: "-4.6" })],
  };
  const { mapping } = checkMapping(draft, TARGETS);
  const file = mappingFile(mapping!);
  assert.deepEqual(JSON.parse(file), {
    tapboard_mapping: 1,
    rows: [
      {
        field: "v",
        metric: "total_weight",
        unit: "kg",
        scale: 1,
        offset: -4.6,
        equipment: "CO₂ tank",
      },
    ],
  });
  assert.deepEqual(checkMapping(parseMappingFile(file), TARGETS).mapping, mapping);

  const row = { field: "w", metric: "total_weight", unit: "kg", scale: 1, offset: 0 };
  const load = (value: object) =>
    parseMappingFile(JSON.stringify({ tapboard_mapping: 1, rows: [value] }));
  assert.deepEqual(checkMapping(load({ ...row, tap: 1 }), TARGETS).mapping?.rows, [
    { ...row, tapNumber: 1 },
  ]);
  for (const value of [row, { ...row, tap: 1, equipment: "CO₂ tank" }])
    assert.throws(() => load(value), { message: "Row 1 must have either tap or equipment." });
  assert.throws(() => load({ ...row, equipment: 1 }), {
    message: "Row 1: equipment must be text.",
  });
});
