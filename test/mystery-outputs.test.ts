import assert from "node:assert/strict";
import test from "node:test";

import { createDefaultOutboundRuntime } from "../src/application.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { DEFAULT_LIVE_STATE } from "../src/features/outbound/outbound-validation.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { ClientKeyService } from "../src/features/read-api/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { startFakeBroker, toFakeBroker } from "./fixtures/fake-broker.ts";
import { startFakeHomeAssistant } from "./fixtures/fake-home-assistant.ts";
import { fakeReceivers } from "./fixtures/fake-receivers.ts";

const SECRET_KEY = Buffer.alloc(32, 5).toString("base64url");
const HIDDEN = {
  tap: { number: 1, name: null },
  beverage: { name: "Mystery Tap", style: null, abv: null, mystery: true },
};

async function until(what: string, holds: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 15_000; !holds();) {
    if (Date.now() > deadline) assert.fail(`Never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

void test("turning Mystery on reaches every output without the name", async (context) => {
  const homeAssistant = await startFakeHomeAssistant();
  const broker = await startFakeBroker();
  const receivers = fakeReceivers();
  const database = openDatabase(":memory:");
  const beverages = createBeverageService(database);
  const taps = createTapService(database);
  const { beverage } = beverages.createCustomBeverage({
    name: "Secret Stout",
    style: "Secret style",
    beverageType: "beer",
    abv: 6.6,
  });
  const keg = createKegService(database).createKeg({ kegNumber: 1, capacityMl: 19_000 });
  const fill = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  }).createFill({ beverageId: beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 1, name: "Secret tap" });
  taps.assignFill(tap.id, { fillId: fill.id });

  const admin = await adminApp(context, database, {
    secretKey: SECRET_KEY,
    createOutboundRuntime: (options) =>
      createDefaultOutboundRuntime(options, {
        webhook: receivers.transport,
        mqtt: { ...toFakeBroker(broker), timeoutMs: 1_000, firstRetryMs: 20 },
      }),
  });
  context.after(() => Promise.all([homeAssistant.close(), broker.close()]));
  const add = async (kind: string, form: Record<string, string>) => {
    const added = await admin.post(`/admin/connections/new/${kind}`, { ...form, enabled: "on" });
    const page = /\/admin\/connections\/[0-9a-f-]{36}/u.exec(added)![0];
    const revision = /name="revision" value="([^"]*)"/u.exec(
      await admin.get(`${page}/live-state`),
    )![1]!;
    const saved = await admin.post(`${page}/live-state`, {
      revision,
      enabled: "on",
      units: "metric",
      minPercent: "1",
      minTemperature: "0.5",
      minGap: "60",
      repeat: "15",
      ...(kind === "mqtt" ? { topicWord: "tapboard", discovery: "on" } : {}),
    });
    assert.match(saved, /notice=/u);
  };
  await add("home-assistant", {
    label: "Home Assistant",
    baseUrl: homeAssistant.baseUrl,
    token: "fake-ha-token",
  });
  await add("mqtt", {
    label: "Broker",
    url: "mqtt://broker.lan",
    username: "tapboard",
    password: "fake-password",
    allowPrivateNetwork: "on",
  });
  // Stands beside the application's own, as another request does.
  const outbound = createOutboundService(database, {
    secrets: createSecretsService(database, { rootKey: SECRET_KEY }),
  });
  const { id } = outbound.create({
    label: "Webhook",
    transport: "webhook",
    webhookUrl: "https://hooks.example.test/taps",
    payloadFormat: "standard",
    subscriptions: [],
  });
  outbound.updateSettings(id, { liveState: DEFAULT_LIVE_STATE });
  const { token } = new ClientKeyService({
    database,
    machineKeyService: createMachineKeyService(database),
    kind: "read-key",
  }).create({
    name: "Display",
    scope: { tapIds: null, equipmentIds: [], showMysteryNames: false },
  });

  const topic = `tapboard/tap/${tap.id}/state`;
  await until(
    "the name is sent everywhere while it is no secret",
    () =>
      JSON.stringify(homeAssistant.states).includes("Secret Stout") &&
      (broker.retained.get(topic) ?? "").includes("Secret Stout") &&
      receivers.received.some(({ body }) => body.includes("Secret Stout")),
  );
  homeAssistant.states.length = 0;
  receivers.received.length = 0;

  assert.match(await admin.post(`/admin/taps/${tap.id}/mystery`, { enabled: "true" }), /notice=/u);
  // Whoever asks sees it at once.
  const read = await admin.request("GET", "/api/v1/state", {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(read.status, 200);
  await until(
    "the change is sent everywhere",
    () =>
      homeAssistant.states.length > 0 &&
      receivers.received.length > 0 &&
      (broker.retained.get(topic) ?? "").includes("Mystery Tap"),
  );
  const { states } = JSON.parse(read.body) as { states: unknown[] };
  for (const [output, message] of [
    ["the read API", states[0]],
    ["Home Assistant", homeAssistant.states[0]],
    ["the webhook", JSON.parse(receivers.received[0]!.body)],
    ["the broker", JSON.parse(broker.retained.get(topic)!)],
  ] as const) {
    const { tap, beverage } = message as typeof HIDDEN;
    assert.deepEqual({ tap, beverage }, HIDDEN, output);
  }
  assert.doesNotMatch(
    JSON.stringify([
      read.body,
      homeAssistant.states,
      receivers.received,
      [...broker.retained.values()],
    ]),
    /Secret/u,
  );
});
