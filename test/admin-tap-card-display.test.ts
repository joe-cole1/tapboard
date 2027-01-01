import type { DefaultThemeView } from "../src/shared/web/admin-display.ts";
import type { TapDetailView, TapListView } from "../src/shared/web/admin-taps.ts";
import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_HEALTH_CONFIG } from "../src/features/health/config.ts";
import { HttpServer } from "../src/infrastructure/http/server.ts";
import { Router } from "../src/infrastructure/http/router.ts";
import { createRenderer } from "../src/infrastructure/rendering/renderer.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import { DEFAULT_DETECTOR_CONFIG } from "../src/shared/telemetry/detector-config.ts";
import { registerWebRoutes, type WebRouteDependencies } from "../src/features/web/routes.ts";

const ORIGIN = "http://127.0.0.1:3000";
const SESSION_TOKEN = "s".repeat(43);
const CSRF_TOKEN = "c".repeat(43);
const SESSION_ID = "tap-card-session";
const TAP_ID = "00000000-0000-4000-8000-000000000001";

const session = {
  id: SESSION_ID,
  credentialRevision: 1,
  createdAt: "2026-08-01T00:00:00.000Z",
  lastUsedAt: "2026-08-01T00:00:00.000Z",
  expiresAt: "2027-08-01T00:00:00.000Z",
  absoluteExpiresAt: "2027-08-01T00:00:00.000Z",
};

const TEST_NAME = "admin Tap-card settings render and persist shared and tri-state Tap changes";

void test(TEST_NAME, async (context) => {
  const shared = {
    revision: 1,
    tapboardName: "Tapboard",
    theme: "modern_dark" as const,
    font: "system" as const,
    accent: "amber" as const,
    unitSystem: "us" as const,
    showServingTemperature: false,
    layoutMode: "scroll" as const,
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
  let tapCardSettings = {
    revision: 1,
    showAbv: true,
    showIbu: true,
    showOg: true,
    showFg: true,
    showSrm: false,
    remainingMode: "percent" as const,
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
  let tapOverride: {
    tapId: string;
    showAbv: boolean | null;
    showIbu: boolean | null;
    showOg: boolean | null;
    showFg: boolean | null;
    showSrm: boolean | null;
    updatedAt: string;
  } | null = {
    tapId: TAP_ID,
    showAbv: null,
    showIbu: false,
    showOg: true,
    showFg: null,
    showSrm: null,
    updatedAt: "2026-08-01T00:00:00.000Z",
  };
  const sharedCalls: unknown[] = [];
  const overrideCalls: unknown[] = [];

  const displayService = {
    getSettings: () => shared,
    updateSettings: () => shared,
    getTapCardSettings: () => tapCardSettings,
    getBottomLineSettings: () => ({
      revision: 1,
      showOnDeck: true,
      showConditioning: false,
      showColdCrashing: false,
      showFermenting: false,
    }),
    updateTapCardSettings(input: unknown) {
      sharedCalls.push(input);
      const value = input as typeof tapCardSettings;
      tapCardSettings = {
        ...tapCardSettings,
        ...value,
        revision: tapCardSettings.revision + 1,
      };
      return tapCardSettings;
    },
    getTapCardOverride: () => tapOverride ?? undefined,
    autosaveTapCardOverride(_tapId: unknown, _updatedAt: unknown, input: unknown) {
      overrideCalls.push(input);
      const value = input as NonNullable<typeof tapOverride>;
      if (
        value.showAbv === null &&
        value.showIbu === null &&
        value.showOg === null &&
        value.showFg === null &&
        value.showSrm === null
      ) {
        tapOverride = null;
      } else {
        tapOverride = {
          tapId: TAP_ID,
          showAbv: value.showAbv,
          showIbu: value.showIbu,
          showOg: value.showOg,
          showFg: value.showFg,
          showSrm: value.showSrm,
          updatedAt: "2026-08-01T00:00:00.000Z",
        };
      }
      return { updatedAt: "2026-08-01T00:00:00.000Z" };
    },
    clearTapCardOverride: () => true,
    getEffectiveTapCardSettings: () => ({
      tapId: TAP_ID,
      settings: {
        showAbv: tapOverride?.showAbv ?? tapCardSettings.showAbv,
        showIbu: tapOverride?.showIbu ?? tapCardSettings.showIbu,
        showOg: tapOverride?.showOg ?? tapCardSettings.showOg,
        showFg: tapOverride?.showFg ?? tapCardSettings.showFg,
        showSrm: tapOverride?.showSrm ?? tapCardSettings.showSrm,
        remainingMode: tapCardSettings.remainingMode,
      },
      override: tapOverride,
    }),
  };

  const dependencies = {
    router: new Router(createLogger({ sink: () => undefined })),
    renderer: createRenderer(),
    canonicalOrigin: ORIGIN,
    authService: {
      authenticateSession: (token: string) => (token === SESSION_TOKEN ? session : undefined),
      validateSession: (token: string) => (token === SESSION_TOKEN ? session : undefined),
      authorizeCookieMutation: (input: {
        cookieHeader: string | readonly string[] | undefined;
        originHeader: string | readonly string[] | undefined | null;
        csrfHeader: string | readonly string[] | undefined | null;
      }) =>
        input.cookieHeader?.includes(`tapboard_admin_session=${SESSION_TOKEN}`) &&
        input.originHeader === ORIGIN &&
        input.csrfHeader === CSRF_TOKEN
          ? session
          : undefined,
    },
    dashboardService: {
      getDashboard: () => ({ taps: [] }),
      getTap: () => ({
        id: "private-card-id",
        tapNumber: 1,
        tapName: "Private Tap identity",
        graphicId: "pint_glass",
        displayColor: "#D97706",
        beverageName: "Private Beverage identity",
        style: null,
        abv: null,
        metrics: [],
        description: null,
        title: "Mystery Tap",
        accessibleLabel: "Private Tap identity, Private Beverage identity",
        fillId: "private-fill-id",
        fillPercent: null,
        remainingVolumeMl: null,
        capacityMl: null,
        servingsRemaining: null,
        daysRemaining: null,
        temperatureC: null,
        waitingForMeasurement: true,
        health: "healthy" as const,
      }),
      getDisplayDefaults: () => ({ unitSystem: "us", remainingMode: "percent" }),
    },
    storyService: {},
    displayService,
    beverageService: {},
    kegService: {},
    fillService: { listFills: () => [] },
    tapService: {
      getDisplayOrder: () => ({ tapIds: [TAP_ID], isCustom: false }),
      listTaps: () => [
        {
          id: TAP_ID,
          tapNumber: 1,
          name: "Main",
          enabled: true,
          isRetired: false,
          gasType: null,
          servingPressureKpa: null,
          lineLengthMm: null,
          lineDiameterMm: null,
          notes: null,
          activeAssignment: null,
          firstUsedAt: null,
          retiredAt: null,
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-01T00:00:00.000Z",
        },
      ],
      getTap: () => ({
        id: TAP_ID,
        tapNumber: 1,
        name: "Main",
        enabled: true,
        isRetired: false,
        isOccupied: true,
        firstUsedAt: null,
        retiredAt: null,
        gasType: null,
        servingPressureKpa: null,
        lineLengthMm: null,
        lineDiameterMm: null,
        notes: null,
        activeAssignment: {
          id: "assignment-mystery-card",
          fillId: "fill-mystery-card",
          beverageId: "beverage-mystery-card",
          beverageName: "Private Beverage identity",
          beverageType: "beer",
          beverageStyle: null,
          beverageAbv: null,
          kegId: "keg-mystery-card",
          kegNumber: 1,
          kegLabel: null,
          assignedAt: "2026-08-01T00:00:00.000Z",
        },
        createdAt: "2026-08-01T00:00:00.000Z",
        updatedAt: "2026-08-01T00:00:00.000Z",
      }),
      getAssignmentMystery: () => ({
        enabled: true,
        revealBeverageType: false,
        revealStyle: false,
        revealAbv: false,
        revealIbu: false,
        revealOg: false,
        revealFg: false,
        revealSrm: false,
        revealDescription: false,
        revealRecipe: false,
        revealSensory: false,
        revealHistory: false,
      }),
    },
    telemetryService: { listSources: () => [], getTapAuthority: () => undefined },
    detectorService: {
      scaleDetection: () => ({
        scale: null,
        config: DEFAULT_DETECTOR_CONFIG,
        typedFields: new Set(),
      }),
      getTapOverride: () => undefined,
    },
    healthService: {
      getEffectiveConfig: () => ({ effective: DEFAULT_HEALTH_CONFIG, override: null }),
      getAdminOverview: () => ({ aggregate: { state: "healthy" } }),
    },
    liveUpdates: { stats: () => ({ public: {}, admin: {} }) },
  } as unknown as WebRouteDependencies;

  registerWebRoutes(dependencies);
  const server = new HttpServer({
    router: dependencies.router,
    logger: createLogger({ sink: () => undefined }),
    shutdownGraceMs: 250,
  });
  context.after(() => server.stop());
  const address = await server.start("127.0.0.1", 0);
  const base = `http://127.0.0.1:${address.port}`;
  const cookie = `tapboard_admin_session=${SESSION_TOKEN}; tapboard_admin_csrf=${CSRF_TOKEN}`;
  const headers = { cookie };

  // live-save-settings.spec.ts changes these settings on the page.
  const displayResponse = await fetch(`${base}/api/admin/display/shared/view`, { headers });
  assert.equal(displayResponse.status, 200);
  const { tapCards } = (await displayResponse.json()) as DefaultThemeView;
  assert.deepEqual(tapCards, {
    revision: 1,
    showAbv: true,
    showIbu: true,
    showOg: true,
    showFg: true,
    showSrm: false,
    remainingMode: "percent",
  });

  const tapsResponse = await fetch(`${base}/api/admin/taps/views/list`, { headers });
  assert.equal(tapsResponse.status, 200);
  const [listed] = ((await tapsResponse.json()) as TapListView).taps;
  assert.equal(listed?.id, TAP_ID);
  assert.ok(listed.vessel);

  const tapDetailResponse = await fetch(`${base}/api/admin/taps/${TAP_ID}/view`, { headers });
  assert.equal(tapDetailResponse.status, 200);
  const { tap } = (await tapDetailResponse.json()) as Extract<TapDetailView, { tab: "card" }>;
  // Each metric shows its effective state. IBU is hidden for this Tap only, so the page offers a
  // reset; ABV follows the Display default and doesn't (tap-detail-regroup.spec.ts).
  const metric = (name: string) => {
    const { label, shown, overridden } = tap.cardMetrics.find(({ field }) => field === name)!;
    return { label, shown, overridden };
  };
  assert.deepEqual(metric("showIbu"), { label: "IBU", shown: false, overridden: true });
  assert.deepEqual(metric("showAbv"), { label: "ABV", shown: true, overridden: false });
  const publicPreview = JSON.stringify(tap.publicPreview);
  assert.match(publicPreview, /Mystery Tap/);
  assert.doesNotMatch(publicPreview, /Private Tap identity/);
  assert.doesNotMatch(publicPreview, /Private Beverage identity/);
  assert.doesNotMatch(publicPreview, /private-card-id/);
  assert.doesNotMatch(publicPreview, /private-fill-id/);

  /** A page's form, sent as its page sends it. */
  async function post(path: string, values: Readonly<Record<string, string>>, csrf = CSRF_TOKEN) {
    const response = await fetch(`${base}/api${path.replace(/\/([^/]+)$/u, "/actions/$1")}`, {
      method: "POST",
      headers: {
        cookie,
        origin: ORIGIN,
        "content-type": "application/json",
        "x-tapboard-workspace": "live",
        ...(csrf === "" ? {} : { "x-csrf-token": csrf }),
      },
      body: JSON.stringify(values),
    });
    const { path: next, notice } = (await response.json()) as { path?: string; notice?: string };
    return { status: response.status, path: next, notice };
  }

  const sharedResponse = await post("/admin/display/tap-card", {
    updatedAt: "1",
    showAbv: "true",
    showOg: "true",
    showFg: "true",
    remainingMode: "pours",
  });
  assert.equal(sharedResponse.status, 200);
  assert.equal(sharedResponse.path, "/admin/display/shared");
  assert.deepEqual(sharedCalls.at(-1), {
    expectedRevision: 1,
    showAbv: true,
    showIbu: false,
    showOg: true,
    showFg: true,
    showSrm: false,
    remainingMode: "pours",
  });

  const overrideResponse = await post(`/admin/taps/${TAP_ID}/display`, {
    updatedAt: "2026-08-01T00:00:00.000Z",
    showAbv: "inherit",
    showIbu: "show",
    showOg: "hide",
    showFg: "inherit",
    showSrm: "hide",
  });
  assert.equal(overrideResponse.status, 200);
  assert.equal(overrideResponse.path, `/admin/taps/${TAP_ID}`);
  assert.ok(overrideResponse.notice);
  assert.deepEqual(overrideCalls.at(-1), {
    showAbv: null,
    showIbu: true,
    showOg: false,
    showFg: null,
    showSrm: false,
  });

  // A switch posts only its own metric, and only that metric changes.
  const switchResponse = await post(`/admin/taps/${TAP_ID}/display`, {
    updatedAt: "2026-08-01T00:00:00.000Z",
    showOg: "show",
  });
  assert.equal(switchResponse.status, 200);
  assert.ok(switchResponse.notice);
  assert.deepEqual(overrideCalls.at(-1), { showOg: true });
  const resetResponse = await post(`/admin/taps/${TAP_ID}/display`, {
    updatedAt: "2026-08-01T00:00:00.000Z",
    showIbu: "inherit",
  });
  assert.equal(resetResponse.status, 200);
  assert.deepEqual(overrideCalls.at(-1), { showIbu: null });

  const inheritResponse = await post(`/admin/taps/${TAP_ID}/display`, {
    updatedAt: "2026-08-01T00:00:00.000Z",
    showAbv: "inherit",
    showIbu: "inherit",
    showOg: "inherit",
    showFg: "inherit",
    showSrm: "inherit",
  });
  assert.equal(inheritResponse.status, 200);
  assert.deepEqual(overrideCalls.at(-1), {
    showAbv: null,
    showIbu: null,
    showOg: null,
    showFg: null,
    showSrm: null,
  });
  assert.equal(tapOverride, null);

  const callCounts = [sharedCalls.length, overrideCalls.length];
  for (const csrf of ["wrong-csrf", ""] as const) {
    const response = await post(
      "/admin/display/tap-card",
      {
        updatedAt: String(tapCardSettings.revision),
        remainingMode: "percent",
      },
      csrf,
    );
    assert.equal(response.status, 403);
  }
  assert.deepEqual([sharedCalls.length, overrideCalls.length], callCounts);
});
