import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const contract = JSON.parse(
  readFileSync(new URL("../openapi/json-webhook-v1.json", import.meta.url), "utf8"),
) as { readonly paths: Record<string, { readonly post: { readonly responses: object } }> };

/** A running application with a header webhook, an address webhook and a scale. */
async function app(context: TestContext) {
  const database = openDatabase(":memory:");
  createTapService(database).createTap({ tapNumber: 1 });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  });
  const signals = new SignalService({
    database,
    telemetryService: telemetry,
    detectorService: { onInputRemapped: () => undefined },
    equipmentService: equipmentFor(database, telemetry),
  });
  const header = signals.createWebhook({ name: "Header", keyInAddress: false });
  const address = signals.createWebhook({ name: "Address", keyInAddress: true });
  const scale = telemetry.createSource({ name: "Scale" });
  signals.saveMapping(
    header.source.id,
    {
      timeField: null,
      rows: [
        { field: "kg", metric: "total_weight", unit: "kg", scale: 1, offset: 0, tapNumber: 1 },
        { field: "temp", metric: "temperature", unit: "c", scale: 1, offset: 0, tapNumber: 1 },
      ],
    },
    { revision: signals.getInput(header.source.id).revision, taken: {} },
  );
  const admin = await adminApp(context, database);
  const post = async (id: string, options: { key?: string; bearer?: string; body?: string }) => {
    const { status, body } = await admin.request(
      "POST",
      `/api/v1/webhooks/${id}${options.key === undefined ? "" : `/${options.key}`}`,
      {
        headers: options.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` },
        body: options.body ?? "{}",
      },
    );
    // Every answer a device can get is in the contract.
    const path = `/api/v1/webhooks/{connectionId}${options.key === undefined ? "" : "/{key}"}`;
    assert.ok(String(status) in contract.paths[path]!.post.responses, `${status} is documented`);
    return { status, body: JSON.parse(body) as Record<string, unknown>, text: body };
  };
  return {
    database,
    admin,
    post,
    signals,
    telemetry,
    header: { id: header.source.id, key: header.token },
    address: { id: address.source.id, key: address.token },
    scale: { id: scale.source.id, key: scale.initialToken },
  };
}

void test("a device posts its own JSON to its connection's address", async (context) => {
  const { post, header, address } = await app(context);
  const read = await post(header.id, { bearer: header.key, body: '{"kg":12.4,"temp":"n/a"}' });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body, {
    status: "read",
    taps: [
      {
        tap_number: 1,
        outcome: "accepted",
        code: "telemetry.accepted",
        metrics: ["total_weight"],
      },
    ],
    skipped: [{ field: "temp", tap_number: 1, reason: "not_a_number" }],
  });
  const unmapped = await post(address.id, { key: address.key, body: '{"kg":12.4}' });
  assert.equal(unmapped.status, 202);
  assert.equal(unmapped.body.status, "unmapped");
});

void test("a wrong, foreign, removed or misplaced key is refused and never repeated", async (context) => {
  const { post, header, address, scale, telemetry, admin } = await app(context);
  const attempts = [
    [header.id, {}],
    [header.id, { bearer: "tbk_wrong" }],
    [header.id, { bearer: address.key }],
    [header.id, { bearer: scale.key }],
    [header.id, { key: header.key }],
    [address.id, { bearer: address.key }],
    [address.id, { key: header.key }],
    [scale.id, { bearer: scale.key }],
    ["11111111-1111-4111-8111-111111111111", { bearer: header.key }],
    ["not-an-id", { key: header.key }],
  ] as const;
  for (const [id, options] of attempts) {
    const { status, text } = await post(id, options);
    assert.equal(status, 401, JSON.stringify([id, Object.keys(options)]));
    assert.doesNotMatch(text, /tbk_/u);
  }
  // Neither webhook key posts telemetry.
  for (const { key } of [header, address]) {
    const { status } = await admin.request("POST", "/api/v1/telemetry/taps/1", {
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(status, 401);
  }
  telemetry.disableSource(address.id);
  assert.equal((await post(address.id, { key: address.key })).status, 401);
  assert.equal((await admin.request("GET", `/api/v1/webhooks/${header.id}`)).status, 405);
});

void test("oversized, deep, unreadable and too frequent messages are refused in words", async (context) => {
  const { post, header, signals } = await app(context);
  const send = (body: string) => post(header.id, { bearer: header.key, body });
  const refused = async (body: string, status: number, code: string) => {
    const answer = await send(body);
    assert.equal(answer.status, status, code);
    assert.equal((answer.body.error as { code: string }).code, code);
  };
  await refused(`{"kg":"${"9".repeat(16_400)}"}`, 413, "signal.message_too_large");
  await refused(`${'{"a":'.repeat(9)}1${"}".repeat(9)}`, 413, "signal.message_too_large");
  await refused("kg=12", 400, "signal.message_unreadable");
  await refused("", 400, "signal.message_unreadable");
  await refused('{"other":1}', 422, "signal.no_match");
  assert.equal((await send('{"kg":-1}')).status, 422);
  assert.equal((await send('\uFEFF{"kg":12}')).status, 200, "a byte order mark is ignored");

  // The limit is checked before the body, so even an unreadable one can't get past it.
  let answer = await send("nope");
  for (let count = 0; count < 700 && answer.status !== 429; count += 1) answer = await send("nope");
  assert.equal(answer.status, 429);
  assert.ok(signals.getInput(header.id).rows.length === 2);
});

void test("a key replaced while a message is arriving no longer works for it", async (context) => {
  const { signals, header } = await app(context);
  const { registerSignalRoutes } = await import("../src/features/signals/routes.ts");
  const { Router } = await import("../src/infrastructure/http/router.ts");
  const { Readable } = await import("node:stream");
  const router = new Router({ info() {}, warn() {}, error() {}, debug() {} });
  registerSignalRoutes({ router, signalService: signals });
  let status = 0;
  const request = Object.assign(
    Readable.from(
      (function* () {
        signals.replaceKey(header.id, false);
        yield Buffer.from('{"kg":12.4}');
      })(),
    ),
    {
      method: "POST",
      url: `/api/v1/webhooks/${header.id}`,
      headers: { authorization: `Bearer ${header.key}` },
    },
  );
  await router.handle(
    request as never,
    {
      headersSent: false,
      writeHead: (code: number) => (status = code),
      end: () => undefined,
    } as never,
  );
  assert.equal(status, 401);
  assert.equal(signals.lastMessage(header.id), undefined);
});
