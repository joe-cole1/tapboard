import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { TelemetryService } from "../src/features/telemetry/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { STARTING_TEMPLATES } from "../src/features/outbound/template.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const SECRET_KEY = Buffer.alloc(32, 9).toString("base64url");
const HOSTILE = '</textarea><script>x</script> {{ states("x") }} "\n#';

const unescaped = (html: string) =>
  html
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
const text = (html: string) =>
  unescaped(html.replace(/<(script|style|option)[\s\S]*?<\/\1>/gu, " ").replace(/<[^>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
const error = (html: string) =>
  text(/<p class="error"[^>]*>([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? "");
const previews = (html: string) =>
  [...html.matchAll(/<pre class="message-preview"[^>]*><code>([\s\S]*?)<\/code>/gu)].map(
    (match) => JSON.parse(unescaped(match[1]!)) as Record<string, unknown>,
  );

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
  const add = async (kind: string, values: Record<string, string>) => {
    const location = await admin.post(`/admin/connections/new/${kind}`, values);
    return /\/admin\/connections\/[0-9a-f-]{36}/u.exec(location)![0];
  };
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
  const revision = async (page: string) =>
    /name="revision" value="([^"]*)"/u.exec(await admin.get(page))![1]!;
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
    revision,
    /** Saves a page, as its form does. */
    save: async (page: string, values: Record<string, string>) =>
      admin.submit(page, { revision: await revision(page), ...values }),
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
  const { admin, hook, chat, home } = await taproom(context);
  assert.match(
    text(await admin.get(hook)),
    /Filter Everything Quiet hours Off Message format Standard Tapboard JSON Live state Off/u,
  );
  assert.match(text(await admin.get(chat)), /Message format Discord message Live state Off/u);
  const house = await admin.get(home);
  assert.match(text(house), /Filter Everything Quiet hours Off Live state Off/u);
  assert.doesNotMatch(house, /\/format"/u, "Home Assistant's events have one format");
  assert.equal((await admin.submit(`${home}/format`, {})).status, 303);
});

void test("each event has its switch under the right heading", async (context) => {
  const r = await taproom(context);
  const page = await r.admin.get(r.chat);
  const under = (heading: string) =>
    [
      ...new RegExp(`aria-label="${heading}">(.*?)</section>`, "su")
        .exec(page)![1]!
        .matchAll(/name="subscription_(\w+)"/gu),
    ].map(([, name]) => name);
  assert.deepEqual(under("Alerts"), ["keg_low", "keg_empty_soon", "health_transitioned"]);
  assert.equal(under("Serving").length, 3);
  assert.equal(under("System").length, 1);
});

void test("a filter is saved, shown and explained, and an empty one never means everything", async (context) => {
  const r = await taproom(context);
  const page = `${r.hook}/filter`;
  const before = await r.admin.get(page);
  assert.match(
    text(before),
    /All Taps, also new ones Only these Taps Tap 1: Name 1 Tap 2: Name 2/u,
  );
  const saved = await r.save(page, {
    taps: "chosen",
    [`tap_${r.left.id}`]: "on",
    equipment: "all",
    [`equipment_${r.tank.id}`]: "on",
    minSeverity: "critical",
  });
  assert.equal(saved.status, 303);
  assert.deepEqual(r.config(r.hook).filter, {
    tapIds: [r.left.id],
    equipmentIds: null,
    minSeverity: "critical",
  });
  const after = await r.admin.get(page);
  assert.match(after, new RegExp(`name="tap_${r.left.id}" value="on" checked`, "u"));
  assert.doesNotMatch(after, new RegExp(`name="tap_${r.right.id}" value="on" checked`, "u"));
  assert.match(text(await r.admin.get(r.hook)), /Filter 1 Tap, critical warnings only/u);
  assert.match(
    text(await r.admin.get("/admin/connections")),
    /Webhook · Gets Low keg level, for 1 Tap/u,
  );

  await r.save(page, { taps: "chosen", equipment: "chosen", minSeverity: "" });
  assert.deepEqual(r.config(r.hook).filter, { tapIds: [], equipmentIds: [], minSeverity: null });
  assert.match(text(await r.admin.get(r.hook)), /Filter No Tap, no piece of Equipment/u);
  assert.match(
    error((await r.save(page, { equipment: "all" })).body),
    /Choose which Taps it gets/u,
  );
});

void test("quiet hours are saved, shown and kept, and only sensible ones", async (context) => {
  const r = await taproom(context);
  const page = `${r.chat}/filter`;
  const field = (html: string, name: string) =>
    new RegExp(`name="${name}"[^>]*?(?:value="([^"]*)")`, "u").exec(html)?.[1];
  const before = await r.admin.get(page);
  assert.doesNotMatch(before, /name="quiet" value="on" checked/u);
  assert.deepEqual([field(before, "quietFrom"), field(before, "quietUntil")], ["22:00", "08:00"]);
  assert.match(before, /name="quietUrgent" value="on" checked/u);
  const everything = { taps: "all", equipment: "all", minSeverity: "" };
  const night = { quiet: "on", quietFrom: "23:30", quietUntil: "07:15" };
  assert.equal((await r.save(page, { ...everything, ...night })).status, 303);
  assert.deepEqual(r.config(r.chat).quietHours, { from: 1410, until: 435, urgent: false });
  assert.match(text(await r.admin.get(r.chat)), /Quiet hours 11:30 PM to 7:15 AM/u);
  const after = await r.admin.get(page);
  assert.deepEqual([field(after, "quietFrom"), field(after, "quietUntil")], ["23:30", "07:15"]);
  assert.doesNotMatch(after, /name="quietUrgent" value="on" checked/u);

  for (const wrong of [{ quietFrom: "07:15" }, { quietUntil: "" }, { quietFrom: "25:00" }]) {
    const refused = await r.save(page, { ...everything, ...night, ...wrong });
    assert.equal(refused.status, 200);
    assert.notEqual(error(refused.body), "", JSON.stringify(wrong));
    assert.match(refused.body, /name="quiet" value="on" checked/u, "what was typed stays");
  }
  assert.equal(r.config(r.chat).quietHours?.from, 1410);
  await r.save(page, everything);
  assert.equal(r.config(r.chat).quietHours, null);

  const broker = await r.add("mqtt", { label: "Broker", url: "mqtt://broker.invalid" });
  assert.doesNotMatch(await r.admin.get(`${broker}/filter`), /name="quiet/u);
  assert.doesNotMatch(text(await r.admin.get(broker)), /Quiet hours/u);
});

void test("the ready-made templates for ntfy and Gotify can be saved, and preview the sentence", async (context) => {
  const r = await taproom(context);
  for (const { key, event } of STARTING_TEMPLATES.filter(({ key }) =>
    ["ntfy", "gotify"].includes(key),
  )) {
    const values = {
      payloadFormat: "template",
      eventTemplate: JSON.stringify(event),
      stateTemplate: "",
    };
    const shown = await r.admin.submit(`${r.hook}/format/preview`, { revision: "x", ...values });
    assert.match(
      String(previews(shown.body)[0]!.message),
      /^\p{Extended_Pictographic}.* poured/u,
      key,
    );
    assert.equal((await r.save(`${r.hook}/format`, values)).status, 303, key);
    assert.match(
      await r.admin.get(`${r.hook}/format`),
      new RegExp(`name="start" value="${key}"`, "u"),
    );
  }
});

void test("a row for an extra header is empty until it is filled in", async (context) => {
  const r = await taproom(context);
  const page = await r.admin.get(r.hook);
  const rows = [...page.matchAll(/name="((?:static|secret)_header_\d+_(?:name|value))"([^>]*)/gu)];
  assert.ok(rows.length > 0);
  for (const [, name, rest] of rows)
    assert.equal(/value="([^"]*)"/u.exec(rest ?? "")?.[1] ?? "", "", name);
});

void test("a page that was opened before another change doesn't overwrite it", async (context) => {
  const r = await taproom(context);
  const page = `${r.hook}/filter`;
  const old = await r.revision(page);
  await r.save(`${r.hook}/live-state`, LIVE);
  const refused = await r.admin.submit(page, { revision: old, taps: "chosen", equipment: "all" });
  assert.equal(refused.status, 200);
  assert.match(error(refused.body), /changed since you opened this page/u);
  assert.equal(r.config(r.hook).filter.tapIds, null);
  const again = await r.admin.submit(page, {
    revision: /name="revision" value="([^"]*)"/u.exec(refused.body)![1]!,
    taps: "chosen",
    equipment: "all",
  });
  assert.equal(again.status, 303);
  assert.ok(r.config(r.hook).liveState, "and the other page's change stays");
});

void test("each format has a preview from made-up data, also for a Mystery Tap", async (context) => {
  const r = await taproom(context);
  const preview = async (values: Record<string, string>) =>
    (await r.admin.submit(`${r.hook}/format/preview`, { revision: "x", ...values })).body;
  const [event, state] = previews(await preview({ payloadFormat: "names" }));
  assert.deepEqual((event!.names as Record<string, unknown>).tap, {
    number: 99,
    name: "Sample tap",
  });
  assert.equal(state!.type, "tapboard.state");
  const mystery = { eventSample: "mysteryPour", stateSample: "mystery" };
  assert.doesNotMatch(
    JSON.stringify(previews(await preview({ payloadFormat: "names", ...mystery }))),
    /Sample/u,
  );
  assert.match(
    JSON.stringify(
      previews(await preview({ payloadFormat: "names", ...mystery, showMysteryNames: "on" })),
    ),
    /Sample Pale Ale.*Sample Pale Ale/u,
  );
  const discord = await preview({ payloadFormat: "discord", ...mystery });
  assert.equal(previews(discord).length, 1);
  assert.match(text(discord), /of Mystery Tap poured\..*Discord gets no live state/u);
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
  const page = `${r.hook}/format`;
  const wrong = await r.save(page, {
    payloadFormat: "template",
    eventTemplate: '{"a":"{{tap.secret}}"}',
    stateTemplate: "{ nonsense",
  });
  assert.equal(wrong.status, 200);
  assert.match(error(wrong.body), /Not saved\. The template for events uses \{\{tap\.secret\}\}/u);
  assert.match(text(wrong.body), /The template for live state is not valid JSON/u);
  assert.match(wrong.body, /\{ nonsense/u, "what was typed stays");
  assert.match(
    error((await r.save(page, { payloadFormat: "template" })).body),
    /Write a template for events, for live state or for both\./u,
  );
  const hostile = await r.save(page, { payloadFormat: "template", eventTemplate: HOSTILE });
  assert.doesNotMatch(hostile.body, /<script>x/u);
  assert.equal(r.config(r.hook).transport === "webhook" && r.config(r.hook).filter.tapIds, null);

  const started = await r.admin.submit(`${page}/preview`, {
    revision: "x",
    payloadFormat: "standard",
    start: "brewfather",
  });
  assert.deepEqual(previews(started.body), [
    { name: "Tap 99", volume: 11.8, volume_unit: "L", max_volume: 19, percentage: 62.1, temp: 4.2 },
  ]);
  assert.match(text(started.body), /gets no events, because the template is empty/u);
  const stateTemplate = unescaped(
    /name="stateTemplate"[^>]*>([\s\S]*?)<\/textarea>/u.exec(started.body)![1]!,
  );
  assert.equal(
    (await r.save(page, { payloadFormat: "template", stateTemplate, omitEmpty: "on" })).status,
    303,
  );
  assert.match(text(await r.admin.get(r.hook)), /Message format My own JSON Live state Off/u);
  const empty = await r.admin.submit(`${page}/preview`, {
    revision: "x",
    payloadFormat: "template",
    stateTemplate,
    omitEmpty: "on",
    stateSample: "empty",
  });
  assert.deepEqual(previews(empty.body), [{ name: "Tap 99", volume_unit: "L" }]);
});

void test("live state is turned on with my numbers, in my units", async (context) => {
  const r = await taproom(context);
  const page = `${r.hook}/live-state`;
  assert.match(
    await r.admin.get(page),
    /Temperature change \(°F\)[\s\S]*?name="minTemperature"[^>]*value="0\.9"/u,
  );
  const saved = await r.save(page, {
    ...LIVE,
    units: "us",
    minTemperature: "1.8",
    minGap: "900",
    repeat: "30",
    [`equipment_${r.tank.id}`]: "on",
  });
  assert.equal(saved.status, 303, error(saved.body));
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
  assert.match(text(await r.admin.get(r.hook)), /Live state On, nothing sent yet/u);
  assert.match(text(await r.admin.get("/admin/connections")), /Gets Low keg level and live state/u);
  for (const [values, message] of [
    [{ minPercent: "0" }, /The level change must be between 0\.1% and 50%\./u],
    [{ minTemperature: "" }, /The temperature change must be between/u],
    [{ minGap: "1" }, /between 5 seconds and 86400 seconds/u],
    [{ repeat: "x" }, /The time to repeat after must be between 1 minute/u],
    [{ minGap: "900", repeat: "5" }, /can't be shorter than the shortest gap/u],
  ] as const)
    assert.match(error((await r.save(page, { ...LIVE, ...values })).body), message);
  assert.equal((await r.save(page, {})).status, 303);
  assert.equal(r.config(r.hook).liveState, null);

  assert.match(
    text(await r.admin.get(`${r.chat}/live-state`)),
    /Discord messages have no live state/u,
  );
  assert.match(error((await r.save(`${r.chat}/live-state`, LIVE)).body), /Discord/u);
});

void test("Home Assistant gets sensors to paste, for what it is sent", async (context) => {
  const r = await taproom(context);
  const page = `${r.home}/live-state`;
  assert.match(text(await r.admin.get(page)), /Turn on live state and save to get them/u);
  r.database.prepare("UPDATE equipment SET name = ?").run(HOSTILE);
  const { source } = r.telemetry.createSource({ name: "Tank scale" });
  r.database
    .prepare("INSERT INTO equipment_readings VALUES (?, 'total_weight', 9100, ?, 1, ?, NULL)")
    .run(r.tank.id, source.id, "2026-01-01T00:00:00.000Z");
  await r.save(`${r.home}/filter`, {
    taps: "chosen",
    [`tap_${r.left.id}`]: "on",
    equipment: "all",
  });
  const fridge = r.equipment.create({ name: "Fridge", kind: "fridge" });
  const saved = await r.save(page, {
    ...LIVE,
    showMysteryNames: "on",
    [`equipment_${r.tank.id}`]: "on",
    [`equipment_${fridge.id}`]: "on",
  });
  assert.equal(saved.status, 303, error(saved.body));
  assert.match(
    text(await r.admin.get(r.home)),
    /Live state On, nothing sent yet, with Mystery Taps' real names/u,
  );
  const html = await r.admin.get(page);
  assert.doesNotMatch(html, /<script>x|PRIVATE-TOKEN/u);
  assert.match(
    text(html),
    /event_type: tapboard_event .*trigger\.event\.data\.message is defined/u,
  );
  const yaml = unescaped(
    /For configuration\.yaml <textarea[^>]*>([\s\S]*?)<\/textarea>/u.exec(html)![1]!,
  );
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
  await r.admin.post(`${named}/settings`, { label: "Named", subscription_keg_low: "on" });
  const kept = r.config(named);
  assert.equal(kept.transport === "webhook" && kept.payloadFormat, "names");
  for (const page of ["filter", "format", "live-state"])
    assert.doesNotMatch(await r.admin.get(`${named}/${page}`), /PRIVATE-PATH/u);
  await r.admin.post(`${named}/remove`, {});
  for (const page of ["filter", "format", "live-state"])
    await assert.rejects(r.admin.get(`${named}/${page}`));
});
