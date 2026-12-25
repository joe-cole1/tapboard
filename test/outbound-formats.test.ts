import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createEventEnvelope, serializeEventEnvelope } from "../src/features/events/envelope.ts";
import type { EventEnvelope } from "../src/features/events/types.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { eventValues, NO_NAMES, stateValues } from "../src/features/outbound/messages.ts";
import { SAMPLES, sampleFor, type SampleName } from "../src/features/outbound/samples.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import {
  fillTemplate,
  MAX_TEMPLATE_BYTES,
  parseTemplate,
  TEMPLATE_FIELDS,
} from "../src/features/outbound/template.ts";
import { formatEvent, formatState } from "../src/features/outbound/transports/formatters.ts";
import { WebhookTransport } from "../src/features/outbound/transports/webhook.ts";
import type { PayloadFormat } from "../src/features/outbound/types.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { isApplicationError } from "../src/shared/errors.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { fakeReceivers } from "./fixtures/fake-receivers.ts";

const { envelope, names } = SAMPLES.pour;
const NO_TEMPLATE = { event: null, state: null, omitEmpty: false };
const format = (payloadFormat: PayloadFormat, event: string | null = null, omitEmpty = false) => ({
  payloadFormat,
  templates: { event, state: null, omitEmpty },
  showMystery: false,
  namesResolver: () => names,
  sentence: { eventTypes: [], timeZone: "UTC", now: new Date(envelope.occurred_at) },
});

void test("the envelope with names is the standard one plus names", () => {
  const standard = JSON.parse(serializeEventEnvelope(envelope)) as object;
  assert.equal(formatEvent(envelope, format("standard")), serializeEventEnvelope(envelope));
  assert.deepEqual(JSON.parse(formatEvent(envelope, format("names"))), {
    ...standard,
    names: {
      tap: { number: 99, name: "Sample tap" },
      beverage: {
        name: "Sample Pale Ale",
        style: "American Pale Ale",
        abv: 5.4,
        mystery: false,
      },
      equipment: null,
    },
  });
});

void test("names that can't be found leave the event out of nothing but names and keg IDs", () => {
  for (const namesResolver of [
    undefined,
    () => {
      throw new Error("no database");
    },
  ]) {
    const message = JSON.parse(
      formatEvent(envelope, { ...format("names"), namesResolver }),
    ) as Record<string, Record<string, unknown>>;
    assert.deepEqual(message.names, { tap: null, beverage: null, equipment: null });
    assert.deepEqual(message.identifiers, {
      tap_id: envelope.identifiers.tap_id,
      fill_id: null,
      keg_id: null,
      beverage_id: null,
    });
    assert.deepEqual(message.data, { volume_ml: 473 });
  }
});

void test("a template fills in numbers, text and nothing else", () => {
  const template = parseTemplate(
    JSON.stringify({
      text: "{{event.summary}} on Tap {{ tap.number }}",
      message: "{{event.message}}",
      number: "{{tap.number}}",
      abv: "{{beverage.abv}}",
      mystery: "{{beverage.mystery}}",
      equipment: "{{equipment.name}}",
      none: "Tank: {{equipment.name}}.",
      list: ["{{event.volume_l}}", 7, true, null, { deep: "{{event.type}}" }],
      plain: "}} is fine",
    }),
    "event",
  );
  assert.deepEqual(JSON.parse(formatEvent(envelope, format("template", template))), {
    text: "Pour completed: 473 mL poured on Tap 99",
    message: "🍺 Tap 99: 16 fl oz (473 mL) of Sample Pale Ale poured.",
    number: 99,
    abv: 5.4,
    mystery: false,
    equipment: null,
    none: "Tank: .",
    list: [0.473, 7, true, null, { deep: "pour.completed" }],
    plain: "}} is fine",
  });
  assert.deepEqual(
    JSON.parse(
      fillTemplate('{"a":"{{equipment.name}}","b":["{{equipment.name}}"],"c":null}', {}, true),
    ),
    { b: [null], c: null },
    "leaving out empty fields leaves out only fields of a template",
  );
});

void test("a hostile name stays text", () => {
  for (const name of [
    '"}, {{tap.id}}',
    '","admin":true,"x":"',
    "{{tap.number}}",
    "$& $1 $` \\",
    "line\nbreak\u0000\u2028",
    "🍺".repeat(60),
  ]) {
    const values = { "beverage.name": name, "tap.number": 3 };
    for (const [template, expected] of [
      ['{"n":"{{beverage.name}}"}', name],
      ['{"n":"<{{beverage.name}}> {{tap.number}}"}', `<${name}> 3`],
    ] as const)
      assert.deepEqual(JSON.parse(fillTemplate(template, values, false)), { n: expected });
    const named = formatEvent(envelope, {
      ...format("names"),
      namesResolver: () => ({ ...names, tap: { number: 3, name } }),
    });
    assert.equal((JSON.parse(named) as { names: { tap: { name: string } } }).names.tap.name, name);
  }
  const odd = fillTemplate(
    parseTemplate('{"__proto__":{"a":"{{tap.number}}"},"constructor":1}', "event")!,
    { "tap.number": 3 },
    false,
  );
  assert.equal(odd, '{"__proto__":{"a":3},"constructor":1}');
});

void test("a template with anything but listed fields is refused", () => {
  const long = JSON.stringify({ a: "x".repeat(MAX_TEMPLATE_BYTES) });
  for (const [text, reason] of [
    ["{", /not valid JSON/u],
    ['{"abv": {{beverage.abv}}}', /not valid JSON.*quotes/u],
    ['"{{tap.name}}"', /object/u],
    ["null", /object/u],
    ['{"a":"{{token}}"}', /\{\{token\}\}.*isn't one of the fields/u],
    ['{"a":"{{tap.toString}}"}', /isn't one|isn't a field/u],
    ['{"a":"{{constructor}}"}', /isn't one/u],
    ['{"a":"{{destination.endpoint}}"}', /isn't one/u],
    ['{"a":"{{fill.id}}"}', /isn't one/u],
    ['{"a":"{{#if tap.number}}x{{/if}}"}', /isn't a field/u],
    ['{"a":"{{tap.number | upper}}"}', /isn't a field/u],
    ['{"a":"{{tap.number}"}', /isn't a field/u],
    ['{"{{tap.name}}":1}', /field in a name/u],
    ['{"a":"{{level.percent}}"}', /only live state has/u],
    ['{"a":12345678901234567890}', /too long/u],
    [long, /longer than 3 KB/u],
    [`${"[".repeat(17)}${"]".repeat(17)}`, /nested/u],
  ] as const)
    assert.throws(() => parseTemplate(text, "event"), reason, text.slice(0, 60));
  assert.throws(() => parseTemplate('{"a":"{{event.id}}"}', "state"), /only an event has/u);
  assert.equal(parseTemplate("  \n", "event"), null);
  assert.equal(parseTemplate('{ "a" : 1 }', "event"), '{"a":1}');
});

void test("every field has a value in the message it belongs to", () => {
  const kinds = {
    event: Object.keys(eventValues(envelope, names, { summary: "", message: null })),
    state: [
      ...Object.keys(stateValues(SAMPLES.tap.state)),
      ...Object.keys(stateValues(SAMPLES.equipment.state)),
    ],
  };
  for (const kind of ["event", "state"] as const)
    assert.deepEqual(
      [...new Set(kinds[kind])].sort(),
      TEMPLATE_FIELDS.filter((field) => (field.in as readonly string[]).includes(kind))
        .map((field) => field.name)
        .sort(),
      kind,
    );
});

void test("every sample is a message Tapboard could send", () => {
  for (const name of Object.keys(SAMPLES) as SampleName[]) {
    const sample = sampleFor(name, false);
    if ("envelope" in sample)
      assert.doesNotThrow(() => serializeEventEnvelope(sample.envelope), name);
    else assert.doesNotThrow(() => formatState(sample.state), name);
  }
});

void test("live state in other units", () => {
  const all = Object.fromEntries(TEMPLATE_FIELDS.map(({ name }) => [name, `{{${name}}}`]));
  const fill = (state: Parameters<typeof stateValues>[0]) =>
    JSON.parse(fillTemplate(JSON.stringify(all), stateValues(state), true)) as unknown;
  const at = "2026-01-01T18:00:00.000Z";
  assert.deepEqual(fill(SAMPLES.tap.state), {
    target: "tap",
    status: "ok",
    sent_at: at,
    measured_at: at,
    "tap.id": SAMPLES.tap.state.id,
    "tap.number": 99,
    "tap.name": "Sample tap",
    "beverage.name": "Sample Pale Ale",
    "beverage.style": "American Pale Ale",
    "beverage.abv": 5.4,
    "beverage.mystery": false,
    "level.percent": 62.1,
    "level.volume_ml": 11_800,
    "level.volume_l": 11.8,
    "level.volume_us_gal": 3.12,
    "level.capacity_ml": 19_000,
    "level.capacity_l": 19,
    "level.capacity_us_gal": 5.02,
    "level.servings": 33,
    temperature_c: 4.2,
    temperature_f: 39.6,
  });
  assert.deepEqual(fill(SAMPLES.equipment.state), {
    target: "equipment",
    status: "ok",
    sent_at: at,
    measured_at: at,
    "equipment.id": SAMPLES.equipment.state.id,
    "equipment.name": "Sample CO2 tank",
    "equipment.kind": "co2_tank",
    "readings.weight_g": 9_100,
    "readings.weight_kg": 9.1,
    "readings.weight_lb": 20.06,
    "readings.percent": 71,
    "readings.pressure_kpa": 82.7,
    "readings.pressure_psi": 12,
  });
});

void test("a finished message that is too large isn't sent, and never retried", async () => {
  const receivers = fakeReceivers();
  const transport = new WebhookTransport(receivers.transport);
  const template = parseTemplate(JSON.stringify({ a: "{{beverage.name}}".repeat(150) }), "event");
  const send = (name: string) =>
    transport.sendEvent(
      {
        endpoint: "https://hooks.example.test/x",
        payloadFormat: "template",
        templates: { event: template, state: null, omitEmpty: false },
        namesResolver: () => ({ ...names, beverage: { ...names.beverage!, name } }),
      },
      envelope,
    );
  assert.equal((await send("Pale Ale")).outcome, "success");
  assert.deepEqual(await send("x".repeat(200)), {
    outcome: "permanent_failure",
    errorCode: "webhook_message_too_large",
  });
  assert.equal(receivers.received.length, 1);
});

// --- A Mystery Tap in every output ---

const SECRET = "Zanzibar Secret Stout";
const STYLE = "Clandestine Imperial Stout";
const TAP_NAME = "Stout corner";
const ROOT_KEY = Buffer.alloc(32, 9).toString("base64url");
const EVENT_TEMPLATE = JSON.stringify(
  Object.fromEntries(
    TEMPLATE_FIELDS.filter((field) => (field.in as readonly string[]).includes("event")).map(
      ({ name }) => [name, `{{${name}}}`],
    ),
  ),
);

async function mysteryTap(context: TestContext) {
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const taps = createTapService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const receivers = fakeReceivers();
  const admin = await adminApp(context, database, {
    secretKey: ROOT_KEY,
    createOutboundRuntime: (options) => receivers.createOutboundRuntime(options),
  });
  const outbound = createOutboundService(database, {
    secrets: createSecretsService(database, { rootKey: ROOT_KEY }),
  });
  const { beverage } = beverages.createCustomBeverage({
    name: SECRET,
    style: STYLE,
    beverageType: "beer",
    abv: 9.5,
  });
  const keg = kegs.createKeg({ kegNumber: 1, capacityMl: 19_000 });
  const fill = fills.createFill({ beverageId: beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 4, name: TAP_NAME });
  taps.assignFill(tap.id, { fillId: fill.id });
  taps.setFillMystery(fill.id, { mystery: true });
  const hook = (payloadFormat: PayloadFormat) => {
    const { id } = outbound.create({
      label: payloadFormat,
      transport: "webhook",
      webhookUrl: `https://hooks.example.test/${payloadFormat}`,
      payloadFormat: payloadFormat === "template" ? "standard" : payloadFormat,
      subscriptions: ["pour.completed"],
    });
    if (payloadFormat === "template")
      outbound.updateSettings(id, {
        payloadFormat,
        templates: { ...NO_TEMPLATE, event: EVENT_TEMPLATE },
      });
    return id;
  };
  return {
    admin,
    database,
    outbound,
    taps,
    fills,
    tap,
    fill,
    ids: [fill.id, keg.id, beverage.id],
    hook,
    receivers,
    pour: () =>
      outbound.pourCompleted(database, {
        tapId: tap.id,
        fillId: fill.id,
        canonicalVolumeMl: 300,
        completedAt: new Date().toISOString(),
      }),
    /** What was sent since the last time. */
    async sent(): Promise<string[]> {
      while ((await receivers.worker.pollOnce()) > 0);
      return receivers.received.splice(0).map(({ body }) => body);
    },
  };
}

void test("a Mystery Tap stays hidden in every format, for as long as it is one", async (context) => {
  const h = await mysteryTap(context);
  for (const payloadFormat of ["names", "discord", "template"] as const) h.hook(payloadFormat);
  // The ABV, but not the seconds of a time such as 12:06:19.542.
  const abv = String.raw`(?<!\d)9\.5`;
  const hidden = new RegExp([SECRET, STYLE, TAP_NAME, ...h.ids, abv].join("|"), "u");
  h.pour();
  const bodies = await h.sent();
  assert.equal(bodies.length, 3);
  for (const body of bodies) {
    assert.doesNotMatch(body, hidden);
    assert.match(body, /Mystery Tap/u);
  }
  // A field guests may see is not a secret.
  h.taps.updateAssignmentMystery(h.tap.id, {
    ...h.taps.getFillMystery(h.fill.id),
    revealStyle: true,
  });
  h.pour();
  const revealed = await h.sent();
  assert.match(revealed.join("\n"), new RegExp(STYLE, "u"));
  assert.doesNotMatch(revealed.join("\n"), new RegExp(`${SECRET}|${TAP_NAME}`, "u"));

  // The setting that counts is the one at the moment of sending.
  h.taps.setFillMystery(h.fill.id, { mystery: false });
  h.pour();
  h.taps.setFillMystery(h.fill.id, { mystery: true });
  for (const body of await h.sent()) assert.doesNotMatch(body, hidden);
});

void test("the ended keg of an event stays a Mystery, and hides the Tap's name while another one is on it", async (context) => {
  const h = await mysteryTap(context);
  h.hook("names");
  h.pour();
  h.taps.unassign(h.tap.id);
  const names = async () =>
    (JSON.parse((await h.sent())[0]!) as { names: Record<string, Record<string, unknown>> }).names;
  assert.deepEqual(await names(), {
    tap: { number: 4, name: null },
    beverage: { name: "Mystery Tap", style: null, abv: null, mystery: true },
    equipment: null,
  });
});

void test("the switch shows a Mystery Tap's names to that destination only, and turning it off counts at once", async (context) => {
  const h = await mysteryTap(context);
  const [names, discord, template] = (["names", "discord", "template"] as const).map(h.hook);
  const other = h.outbound.create({
    label: "other",
    transport: "webhook",
    webhookUrl: "https://hooks.example.test/other",
    payloadFormat: "names",
    subscriptions: ["pour.completed"],
  }).id;
  for (const id of [names!, discord!, template!])
    h.outbound.updateSettings(id, { showMysteryNames: true });
  h.pour();
  while ((await h.receivers.worker.pollOnce()) > 0);
  const messages = h.receivers.received.splice(0);
  assert.equal(messages.length, 4);
  for (const { to, body } of messages) {
    if (to.endsWith("other")) assert.doesNotMatch(body, new RegExp(SECRET, "u"));
    else assert.match(body, new RegExp(SECRET, "u"), to);
  }
  assert.deepEqual(
    (
      JSON.parse(messages.find(({ to }) => to.endsWith("names"))!.body) as {
        names: { beverage: unknown };
      }
    ).names.beverage,
    { name: SECRET, style: STYLE, abv: 9.5, mystery: true },
  );
  // Queued while it was allowed, sent when it no longer is.
  h.pour();
  for (const id of [names!, discord!, template!])
    h.outbound.updateSettings(id, { showMysteryNames: false });
  for (const body of await h.sent()) assert.doesNotMatch(body, new RegExp(SECRET, "u"));
  // Allowed again later: what was queued before that stays hidden too.
  h.pour();
  for (const id of [names!, discord!, template!])
    h.outbound.updateSettings(id, { showMysteryNames: true });
  for (const body of await h.sent()) assert.doesNotMatch(body, new RegExp(SECRET, "u"));
  assert.ok(other);
});

void test("Test connection sends a sample Tap 99, whatever is on tap", async (context) => {
  const h = await mysteryTap(context);
  for (const payloadFormat of ["names", "template"] as const) {
    const id = h.hook(payloadFormat);
    h.outbound.updateSettings(id, { showMysteryNames: true });
    assert.deepEqual(await h.receivers.worker.testDestination(id), { outcome: "ok" });
    const [{ body }] = h.receivers.received.splice(0) as unknown as [{ body: string }];
    assert.match(body, /Sample tap/u);
    assert.match(body, /99/u);
    assert.doesNotMatch(body, new RegExp(`${SECRET}|${TAP_NAME}|${h.tap.id}`, "u"));
  }
});

void test("my own JSON without a template for events gets no events", async (context) => {
  const h = await mysteryTap(context);
  const id = h.hook("standard");
  h.outbound.updateSettings(id, {
    payloadFormat: "template",
    templates: { ...NO_TEMPLATE, state: '{"tap":"{{tap.number}}"}' },
  });
  assert.equal(h.pour().status, "no_targets");
  assert.deepEqual(await h.sent(), []);
  assert.throws(
    () =>
      h.outbound.updateSettings(id, {
        templates: { ...NO_TEMPLATE, event: '{"x":"{{secret}}"}' },
      }),
    (error) => isApplicationError(error) && /isn't one of the fields/u.test(error.clientMessage),
  );
});

void test("names of a keg that no longer exists are unknown, and so are its IDs", () => {
  const event: EventEnvelope = createEventEnvelope({
    event_type: "pour.completed",
    identifiers: envelope.identifiers,
    data: { volume_ml: 1 },
  });
  const message = formatEvent(event, { ...format("names"), namesResolver: () => NO_NAMES });
  assert.doesNotMatch(message, new RegExp(envelope.identifiers.fill_id!, "u"));
});
