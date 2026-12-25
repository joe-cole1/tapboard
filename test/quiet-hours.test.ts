import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createEventEnvelope } from "../src/features/events/envelope.ts";
import type { EventEnvelope, EventIdentifiers } from "../src/features/events/types.ts";
import { quietUntil, type QuietHours } from "../src/features/outbound/quiet-hours.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { OutboundWorker } from "../src/features/outbound/worker.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { zonedInstant } from "../src/shared/time-zone.ts";

const ZONE = "America/New_York";
const NIGHT: QuietHours = { from: 22 * 60, until: 8 * 60, urgent: true };
const TAP: EventIdentifiers = { tap_id: "00000000-0000-4000-8000-000000000001" };

void test("quiet hours end at the household's time, past midnight and through clock changes", () => {
  const until = (quiet: QuietHours | null, at: string) =>
    quietUntil(quiet, new Date(at), ZONE)?.toISOString() ?? null;
  for (const [at, expected] of [
    ["2026-12-10T02:59:00Z", null], // 9:59 PM
    ["2026-12-10T03:00:00Z", "2026-12-10T13:00:00.000Z"], // 10 PM
    ["2026-12-10T12:59:00Z", "2026-12-10T13:00:00.000Z"],
    ["2026-12-10T13:00:00Z", null],
    // The clock goes forward and back at 2 AM.
    ["2026-03-08T04:00:00Z", "2026-03-08T12:00:00.000Z"],
    ["2026-11-01T04:00:00Z", "2026-11-01T13:00:00.000Z"],
  ] as const)
    assert.equal(until(NIGHT, at), expected, at);
  const afternoon = { from: 13 * 60, until: 15 * 60 + 30, urgent: false };
  assert.equal(until(afternoon, "2026-12-10T19:00:00Z"), "2026-12-10T20:30:00.000Z");
  assert.equal(until(afternoon, "2026-12-10T20:30:00Z"), null);
  assert.equal(until(null, "2026-12-10T05:00:00Z"), null);
  // An end the clock skips, and one it shows twice.
  const spring = Date.UTC(2026, 2, 8) / 86_400_000;
  assert.equal(zonedInstant(spring, 150, ZONE).toISOString(), "2026-03-08T07:30:00.000Z");
  const autumn = Date.UTC(2026, 10, 1) / 86_400_000;
  assert.equal(zonedInstant(autumn, 90, ZONE).toISOString(), "2026-11-01T05:30:00.000Z");
});

/** A Discord connection with quiet hours, a clock and a worker. */
function household(context: TestContext, quietHours: QuietHours | null, start: string) {
  const database = openDatabase(":memory:");
  let time = new Date(start);
  const now = () => time;
  const secrets = createSecretsService(database, {
    rootKey: Buffer.alloc(32, 7).toString("base64url"),
    now,
  });
  const outbound = createOutboundService(database, { secrets, now, timeZone: () => ZONE });
  const { id } = outbound.create({
    label: "Phone",
    transport: "webhook",
    webhookUrl: "https://phone.example.test/",
    payloadFormat: "discord",
  });
  if (quietHours !== null) outbound.updateSettings(id, { quietHours });
  const sent: string[] = [];
  let works = true;
  const worker = new OutboundWorker({
    database,
    secrets,
    clock: { now },
    timeZone: () => ZONE,
    transports: {
      send: ({ envelope }) => {
        if (!works) return { outcome: "retryable_failure", errorCode: "webhook_timeout" };
        sent.push((envelope.data as { check_id?: string }).check_id ?? envelope.event_type);
        return { outcome: "success" };
      },
      ensureHealthy: () => ({ outcome: "success" }),
    },
  });
  context.after(() => database.close());
  const admit = (event_type: EventEnvelope["event_type"], data: EventEnvelope["data"]) =>
    outbound.admit(
      database,
      createEventEnvelope({ event_type, identifiers: TAP, data, occurred_at: now().toISOString() }),
      ["warning"],
    ).status;
  return {
    database,
    outbound,
    id,
    sent,
    at: (instant: string) => {
      time = new Date(instant);
    },
    breaks: (broken: boolean) => {
      works = !broken;
    },
    poll: async () => {
      for (let round = 0; round < 6; round += 1) await worker.pollOnce();
    },
    pour: () => admit("pour.completed", { volume_ml: 300 }),
    low: () =>
      admit("keg.low", { remaining_percent: 19, threshold_percent: 20, severity: "warning" }),
    check: (check_id: "scale_availability" | "slow_leak" | "suspected_leak", on = true) =>
      admit("health.transitioned", {
        check_id,
        state: on ? "active" : "healthy",
        severity: on ? "warning" : "none",
        previous_state: on ? "healthy" : "active",
      }),
  };
}

const EVENING = "2026-12-10T02:55:00.000Z";
const LATE = "2026-12-10T04:00:00.000Z";
const MORNING = "2026-12-10T13:00:00.000Z";

void test("at night only real problems arrive, the rest in the morning, and pours never", async (context) => {
  const home = household(context, NIGHT, LATE);
  assert.equal(home.pour(), "no_targets");
  assert.equal(home.low(), "queued");
  home.check("slow_leak");
  home.check("scale_availability");
  await home.poll();
  assert.deepEqual(home.sent, ["scale_availability"]);
  assert.deepEqual(home.outbound.heldMessages(home.id), { count: 2, until: new Date(MORNING) });
  home.check("scale_availability", false);
  await home.poll();
  assert.deepEqual(home.sent, ["scale_availability", "scale_availability"], "and its end");

  home.at("2026-12-10T12:59:59.000Z");
  await home.poll();
  assert.equal(home.sent.length, 2);
  home.at(MORNING);
  await home.poll();
  assert.deepEqual(home.sent.slice(2).sort(), ["keg.low", "slow_leak"]);
  assert.equal(home.outbound.heldMessages(home.id), null);
  assert.equal(home.pour(), "queued", "a pour by day is sent");
});

void test("with the switch off everything waits, and without quiet hours nothing does", async (context) => {
  const strict = household(context, { ...NIGHT, urgent: false }, LATE);
  strict.check("suspected_leak");
  await strict.poll();
  assert.deepEqual(strict.sent, []);
  strict.at(MORNING);
  await strict.poll();
  assert.deepEqual(strict.sent, ["suspected_leak"]);

  const always = household(context, null, LATE);
  assert.equal(always.pour(), "queued");
  always.low();
  await always.poll();
  assert.deepEqual(always.sent, ["pour.completed", "keg.low"]);
});

void test("what failed in the evening isn't tried again at night, and waiting is no failed try", async (context) => {
  const home = household(context, NIGHT, EVENING);
  home.low();
  home.breaks(true);
  await home.poll();
  const attempts = () =>
    home.database
      .prepare<[], { readonly n: number; readonly state: string }>(
        "SELECT cycle_attempt_count AS n, state FROM outbound_deliveries",
      )
      .get()!;
  const failingFor = (at: string) =>
    Date.parse(at) -
    Date.parse(
      home.database
        .prepare<[], { readonly at: string }>(
          "SELECT active_failure_started_at AS at FROM outbound_deliveries",
        )
        .get()!.at,
    );
  const before = attempts();
  assert.equal(before.state, "retry");
  home.breaks(false);
  for (const at of [LATE, "2026-12-10T08:00:00.000Z", "2026-12-10T12:30:00.000Z"]) {
    home.at(at);
    await home.poll();
  }
  assert.deepEqual(home.sent, []);
  assert.deepEqual(attempts(), before);
  assert.equal(failingFor(MORNING), 65 * 60_000, "it began at 9:55 PM and stood still from 11");
  home.at(MORNING);
  await home.poll();
  assert.deepEqual(home.sent, ["keg.low"]);
});

void test("a receiver that is gone for good is given up, quiet hours or not", async (context) => {
  const home = household(context, NIGHT, EVENING);
  home.low();
  home.breaks(true);
  let hours = 0;
  const state = () =>
    home.database
      .prepare<[], { readonly state: string }>("SELECT state FROM outbound_deliveries")
      .get()!.state;
  for (; hours < 24 * 5 && state() !== "terminal"; hours += 1) {
    home.at(new Date(Date.parse(EVENING) + hours * 3_600_000).toISOString());
    await home.poll();
  }
  assert.ok(hours > 24 && hours < 72, `after 24 hours by day, not ${hours}`);
});

void test("new hours count at once for messages that wait", async (context) => {
  const home = household(context, NIGHT, LATE);
  home.low();
  await home.poll();
  assert.deepEqual(home.sent, []);
  home.outbound.updateSettings(home.id, { quietHours: { ...NIGHT, until: 6 * 60 } });
  await home.poll();
  assert.deepEqual(home.outbound.heldMessages(home.id)?.until, new Date("2026-12-10T11:00:00Z"));
  // Another setting leaves them alone, and turning them off sends what waits.
  home.outbound.updateSettings(home.id, { payloadFormat: "names" });
  await home.poll();
  assert.deepEqual(home.sent, []);
  home.outbound.updateSettings(home.id, { quietHours: null });
  await home.poll();
  assert.deepEqual(home.sent, ["keg.low"]);
});

void test("quiet hours that make no sense are refused, and an unset one is not stored", (context) => {
  const home = household(context, null, LATE);
  const json = () =>
    home.database
      .prepare<[], { readonly json: string }>(
        `SELECT config_json AS json FROM outbound_destination_configs c
         JOIN outbound_destination_profiles p ON p.current_version_id = c.version_id`,
      )
      .get()!.json;
  assert.doesNotMatch(json(), /quiet/u);
  for (const wrong of [
    { from: 60, until: 60 },
    { from: -1, until: 60 },
    { from: 0, until: 1_440 },
    { from: 1.5, until: 60 },
  ])
    assert.throws(
      () => home.outbound.updateSettings(home.id, { quietHours: { ...wrong, urgent: true } }),
      { name: "ApplicationError" },
    );
  home.outbound.updateSettings(home.id, { quietHours: NIGHT });
  assert.match(json(), /"quietHours":\{"from":1320,"until":480,"urgent":true\}/u);
});

void test("Discord isn't sent what has no sentence, and a program still is", (context) => {
  const home = household(context, null, LATE);
  const late = () =>
    home.outbound.admit(
      home.database,
      createEventEnvelope({
        event_type: "health.transitioned",
        identifiers: TAP,
        data: { check_id: "scale_availability", state: "degraded", severity: "info" },
      }),
    ).status;
  assert.equal(late(), "no_targets");
  const template = (event: string) =>
    home.outbound.updateSettings(home.id, {
      payloadFormat: "template",
      templates: { event, state: null, omitEmpty: false },
    });
  template('{"message":"{{ event.message }}"}');
  assert.equal(late(), "no_targets");
  template('{"message":"{{event.summary}}"}');
  assert.equal(late(), "queued");
  home.outbound.updateSettings(home.id, { payloadFormat: "standard" });
  assert.equal(late(), "queued");
});
