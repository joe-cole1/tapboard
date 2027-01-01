import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { TelemetryService } from "../src/features/telemetry/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import {
  act,
  addConnection,
  connectionList,
  connectionPage,
  connectionViewPath,
  filterPage,
  formatPage,
  liveStatePage,
  previewFormat,
  saveConnection,
} from "./fixtures/connection-views.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const SECRET_KEY = Buffer.alloc(32, 9).toString("base64url");
const HOSTILE = '</textarea><script>x</script> {{ states("x") }} "\n#';

/** Two Taps, a CO2 tank, and one connection of each kind that gets something. */
async function taproom(context: TestContext) {
  const database = openDatabase(":memory:");
  const taps = createTapService(database);
  const [left, right] = [1, 2].map((tapNumber) =>
    taps.createTap({ tapNumber, name: `Name ${tapNumber}` }),
  );
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  });
  const equipment = equipmentFor(database, telemetry);
  const tank = equipment.create({ name: "CO2 tank", kind: "co2_tank" });
  const admin = await adminApp(context, database, { secretKey: SECRET_KEY });
  const add = (kind: string, values: Record<string, string>) => addConnection(admin, kind, values);
  const webhookUrl = "https://receiver.invalid/PRIVATE-PATH";
  const hook = await add("webhook", { label: "Hook", webhookUrl, subscription_keg_low: "on" });
  const chat = await add("discord", { label: "Chat", webhookUrl });
  const home = await add("home-assistant", {
    label: "House",
    baseUrl: "http://house.invalid",
    token: "PRIVATE-TOKEN",
  });
  const outbound = createOutboundService(database, {
    secrets: createSecretsService(database, { rootKey: SECRET_KEY }),
  });
  const config = (page: string) =>
    outbound.list().find(({ id }) => page.endsWith(id))!.currentVersion!.config;
  return {
    database,
    telemetry,
    admin,
    taps,
    left: left!,
    right: right!,
    equipment,
    tank,
    hook,
    chat,
    home,
    add,
    webhookUrl,
    config,
    /** Saves a form of a connection, as its page does. */
    save: (page: string, action: string, values: Record<string, string>) =>
      saveConnection(admin, page, action, values),
    /** What a connection's page says about each of its settings pages. */
    outputs: async (page: string) =>
      Object.fromEntries(
        (await connectionPage(admin, page)).destination!.outputs.map(({ label, value }) => [
          label,
          value,
        ]),
      ),
    about: async (name: string) =>
      (await connectionList(admin)).connections.find((item) => item.name === name)!.about,
  };
}

const LIVE = {
  enabled: "on",
  units: "metric",
  minPercent: "1",
  minTemperature: "0.5",
  minGap: "60",
  repeat: "15",
};

void test("a connection's page says what it is set to, and links to each page", async (context) => {
  const { admin, hook, chat, home, outputs } = await taproom(context);
  assert.deepEqual(await outputs(hook), {
    Filter: "Everything",
    "Quiet hours": "Off",
    "Message format": "Standard Tapboard JSON",
    "Live state": "Off",
  });
  const discord = await outputs(chat);
  assert.deepEqual([discord["Message format"], discord["Live state"]], ["Discord message", "Off"]);
  assert.deepEqual(
    await outputs(home),
    {
      Filter: "Everything",
      "Quiet hours": "Off",
      "Live state": "Off",
      "Messages on your phone": "An automation to copy",
    },
    "Home Assistant's events have one format",
  );
  for (const { href } of (await connectionPage(admin, hook)).destination!.outputs)
    assert.ok(await admin.get(href.split("#")[0]!), href);
  for (const path of [`${home}/format`, connectionViewPath(`${home}/format`)!])
    await assert.rejects(admin.get(path), /404/u);
});

void test("each event has its switch, and a broker has none", async (context) => {
  const r = await taproom(context);
  const { events } = (await connectionPage(r.admin, r.chat)).destination!;
  assert.deepEqual(
    events.map(({ name }) => name).filter((name) => /keg_|health/u.test(name)),
    ["subscription_keg_low", "subscription_keg_empty_soon", "subscription_health_transitioned"],
  );
  assert.equal(events.length, 7);
  const broker = await r.add("mqtt", { label: "Broker", url: "mqtt://broker.invalid" });
  assert.deepEqual((await connectionPage(r.admin, broker)).destination!.events, []);
});

void test("a filter is saved, shown and explained, and an empty one never means everything", async (context) => {
  const r = await taproom(context);
  const before = await filterPage(r.admin, r.hook);
  assert.equal(before.taps.isChosen, false);
  assert.deepEqual(
    before.taps.boxes.map(({ label }) => label),
    ["Tap 1: Name 1", "Tap 2: Name 2"],
  );
  const saved = await r.save(r.hook, "filter", {
    taps: "chosen",
    [`tap_${r.left.id}`]: "on",
    equipment: "all",
    [`equipment_${r.tank.id}`]: "on",
    minSeverity: "critical",
  });
  assert.deepEqual([saved.status, saved.path], [200, r.hook]);
  assert.deepEqual(r.config(r.hook).filter, {
    tapIds: [r.left.id],
    equipmentIds: null,
    minSeverity: "critical",
  });
  const after = await filterPage(r.admin, r.hook);
  assert.deepEqual(
    after.taps.boxes.map(({ name, checked }) => [name, checked]),
    [
      [`tap_${r.left.id}`, true],
      [`tap_${r.right.id}`, false],
    ],
  );
  assert.equal((await r.outputs(r.hook)).Filter, "1 Tap, critical warnings only");
  assert.equal(await r.about("Hook"), "Webhook · Gets Low keg level, for 1 Tap");

  await r.save(r.hook, "filter", { taps: "chosen", equipment: "chosen", minSeverity: "" });
  assert.deepEqual(r.config(r.hook).filter, { tapIds: [], equipmentIds: [], minSeverity: null });
  assert.equal((await r.outputs(r.hook)).Filter, "No Tap, no piece of Equipment");
  assert.match(
    (await r.save(r.hook, "filter", { equipment: "all" })).said,
    /Choose which Taps it gets/u,
  );
});

void test("quiet hours are saved, shown and kept, and only sensible ones", async (context) => {
  const r = await taproom(context);
  const quiet = async () => (await filterPage(r.admin, r.chat)).events!.quiet;
  assert.deepEqual(await quiet(), {
    isOn: false,
    from: "22:00",
    until: "08:00",
    isUrgentSent: true,
  });
  const everything = { taps: "all", equipment: "all", minSeverity: "" };
  const night = { quiet: "on", quietFrom: "23:30", quietUntil: "07:15" };
  assert.equal((await r.save(r.chat, "filter", { ...everything, ...night })).status, 200);
  assert.deepEqual(r.config(r.chat).quietHours, { from: 1410, until: 435, urgent: false });
  assert.equal((await r.outputs(r.chat))["Quiet hours"], "11:30 PM to 7:15 AM, for everything");
  assert.deepEqual(await quiet(), {
    isOn: true,
    from: "23:30",
    until: "07:15",
    isUrgentSent: false,
  });

  for (const wrong of [{ quietFrom: "07:15" }, { quietUntil: "" }, { quietFrom: "25:00" }]) {
    const refused = await r.save(r.chat, "filter", { ...everything, ...night, ...wrong });
    assert.equal(refused.status, 400);
    assert.notEqual(refused.said, "", JSON.stringify(wrong));
  }
  assert.equal(r.config(r.chat).quietHours?.from, 1410);
  await r.save(r.chat, "filter", everything);
  assert.equal(r.config(r.chat).quietHours, null);

  const broker = await r.add("mqtt", { label: "Broker", url: "mqtt://broker.invalid" });
  assert.equal((await filterPage(r.admin, broker)).events, null);
  assert.equal("Quiet hours" in (await r.outputs(broker)), false);
});

void test("the ready-made templates for ntfy and Gotify can be saved, and preview the sentence", async (context) => {
  const r = await taproom(context);
  const { starts } = await formatPage(r.admin, r.hook);
  for (const key of ["ntfy", "gotify"]) {
    const { eventTemplate, stateTemplate } = starts.find((start) => start.key === key)!;
    const values = { payloadFormat: "template", eventTemplate, stateTemplate };
    const { eventMessage } = await previewFormat(r.admin, r.hook, values);
    assert.match(String(eventMessage!.message), /^\p{Extended_Pictographic}.* poured/u, key);
    assert.equal((await r.save(r.hook, "format", values)).status, 200, key);
  }
});

void test("a page that was opened before another change doesn't overwrite it", async (context) => {
  const r = await taproom(context);
  const { revision } = await filterPage(r.admin, r.hook);
  await r.save(r.hook, "live-state", LIVE);
  const chosen = { taps: "chosen", equipment: "all" };
  const refused = await act(r.admin, `${r.hook}/filter`, { updatedAt: revision, ...chosen });
  assert.equal(refused.status, 409);
  assert.match(refused.said, /changed on another device/u);
  assert.equal(r.config(r.hook).filter.tapIds, null);
  const now = (JSON.parse(refused.raw) as { error: { revision: string } }).error.revision;
  assert.equal(now, (await filterPage(r.admin, r.hook)).revision);
  const again = await act(r.admin, `${r.hook}/filter`, { updatedAt: now, ...chosen });
  assert.equal(again.status, 200);
  assert.ok(r.config(r.hook).liveState, "and the other page's change stays");
});

void test("each format has a preview from made-up data, also for a Mystery Tap", async (context) => {
  const r = await taproom(context);
  const preview = (values: Record<string, string>) => previewFormat(r.admin, r.hook, values);
  const named = await preview({ payloadFormat: "names" });
  assert.deepEqual((named.eventMessage!.names as Record<string, unknown>).tap, {
    number: 99,
    name: "Sample tap",
  });
  assert.equal(named.stateMessage!.type, "tapboard.state");
  const mystery = { eventSample: "mysteryPour", stateSample: "mystery" };
  assert.doesNotMatch(
    JSON.stringify(await preview({ payloadFormat: "names", ...mystery })),
    /Sample/u,
  );
  const shown = await preview({ payloadFormat: "names", ...mystery, showMysteryNames: "on" });
  assert.match(shown.event.message!, /Sample Pale Ale/u);
  assert.match(shown.state.message!, /Sample Pale Ale/u);
  const discord = await preview({ payloadFormat: "discord", ...mystery });
  assert.match(discord.event.message!, /of Mystery Tap poured\./u);
  assert.deepEqual(
    [discord.state.message, discord.state.nothing],
    [null, "Discord gets no live state."],
  );
  assert.equal(
    r.config(r.hook).transport === "webhook" && r.config(r.hook).showMysteryNames,
    false,
  );
  assert.equal(
    r.database.prepare("SELECT * FROM connection_log").all().length,
    0,
    "nothing is sent",
  );
});

void test("my own JSON is previewed, checked and kept as it was written", async (context) => {
  const r = await taproom(context);
  const save = (values: Record<string, string>) =>
    r.save(r.hook, "format", { payloadFormat: "template", ...values });
  const typed = { eventTemplate: '{"a":"{{tap.secret}}"}', stateTemplate: "{ nonsense" };
  const wrong = await save(typed);
  assert.equal(wrong.status, 400);
  assert.match(wrong.said, /The template for events uses \{\{tap\.secret\}\}/u);
  const check = await previewFormat(r.admin, r.hook, { payloadFormat: "template", ...typed });
  assert.match(check.event.problem!, /uses \{\{tap\.secret\}\}/u);
  assert.match(check.state.problem!, /The template for live state is not valid JSON/u);
  assert.match((await save({})).said, /Write a template for events, for live state or for both/u);
  assert.equal((await save({ eventTemplate: HOSTILE })).status, 400);
  assert.equal((await formatPage(r.admin, r.hook)).eventTemplate, "");

  const { stateTemplate, eventTemplate, omitEmpty } = (
    await formatPage(r.admin, r.hook)
  ).starts.find(({ key }) => key === "brewfather")!;
  const started = await previewFormat(r.admin, r.hook, {
    payloadFormat: "template",
    eventTemplate,
    stateTemplate,
    ...(omitEmpty ? { omitEmpty: "on" } : {}),
  });
  assert.deepEqual(started.stateMessage, {
    name: "Tap 99",
    volume: 11.8,
    volume_unit: "L",
    max_volume: 19,
    percentage: 62.1,
    temp: 4.2,
  });
  assert.equal(started.event.message, null);
  assert.match(started.event.nothing, /gets no events, because the template is empty/u);
  assert.equal((await save({ stateTemplate, omitEmpty: "on" })).status, 200);
  assert.equal((await formatPage(r.admin, r.hook)).stateTemplate, stateTemplate);
  const outputs = await r.outputs(r.hook);
  assert.deepEqual([outputs["Message format"], outputs["Live state"]], ["My own JSON", "Off"]);
  const empty = await previewFormat(r.admin, r.hook, {
    payloadFormat: "template",
    stateTemplate,
    omitEmpty: "on",
    stateSample: "empty",
  });
  assert.deepEqual(empty.stateMessage, { name: "Tap 99", volume_unit: "L" });
});

void test("live state is turned on with my numbers, in my units", async (context) => {
  const r = await taproom(context);
  const before = await liveStatePage(r.admin, r.hook);
  assert.deepEqual(
    [before.isOn, before.temperatureUnit, before.minTemperature],
    [false, "°F", "0.9"],
  );
  const saved = await r.save(r.hook, "live-state", {
    ...LIVE,
    units: "us",
    minTemperature: "1.8",
    minGap: "900",
    repeat: "30",
    [`equipment_${r.tank.id}`]: "on",
  });
  assert.equal(saved.status, 200, saved.said);
  const { liveState } = r.config(r.hook);
  assert.deepEqual(
    { ...liveState, minTemperatureC: liveState!.minTemperatureC.toFixed(6) },
    {
      equipmentIds: [r.tank.id],
      minPercent: 1,
      minTemperatureC: "1.000000",
      minGapSeconds: 900,
      repeatSeconds: 1_800,
    },
  );
  assert.equal((await r.outputs(r.hook))["Live state"], "On, nothing sent yet");
  assert.match(await r.about("Hook"), /Gets Low keg level and live state/u);
  for (const [values, message] of [
    [{ minPercent: "0" }, /The level change must be between 0\.1% and 50%/u],
    [{ minTemperature: "" }, /The temperature change must be between/u],
    [{ minGap: "1" }, /between 5 seconds and 86400 seconds/u],
    [{ repeat: "x" }, /The time to repeat after must be between 1 minute/u],
    [{ minGap: "900", repeat: "5" }, /can't be shorter than the shortest gap/u],
  ] as const)
    assert.match((await r.save(r.hook, "live-state", { ...LIVE, ...values })).said, message);
  assert.equal((await r.save(r.hook, "live-state", {})).status, 200);
  assert.equal(r.config(r.hook).liveState, null);

  assert.equal((await liveStatePage(r.admin, r.chat)).blocked, "discord");
  assert.match((await r.save(r.chat, "live-state", LIVE)).said, /Discord/u);
});

void test("Home Assistant gets sensors to paste, for what it is sent", async (context) => {
  const r = await taproom(context);
  assert.equal((await liveStatePage(r.admin, r.home)).homeAssistant?.yaml, null);
  r.database.prepare("UPDATE equipment SET name = ?").run(HOSTILE);
  const { source } = r.telemetry.createSource({ name: "Tank scale" });
  r.database
    .prepare("INSERT INTO equipment_readings VALUES (?, 'total_weight', 9100, ?, 1, ?, NULL)")
    .run(r.tank.id, source.id, "2026-01-01T00:00:00.000Z");
  await r.save(r.home, "filter", {
    taps: "chosen",
    [`tap_${r.left.id}`]: "on",
    equipment: "all",
  });
  const fridge = r.equipment.create({ name: "Fridge", kind: "fridge" });
  const saved = await r.save(r.home, "live-state", {
    ...LIVE,
    showMysteryNames: "on",
    [`equipment_${r.tank.id}`]: "on",
    [`equipment_${fridge.id}`]: "on",
  });
  assert.equal(saved.status, 200, saved.said);
  assert.equal(
    (await r.outputs(r.home))["Live state"],
    "On, nothing sent yet, with Mystery Taps' real names",
  );
  const live = await liveStatePage(r.admin, r.home);
  assert.doesNotMatch(JSON.stringify(live), /PRIVATE-TOKEN/u);
  assert.match(
    live.homeAssistant!.automation,
    /event_type: tapboard_event[\s\S]*trigger\.event\.data\.message is defined/u,
  );
  const yaml = live.homeAssistant!.yaml!;
  assert.match(yaml, new RegExp(`id: "${r.left.id}"`, "u"));
  assert.doesNotMatch(yaml, new RegExp(r.right.id, "u"));
  assert.match(yaml, /- name: "Tapboard Tap 1 level"/u);
  assert.doesNotMatch(yaml, new RegExp(fridge.id, "u"), "it has no sensor to show yet");
  const names = yaml.split("\n").filter((line) => line.includes("- name:"));
  assert.equal(names.length, 5);
  for (const name of names) assert.doesNotMatch(name, /\{\{/u, "a name is never a template");
  assert.equal(yaml.match(/tapboard_state: true/gu)?.length, 5, "each one is marked");
});

void test("a new webhook can start with names, and a removed one has no pages left", async (context) => {
  const r = await taproom(context);
  const named = await r.add("webhook", {
    label: "Named",
    webhookUrl: r.webhookUrl,
    payloadFormat: "names",
  });
  const config = r.config(named);
  assert.equal(config.transport === "webhook" && config.payloadFormat, "names");
  // The switches on the page save without the format, and must not change it.
  await r.save(named, "settings", { label: "Named", subscription_keg_low: "true" });
  const kept = r.config(named);
  assert.equal(kept.transport === "webhook" && kept.payloadFormat, "names");
  const pages = ["filter", "format", "live-state"].map((page) => `${named}/${page}`);
  for (const page of pages)
    assert.doesNotMatch(await r.admin.get(connectionViewPath(page)!), /PRIVATE-PATH/u);
  assert.equal((await act(r.admin, `${named}/remove`)).status, 200);
  for (const page of pages) {
    await assert.rejects(r.admin.get(page), /404/u);
    await assert.rejects(r.admin.get(connectionViewPath(page)!), /404/u);
  }
});
