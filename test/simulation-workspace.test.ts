import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { SimulationStatus } from "../src/features/simulation/ui-types.ts";
import type { StateMessage } from "../src/features/outbound/messages.ts";
import type { PublicDashboardView, PublicTapCardView } from "../src/features/dashboard/types.ts";
import { createApplication } from "../src/application.ts";
import { createAuthService } from "../src/features/auth/service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { ClientKeyService } from "../src/features/read-api/service.ts";
import { SignalService } from "../src/features/signals/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import type { CalibrationView, TasteSetupView } from "../src/shared/web/admin-beverages.ts";
import type {
  ConnectionsView,
  ConnectionView,
  MappingCheck,
  MappingView,
} from "../src/shared/web/admin-connections.ts";
import { connectionViewPath } from "./fixtures/connection-views.ts";
import { beverageViewPath } from "./fixtures/beverage-views.ts";
import { equipmentFor } from "./fixtures/equipment.ts";

const origin = "http://127.0.0.1:3000";
async function setup(context: test.TestContext, hooks: { onOpenSimulation?: () => void } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-simulation-"));
  const path = join(directory, "live.sqlite3");
  const db = openDatabase(path);
  await createAuthService(db).resetPin("1234");
  const beverage = createBeverageService(db).createCustomBeverage({
    name: "REAL inventory - never reset",
  });
  const tap = createTapService(db).createTap({ tapNumber: 1 });
  const telemetry = new TelemetryService({
    database: db,
    machineKeyService: createMachineKeyService(db),
  });
  const source = telemetry.createSource({ name: "Real hardware" });
  telemetry.setTapInputs(tap.id, {
    level: [source.source.id],
    condition: [source.source.id],
    flow: [],
  });
  const webhook = new SignalService({
    database: db,
    telemetryService: telemetry,
    detectorService: { onInputRemapped: () => undefined },
    equipmentService: equipmentFor(db, telemetry),
  }).createWebhook({ name: "Real webhook", keyInAddress: false });
  const maintenanceKey = new ClientKeyService({
    database: db,
    machineKeyService: createMachineKeyService(db),
    kind: "maintenance-key",
  }).create({ name: "Cleaning button" }).token;
  db.close();
  const config = {
    host: "127.0.0.1",
    port: 0,
    databasePath: path,
    shutdownGraceMs: 1000,
    canonicalExternalOrigin: origin,
  };
  const create = () =>
    createApplication({
      config,
      logger: createLogger({ sink: () => undefined }),
      openDatabase: (databasePath) => {
        const database = openDatabase(databasePath);
        if (databasePath.endsWith(".simulation.sqlite3")) hooks.onOpenSimulation?.();
        return database;
      },
    });
  let application = create();
  let address = await application.start();
  let cookies = "";
  let csrf = "";
  async function request(
    path: string,
    options: Omit<RequestInit, "headers"> & { readonly headers?: Record<string, string> } = {},
  ) {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      ...options,
      redirect: "manual",
      headers: { Cookie: cookies, ...options.headers },
    });
    const set = response.headers.getSetCookie();
    if (set.length) {
      const kept = set.filter((c) => !c.includes("Max-Age=0"));
      cookies = kept.map((c) => c.split(";")[0]).join("; ");
      csrf = /tapboard_admin_csrf=([^;]+)/.exec(cookies)?.[1] ?? "";
    }
    return response;
  }
  const post = (
    path: string,
    fields: Record<string, string> = {},
    extra: Record<string, string> = {},
  ) =>
    request(path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded", ...extra },
      body: new URLSearchParams({ _csrf: csrf, ...fields }),
    });
  /** An action of the console, in the workspace that its page shows. */
  const act = (
    path: string,
    fields: Record<string, string>,
    workspace: "live" | "simulation" = "simulation",
    extra: Record<string, string> = {},
  ) =>
    request(path, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrf,
        "X-Tapboard-Workspace": workspace,
        "Idempotency-Key": randomUUID(),
        ...extra,
      },
      body: JSON.stringify(fields),
    });
  const enable = () => act("/api/admin/workspace", { workspace: "simulation" }, "live");
  const disable = () => act("/api/admin/workspace", { workspace: "live" });
  await request("/admin/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pin: "1234" }),
  });
  context.after(async () => {
    await application.stop();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    path,
    source,
    webhook,
    maintenanceKey,
    tap,
    beverage,
    request,
    post,
    act,
    enable,
    disable,
    getCsrf: () => csrf,
    stop: () => application.stop(),
    async restart() {
      await application.stop();
      application = create();
      address = await application.start();
    },
  };
}

void test("simulation toggles isolated data, keeps hardware in live, rotates forms and persists/reset sample state", async (context) => {
  const h = await setup(context);
  const before = (await (await h.request("/api/public/dashboard")).json()) as PublicDashboardView;
  const oldCsrf = h.getCsrf();
  const enable = await h.enable();
  assert.equal(enable.status, 200);
  assert.deepEqual(await enable.json(), { workspace: "simulation" });
  assert.notEqual(h.getCsrf(), oldCsrf);
  const status = (await (await h.request("/api/admin/simulation")).json()) as SimulationStatus;
  assert.equal(status.enabled, true);
  assert.equal(status.sensors.length, 6);
  const simulator = await h.request("/admin/simulator");
  assert.equal(simulator.status, 200);
  const dashboard = (await (
    await h.request("/api/public/dashboard")
  ).json()) as PublicDashboardView;
  assert.notDeepEqual(dashboard, before);
  // The sample taproom shows guests a long name, an old reading and a Mystery keg.
  assert.equal(dashboard.taps.length, 6);
  const quiet = dashboard.taps[5]!;
  assert.equal(quiet.statusMessage, "Last reading 5 hours ago");
  assert.ok(quiet.beverageName!.length > 60);
  assert.equal(quiet.fillPercent, 63);
  assert.deepEqual(
    dashboard.onDeck.items.map((item) => item.name),
    ["Hefeweizen", "Mystery beer"],
  );
  assert.doesNotMatch(JSON.stringify(dashboard), /Spiced Lager/u);
  // Connections has a scale in each state: this one is silent, and no Tap uses the spare one.
  const read = async <View>(page: string) =>
    (await (await h.request(connectionViewPath(page)!)).json()) as View;
  const statuses = async () =>
    (await read<ConnectionsView>("/admin/connections")).connections.map(({ badge }) => badge.label);
  const silent = await statuses();
  assert.ok(silent.includes("Needs attention"));
  assert.ok(silent.includes("Waiting for first data"));
  // Its scale reports again once it is switched on, as after a new battery.
  const resumed = await h.act("/api/admin/simulation/actions/sensor", {
    tapId: quiet.id,
    online: "true",
  });
  assert.equal(resumed.status, 200);
  // Once the sample sensors report, every Tap counts, including the flow-only one (#216).
  let label = dashboard.header.connectivityLabel;
  for (let attempt = 0; attempt < 50 && label !== "Connected"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const next = (await (await h.request("/api/public/dashboard")).json()) as PublicDashboardView;
    label = next.header.connectivityLabel;
  }
  assert.equal(label, "Connected");
  const fresh = (await (await h.request("/api/public/dashboard")).json()) as PublicDashboardView;
  assert.equal(fresh.taps[5]?.statusMessage, null);
  // Its hidden spare Tap shows an empty one, once it is switched on.
  const { taps } = (await (await h.request("/api/admin/taps")).json()) as {
    taps: { id: string; name: string | null }[];
  };
  const spare = taps.find((tap) => tap.name === "Sample Spare Tap")!;
  const shown = await h.request(`/api/admin/taps/${spare.id}`, {
    method: "PATCH",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-CSRF-Token": h.getCsrf(),
      "X-Tapboard-Workspace": "simulation",
    },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(shown.status, 200);
  const withEmpty = (await (
    await h.request(`/api/public/dashboard/taps/${spare.id}`)
  ).json()) as PublicTapCardView;
  assert.equal(withEmpty.statusMessage, "Nothing on this Tap");
  const sample = status.sensors[0]!;
  const pause = await h.act("/api/admin/simulation/actions/sensor", {
    tapId: sample.tapId,
    online: "false",
  });
  assert.equal(pause.status, 200);
  const stale = await h.act(
    "/api/admin/simulation/actions/sensor",
    { tapId: sample.tapId, online: "true" },
    "simulation",
    { "X-CSRF-Token": oldCsrf },
  );
  assert.equal(stale.status, 403);
  for (const path of [
    "/api/admin/connections/views/new",
    "/api/admin/connections/views/new/webhook",
    "/api/admin//connections/views/new/scale/",
  ])
    assert.equal((await h.request(path)).status, 409, path);
  for (const path of ["/admin/connections/new/webhook", "/admin//connections/new/brewfather/"]) {
    assert.equal((await h.request(path)).status, 409);
    // A person gets the reason on the Connections page instead of JSON.
    const person = await h.request(path, { headers: { Accept: "text/html" } });
    assert.equal(person.status, 303);
    assert.match(person.headers.get("location") ?? "", /^\/admin\/connections\?error=/u);
  }
  // A keg that isn't empty is worth a warning before it is kicked.
  const swap = (await (await h.request(`/api/admin/taps/${sample.tapId}/swap`)).json()) as {
    current: { left: string | null } | null;
  };
  assert.match(swap.current?.left ?? "", /^\d+%$/u);
  const { connections } = await read<ConnectionsView>("/admin/connections");
  assert.ok((await statuses()).includes("Working"));
  const hrefOf = (name: string) => connections.find((item) => item.name === name)!.href;
  const spareSensor = hrefOf("Simulation spare sensor");
  assert.ok(
    (await read<ConnectionView>(spareSensor)).history.some(({ sentence }) =>
      sentence.startsWith(
        "Refused a reading for Tap 1, because Tap 1 doesn't use this scale or sensor",
      ),
    ),
  );
  assert.equal((await h.request("/admin/integrations/telemetry")).status, 303);
  assert.equal((await h.post(`${spareSensor}/remove`)).status, 409, "nothing changes from there");
  for (const action of ["remove", "rotate", "test"])
    assert.equal((await h.act(`/api${spareSensor}/actions/${action}`, {})).status, 409, action);
  const create = await h.act("/api/admin/connections/new/actions/scale", { name: "Real" });
  assert.equal(create.status, 409);
  // Tap 5's JSON webhook can be explored: a preview changes nothing, and saving is refused.
  const webhookPage = hrefOf("Simulation sensor 5");
  const mapping = await read<MappingView>(`${webhookPage}/mapping`);
  assert.equal(mapping.rows[0]?.field, "scale.kg");
  const typed = {
    timeField: "",
    row_0_field: "scale.kg",
    row_0_is: "total_weight:lb",
    row_0_scale: "1",
    row_0_offset: "0",
    row_0_belongs: "tap:5",
  };
  const preview = await h.act(`/api${webhookPage}/mapping/actions/preview`, typed);
  assert.equal(preview.status, 200);
  assert.match(((await preview.json()) as MappingCheck).rows[0]!.preview, /→ Tap 5 level/u);
  const save = await h.act(`/api${webhookPage}/actions/mapping`, {
    ...typed,
    updatedAt: mapping.revision,
  });
  assert.equal(save.status, 409);
  assert.equal((await h.request("/api//admin/simulation/")).status, 200);
  // A real device's JSON webhook reaches the real installation too.
  const { id: webhookId } = h.webhook.source;
  for (const [token, expected] of [
    [h.webhook.token, 202],
    ["tbk_wrong", 401],
  ] as const) {
    const message = await h.request(`/api/v1/webhooks/${webhookId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: '{"weight":12.4}',
    });
    assert.equal(message.status, expected);
  }
  // So does a cleaning of a real line.
  const cleaning = await h.request("/api/v1/maintenance", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${h.maintenanceKey}` },
    body: '{"type":"line_cleaned","tap":1}',
  });
  assert.equal(cleaning.status, 201);
  const batch = await h.request("/api/v1//telemetry/batch/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${h.source.initialToken}`,
    },
    body: JSON.stringify({ samples: [] }),
  });
  // A real key authenticates on the live service before the intentionally empty batch fails validation.
  assert.equal(batch.status, 400);
  const hardware = await h.request("/api/v1/telemetry/taps/1", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${h.source.initialToken}`,
    },
    body: JSON.stringify({
      measurement: { kind: "remaining_volume", value: 5000, unit: "ml" },
      measured_at: new Date().toISOString(),
    }),
  });
  assert.equal(hardware.status, 200);
  await h.restart();
  const restored = (await (await h.request("/api/admin/simulation")).json()) as SimulationStatus;
  assert.equal(restored.enabled, true);
  assert.equal(restored.sensors.find((s) => s.tapId === sample.tapId)!.online, false);
  const noConfirmation = await h.act("/api/admin/simulation/actions/reset", {});
  assert.equal(noConfirmation.status, 400);
  // The running sample database uses write-ahead logging; a reset must not replay the old log.
  assert.ok(existsSync(`${h.path}.simulation.sqlite3-wal`));
  const reset = await h.act("/api/admin/simulation/actions/reset", { confirm: "true" });
  assert.equal(reset.status, 200);
  const resetStatus = (await (await h.request("/api/admin/simulation")).json()) as SimulationStatus;
  assert.equal(resetStatus.sensors.length, 6);
  assert.ok(resetStatus.sensors.every((s: { tapId: string }) => s.tapId !== sample.tapId));
  const staleSimulationCsrf = h.getCsrf();
  await h.disable();
  assert.equal(
    ((await (await h.request("/api/public/workspace")).json()) as { enabled: boolean }).enabled,
    false,
  );
  const staleSwitch = await h.act("/api/admin/workspace", { workspace: "simulation" }, "live", {
    "X-CSRF-Token": staleSimulationCsrf,
  });
  assert.equal(staleSwitch.status, 403);
  const real = openDatabase(h.path);
  assert.equal(
    createBeverageService(real).getBeverage(h.beverage.beverage.id)?.effectivePresentation.name,
    "REAL inventory - never reset",
  );
  assert.equal(
    real.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM simulation_sensors").get()!.n,
    0,
  );
  assert.equal(
    real.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM telemetry_measurements").get()!.n,
    1,
  );
  real.close();
});

void test("the sample workspace shows its live state, and sends none", async (context) => {
  const h = await setup(context);
  await h.enable();
  const read = async () => {
    const { messages } = (await (
      await h.request("/api/admin/simulation")
    ).json()) as SimulationStatus;
    return messages.map(({ label, json }) => ({ label, ...(JSON.parse(json) as StateMessage) }));
  };
  const wait = async (
    what: string,
    done: (messages: Awaited<ReturnType<typeof read>>) => boolean,
  ) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const messages = await read();
      if (done(messages)) return messages;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail(what);
  };
  const messages = await wait("each Tap and the tank", (all) => all.length === 7);
  assert.deepEqual(messages.map(({ label }) => label).sort(), [
    "Sample CO₂ tank",
    ...[1, 2, 3, 4, 5, 7].map((number) => `Tap ${number}`),
  ]);
  assert.equal(messages.find(({ label }) => label === "Tap 7")!.status, "old");
  const one = messages.find(({ label }) => label === "Tap 1")!;
  const { readAnswer, messages: sent } = (await (
    await h.request("/api/admin/simulation")
  ).json()) as SimulationStatus;
  const shown = sent.find(({ label }) => label === "Tap 1")!;
  assert.match(shown.json, /tapboard\.state/u);
  assert.equal(shown.topic, `tapboard/tap/${one.id}/state`, "the topic a broker would get it on");
  const { states } = JSON.parse(readAnswer!) as { states: StateMessage[] };
  assert.deepEqual(states.map(({ id }) => id).sort(), messages.map(({ id }) => id).sort());
  assert.doesNotMatch(readAnswer!, /Spiced Lager/u);
  assert.doesNotMatch(JSON.stringify(messages), /Spiced Lager/u);
  // Its scale is switched on, and seconds later the reading is a current one.
  const quiet = messages.find(({ label }) => label === "Tap 7")!;
  await h.act("/api/admin/simulation/actions/sensor", { tapId: quiet.id, online: "true" });
  await wait("Tap 7 is current", (all) => all.find(({ id }) => id === quiet.id)?.status === "ok");
  await h.disable();
  assert.deepEqual(await read(), []);
});

void test("Simulation supplies style-only calibration evidence and a private Porter style, with Tap 7 unmatched", async (context) => {
  const h = await setup(context);
  await h.enable();
  const view = async <T>(path: string) =>
    (await (await h.request(beverageViewPath(path)!)).json()) as T;
  const { bars } = await view<CalibrationView>("/admin/beverages/calibration");
  assert.equal(bars.find(({ label }) => label === "Body")?.styleOnly, 1);
  for (const tap of [3, 7]) {
    const tag = (await (
      await h.request("/api/admin/tags/tap/" + tap)
    ).json()) as import("../src/shared/web/admin.ts").AdminTag;
    const link = [...tag.actions, ...tag.more].find(({ href }) =>
      href?.includes("/taste?tap="),
    )?.href;
    assert.ok(link);
    const taste = await view<TasteSetupView>(link + "&style=1");
    if (tap === 3) {
      assert.equal(taste.styleChoice?.selected, "20A");
      assert.deepEqual(taste.matched, { code: "20A", name: "American Porter" });
    } else assert.deepEqual([taste.matched, taste.showStyle], [null, false]);
  }
});

void test("simulation actions reject absent credentials, hostile origins, malformed controls, and unsafe data paths", async (context) => {
  const h = await setup(context);
  const anonymous = await h.request("/api/admin/simulation", { headers: { Cookie: "" } });
  assert.equal(anonymous.status, 401);
  const simulation = { workspace: "simulation" };
  const malformed = await h.act(
    "/api/admin/workspace",
    { ...simulation, unexpected: "value" },
    "live",
  );
  assert.equal(malformed.status, 400);
  const forbidden = await h.act("/api/admin/workspace", simulation, "live", {
    Origin: "https://other.invalid",
  });
  assert.equal(forbidden.status, 403);
  assert.equal(
    ((await (await h.request("/api/public/workspace")).json()) as { enabled: boolean }).enabled,
    false,
  );
  symlinkSync(h.path, h.path + ".simulation.sqlite3");
  assert.ok((await h.enable()).status >= 400);
  assert.equal(
    ((await (await h.request("/api/public/workspace")).json()) as { enabled: boolean }).enabled,
    false,
  );
});

void test("the not-found page belongs to the workspace that is on", async (context) => {
  const h = await setup(context);
  const page = async () => (await h.request("/nope", { headers: { Accept: "text/html" } })).text();
  assert.doesNotMatch(await page(), /Simulation/u);
  await h.enable();
  assert.match(await page(), /aria-label="Simulation mode"/u);
});

void test("reset failure after replacing data returns to normal and invalidates old workspace pages", async (context) => {
  const hooks: { onOpenSimulation?: () => void } = {};
  const h = await setup(context, hooks);
  await h.enable();
  const before = (await (await h.request("/api/public/workspace")).json()) as { revision: number };
  hooks.onOpenSimulation = () => {
    const live = openDatabase(h.path);
    try {
      createAuthService(live).revokeAll();
    } finally {
      live.close();
    }
  };
  const result = await h.act("/api/admin/simulation/actions/reset", { confirm: "true" });
  assert.ok(result.status >= 400);
  const after = (await (await h.request("/api/public/workspace")).json()) as {
    enabled: boolean;
    revision: number;
  };
  assert.equal(after.enabled, false);
  assert.ok(after.revision > before.revision);
  assert.equal((await h.request("/api/admin/simulation")).status, 401);
  assert.equal((await h.request("/healthz")).status, 200);
  const live = openDatabase(h.path);
  try {
    assert.equal(
      createBeverageService(live).getBeverage(h.beverage.beverage.id).effectivePresentation.name,
      "REAL inventory - never reset",
    );
  } finally {
    live.close();
  }
});

void test("shutdown during embedded startup waits for the workspace transition before closing databases", async (context) => {
  const hooks: { onOpenSimulation?: () => void } = {};
  const h = await setup(context, hooks);
  let stopped: Promise<void> | undefined;
  hooks.onOpenSimulation = () => {
    stopped = h.stop();
  };
  assert.ok((await h.enable()).status >= 400);
  assert.ok(stopped);
  await stopped;
  const live = openDatabase(h.path);
  try {
    assert.equal(
      live.prepare<[], { enabled: number }>("SELECT enabled FROM simulation_settings").get()!
        .enabled,
      0,
    );
  } finally {
    live.close();
  }
});
