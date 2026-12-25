import assert from "node:assert/strict";
import test from "node:test";

import { createEventEnvelope } from "../src/features/events/envelope.ts";
import type { EventEnvelope, EventType } from "../src/features/events/types.ts";
import { NO_NAMES, type MessageNames } from "../src/features/outbound/messages.ts";
import { eventSentence, hasSentence } from "../src/features/outbound/sentences.ts";

const ID = (value: number) => `11111111-1111-4111-8111-11111111111${value}`;
const AT = "2026-08-18T03:42:00.000Z";
const TAP: MessageNames = {
  tap: { number: 2, name: null },
  beverage: { name: "Galaxy Pale", style: null, abv: null, mystery: false },
  equipment: null,
  hideIds: false,
};
const MYSTERY: MessageNames = {
  ...TAP,
  beverage: { name: "Mystery Tap", style: null, abv: null, mystery: true },
  hideIds: true,
};
const TANK: MessageNames = { ...NO_NAMES, equipment: { name: "CO2 tank", kind: "co2_tank" } };

const event = (event_type: EventType, data: unknown): EventEnvelope =>
  createEventEnvelope({
    event_type,
    event_id: ID(0),
    occurred_at: AT,
    identifiers: { tap_id: ID(1), fill_id: ID(2) },
    data,
    ...(event_type === "integration.status_changed" ? { coalescing_key: "x" } : {}),
  });
const say = (
  envelope: EventEnvelope,
  names = TAP,
  { eventTypes = [], minutes = 0 }: { eventTypes?: EventType[]; minutes?: number } = {},
) =>
  eventSentence(envelope, names, {
    eventTypes,
    timeZone: "America/New_York",
    now: new Date(Date.parse(AT) + minutes * 60_000),
  });
const health = (check_id: string, state: string, severity: string, more: object = {}) =>
  event("health.transitioned", { check_id, state, severity, ...more });

void test("each event is one plain sentence", () => {
  const cases: [EventType, unknown, string][] = [
    ["pour.completed", { volume_ml: 354.88 }, "🍺 Tap 2: 12 fl oz (355 mL) of Galaxy Pale poured."],
    ["fill.assigned", { assignment_id: ID(3) }, "🛢️ Tap 2: Galaxy Pale is now on tap."],
    ["fill.ended", { reason: "kicked" }, "⚫ Tap 2: the keg of Galaxy Pale was kicked."],
    ["fill.ended", { reason: "deleted" }, "⚫ Tap 2: the keg of Galaxy Pale was deleted."],
    ["fill.ended", { reason: "manual" }, "⚫ Tap 2: the keg of Galaxy Pale is finished."],
    [
      "keg.low",
      { remaining_percent: 18.921052631578945, threshold_percent: 20 },
      "🟡 Tap 2 (Galaxy Pale) is low: 19% left.",
    ],
    [
      "keg.low",
      { remaining_percent: 4.98, threshold_percent: 20, severity: "critical" },
      "🔴 Tap 2 (Galaxy Pale) is almost empty: 5% left.",
    ],
    [
      "keg.low",
      { remaining_percent: 0.3, threshold_percent: 20, severity: "critical" },
      "🔴 Tap 2 (Galaxy Pale) is almost empty: less than 1% left.",
    ],
    [
      "keg.empty_soon",
      { days_remaining: 2.8, threshold_days: 3 },
      "📅 Tap 2 (Galaxy Pale) will probably be empty in about 3 days.",
    ],
    [
      "keg.empty_soon",
      { days_remaining: 1.2, threshold_days: 3 },
      "📅 Tap 2 (Galaxy Pale) will probably be empty in about 1 day.",
    ],
    [
      "keg.empty_soon",
      { days_remaining: 0.4, threshold_days: 3 },
      "📅 Tap 2 (Galaxy Pale) will probably be empty within a day.",
    ],
    [
      "integration.status_changed",
      { integration_type: "ha", state: "degraded", reason_code: "ha_timeout" },
      "🔌 The Home Assistant connection isn't working.",
    ],
    [
      "integration.status_changed",
      { integration_type: "webhook", state: "healthy", reason_code: null },
      "🔌 A webhook connection is working.",
    ],
  ];
  for (const [type, data, expected] of cases) assert.equal(say(event(type, data)), expected);
});

void test("a warning is told when it starts, gets worse and ends, and never in between", () => {
  const started = { previous_state: "healthy" };
  const ongoing = { previous_state: "active" };
  const cases: [EventEnvelope, MessageNames, string | null][] = [
    [
      health("scale_availability", "active", "critical", { previous_state: "degraded" }),
      TAP,
      "🔴 Tap 2 (Galaxy Pale): the scale has stopped sending readings.",
    ],
    [
      health("scale_availability", "healthy", "none", ongoing),
      TAP,
      "✅ Tap 2 (Galaxy Pale): the scale is sending readings again.",
    ],
    [health("scale_availability", "degraded", "info", started), TAP, null],
    [health("scale_availability", "healthy", "none", { previous_state: "degraded" }), TAP, null],
    // An event from before the upgrade doesn't say what came before.
    [health("scale_availability", "healthy", "none"), TAP, null],
    [
      health("slow_leak", "active", "warning", { ...started, lost_ml: 150 }),
      TAP,
      "💧 Tap 2 (Galaxy Pale) may be leaking: it lost 5.1 fl oz (150 mL) overnight, two nights in a row, and nobody poured.",
    ],
    [
      health("serving_temperature", "active", "warning", started),
      TAP,
      "🟡 Tap 2 (Galaxy Pale): the temperature is outside its normal range.",
    ],
    [
      health("serving_temperature", "active", "critical", ongoing),
      TAP,
      "🔴 Tap 2 (Galaxy Pale): the temperature is far outside its normal range.",
    ],
    [
      health("line_cleaning_due", "active", "warning", started),
      TAP,
      "🧽 Tap 2 (Galaxy Pale): the line is due for cleaning.",
    ],
    [
      health("equipment_weight", "active", "warning", started),
      TANK,
      "🟡 CO2 tank: the weight is outside its limits.",
    ],
    [
      health("equipment_availability", "healthy", "none", ongoing),
      TANK,
      "✅ CO2 tank is sending readings again.",
    ],
  ];
  for (const [envelope, names, expected] of cases) {
    assert.equal(say(envelope, names), expected);
    assert.equal(hasSentence(envelope, []), expected !== null);
  }
});

void test("who gets both kinds of low keg events reads about it once", () => {
  const low = health("low_keg", "active", "warning", { previous_state: "healthy" });
  assert.equal(say(low), "🟡 Tap 2 (Galaxy Pale) is running low.");
  assert.equal(say(low, TAP, { eventTypes: ["keg.low", "health.transitioned"] }), null);
});

void test("a Mystery Tap stays one, and missing names leave a sentence that still reads well", () => {
  const low = event("keg.low", { remaining_percent: 19, threshold_percent: 20 });
  assert.equal(say(low, MYSTERY), "🟡 Tap 2 (Mystery Tap) is low: 19% left.");
  assert.equal(say(low, NO_NAMES), "🟡 A keg is low: 19% left.");
  assert.equal(say(event("fill.ended", { reason: "kicked" }), NO_NAMES), "⚫ The keg was kicked.");
  assert.equal(
    say(event("pour.completed", { volume_ml: 355 }), NO_NAMES),
    "🍺 12 fl oz (355 mL) poured.",
  );
});

void test("a message that arrives late says when it happened, in the household's time", () => {
  const low = event("keg.low", { remaining_percent: 19, threshold_percent: 20 });
  assert.equal(say(low, TAP, { minutes: 15 }), "🟡 Tap 2 (Galaxy Pale) is low: 19% left.");
  assert.equal(
    say(low, TAP, { minutes: 16 }),
    "🟡 Tap 2 (Galaxy Pale) is low: 19% left. (11:42 PM)",
  );
  assert.equal(
    say(low, TAP, { minutes: 25 * 60 }),
    "🟡 Tap 2 (Galaxy Pale) is low: 19% left. (Aug 17, 11:42 PM)",
  );
});
