import assert from "node:assert/strict";
import type { ConnectionView } from "../src/shared/web/admin-connections.ts";
import test from "node:test";

import { HttpServer } from "../src/infrastructure/http/server.ts";
import { Router } from "../src/infrastructure/http/router.ts";
import { createRenderer } from "../src/infrastructure/rendering/renderer.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import { ConnectionService } from "../src/features/connectors/service.ts";
import type { ConnectorDependencies } from "../src/features/connectors/registry.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { registerWebRoutes, type WebRouteDependencies } from "../src/features/web/routes.ts";
import { NO_EQUIPMENT } from "./fixtures/equipment.ts";

const ORIGIN = "http://127.0.0.1:3000";
const SESSION_TOKEN = "s".repeat(43);
const CSRF_TOKEN = "c".repeat(43);
const SESSION_ID = "outbound-http-session";
const DESTINATION_ID = "00000000-0000-4000-8000-000000000079";
const VERSION_ID = "00000000-0000-4000-8000-000000000080";
const DELIVERY_ID = "00000000-0000-4000-8000-000000000081";
const EVENT_ID = "00000000-0000-4000-8000-000000000082";
const ENDPOINT_SENTINEL = "https://endpoint-secret.invalid/private-hook";
const TOKEN_SENTINEL = "ha-token-sentinel-do-not-render";
const HEADER_SENTINEL = "header-secret-sentinel-do-not-render";

const EVENT_FIELDS = [
  "fill.assigned",
  "fill.ended",
  "pour.completed",
  "keg.low",
  "keg.empty_soon",
  "health.transitioned",
  "integration.status_changed",
] as const;

type LooseRecord = Record<string, unknown>;

function destination(): LooseRecord {
  return {
    id: DESTINATION_ID,
    label: "Kitchen Home Assistant",
    transport: "home_assistant",
    enabled: false,
    required: false,
    retiredAt: null,
    disabledAt: "2026-08-17T12:00:00.000Z",
    disabledReason: "operator_disabled",
    createdAt: "2026-08-17T11:00:00.000Z",
    updatedAt: "2026-08-17T12:00:00.000Z",
    state: "disabled",
    failure: null,
    subscriptions: [...EVENT_FIELDS],
    currentVersion: {
      id: VERSION_ID,
      destinationId: DESTINATION_ID,
      versionNumber: 1,
      createdAt: "2026-08-17T11:00:00.000Z",
      config: {
        transport: "home_assistant",
        baseUrl: ENDPOINT_SENTINEL,
        urlSummary: { scheme: "https", host: "endpoint-secret.invalid", port: null },
        authConfigured: true,
        authAvailable: true,
        staticHeaders: [{ name: "X-Source", value: "safe-static-value" }],
        secretHeaders: [
          { name: "Authorization", slot: "ha-token", configured: true, available: true },
          { name: "X-Secret", slot: "x-secret", configured: true, available: true },
        ],
        filter: { tapIds: null, equipmentIds: null, minSeverity: null },
        showMysteryNames: false,
        liveState: null,
        quietHours: null,
      },
    },
  };
}

function buildDependencies(): {
  readonly dependencies: WebRouteDependencies;
  readonly logger: ReturnType<typeof createLogger>;
  readonly logs: unknown[];
  readonly calls: {
    readonly creates: LooseRecord[];
    readonly settings: LooseRecord[];
    readonly endpoints: LooseRecord[];
    readonly headers: LooseRecord[];
    readonly tokens: string[];
    readonly headerSecrets: string[];
    readonly enabled: boolean[];
    readonly required: boolean[];
    readonly removedTokens: number;
    readonly removedHeaders: string[];
    readonly retired: number;
  };
} {
  const logs: unknown[] = [];
  const logger = createLogger({ sink: (entry) => logs.push(entry) });
  let current = destination();
  const calls = {
    creates: [] as LooseRecord[],
    settings: [] as LooseRecord[],
    endpoints: [] as LooseRecord[],
    headers: [] as LooseRecord[],
    tokens: [] as string[],
    headerSecrets: [] as string[],
    enabled: [] as boolean[],
    required: [] as boolean[],
    removedTokens: 0,
    removedHeaders: [] as string[],
    retired: 0,
  };
  const database = {
    prepare: () => ({ run: () => ({ changes: 1 }) }),
  };
  const recordHeaderValues = (rows: unknown): void => {
    if (!Array.isArray(rows)) return;
    for (const item of rows) {
      const value = typeof item === "object" && item !== null ? (item as LooseRecord).value : null;
      if (typeof value === "string") calls.headerSecrets.push(value);
    }
  };
  const outboundService = {
    get: (id: string) => (id === DESTINATION_ID ? current : undefined),
    list: () => [current],
    heldMessages: () => null,
    listDeliveries: () => [
      {
        id: DELIVERY_ID,
        eventId: EVENT_ID,
        eventType: "pour.completed",
        destinationId: DESTINATION_ID,
        destinationVersionId: VERSION_ID,
        state: "terminal",
        attemptCount: 2,
        lastAttemptAt: "2026-08-17T12:03:00.000Z",
        nextAttemptAt: "2026-08-17T12:05:00.000Z",
        revision: 3,
        lastErrorCode: "webhook_http_503",
        envelopeBytes: 300,
        createdAt: "2026-08-17T12:00:00.000Z",
        updatedAt: "2026-08-17T12:04:00.000Z",
        terminalAt: "2026-08-17T12:04:00.000Z",
      },
    ],
    database,
    create: (input: unknown) => {
      const record = input as LooseRecord;
      calls.creates.push(record);
      if (typeof record.token === "string") calls.tokens.push(record.token);
      recordHeaderValues(record.secretHeaders);
      current = { ...current, enabled: record.enabled === true };
      return current;
    },
    updateSettings: (_id: string, input: unknown) => {
      const record = input as LooseRecord;
      calls.settings.push(record);
      current = {
        ...current,
        label: record.label ?? current.label,
        subscriptions: record.subscriptions ?? current.subscriptions,
      };
      return current;
    },
    changeEndpoint: (_id: string, input: unknown) => {
      const record = input as LooseRecord;
      calls.endpoints.push(record);
      if (typeof record.token === "string") calls.tokens.push(record.token);
      return current;
    },
    replaceHeaders: (_id: string, input: unknown) => {
      const record = input as LooseRecord;
      calls.headers.push(record);
      recordHeaderValues(record.secretHeaders);
      return current;
    },
    setToken: (_id: string, value: string) => {
      calls.tokens.push(value);
      return current;
    },
    removeToken: () => {
      calls.removedTokens += 1;
      return current;
    },
    setHeaderSecret: (_id: string, _slot: string, value: string) => {
      calls.headerSecrets.push(value);
      return current;
    },
    removeHeaderSecret: (_id: string, slot: string) => {
      calls.removedHeaders.push(slot);
      return current;
    },
    setEnabled: (_id: string, enabled: boolean) => {
      calls.enabled.push(enabled);
      current = { ...current, enabled };
      return current;
    },
    setRequired: (_id: string, required: boolean) => {
      calls.required.push(required);
      current = { ...current, required };
      return current;
    },
    retire: () => {
      calls.retired += 1;
      current = { ...current, retiredAt: "2026-08-17T13:00:00.000Z", enabled: false };
      return current;
    },
    countWaiting: () => 0,
    retryDelivery: () => true,
    dismissDelivery: () => true,
  };
  const session = {
    id: SESSION_ID,
    credentialRevision: 1,
    createdAt: "2026-08-17T00:00:00.000Z",
    lastUsedAt: "2026-08-17T00:00:00.000Z",
    expiresAt: "2027-08-17T00:00:00.000Z",
    absoluteExpiresAt: "2027-08-17T00:00:00.000Z",
  };
  const authService = {
    authenticateSession: (token: string) => (token === SESSION_TOKEN ? session : undefined),
    validateSession: (token: string) => (token === SESSION_TOKEN ? session : undefined),
    authorizeCookieMutation: (input: LooseRecord) => {
      const cookieHeader = input.cookieHeader;
      const cookie =
        typeof cookieHeader === "string"
          ? cookieHeader
          : Array.isArray(cookieHeader)
            ? cookieHeader.filter((value): value is string => typeof value === "string").join(";")
            : "";
      const originHeader = input.originHeader;
      const origin =
        typeof originHeader === "string"
          ? originHeader
          : Array.isArray(originHeader) && typeof originHeader[0] === "string"
            ? originHeader[0]
            : undefined;
      const csrf = typeof input.csrfHeader === "string" ? input.csrfHeader : undefined;
      return cookie.includes(`tapboard_admin_session=${SESSION_TOKEN}`) &&
        origin === ORIGIN &&
        csrf === CSRF_TOKEN
        ? session
        : undefined;
    },
  };
  const display = {
    revision: 1,
    tapboardName: "Outbound HTTP test",
    theme: "modern_dark",
    font: "system",
    accent: "amber",
    unitSystem: "metric",
    showServingTemperature: true,
    layoutMode: "scroll",
    updatedAt: "2026-08-17T00:00:00.000Z",
  };
  const services = {
    outboundService,
    beverageService: {
      getBrewfatherStatus: () => ({
        configured: false,
        apiKeyConfigured: false,
        totalLinkedBeverages: 0,
        totalCandidates: 0,
      }),
    },
    telemetryService: { listSources: () => [], listTapInputs: () => new Map() },
    tapService: { listTaps: () => [] },
    healthService: {},
    equipmentService: NO_EQUIPMENT,
  };
  const dependencies = {
    router: new Router(logger),
    renderer: createRenderer(),
    canonicalOrigin: ORIGIN,
    authService,
    displayService: { getSettings: () => display },
    connectionService: new ConnectionService({
      readKeyService: { list: () => [] },
      maintenanceKeyService: { list: () => [] },
      database: openDatabase(":memory:"),
      ...services,
    } as unknown as ConnectorDependencies),
    ...services,
    signalService: { lastValues: () => new Map() },
    homeAssistantSensors: {
      getInput: () => ({ keyInAddress: false, timeField: null, revision: "", rows: [] }),
      current: () => undefined,
    },
    mqttSensors: { latest: () => [], found: () => undefined },
    dashboardService: {
      getDashboard: () => ({}),
      getHeader: () => ({}),
      getDisplayDefaults: () => ({}),
    },
    storyService: { getStory: () => undefined },
    kegService: {},
    fillService: {},
    detectorService: {},
    liveUpdates: { position: () => "run.0" },
    tapWarsService: {},
    publicTapWarsService: {},
  } as unknown as WebRouteDependencies;
  registerWebRoutes(dependencies);
  return { dependencies, calls, logger, logs };
}

async function request(
  base: string,
  path: string,
  options: {
    readonly method?: string;
    readonly body?: Readonly<Record<string, string>>;
    readonly auth?: boolean;
    readonly origin?: string;
  } = {},
): Promise<Response> {
  const headers = {
    ...(options.body === undefined
      ? {}
      : {
          "content-type": "application/json",
          "x-csrf-token": CSRF_TOKEN,
          "x-tapboard-workspace": "live",
        }),
    ...(options.auth === false
      ? {}
      : { cookie: `tapboard_admin_session=${SESSION_TOKEN}; tapboard_admin_csrf=${CSRF_TOKEN}` }),
    ...(options.origin === undefined ? {} : { origin: options.origin }),
  };
  return fetch(`${base}${path}`, {
    method: options.method ?? "GET",
    redirect: "manual",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

void test("outbound Admin HTTP surface protects mutations and redacts endpoints/secrets", async (context) => {
  const { dependencies, calls, logger, logs } = buildDependencies();
  const server = new HttpServer({
    router: dependencies.router,
    logger,
    shutdownGraceMs: 250,
  });
  context.after(() => server.stop());
  const address = await server.start("127.0.0.1", 0);
  const base = `http://127.0.0.1:${address.port}`;

  const unauthenticated = await request(base, "/admin/connections", { auth: false });
  assert.equal(unauthenticated.status, 303);
  assert.equal(unauthenticated.headers.get("location"), "/admin/login?next=%2Fadmin%2Fconnections");

  const list = await request(base, "/api/admin/connections/views/list");
  assert.equal(list.status, 200);
  const listHtml = await list.text();
  assert.match(listHtml, /Kitchen Home Assistant/u);
  assert.doesNotMatch(listHtml, new RegExp(ENDPOINT_SENTINEL, "u"));
  assert.doesNotMatch(listHtml, new RegExp(TOKEN_SENTINEL, "u"));
  assert.doesNotMatch(listHtml, new RegExp(HEADER_SENTINEL, "u"));

  const createBody: Record<string, string> = {
    label: "Created destination",
    baseUrl: ENDPOINT_SENTINEL,
    token: TOKEN_SENTINEL,
    static_header_0_name: "X-Source",
    static_header_0_value: "tapboard",
    secret_header_0_name: "X-Secret",
    secret_header_0_slot: "x-secret",
    secret_header_0_value: HEADER_SENTINEL,
  };
  for (const field of [
    "subscription_fill_assigned",
    "subscription_fill_ended",
    "subscription_pour_completed",
    "subscription_keg_low",
    "subscription_keg_empty_soon",
    "subscription_health_transitioned",
    "subscription_integration_status_changed",
  ])
    createBody[field] = "on";
  const create = await request(base, "/api/admin/connections/new/actions/home-assistant", {
    method: "POST",
    body: createBody,
    origin: ORIGIN,
  });
  assert.equal(create.status, 200);
  assert.doesNotMatch(await create.text(), /sentinel/iu);
  assert.equal(calls.creates.length, 1);
  assert.equal(calls.creates[0]?.["required"], false);
  assert.equal(calls.creates[0]?.["enabled"], false);
  assert.deepEqual(calls.creates[0]?.["subscriptions"], [...EVENT_FIELDS]);
  assert.deepEqual(calls.tokens, [TOKEN_SENTINEL]);
  assert.deepEqual(calls.headerSecrets, [HEADER_SENTINEL]);

  const view = `/api/admin/connections/${DESTINATION_ID}/view`;
  const detail = await request(base, view);
  assert.equal(detail.status, 200);
  const detailHtml = await detail.text();
  const { destination, power } = JSON.parse(detailHtml) as ConnectionView;
  const revisionNow = async () =>
    ((await (await request(base, view)).json()) as ConnectionView).destination!.revision;
  const { revision } = destination!;
  assert.equal(power?.revision, revision);
  assert.deepEqual(
    destination!.undelivered.map(({ id, event, problem }) => [id, event, problem]),
    [[DELIVERY_ID, "Pour finished", "The receiver answered with an error (503)"]],
  );
  assert.doesNotMatch(detailHtml, /webhook_http_503/u);
  assert.doesNotMatch(detailHtml, new RegExp(ENDPOINT_SENTINEL, "u"));
  assert.doesNotMatch(detailHtml, new RegExp(TOKEN_SENTINEL, "u"));
  assert.doesNotMatch(detailHtml, new RegExp(HEADER_SENTINEL, "u"));

  const settings = await request(
    base,
    `/api/admin/connections/${DESTINATION_ID}/actions/settings`,
    {
      method: "POST",
      body: {
        updatedAt: await revisionNow(),
        label: "Edited destination",
        subscription_fill_assigned: "on",
        subscription_pour_completed: "on",
        // Fields of the other forms are ignored here.
        token: TOKEN_SENTINEL,
        baseUrl: "http://elsewhere.test",
      },
      origin: ORIGIN,
    },
  );
  assert.equal(settings.status, 200);
  assert.deepEqual(calls.settings.at(-1), {
    label: "Edited destination",
    subscriptions: ["fill.assigned", "pour.completed"],
  });
  assert.equal(calls.endpoints.length, 0);

  const endpoint = await request(
    base,
    `/api/admin/connections/${DESTINATION_ID}/actions/endpoint`,
    {
      method: "POST",
      body: { updatedAt: await revisionNow(), url: ENDPOINT_SENTINEL, token: TOKEN_SENTINEL },
      origin: ORIGIN,
    },
  );
  assert.equal(endpoint.status, 200);
  assert.doesNotMatch(await endpoint.text(), /sentinel/iu);
  assert.deepEqual(calls.endpoints.at(-1), { url: ENDPOINT_SENTINEL, token: TOKEN_SENTINEL });

  const headers = await request(base, `/api/admin/connections/${DESTINATION_ID}/actions/headers`, {
    method: "POST",
    body: {
      updatedAt: await revisionNow(),
      static_header_0_name: "X-Source",
      static_header_0_value: "",
      secret_header_0_name: "X-Secret",
      secret_header_0_slot: "x-secret",
      secret_header_0_value: HEADER_SENTINEL,
      secret_header_1_name: "X-Kept",
      secret_header_1_slot: "x-kept",
    },
    origin: ORIGIN,
  });
  assert.equal(headers.status, 200);
  assert.deepEqual(calls.headers.at(-1)?.["secretHeaders"], [
    { name: "X-Secret", slot: "x-secret", value: HEADER_SENTINEL },
    { name: "X-Kept", slot: "x-kept" },
  ]);
  assert.equal(calls.headerSecrets.at(-1), HEADER_SENTINEL);

  const forbidden = await request(
    base,
    `/api/admin/connections/${DESTINATION_ID}/actions/enabled`,
    {
      method: "POST",
      body: { updatedAt: await revisionNow(), enabled: "false" },
    },
  );
  assert.equal(forbidden.status, 403);
  assert.equal(calls.enabled.length, 0);

  for (const expected of [false, true]) {
    const response = await request(
      base,
      `/api/admin/connections/${DESTINATION_ID}/actions/enabled`,
      {
        method: "POST",
        body: { updatedAt: await revisionNow(), enabled: String(expected) },
        origin: ORIGIN,
      },
    );
    assert.equal(response.status, 200);
    assert.equal(calls.enabled.at(-1), expected);
  }
  for (const [path, body] of [
    [
      `/api/admin/connections/${DESTINATION_ID}/actions/required`,
      { updatedAt: await revisionNow(), required: "false" },
    ],
    [`/api/admin/connections/${DESTINATION_ID}/actions/token`, { token: TOKEN_SENTINEL }],
    [
      `/api/admin/connections/${DESTINATION_ID}/actions/header-secret`,
      { slot: "x-secret", secret: HEADER_SENTINEL },
    ],
  ] as const) {
    const response = await request(base, path, { method: "POST", body, origin: ORIGIN });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(calls.required.at(-1), false);

  for (const path of [
    `/api/admin/connections/${DESTINATION_ID}/token/actions/remove`,
    `/api/admin/connections/${DESTINATION_ID}/header-secret/actions/remove`,
    `/api/admin/connections/${DESTINATION_ID}/actions/remove`,
    `/api/admin/connections/${DESTINATION_ID}/deliveries/${DELIVERY_ID}/actions/retry`,
    `/api/admin/connections/${DESTINATION_ID}/deliveries/${DELIVERY_ID}/actions/dismiss`,
  ]) {
    const body = path.includes("/header-secret/") ? { slot: "x-secret" } : {};
    const response = await request(base, path, { method: "POST", body, origin: ORIGIN });
    assert.equal(response.status, 200, path);
  }
  assert.equal(calls.removedTokens, 1);
  assert.deepEqual(calls.removedHeaders, ["x-secret"]);
  assert.equal(calls.retired, 1);

  const retiredDetail = await request(base, view);
  assert.equal(retiredDetail.status, 200);
  const retired = (await retiredDetail.json()) as ConnectionView;
  // Without these, the page has none of its forms.
  assert.deepEqual(
    [retired.isRemoved, retired.statusNote, retired.canTest, retired.power, retired.remove],
    [true, "Removed.", false, null, null],
  );

  const webhookCreate = await request(base, "/api/admin/connections/new/actions/discord", {
    method: "POST",
    body: {
      label: "Disabled Discord webhook",
      webhookUrl: ENDPOINT_SENTINEL,
    },
    origin: ORIGIN,
  });
  assert.equal(webhookCreate.status, 200);
  const webhookInput = calls.creates.at(-1);
  assert.equal(webhookInput?.["transport"], "webhook");
  assert.equal(webhookInput?.["payloadFormat"], "discord");
  assert.equal(webhookInput?.["enabled"], false);
  assert.equal(webhookInput?.["allowPrivateNetwork"], false);

  const privateCreate = await request(base, "/api/admin/connections/new/actions/webhook", {
    method: "POST",
    body: {
      label: "Tailscale n8n",
      webhookUrl: "http://n8n.tailnet.example/webhook/tapboard",
      allowPrivateNetwork: "on",
    },
    origin: ORIGIN,
  });
  assert.equal(privateCreate.status, 200);
  assert.equal(calls.creates.at(-1)?.["allowPrivateNetwork"], true);

  const malformed = await request(base, "/api/admin/connections/new/actions/home-assistant", {
    method: "POST",
    body: {
      label: "Malformed secret form",
      baseUrl: "",
      token: TOKEN_SENTINEL,
      secret_header_0_name: "X-Secret",
      secret_header_0_value: HEADER_SENTINEL,
    },
    origin: ORIGIN,
  });
  assert.equal(malformed.status, 400);
  const malformedHtml = await malformed.text();
  assert.doesNotMatch(malformedHtml, /private-hook/iu);
  for (const sentinel of [ENDPOINT_SENTINEL, TOKEN_SENTINEL, HEADER_SENTINEL]) {
    assert.equal(malformedHtml.includes(sentinel), false);
    assert.equal(JSON.stringify(logs).includes(sentinel), false);
  }

  const createCount = calls.creates.length;
  for (const [kind, malformedSecretBody] of [
    [
      "home-assistant",
      {
        label: "Malformed HA secret",
        baseUrl: "http://home-assistant.test",
        token: `${TOKEN_SENTINEL}\n`,
      },
    ],
    [
      "webhook",
      {
        label: "Malformed header secret",
        webhookUrl: "https://example.test/hook",
        secret_header_0_name: "Authorization",
        secret_header_0_value: `${HEADER_SENTINEL}\n`,
      },
    ],
  ] as const) {
    const response = await request(base, `/api/admin/connections/new/actions/${kind}`, {
      method: "POST",
      body: malformedSecretBody,
      origin: ORIGIN,
    });
    assert.equal(response.status, 400);
    const html = await response.text();
    assert.equal(html.includes(TOKEN_SENTINEL), false);
    assert.equal(html.includes(HEADER_SENTINEL), false);
    assert.equal(JSON.stringify(logs).includes(TOKEN_SENTINEL), false);
    assert.equal(JSON.stringify(logs).includes(HEADER_SENTINEL), false);
  }
  assert.equal(calls.creates.length, createCount);
});
