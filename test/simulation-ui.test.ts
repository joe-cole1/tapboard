import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";

import { AdminIdempotency } from "../src/features/admin-api/idempotency.ts";
import { createAuthService } from "../src/features/auth/service.ts";
import { registerSimulationRoutes } from "../src/features/simulation/routes.ts";
import type {
  SimulationController,
  SimulationSensorView,
} from "../src/features/simulation/ui-types.ts";
import type { SimulationView } from "../src/shared/web/admin-simulation.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { Router } from "../src/infrastructure/http/router.ts";
import { createLogger } from "../src/infrastructure/logging.ts";

const ORIGIN = "https://tapboard.example";
const ACTIONS = "/api/admin/simulation/actions";
const SENSOR_ID = "test-sensor";
const secret = "projection-must-not-include-this-value";

class Response {
  status = 0;
  headers: Record<string, string | readonly string[]> = {};
  body = "";
  setHeader(name: string, value: string | readonly string[]): void {
    this.headers[name.toLowerCase()] = value;
  }
  writeHead(status: number, headers: Record<string, string>): void {
    this.status = status;
    Object.assign(this.headers, headers);
  }
  end(body = ""): void {
    this.body = body;
  }
}

async function fixture(context: TestContext) {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  const auth = createAuthService(database, { canonicalOrigin: ORIGIN });
  await auth.setPin("1234");
  const login = await auth.authenticate("1234");
  assert.ok(login.session);
  assert.ok(login.csrfToken);
  const csrf = login.csrfToken;
  let cookie = `tapboard_admin_session=${login.session}; tapboard_admin_csrf=${csrf}`;
  const calls: unknown[][] = [];
  const logs: string[] = [];
  const state = {
    enabled: true,
    revision: 1,
    changing: false,
    unitSystem: "us" as "us" | "metric",
    sensors: [
      {
        tapId: SENSOR_ID,
        tapNumber: 1,
        label: '<script>alert("sample")</script>',
        remainingMl: 10000,
        temperatureC: 4,
        online: true,
        noiseEnabled: false,
        pouring: false,
        status: "ready",
        error: null,
        load: "keg" as const,
      },
    ] as SimulationSensorView[],
    messages: [
      {
        key: "tap:1",
        label: "Tap 1",
        topic: "tapboard/tap/1",
        json: '{"name":"</code><script>x"}',
      },
    ],
    readAnswer: '{"states":["</code><script>y"]}',
  };
  const rotate = (token: string) => {
    const session = auth.rotateForWorkspace(token);
    assert.ok(session);
    return Promise.resolve(session);
  };
  const controller: SimulationController = {
    status: () => ({
      ...state,
      credentials: secret,
      sensors: state.sensors.map((sensor) => ({ ...sensor, sourceId: secret, machineKey: secret })),
    }),
    setEnabled(enabled, token) {
      calls.push(["enabled", enabled]);
      state.enabled = enabled;
      state.revision += 1;
      return rotate(token);
    },
    reset(token) {
      calls.push(["reset"]);
      state.revision += 1;
      return rotate(token);
    },
    pour(tapId, ounces) {
      calls.push(["pour", tapId, ounces]);
    },
    setOnline(tapId, online) {
      calls.push(["online", tapId, online]);
    },
    setNoise(tapId, enabled) {
      calls.push(["noise", tapId, enabled]);
    },
    setLoad(tapId, load) {
      calls.push(["load", tapId, load]);
    },
  };
  const logger = createLogger({ sink: (line) => logs.push(line) });
  const router = new Router(logger);
  registerSimulationRoutes({
    router,
    authService: auth,
    canonicalOrigin: ORIGIN,
    idempotency: new AdminIdempotency(database, "live"),
    controller,
  });
  /** A read, or an action with these values, as the page sends it. */
  const request = async (
    path: string,
    values?: Readonly<Record<string, unknown>>,
    headers: IncomingHttpHeaders = {},
  ): Promise<Response> => {
    const input = Object.assign(
      Readable.from(values === undefined ? [] : [Buffer.from(JSON.stringify(values))]),
      {
        method: values === undefined ? "GET" : "POST",
        url: path,
        headers: {
          cookie,
          ...(values === undefined
            ? {}
            : {
                origin: ORIGIN,
                "content-type": "application/json",
                "x-csrf-token": csrf,
                "x-tapboard-workspace": state.enabled ? "simulation" : "live",
                "idempotency-key": randomUUID(),
              }),
          ...headers,
        },
      },
    );
    const response = new Response();
    await router.handle(input as never, response as never);
    return response;
  };
  const view = async () =>
    JSON.parse((await request("/api/admin/simulation")).body) as SimulationView;
  return {
    request,
    view,
    state,
    calls,
    controller,
    logs,
    updateCookie(value: string) {
      cookie = value;
    },
  };
}

void test("Simulator requires Admin auth and projects only the public control fields", async (context) => {
  const f = await fixture(context);
  const unauthorized = await f.request("/api/admin/simulation", undefined, { cookie: "" });
  assert.equal(unauthorized.status, 401);
  const response = await f.request("/api/admin/simulation");
  assert.equal(response.status, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  const { temperatureC, load, ...sensor } = f.state.sensors[0]!;
  assert.equal(temperatureC, 4);
  assert.equal(load, "keg");
  // The words and units are finished here, for the page to show as they are.
  assert.deepEqual(JSON.parse(response.body), {
    pour: {
      field: "ounces",
      unit: "fl oz",
      presets: [4, 12, 16],
      custom: 8,
      minimum: 1,
      maximum: 64,
    },
    enabled: true,
    revision: 1,
    changing: false,
    sensors: [
      {
        ...sensor,
        remainingLabel: "2.64 gal",
        temperatureLabel: "39.2 °F",
        statusLabel: "Ready",
        pourBlocked: false,
        loads: [
          { value: "keg", label: "Its keg, as usual", current: true },
          { value: "nothing", label: "Nothing", current: false },
          { value: "empty_keg", label: "An empty keg", current: false },
          { value: "known_weight", label: "A 25 lb (11.3 kg) weight", current: false },
        ],
      },
    ],
    messages: f.state.messages,
    readAnswer: f.state.readAnswer,
  });
  assert.doesNotMatch(response.body, new RegExp(secret, "u"));
  // A page of the other workspace learns that it changed.
  const other = await f.request("/api/admin/simulation", undefined, {
    "x-tapboard-workspace": "live",
  });
  assert.equal(other.status, 409);
  assert.match(other.body, /workspace\.mismatch/u);
});

void test("Simulator mutations reject Origin, session, CSRF, workspace, unknown fields and oversized bodies", async (context) => {
  const f = await fixture(context);
  const pour = { tapId: SENSOR_ID, ounces: "12" };
  for (const [headers, status] of [
    [{ origin: undefined }, 403],
    [{ origin: "https://other.example" }, 403],
    [{ origin: "null" }, 403],
    [{ cookie: "" }, 401],
    [{ "x-csrf-token": "wrong" }, 403],
    [{ "x-csrf-token": undefined }, 403],
    [{ "x-tapboard-workspace": "live" }, 409],
    [{ "idempotency-key": undefined }, 400],
  ] as const) {
    const result = await f.request(`${ACTIONS}/pour`, pour, headers);
    assert.equal(result.status, status, JSON.stringify(headers));
  }
  const unknown = await f.request(`${ACTIONS}/pour`, {
    ...pour,
    destination: "https://other.example",
  });
  assert.equal(unknown.status, 400);
  const several = await f.request(`${ACTIONS}/pour`, { ...pour, ounces: ["4", "12"] });
  assert.ok(several.status >= 400 && several.status < 500);
  const oversized = await f.request(`${ACTIONS}/pour`, { ...pour, tapId: "a".repeat(1_100) });
  assert.equal(oversized.status, 413);
  for (const [path, values] of [
    ["/api/admin/workspace", { workspace: "live" }],
    [`${ACTIONS}/reset`, { confirm: "true" }],
  ] as const)
    for (const headers of [{ origin: "https://other.example" }, { "x-csrf-token": "wrong" }])
      assert.equal((await f.request(path, values, headers)).status, 403, path);
  assert.equal(f.calls.length, 0);
});

void test("Simulator validates bounded pours and booleans", async (context) => {
  const f = await fixture(context);
  for (const ounces of ["0", "65", "Infinity", "1e1", "12.345", "", "-1"]) {
    const result = await f.request(`${ACTIONS}/pour`, { tapId: SENSOR_ID, ounces });
    assert.equal(result.status, 400, ounces);
  }
  for (const [action, field] of [
    ["sensor", "online"],
    ["noise", "enabled"],
    ["load", "load"],
  ] as const) {
    const result = await f.request(`${ACTIONS}/${action}`, { tapId: SENSOR_ID, [field]: "yes" });
    assert.equal(result.status, 400, action);
  }
  assert.equal(f.calls.length, 0);
  for (const ounces of ["1", "12", "16.25", "64"]) {
    const result = await f.request(`${ACTIONS}/pour`, { tapId: SENSOR_ID, ounces });
    assert.equal(result.status, 200);
    assert.match(result.body, /Pour started/u);
    assert.deepEqual(f.calls.at(-1), ["pour", SENSOR_ID, Number(ounces)]);
  }
  const sensor = await f.request(`${ACTIONS}/sensor`, { tapId: SENSOR_ID, online: "false" });
  assert.equal(sensor.status, 200);
  assert.deepEqual(f.calls.at(-1), ["online", SENSOR_ID, false]);
  f.state.changing = true;
  const busy = await f.request(`${ACTIONS}/pour`, { tapId: SENSOR_ID, ounces: "12" });
  assert.equal(busy.status, 409);
  f.state.changing = false;
  f.state.enabled = false;
  const disabled = await f.request(`${ACTIONS}/noise`, { tapId: SENSOR_ID, enabled: "true" });
  assert.equal(disabled.status, 409);
});

void test("a pour that is sent again after a lost answer pours once", async (context) => {
  const f = await fixture(context);
  const key = { "idempotency-key": randomUUID() };
  const send = () => f.request(`${ACTIONS}/pour`, { tapId: SENSOR_ID, ounces: "12" }, key);
  const first = await send();
  const again = await send();
  assert.deepEqual([again.status, again.body], [first.status, first.body]);
  assert.deepEqual(f.calls, [["pour", SENSOR_ID, 12]]);
});

void test("the workspace switch and reset rotate session and CSRF cookies, and reset needs its confirmation", async (context) => {
  const f = await fixture(context);
  const unconfirmed = await f.request(`${ACTIONS}/reset`, {});
  assert.equal(unconfirmed.status, 400);
  assert.equal(f.calls.length, 0);
  const reset = await f.request(`${ACTIONS}/reset`, { confirm: "true" });
  assert.equal(reset.status, 200);
  const cookies = reset.headers["set-cookie"];
  assert.ok(cookies !== undefined && typeof cookies !== "string");
  assert.equal(cookies.length, 2);
  assert.match(
    cookies[0]!,
    /^tapboard_admin_session=.+; HttpOnly; Path=\/; SameSite=Strict; Secure;/u,
  );
  assert.match(cookies[1]!, /^tapboard_admin_csrf=.+; Path=\/; SameSite=Strict; Secure;/u);
  // The answer names neither token.
  for (const cookie of cookies)
    assert.ok(!reset.body.includes(cookie.split(";")[0]!.split("=")[1]!));
  // Sent again after a lost answer, it finds its session gone and resets nothing.
  assert.equal((await f.request(`${ACTIONS}/reset`, { confirm: "true" })).status, 401);
  f.updateCookie(cookies.map((cookie) => cookie.split(";")[0]).join("; "));
  const exit = { workspace: "live" };
  assert.equal((await f.request("/api/admin/workspace", exit)).status, 403, "the old CSRF token");
  const csrf = cookies[1]!.split(";")[0]!.split("=")[1]!;
  const invalid = await f.request(
    "/api/admin/workspace",
    { workspace: "other" },
    { "x-csrf-token": csrf },
  );
  assert.equal(invalid.status, 422);
  const left = await f.request("/api/admin/workspace", exit, { "x-csrf-token": csrf });
  assert.deepEqual([left.status, JSON.parse(left.body)], [200, exit]);
  assert.deepEqual(f.calls, [["reset"], ["enabled", false]]);
});

void test("Simulator names each stopped state and allows a pour only when ready", async (context) => {
  const f = await fixture(context);
  for (const [status, label] of [
    ["ready", "Ready"],
    ["settling", "Settling"],
    ["empty", "Empty"],
    ["unassigned", "No Filled Keg"],
    ["unavailable", "Retired"],
    ["stopped", "Stopped"],
    ["error", "Needs attention"],
  ]) {
    f.state.sensors[0] = { ...f.state.sensors[0]!, status: status! };
    const [sensor] = (await f.view()).sensors;
    assert.deepEqual([sensor?.statusLabel, sensor?.pourBlocked], [label, status !== "ready"]);
  }
});

void test("Unexpected Simulator errors retain safe client messages and a diagnostic log", async (context) => {
  const f = await fixture(context);
  f.controller.pour = () => {
    throw new Error(secret);
  };
  const result = await f.request(`${ACTIONS}/pour`, { tapId: SENSOR_ID, ounces: "12" });
  assert.equal(result.status, 500);
  assert.equal(f.logs.length, 1);
  assert.doesNotMatch(result.body + f.logs.join("\n"), new RegExp(secret, "u"));
});

void test("Simulator shows and pours in the workspace's units", async (context) => {
  const f = await fixture(context);
  const us = await f.view();
  assert.deepEqual(
    [us.sensors[0]?.remainingLabel, us.sensors[0]?.temperatureLabel, us.pour.field],
    ["2.64 gal", "39.2 °F", "ounces"],
  );
  f.state.unitSystem = "metric";
  const metric = await f.view();
  assert.deepEqual(
    [metric.sensors[0]?.remainingLabel, metric.sensors[0]?.temperatureLabel],
    ["10.00 L", "4.0 °C"],
  );
  assert.deepEqual(metric.pour, {
    field: "milliliters",
    unit: "mL",
    presets: [120, 350, 500],
    custom: 250,
    minimum: 30,
    maximum: 1892,
  });
  const pour = (values: Readonly<Record<string, string>>) =>
    f.request(`${ACTIONS}/pour`, { tapId: SENSOR_ID, ...values });
  for (const values of [
    { milliliters: "29" },
    { milliliters: "1893" },
    { milliliters: "350", ounces: "12" },
  ])
    assert.equal((await pour(values)).status, 400);
  assert.equal(f.calls.length, 0);
  assert.equal((await pour({ milliliters: "350" })).status, 200);
  const [, , ounces] = f.calls.at(-1) as [string, string, number];
  assert.ok(Math.abs(ounces - 350 / 29.5735295625) < 1e-9);
});
