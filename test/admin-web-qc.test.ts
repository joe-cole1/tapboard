import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { DEFAULT_HEALTH_CONFIG } from "../src/features/health/config.ts";
import { HttpServer } from "../src/infrastructure/http/server.ts";
import { Router } from "../src/infrastructure/http/router.ts";
import { createRenderer } from "../src/infrastructure/rendering/renderer.ts";
import { createLogger } from "../src/shared/logging.ts";
import { DEFAULT_DETECTOR_CONFIG } from "../src/features/telemetry/detector-config.ts";
import { registerWebRoutes, type WebRouteDependencies } from "../src/features/web/routes.ts";

const ORIGIN = "http://127.0.0.1:3000";
const SESSION_TOKEN = "s".repeat(43);
const CSRF_TOKEN = "c".repeat(43);
const SESSION_ID = "session-qc";
const LINKED_BEVERAGE_ID = "beverage-qc";
const CUSTOM_BEVERAGE_ID = "beverage-custom-qc";
const TAP_ID = "tap-qc";
const INFO_TAP_ID = "tap-info-qc";
const KEG_ID = "keg-qc";
const FILL_ID = "fill-qc";
const CREATED_TELEMETRY_TOKEN = "tbk_created_telemetry_qc";
const ROTATED_TELEMETRY_TOKEN = "tbk_rotated_telemetry_qc";

const hostile = '<script>alert("hostile")</script>&';
const rawSourceSecret = "raw-source-secret-qc";
const recipeSecret = "recipe-secret-qc";
const sensorySecret = "sensory-secret-qc";

const session = {
  id: SESSION_ID,
  credentialRevision: 1,
  createdAt: "2026-08-01T00:00:00.000Z",
  lastUsedAt: "2026-08-01T00:00:00.000Z",
  expiresAt: "2027-08-01T00:00:00.000Z",
  absoluteExpiresAt: "2027-08-01T00:00:00.000Z",
};

const linkedBeverageSummary = {
  beverage: {
    id: LINKED_BEVERAGE_ID,
    ownershipType: "brewfather",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  },
  effectivePresentation: {
    name: hostile,
    beverageType: "beer",
    style: "Effective Style",
    abv: 6.2,
    ibu: null,
    og: null,
    fg: null,
    srm: null,
    displayColor: "#D97706",
    description: "Effective description",
    fillGlass: "secret-fill-glass",
    manualDensityOverride: null,
  },
  density: {
    densityGPerMl: 1,
    specificGravity: 1,
    source: "fallback_fg",
  },
};

const linkedBeverageDetail = {
  ...linkedBeverageSummary,
  brewfatherSourceProfile: {
    beverageId: LINKED_BEVERAGE_ID,
    name: hostile,
    beverageType: "beer",
    style: "Source Style",
    abv: 5.4,
    ibu: 44,
    og: 1.05,
    fg: 1.01,
    srm: 6,
    displayColor: "#123456",
    description: hostile,
    rawSourceJson: rawSourceSecret,
    sourceFingerprint: "fingerprint",
    updatedAt: "2026-08-01T00:00:00.000Z",
  },
  presentationOverrides: {
    beverageId: LINKED_BEVERAGE_ID,
    overrideNamePresent: true,
    name: "Override Name",
    overrideBeverageTypePresent: false,
    beverageType: null,
    overrideStylePresent: true,
    style: null,
    overrideAbvPresent: true,
    abv: 6.2,
    overrideIbuPresent: true,
    ibu: 99,
    overrideOgPresent: false,
    og: null,
    overrideFgPresent: false,
    fg: null,
    overrideSrmPresent: false,
    srm: null,
    overrideDisplayColorPresent: false,
    displayColor: null,
    overrideDescriptionPresent: true,
    description: "Effective description",
    overrideFillGlassPresent: true,
    fillGlass: "secret-override-fill-glass",
    overrideManualDensityOverridePresent: true,
    manualDensityOverride: 1.01,
    updatedAt: "2026-08-01T00:00:00.000Z",
  },
  recipeSnapshot: { recipeJson: recipeSecret },
  sensoryOverrides: { bitterness: sensorySecret, sweetness: 8 },
};

const customRecipeForQc = {
  notes: "Mash | hold\n& <safe-note> café",
  ingredients: [
    {
      name: "Pale | malt\n二",
      amount: 4.5,
      unit: "kg | bag",
      note: "& <ingredient-note>",
    },
  ],
  steps: [
    {
      name: "Step | one\né",
      temperatureC: 66,
      timeMinutes: 60,
      note: "note & <step-note>",
    },
  ],
};

const customBeverageSummary = {
  ...linkedBeverageSummary,
  beverage: {
    ...linkedBeverageSummary.beverage,
    id: CUSTOM_BEVERAGE_ID,
    ownershipType: "custom",
  },
  effectivePresentation: {
    ...linkedBeverageSummary.effectivePresentation,
    name: "QC Custom Beverage",
  },
};

const customBeverageDetail = {
  ...customBeverageSummary,
  customRecipe: {
    id: "recipe-custom-qc",
    beverageId: CUSTOM_BEVERAGE_ID,
    ...customRecipeForQc,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ingredients: customRecipeForQc.ingredients.map((ingredient, index) => ({
      ...ingredient,
      id: `ingredient-${index}`,
      recipeId: "recipe-custom-qc",
      sortOrder: index,
    })),
    steps: customRecipeForQc.steps.map((step, index) => ({
      ...step,
      id: `step-${index}`,
      recipeId: "recipe-custom-qc",
      sortOrder: index,
    })),
  },
};

const tap = {
  id: TAP_ID,
  tapNumber: 3,
  name: "QC Tap",
  enabled: true,
  isRetired: false,
  isOccupied: false,
  firstUsedAt: null,
  retiredAt: null,
  gasType: "CO2 & <tag>",
  servingPressureKpa: 82.5,
  lineLengthMm: 1800,
  lineDiameterMm: 4,
  notes: "Line note & <tag>",
  activeAssignment: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const retiredTap = {
  ...tap,
  id: "tap-retired-qc",
  tapNumber: 4,
  name: "Retired QC Tap",
  enabled: true,
  isRetired: true,
  retiredAt: "2026-08-02T00:00:00.000Z",
};

const informationalTap = {
  ...tap,
  id: INFO_TAP_ID,
  tapNumber: 5,
  name: "Informational QC Tap",
};

const fill = {
  id: FILL_ID,
  beverageId: LINKED_BEVERAGE_ID,
  beverageName: "Historical Lager",
  beverageType: "beer",
  beverageStyle: "Lager",
  beverageAbv: 5,
  kegId: KEG_ID,
  kegNumber: 7,
  kegLabel: "QC Keg",
  fillDate: "2026-08-02",
  state: "ended",
  onDeckOrder: null,
  endedAt: "2026-08-03T00:00:00.000Z",
  endReason: "finished",
  createdAt: "2026-08-02T00:00:00.000Z",
  updatedAt: "2026-08-03T00:00:00.000Z",
  featured: false,
};

const availableFill = {
  ...fill,
  id: "fill-available-qc",
  beverageName: "Available Ale",
  state: "available",
  onDeckOrder: null,
  endedAt: null,
  endReason: null,
  updatedAt: "2026-08-02T00:00:00.000Z",
};

const onDeckFill = {
  ...fill,
  id: "fill-on-deck-qc",
  beverageName: "Queued Pilsner",
  state: "on_deck",
  onDeckOrder: 1,
  endedAt: null,
  endReason: null,
  updatedAt: "2026-08-02T00:00:00.000Z",
};

const onTapFill = {
  ...fill,
  id: "fill-on-tap-qc",
  beverageName: "Measured Stout",
  state: "on_tap",
  onDeckOrder: null,
  endedAt: null,
  endReason: null,
  updatedAt: "2026-08-02T00:00:00.000Z",
  featured: true,
};

const publicTapCard = {
  id: TAP_ID,
  tapNumber: 3,
  tapName: "QC Tap",
  graphicId: "pint_glass",
  displayColor: "#D97706",
  beverageName: "Public projection name must not replace Admin identity",
  style: "Public projection style",
  abv: null,
  metrics: [],
  description: null,
  fillId: onTapFill.id,
  fillPercent: 63.2,
  remainingVolumeMl: null,
  capacityMl: null,
  servingsRemaining: null,
  daysRemaining: null,
  temperatureC: null,
  waitingForMeasurement: true,
  health: "healthy",
};

const normalMysteryNamedPreview = {
  ...publicTapCard,
  title: "Mystery Tap",
  beverageName: "Mystery Tap",
  style: "Normal-style-only",
  accessibleLabel: "Tap 3, Mystery Tap — normal beverage identity",
};
const redactedMysteryPreview = {
  ...normalMysteryNamedPreview,
  beverageName: "Secret Mystery Beverage",
  style: null,
};
let currentPublicPreview: typeof normalMysteryNamedPreview | typeof redactedMysteryPreview =
  normalMysteryNamedPreview;
let previewAssignment: unknown = null;
let previewMysteryEnabled = false;
let previewMysteryLookupThrows = false;
let unitSystem: "metric" | "us" = "metric";

function activePreviewAssignment(id: string) {
  return {
    id,
    fillId: onTapFill.id,
    beverageId: onTapFill.beverageId,
    beverageName: onTapFill.beverageName,
    beverageType: onTapFill.beverageType,
    beverageStyle: onTapFill.beverageStyle,
    beverageAbv: onTapFill.beverageAbv,
    kegId: onTapFill.kegId,
    kegNumber: onTapFill.kegNumber,
    kegLabel: onTapFill.kegLabel,
    assignedAt: "2026-08-02T12:30:00.000Z",
  };
}

const keg = {
  id: KEG_ID,
  kegNumber: 7,
  label: "QC Keg",
  capacityMl: 19000,
  currentTareG: 1200,
  isActive: true,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function form(values: Readonly<Record<string, string>>, csrf = CSRF_TOKEN): URLSearchParams {
  const result = new URLSearchParams(values);
  if (csrf.length > 0) result.set("_csrf", csrf);
  return result;
}

void test("admin web pages and mutations keep projections safe and PRG-protected", async (context) => {
  const presentationCalls: Array<{ input: unknown; actor: unknown }> = [];
  const recipeCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const fillCalls: Array<{ input: unknown; actor: unknown }> = [];
  const fillDeleteCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const fillFeaturedCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const kegDeleteCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const tapDeleteCalls: Array<{
    id: unknown;
    confirmation: unknown;
    input: unknown;
    actor: unknown;
  }> = [];
  const tapGetCalls: unknown[] = [];
  const tapAssignCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const tapAutosaveCalls: Array<{
    id: unknown;
    updatedAt: unknown;
    input: unknown;
    actor: unknown;
  }> = [];
  const tapUpdateCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const tapCreateCalls: Array<{ input: unknown; actor: unknown }> = [];
  const telemetryDisableCalls: Array<{ id: unknown; actor: unknown }> = [];
  const telemetryKeyInputs: unknown[] = [];
  const telemetryAuthorityCalls: Array<{ id: unknown; input: unknown; actor: unknown }> = [];
  const telemetryPageCalls: Array<{ q: string; state: string; page: number }> = [];
  const telemetrySources = [
    {
      id: "7e1e0000-0000-4000-8000-00000000000a",
      name: "QC telemetry source",
      currentMachineKeyId: "machine-key-qc",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      disabledAt: null,
      currentMachineKey: {
        id: "machine-key-qc",
        publicId: "public-key-qc",
        label: "QC source key",
        createdAt: "2026-08-01T00:00:00.000Z",
        revokedAt: null,
      },
    },
    {
      id: "7e1e0000-0000-4000-8000-00000000000d",
      name: "Disabled QC source",
      currentMachineKeyId: "machine-key-disabled-qc",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-02T00:00:00.000Z",
      disabledAt: "2026-08-02T00:00:00.000Z",
      currentMachineKey: {
        id: "machine-key-disabled-qc",
        publicId: "disabled-key-qc",
        label: "Disabled source key",
        createdAt: "2026-08-01T00:00:00.000Z",
        revokedAt: "2026-08-02T00:00:00.000Z",
      },
    },
  ];

  const authService = {
    authenticateSession(token: string) {
      return token === SESSION_TOKEN ? session : undefined;
    },
    authorizeCookieMutation(input: {
      cookieHeader: string | readonly string[] | undefined;
      originHeader: string | readonly string[] | undefined | null;
      csrfHeader: string | readonly string[] | undefined | null;
    }) {
      return input.cookieHeader?.includes(`tapboard_admin_session=${SESSION_TOKEN}`) &&
        input.originHeader === ORIGIN &&
        input.csrfHeader === CSRF_TOKEN
        ? session
        : undefined;
    },
  };

  const fillService = {
    listFills(query?: unknown) {
      if (typeof query === "object" && query !== null && ("state" in query || "kegId" in query)) {
        if ("state" in query && query.state === "available") return [availableFill];
        if ("state" in query && query.state === "on_deck") return [onDeckFill];
        return [fill];
      }
      return [fill, availableFill, onDeckFill, onTapFill];
    },
    getFill(id: string) {
      return [fill, availableFill, onDeckFill, onTapFill].find((item) => item.id === id) ?? fill;
    },
    createFill(input: unknown, actor: unknown) {
      fillCalls.push({ input, actor });
      return fill;
    },
    getDeletionImpact: () => ({ impacts: [{ code: "fills", count: 1 }] }),
    deleteFill(id: unknown, input: unknown, actor: unknown) {
      fillDeleteCalls.push({ id, input, actor });
      const confirmation =
        typeof input === "object" && input !== null && "confirmation" in input
          ? (input as { readonly confirmation?: unknown }).confirmation
          : undefined;
      if (confirmation !== "Historical Lager — Keg 7 — QC Keg") {
        throw new Error("confirmation mismatch");
      }
      return { fillId: id };
    },
    setFeatured(id: unknown, input: unknown, actor: unknown) {
      fillFeaturedCalls.push({ id, input, actor });
      return onTapFill;
    },
  };

  const dependencies = {
    router: new Router(createLogger({ sink: () => undefined })),
    renderer: createRenderer(),
    canonicalOrigin: ORIGIN,
    authService,
    dashboardService: {
      getDashboard: () => ({}),
      listTaps: () => [publicTapCard],
      getHeader: () => ({
        tapboardName: "QC Tapboard",
        connectivity: "healthy",
        connectivityLabel: "All systems operational",
      }),
      getDisplayDefaults: () => ({}),
      getOnDeck: () => ({}),
      getTap: () => currentPublicPreview,
    },
    displayService: {
      getSettings: () => ({
        unitSystem,
        tapboardName: "QC Tapboard",
        accent: "amber",
        theme: "modern_dark",
        font: "system",
        showServingTemperature: true,
        layoutMode: "scroll",
        timeZone: "UTC",
      }),
    },
    beverageService: {
      listBeverages: () => [linkedBeverageSummary, customBeverageSummary],
      listBeveragePage: () => ({
        items: [linkedBeverageSummary, customBeverageSummary],
        total: 2,
        page: 1,
        pageSize: 25,
        pageCount: 1,
        query: "",
      }),
      getBeverage: (id: string) =>
        id === CUSTOM_BEVERAGE_ID ? customBeverageDetail : linkedBeverageDetail,
      getBeverageUsage: () => ({ current: 1, total: 2 }),
      getDeletionImpact: () => ({ impacts: [] }),
      listCandidates: () => [],
      getBrewfatherStatus: () => ({
        configured: true,
        apiKeyConfigured: true,
        account: { enabled: true },
        totalLinkedBeverages: 1,
        links: { refreshed: 1, waiting: 0, failed: 0, oldestRefreshAt: "2026-08-03T00:00:00.000Z" },
        totalCandidates: 0,
        lastDataUpdateAt: "2026-08-03T00:00:00.000Z",
      }),
      countImportedRecipes: () => 0,
      updatePresentation(
        _id: unknown,
        _expectedUpdatedAt: unknown,
        input: unknown,
        actor: unknown,
      ) {
        presentationCalls.push({ input, actor });
        return linkedBeverageDetail;
      },
      createCustomBeverage: () => linkedBeverageDetail,
      updateCustomBeverage(
        id: unknown,
        _expectedUpdatedAt: unknown,
        input: unknown,
        actor: unknown,
      ) {
        recipeCalls.push({ id, input, actor });
        return customBeverageDetail;
      },
      unlinkBeverage: () => linkedBeverageDetail,
      deleteBeverage: () => undefined,
      linkBrewfatherCandidate: () => linkedBeverageDetail,
    },
    kegService: {
      listKegs: () => [keg],
      getKeg: () => ({
        ...keg,
        tareHistory: [
          {
            previousTareG: 1100,
            newTareG: 1200,
            recordedAt: "2026-08-02T00:00:00.000Z",
            reason: "QC calibration",
          },
        ],
        maintenanceHistory: [],
      }),
      getDeletionImpact: () => ({ impacts: [] }),
      deleteKeg(id: unknown, input: unknown, actor: unknown) {
        kegDeleteCalls.push({ id, input, actor });
        const confirmation =
          typeof input === "object" && input !== null && "confirmation" in input
            ? (input as { readonly confirmation?: unknown }).confirmation
            : undefined;
        if (confirmation !== "Keg 7 — QC Keg") throw new Error("confirmation mismatch");
        return { kegId: id };
      },
    },
    fillService,
    tapService: {
      listTaps: () => [tap, retiredTap, informationalTap],
      getTap(id: unknown) {
        tapGetCalls.push(id);
        return { ...tap, activeAssignment: previewAssignment };
      },
      getAssignmentMystery: () => {
        if (previewMysteryLookupThrows) throw new Error("mystery lookup unavailable");
        return {
          enabled: previewMysteryEnabled,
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
        };
      },
      getFillMystery: () => ({ enabled: false }),
      getTapDeletionImpact: () => ({
        tapId: TAP_ID,
        tapNumber: 3,
        canDelete: true,
        reasonsCannotDelete: [],
        firstUsedAt: null,
        retiredAt: null,
        activeAssignmentCount: 0,
        historicalAssignmentCount: 0,
        impacts: [{ code: "taps", count: 1 }],
      }),
      deleteTapConfirmed(id: unknown, confirmation: unknown, input: unknown, actor: unknown) {
        tapDeleteCalls.push({ id, confirmation, input, actor });
        if (confirmation !== "Tap 3 — QC Tap") throw new Error("confirmation mismatch");
      },
      assignFill(id: unknown, input: unknown, actor: unknown) {
        tapAssignCalls.push({ id, input, actor });
        return { tap, assignment: input };
      },
      autosaveName(id: unknown, updatedAt: unknown, input: unknown, actor: unknown) {
        tapAutosaveCalls.push({ id, updatedAt, input, actor });
        return { ...tap, name: (input as { readonly name?: string | null }).name };
      },
      updateTap(id: unknown, input: unknown, actor: unknown) {
        tapUpdateCalls.push({ id, input, actor });
        return tap;
      },
      createTap(input: unknown, actor: unknown) {
        tapCreateCalls.push({ input, actor });
        return tap;
      },
    },
    telemetryService: {
      listSources: () => telemetrySources,
      listAuthorities: () => [],
      listAdminSourcePage(input: { q: string; state: string; page: number }) {
        telemetryPageCalls.push(input);
        const items = telemetrySources.filter((source) =>
          input.state === "disabled" ? source.disabledAt !== null : source.disabledAt === null,
        );
        return {
          items,
          total: 50,
          page: input.page,
          pageSize: 25,
          pageCount: 2,
          query: input.q,
          state: input.state,
        };
      },
      getTapAuthority: (tapId: string) => ({
        tapId,
        level: {
          sourceId: "7e1e0000-0000-4000-8000-00000000000a",
          changedAt: "2026-08-01T00:00:00.000Z",
        },
        condition: null,
      }),
      getCurrentTapReading: (_tapId: string, metric: string) =>
        metric === "pressure"
          ? {
              value: 82.737088,
              measurementId: "measurement-qc",
              measuredAtMs: Date.parse("2026-08-01T00:05:00.000Z"),
              receivedAtMs: Date.parse("2026-08-01T00:05:01.000Z"),
            }
          : null,
      setTapAuthority(id: unknown, input: unknown, actor: unknown) {
        telemetryAuthorityCalls.push({ id, input, actor });
        const values = input as { readonly levelSourceId?: string };
        return {
          requiresFreshBaseline: values.levelSourceId !== "7e1e0000-0000-4000-8000-00000000000a",
        };
      },
      createSource(input: unknown, _actor: unknown) {
        telemetryKeyInputs.push(input);
        const values = input as { readonly name?: string };
        const source = telemetrySources[0]!;
        return {
          source: {
            ...source,
            id: "7e1e0000-0000-4000-8000-00000000000c",
            name: values.name ?? "Created telemetry source",
            currentMachineKey: {
              ...source.currentMachineKey,
              label: values.name ?? "Created telemetry source",
            },
          },
          initialToken: CREATED_TELEMETRY_TOKEN,
        };
      },
      // Rotation takes no input: the replacement key is labelled with the source name.
      rotateSourceKey(id: unknown, _actor: unknown) {
        telemetryKeyInputs.push({ rotated: id });
        return {
          source: telemetrySources[0],
          replacementToken: ROTATED_TELEMETRY_TOKEN,
        };
      },
      disableSource(id: unknown, actor: unknown) {
        telemetryDisableCalls.push({ id, actor });
      },
    },
    detectorService: {
      scaleDetection: () => ({
        scale: null,
        config: DEFAULT_DETECTOR_CONFIG,
        typedFields: new Set(),
      }),
      getTapOverride: () => undefined,
    },
    healthService: {
      listAdminOverview: () => [
        {
          tapId: TAP_ID,
          aggregate: { state: "degraded", severity: "warning" },
          checks: [
            { checkId: "low_keg", state: "degraded", severity: "warning", reason: "Low fill" },
          ],
        },
        {
          tapId: INFO_TAP_ID,
          name: "Informational QC Tap",
          aggregate: { state: "degraded", severity: "info" },
          checks: [
            { checkId: "low_keg", state: "degraded", severity: "info", reason: "Informational" },
          ],
        },
      ],
      getAdminOverview: () => ({ aggregate: { state: "healthy", severity: "none" } }),
      getEffectiveConfig: () => ({ effective: DEFAULT_HEALTH_CONFIG, override: null }),
    },
    tapWarsService: {
      getCurrentUnfinished: () => undefined,
      getPublishedResult: () => undefined,
      listCompletedHistory: () => [],
      listEligibleParticipants: () => [],
    },
    publicTapWarsService: {
      getVisible: () => null,
    },
    liveUpdates: {
      connectPublic: () => undefined,
      connectAdmin: () => undefined,
      stats: () => ({ connected: 0 }),
    },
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
  const getHeaders = { cookie };

  // Exercise the actual route/template pagination with a search matching filter defaults.
  const paginatedKegService = dependencies.kegService as unknown as Record<string, unknown>;
  paginatedKegService.listAdminPage = (query: { q: string; page: number }) => ({
    items: [keg],
    total: 51,
    page: query.page,
    pageSize: 25,
    pageCount: 3,
    query: query.q,
    status: "active",
    sort: "number",
  });
  try {
    for (const q of ["active", "number", "state"]) {
      const response = await fetch(`${base}/admin/keg-room/kegs?q=${q}&page=2`, {
        headers: getHeaders,
      });
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(
        html.includes(`href="/admin/keg-room/kegs?q=${q}&amp;page=3"`),
        `next link retains ${q}`,
      );
      assert.ok(
        html.includes(`href="/admin/keg-room/kegs?q=${q}"`),
        `previous page 1 retains ${q}`,
      );
    }
  } finally {
    delete paginatedKegService.listAdminPage;
  }

  for (const [path, heading] of [
    ["/admin/overview", "Overview"],
    ["/admin/beverages", "Beverages"],
    ["/admin/kegs", "Physical Kegs"],
    ["/admin/taps", "Taps"],
  ] as const) {
    const response = await fetch(`${base}${path}`, { headers: getHeaders });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, new RegExp(`<h1>${heading}</h1>`));
  }

  const overviewResponse = await fetch(`${base}/admin/overview`, { headers: getHeaders });
  assert.equal(overviewResponse.status, 200);
  const overviewHtml = await overviewResponse.text();
  assert.ok(
    overviewHtml.indexOf('id="quick-actions-heading"') <
      overviewHtml.indexOf('id="attention-heading"'),
  );
  assert.match(overviewHtml, /Low keg level/);
  assert.match(overviewHtml, />Health warnings<\/span><strong [^>]*>1<\/strong>/);
  assert.equal((overviewHtml.match(/Low keg level/g) ?? []).length, 1);
  const attentionHtml = overviewHtml.slice(
    overviewHtml.indexOf('id="attention-heading"'),
    overviewHtml.indexOf('id="tap-summary-heading"'),
  );
  assert.match(attentionHtml, /Low keg level/);
  assert.doesNotMatch(attentionHtml, /Informational QC Tap/);
  assert.doesNotMatch(attentionHtml, /Informational/);
  assert.doesNotMatch(overviewHtml, />low_keg</u);
  assert.match(
    overviewHtml,
    /Retired QC Tap[\s\S]*?badge badge--muted">Retired<[\s\S]*?<td data-label="Public">Hidden<\/td>/u,
  );

  const integrationsResponse = await fetch(`${base}/admin/integrations`, { headers: getHeaders });
  assert.equal(integrationsResponse.status, 200);
  const integrationsHtml = await integrationsResponse.text();
  assert.match(integrationsHtml, /href="\/admin\/integrations\/brewfather"/);
  assert.match(integrationsHtml, /href="\/admin\/integrations\/telemetry"/);
  assert.doesNotMatch(integrationsHtml, /Quick actions|Save Brewfather configuration/);
  assert.doesNotMatch(integrationsHtml, /tbk_/);

  const brewfatherResponse = await fetch(`${base}/admin/integrations/brewfather`, {
    headers: getHeaders,
  });
  assert.equal(brewfatherResponse.status, 200);
  const brewfatherHtml = await brewfatherResponse.text();
  assert.match(brewfatherHtml, /Last data update:/);
  assert.match(
    brewfatherHtml,
    /datetime="2026-08-03T00:00:00\.000Z">Aug 3, 2026, 12:00 AM UTC<\/time>/,
  );

  const telemetryResponse = await fetch(`${base}/admin/integrations/telemetry`, {
    headers: getHeaders,
  });
  assert.equal(telemetryResponse.status, 200);
  const telemetryHtml = await telemetryResponse.text();
  assert.match(telemetryHtml, /Active sources/);
  assert.match(telemetryHtml, /Disabled source history/);
  assert.match(telemetryHtml, /QC telemetry source/);
  assert.match(telemetryHtml, /Disabled QC source/);
  assert.match(telemetryHtml, /Create a source and copy the machine key shown once/);
  assert.match(telemetryHtml, /assign the source to a Tap/i);
  assert.match(telemetryHtml, /POST \/api\/v1\/telemetry\/taps\/\{tapNumber\}/);
  assert.match(
    telemetryHtml,
    /datetime="2026-08-01T00:00:00\.000Z">Aug 1, 2026, 12:00 AM UTC<\/time>/,
  );
  assert.doesNotMatch(telemetryHtml, /2026-08-01T00:00:00\.000Z<\/time>/);
  assert.doesNotMatch(telemetryHtml, /tbk_/);

  const telemetryPagedResponse = await fetch(
    `${base}/admin/integrations/telemetry?q=QC&activePage=2&historyPage=2`,
    { headers: getHeaders },
  );
  assert.equal(telemetryPagedResponse.status, 200);
  const telemetryPagedHtml = await telemetryPagedResponse.text();
  assert.match(
    telemetryPagedHtml,
    /href="\/admin\/integrations\/telemetry\?q=QC&amp;activePage=1&amp;historyPage=2"/,
  );
  assert.match(
    telemetryPagedHtml,
    /href="\/admin\/integrations\/telemetry\?q=QC&amp;historyPage=1&amp;activePage=2"/,
  );
  assert.deepEqual(telemetryPageCalls.slice(-2), [
    { q: "QC", state: "active", page: 2 },
    { q: "QC", state: "disabled", page: 2 },
  ]);

  const sourceResponse = await fetch(
    `${base}/admin/integrations/telemetry-sources/7e1e0000-0000-4000-8000-00000000000a`,
    { headers: getHeaders },
  );
  assert.equal(sourceResponse.status, 200);
  const sourceHtml = await sourceResponse.text();
  assert.match(sourceHtml, /Rotate key and show replacement once/);
  assert.match(sourceHtml, /Disable source/);
  assert.match(sourceHtml, /Key ID \(audit reference\)/);
  assert.match(sourceHtml, /not sent in the URL or request/);
  assert.match(sourceHtml, /POST \/api\/v1\/telemetry\/taps\/\{tapNumber\}/);
  assert.match(
    sourceHtml,
    /datetime="2026-08-01T00:00:00\.000Z">Aug 1, 2026, 12:00 AM UTC<\/time>/,
  );
  assert.doesNotMatch(sourceHtml, /tbk_/);

  const tokenInAttribute = (html: string, token: string): boolean =>
    new RegExp(`<[^>]*\\s[^=\\s>]+="[^"]*${token}`).test(html);
  const createdKeyResponse = await fetch(`${base}/admin/integrations/telemetry-sources/create`, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: form({ name: "Created telemetry source", label: "Created key" }),
  });
  assert.equal(createdKeyResponse.status, 200);
  assert.equal(createdKeyResponse.headers.get("location"), null);
  const createdKeyHtml = await createdKeyResponse.text();
  assert.match(createdKeyHtml, new RegExp(CREATED_TELEMETRY_TOKEN));
  assert.match(createdKeyHtml, /http:\/\/127\.0\.0\.1:3000\/api\/v1\/telemetry\/taps\/1/);
  assert.match(createdKeyHtml, /client_sample_id/);
  // The sample must not put a made-up level on a Tap in use.
  assert.match(createdKeyHtml, /temperature/);
  assert.doesNotMatch(createdKeyHtml, /total_weight/);
  assert.doesNotMatch(createdKeyHtml, new RegExp(`Location[^\n]*${CREATED_TELEMETRY_TOKEN}`));
  assert.equal(tokenInAttribute(createdKeyHtml, CREATED_TELEMETRY_TOKEN), false);

  const rotatedKeyResponse = await fetch(
    `${base}/admin/integrations/telemetry-sources/7e1e0000-0000-4000-8000-00000000000a/rotate`,
    {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form({ label: "Rotated key" }),
    },
  );
  assert.equal(rotatedKeyResponse.status, 200);
  assert.equal(rotatedKeyResponse.headers.get("location"), null);
  const rotatedKeyHtml = await rotatedKeyResponse.text();
  assert.match(rotatedKeyHtml, new RegExp(ROTATED_TELEMETRY_TOKEN));
  assert.match(rotatedKeyHtml, /http:\/\/127\.0\.0\.1:3000\/api\/v1\/telemetry\/taps\/1/);
  assert.doesNotMatch(rotatedKeyHtml, new RegExp(`Location[^\n]*${ROTATED_TELEMETRY_TOKEN}`));
  assert.equal(tokenInAttribute(rotatedKeyHtml, ROTATED_TELEMETRY_TOKEN), false);
  // A posted key label is ignored: keys are labelled with the source name.
  assert.deepEqual(telemetryKeyInputs, [
    { name: "Created telemetry source" },
    { rotated: "7e1e0000-0000-4000-8000-00000000000a" },
  ]);

  const disabledResponse = await fetch(
    `${base}/admin/integrations/telemetry-sources/7e1e0000-0000-4000-8000-00000000000d`,
    { headers: getHeaders },
  );
  assert.equal(disabledResponse.status, 200);
  const disabledHtml = await disabledResponse.text();
  assert.match(disabledHtml, /Immutable history/);
  assert.doesNotMatch(disabledHtml, /Rotate key/);
  assert.doesNotMatch(disabledHtml, /Disable source/);

  const disableResponse = await fetch(
    `${base}/admin/integrations/telemetry-sources/7e1e0000-0000-4000-8000-00000000000a/disable`,
    {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form({}),
    },
  );
  assert.equal(disableResponse.status, 303);
  assert.match(
    disableResponse.headers.get("location") ?? "",
    /^\/admin\/integrations\/telemetry\?notice=/,
  );
  assert.deepEqual(telemetryDisableCalls, [
    {
      id: "7e1e0000-0000-4000-8000-00000000000a",
      actor: { actorType: "admin", sessionId: SESSION_ID },
    },
  ]);

  const newTapResponse = await fetch(`${base}/admin/taps/new`, { headers: getHeaders });
  assert.equal(newTapResponse.status, 200);
  const newTapHtml = await newTapResponse.text();
  assert.match(newTapHtml, /<h1>New Tap<\/h1>/);
  assert.match(newTapHtml, /action="\/admin\/taps\/create"/);
  assert.doesNotMatch(newTapHtml, /Tap 3 — QC Tap/);
  assert.equal(tapGetCalls.includes("new"), false);

  // #253: the Tap page is five tabs, each with only its own sections, in this order. The
  // content checks further down read all five pages together.
  const tapTabs = [
    ["", "Public card", ["public-preview-heading", "public-card-heading", "mystery-heading"]],
    [
      "/identity",
      "Identity",
      ["tap-identity-heading", "assignment-heading", "lifecycle-heading", "tap-delete-heading"],
    ],
    ["/sensors", "Sensors", ["sensors-heading", "advanced-heading"]],
    ["/maintenance", "Maintenance", ["maintenance-heading"]],
    ["/history", "History", ["fill-history-heading", "tap-activity-heading"]],
  ] as const;
  const allSections = tapTabs.flatMap(([, , sections]) => sections);
  const tapTabHtml: string[] = [];
  for (const [path, label, sections] of tapTabs) {
    const response = await fetch(`${base}/admin/taps/${TAP_ID}${path}`, { headers: getHeaders });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    tapTabHtml.push(html);
    assert.match(html, /<h1>Tap 3 — QC Tap<\/h1>/);
    const tabs = /<nav class="tabs"[\s\S]*?<\/nav>/u.exec(html)?.[0] ?? "";
    assert.equal(tabs.match(/<a /g)?.length, 5, path);
    assert.equal(tabs.match(/aria-current="page"/g)?.length, 1, path);
    assert.match(
      tabs,
      new RegExp(`href="/admin/taps/${TAP_ID}${path}" aria-current="page">${label}<`, "u"),
    );
    const order = sections.map((id) => html.indexOf(`id="${id}"`));
    assert.ok(
      order.every((index) => index >= 0),
      path,
    );
    assert.deepEqual(
      order,
      [...order].sort((left, right) => left - right),
      path,
    );
    for (const other of allSections.filter((id) => !(sections as readonly string[]).includes(id)))
      assert.equal(html.includes(`id="${other}"`), false, `${path} shows ${other}`);
  }
  const [cardHtml, identityHtml, sensorsHtml] = tapTabHtml as [string, string, string];
  // Expert tuning sits behind the one Advanced settings disclosure on Sensors; the only other
  // disclosure is Retire on Identity, and everyday forms are open.
  assert.equal(cardHtml.match(/<details class="disclosure">/g), null);
  assert.equal(identityHtml.match(/<details class="disclosure">/g)?.length, 1);
  assert.equal(sensorsHtml.match(/<details class="disclosure">/g)?.length, 1);
  assert.match(
    sensorsHtml,
    /<details class="disclosure">\s*<summary id="advanced-heading">Advanced settings[\s\S]*?<h3>Pour detector<\/h3>[\s\S]*?<h3>Health rules<\/h3>[\s\S]*?<\/details>/u,
  );
  // Sub-tabs add the Tap to the breadcrumb, linked.
  assert.match(sensorsHtml, new RegExp(`href="/admin/taps/${TAP_ID}">Tap 3 — QC Tap</a>`, "u"));
  const tapDetailHtml = tapTabHtml.join("\n");
  assert.match(tapDetailHtml, /name="updatedAt"/);
  assert.match(tapDetailHtml, /<h2 id="sensors-heading">Sensors<\/h2>/);
  assert.match(tapDetailHtml, /Level: QC telemetry source · Condition and flow: none/);
  assert.match(tapDetailHtml, /Latest pressure: 82\.7 kPa, measured Aug 1, 2026, 12:05 AM UTC/);
  assert.match(tapDetailHtml, /name="levelSourceId"/);
  assert.match(tapDetailHtml, /name="conditionSourceId"/);
  assert.match(tapDetailHtml, /name="flowSourceId"/);
  // Every role dropdown offers the enabled source and none offers the disabled one (#225).
  assert.equal(
    tapDetailHtml.match(/<option value="7e1e0000-0000-4000-8000-00000000000a"/g)?.length,
    3,
  );
  assert.doesNotMatch(tapDetailHtml, /<option value="7e1e0000-0000-4000-8000-00000000000d"/);
  unitSystem = "us";
  try {
    const usTapDetailHtml = await (
      await fetch(`${base}/admin/taps/${TAP_ID}/sensors`, { headers: getHeaders })
    ).text();
    assert.match(usTapDetailHtml, /Latest pressure: 12\.0 psi, measured Aug 1, 2026/);
  } finally {
    unitSystem = "metric";
  }
  assert.match(tapDetailHtml, /<h2 id="mystery-heading">Mystery Tap<\/h2>/);
  assert.match(tapDetailHtml, /Permanent deletion/);
  assert.match(tapDetailHtml, /<dt>First used<\/dt><dd>Never<\/dd>/);
  assert.match(tapDetailHtml, /Aug 1, 2026, 12:00 AM UTC/);
  assert.match(tapDetailHtml, /Detection start/);
  assert.match(tapDetailHtml, /Candidate loss \(mL\)/);
  assert.match(tapDetailHtml, /Low keg level/);
  assert.match(tapDetailHtml, /Automatic: 23\.66 mL/);
  assert.doesNotMatch(tapDetailHtml, />candidateLossMl</u);
  assert.doesNotMatch(tapDetailHtml, />low_keg</u);
  assert.match(tapDetailHtml, /href="\/assets\/css\/dashboard\.css"/);
  assert.match(tapDetailHtml, /Available Ale/);
  assert.match(tapDetailHtml, /Queued Pilsner/);
  assert.doesNotMatch(tapDetailHtml, /Rendered from dashboardService\.getTap\(\)/);

  previewAssignment = activePreviewAssignment("assignment-normal-qc");
  previewMysteryEnabled = false;
  currentPublicPreview = normalMysteryNamedPreview;
  const normalNamedTapDetailResponse = await fetch(`${base}/admin/taps/${TAP_ID}`, {
    headers: getHeaders,
  });
  assert.equal(normalNamedTapDetailResponse.status, 200);
  const normalNamedCardHtml = await normalNamedTapDetailResponse.text();
  assert.match(normalNamedCardHtml, /Normal-style-only/);
  assert.match(normalNamedCardHtml, /normal beverage identity/);
  // The Filled Keg on tap, and its actions, are on the Identity tab.
  const normalNamedIdentityResponse = await fetch(`${base}/admin/taps/${TAP_ID}/identity`, {
    headers: getHeaders,
  });
  assert.equal(normalNamedIdentityResponse.status, 200);
  const normalNamedTapDetailHtml = await normalNamedIdentityResponse.text();
  assert.match(normalNamedTapDetailHtml, /href="\/admin\/keg-room\/fills\/fill-on-tap-qc"/);
  assert.match(normalNamedTapDetailHtml, /href="\/admin\/keg-room\/kegs\/keg-qc"/);
  assert.match(normalNamedTapDetailHtml, /Aug 2, 2026, 12:30 PM UTC/);
  // Everyday actions come first; Kick keg sits apart, last.
  assert.ok(
    normalNamedTapDetailHtml.indexOf("Take off tap") <
      normalNamedTapDetailHtml.indexOf("Kick keg…"),
  );
  assert.match(
    normalNamedTapDetailHtml,
    /action="\/admin\/fills\/fill-on-tap-qc\/kick"[^>]*data-confirm=/,
  );

  previewAssignment = activePreviewAssignment("assignment-mystery-qc");
  previewMysteryEnabled = true;
  currentPublicPreview = redactedMysteryPreview;
  const mysteryTapDetailResponse = await fetch(`${base}/admin/taps/${TAP_ID}`, {
    headers: getHeaders,
  });
  assert.equal(mysteryTapDetailResponse.status, 200);
  const mysteryTapDetailHtml = await mysteryTapDetailResponse.text();
  assert.match(mysteryTapDetailHtml, /Mystery Tap/);
  assert.doesNotMatch(mysteryTapDetailHtml, /Secret Mystery Beverage/);
  assert.doesNotMatch(mysteryTapDetailHtml, /normal beverage identity/);

  previewMysteryLookupThrows = true;
  currentPublicPreview = redactedMysteryPreview;
  const mysteryLookupFailureResponse = await fetch(`${base}/admin/taps/${TAP_ID}`, {
    headers: getHeaders,
  });
  assert.equal(mysteryLookupFailureResponse.status, 200);
  const mysteryLookupFailureHtml = await mysteryLookupFailureResponse.text();
  assert.match(
    mysteryLookupFailureHtml,
    /No public card is available for this disabled, retired, or unassigned Tap\./u,
  );
  assert.doesNotMatch(mysteryLookupFailureHtml, /class="tap-card"/u);
  assert.doesNotMatch(mysteryLookupFailureHtml, /Secret Mystery Beverage/u);
  assert.doesNotMatch(mysteryLookupFailureHtml, /normal beverage identity/u);

  currentPublicPreview = normalMysteryNamedPreview;
  previewAssignment = null;
  previewMysteryEnabled = false;
  previewMysteryLookupThrows = false;

  const canonicalKegRoom = await fetch(`${base}/admin/keg-room`, { headers: getHeaders });
  assert.equal(canonicalKegRoom.status, 200);
  const kegRoomHtml = await canonicalKegRoom.text();
  assert.match(kegRoomHtml, /<h1>Keg Room<\/h1>/);
  // Kicking needs the Filled Keg or Tap page; the Keg Room table only links there.
  assert.doesNotMatch(kegRoomHtml, /\/kick"/);
  assert.match(kegRoomHtml, /href="\/admin\/keg-room\/fills\/new"[^>]*>Fill a Keg<\/a>/);
  assert.match(kegRoomHtml, /href="\/admin\/keg-room\/kegs"[^>]*>Physical Kegs<\/a>/);
  assert.match(kegRoomHtml, /href="\/admin\/keg-room\?state=ended"[^>]*>History<\/a>/);
  assert.match(
    kegRoomHtml,
    /href="\/admin\/keg-room"[^>]*aria-current="page"[^>]*>Filled Kegs<\/a>/,
  );
  assert.match(kegRoomHtml, /action="\/admin\/fills\/fill-on-deck-qc\/move"/);
  assert.match(kegRoomHtml, /Move up/);
  assert.match(kegRoomHtml, /Move down/);
  assert.match(kegRoomHtml, /class="table table--wide table--library"/);
  assert.match(kegRoomHtml, /<tbody data-reorder-list>/);
  assert.match(kegRoomHtml, /action="\/admin\/fills\/reorder-on-deck"/);
  assert.match(kegRoomHtml, /name="fillIds"/);
  const adminShellSource = await readFile(
    new URL("../public/js/admin-shell.js", import.meta.url),
    "utf8",
  );
  assert.match(adminShellSource, /const list = queue\.querySelector\("\[data-reorder-list\]"\)/);
  assert.match(adminShellSource, /list\.insertBefore\(/);
  assert.match(adminShellSource, /\.join\(","\)/);
  assert.doesNotMatch(adminShellSource, /item\.draggable\s*=\s*true/);
  assert.match(kegRoomHtml, /href="\/admin\/keg-room\/fills\/fill-on-tap-qc"/);
  assert.match(kegRoomHtml, /href="\/admin\/taps\/tap-qc">Tap 3<\/a>/);
  assert.match(kegRoomHtml, /Measured Stout/);
  assert.doesNotMatch(kegRoomHtml, /Public projection name must not replace Admin identity/);
  assert.match(kegRoomHtml, /Waiting for measurement/);
  assert.match(kegRoomHtml, /data-fill-id="fill-available-qc"[\s\S]*?data-fill-percent="100"/);
  assert.match(kegRoomHtml, /data-fill-id="fill-on-deck-qc"[\s\S]*?data-fill-percent="100"/);
  assert.match(kegRoomHtml, /data-fill-id="fill-on-tap-qc"[\s\S]*?data-fill-percent="63\.2"/);
  const historyKegRoom = await fetch(`${base}/admin/keg-room?state=ended`, { headers: getHeaders });
  assert.equal(historyKegRoom.status, 200);
  const historyKegRoomHtml = await historyKegRoom.text();
  assert.match(
    historyKegRoomHtml,
    /href="\/admin\/keg-room\?state=ended"[^>]*aria-current="page"[^>]*>History<\/a>/,
  );
  assert.match(historyKegRoomHtml, /data-fill-id="fill-qc"[\s\S]*?data-fill-percent="0"/);

  const physicalKegsResponse = await fetch(`${base}/admin/keg-room/kegs`, { headers: getHeaders });
  const physicalKegsHtml = await physicalKegsResponse.text();
  assert.match(physicalKegsHtml, /href="\/admin\/keg-room\/kegs\/new"[^>]*>Add a Keg<\/a>/);
  assert.match(
    physicalKegsHtml,
    /href="\/admin\/keg-room\/kegs"[^>]*aria-current="page"[^>]*>Physical Kegs<\/a>/,
  );
  assert.match(physicalKegsHtml, /href="\/admin\/keg-room\?state=ended"[^>]*>History<\/a>/);
  assert.match(physicalKegsHtml, /19\.0 L/);
  assert.match(physicalKegsHtml, /1\.20 kg/);
  // The row icon is the shared corny keg vessel, decorative because the row names the keg.
  assert.match(
    physicalKegsHtml,
    /class="library-cell__preview" aria-hidden="true"><svg class="tap-graphic"[^>]*data-graphic-id="corny_keg"/u,
  );
  assert.doesNotMatch(physicalKegsHtml, /keg-inventory__/u);

  for (const [path, heading] of [
    ["/admin/keg-room/kegs", "Physical Kegs"],
    ["/admin/keg-room/kegs/new", "Add a Physical Keg"],
    ["/admin/keg-room/fills/new", "Fill a Keg"],
    [`/admin/keg-room/kegs/${KEG_ID}`, "Keg 7 — QC Keg"],
    [`/admin/keg-room/fills/${FILL_ID}`, "Filled Keg"],
  ] as const) {
    const response = await fetch(`${base}${path}`, { headers: getHeaders });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, new RegExp(`<h1>${heading}</h1>`));
  }

  for (const [path, destination] of [
    ["/admin/fills", "/admin/keg-room"],
    ["/admin/kegs", "/admin/keg-room/kegs"],
  ] as const) {
    const response = await fetch(`${base}${path}`, {
      headers: getHeaders,
      redirect: "manual",
    });
    assert.equal(response.status, 303, path);
    assert.equal(response.headers.get("location"), destination);
  }

  const beverageResponse = await fetch(`${base}/admin/beverages`, { headers: getHeaders });
  const beverageHtml = await beverageResponse.text();
  assert.match(beverageHtml, /Beverage library/);
  assert.match(beverageHtml, /QC Custom Beverage/);
  assert.match(beverageHtml, /Current use/);
  assert.match(beverageHtml, /href="\/admin\/beverages\/beverage-qc"/);
  assert.match(beverageHtml, /href="\/admin\/beverages\/new"/);
  assert.doesNotMatch(beverageHtml, new RegExp(rawSourceSecret));

  const newBeverageHtml = await (
    await fetch(`${base}/admin/beverages/new`, { headers: getHeaders })
  ).text();
  assert.match(newBeverageHtml, /<h1>New beverage<\/h1>/);
  assert.match(newBeverageHtml, /action="\/admin\/beverages\/create"/);

  // The linked Beverage's tabs: Info, Presentation (the overrides and the colour), Delete.
  const beverageTab = async (tab: string) => {
    const response = await fetch(`${base}/admin/beverages/${LINKED_BEVERAGE_ID}${tab}`, {
      headers: getHeaders,
    });
    assert.equal(response.status, 200, tab);
    return response.text();
  };
  const infoHtml = await beverageTab("");
  assert.match(infoHtml, /Brewfather link/);
  assert.match(infoHtml, /Last updated <time datetime=/);
  const presentationHtml = await beverageTab("/presentation");
  assert.match(presentationHtml, /Source:<\/strong> Source Style/);
  assert.match(presentationHtml, /Reset to inherited/);
  assert.match(presentationHtml, /Override/);
  assert.match(presentationHtml, /Source:<\/strong> 5\.4%/);
  // The colour shows its effective value, which follows Brewfather until overridden.
  assert.match(presentationHtml, /type="color" name="displayColor" value="#D97706"/);
  assert.match(presentationHtml, /data-colour-source[^>]*>From Brewfather</);
  assert.match(presentationHtml, /name="updatedAt"/);
  const deleteHtml = await beverageTab("/delete");
  assert.match(deleteHtml, /name="confirmationName"/);
  for (const detailHtml of [infoHtml, presentationHtml, deleteHtml]) {
    assert.match(detailHtml, /&lt;script&gt;/);
    assert.doesNotMatch(detailHtml, /<script>/);
    for (const secret of [rawSourceSecret, recipeSecret, sensorySecret, "secret-fill-glass"])
      assert.doesNotMatch(detailHtml, new RegExp(secret));
  }

  const kegDetailHtml = await (
    await fetch(`${base}/admin/keg-room/kegs/${KEG_ID}`, { headers: getHeaders })
  ).text();
  // Copy-then-type, inline: the value is selectable text and the copy icon waits for JavaScript.
  assert.match(
    kegDetailHtml,
    /Type "<span [^>]*class="confirm-prompt__value">Keg 7 — QC Keg<\/span>"/,
  );
  assert.match(kegDetailHtml, /<button [^>]*data-copy-target="[^"]+"[^>]*hidden>/);
  assert.doesNotMatch(kegDetailHtml, /readonly value=/);
  const fillDetailHtml = await (
    await fetch(`${base}/admin/keg-room/fills/${FILL_ID}`, { headers: getHeaders })
  ).text();
  assert.match(fillDetailHtml, /class="confirm-prompt__value">Historical Lager — Keg 7 — QC Keg</);
  assert.doesNotMatch(fillDetailHtml, /Featured on public card/);
  // These doubles have no pour history, so a stale cursor must not add a second message (#226).
  assert.match(fillDetailHtml, /Pour history is unavailable right now/);
  const staleCursorFillHtml = await (
    await fetch(`${base}/admin/keg-room/fills/${FILL_ID}?pours=not-a-cursor`, {
      headers: getHeaders,
    })
  ).text();
  assert.match(staleCursorFillHtml, /Pour history is unavailable right now/);
  assert.doesNotMatch(staleCursorFillHtml, /no longer valid/);
  const activeFillDetailHtml = await (
    await fetch(`${base}/admin/keg-room/fills/${onTapFill.id}`, { headers: getHeaders })
  ).text();
  assert.match(activeFillDetailHtml, /Featured on public card/);
  // A featured Fill's switch is on and posts "false" to turn it off.
  assert.match(activeFillDetailHtml, /name="featured" value="false"/);
  assert.match(activeFillDetailHtml, /role="switch" aria-checked="true"/);

  const kegHtml = await (await fetch(`${base}/admin/kegs`, { headers: getHeaders })).text();
  assert.match(kegHtml, /Fill history/);
  assert.match(kegHtml, /href="\/admin\/keg-room\/fills\/fill-qc">1 fill record<\/a>/);
  assert.match(kegHtml, /class="table table--wide table--library"/);
  assert.match(kegHtml, /href="\/admin\/keg-room\/kegs\/keg-qc"/);
  assert.doesNotMatch(kegHtml, /class="resource-card keg-inventory-card"/);
  const tapHtml = await (await fetch(`${base}/admin/taps`, { headers: getHeaders })).text();
  assert.match(tapHtml, /class="table table--wide table--library"/);
  assert.match(tapHtml, /class="library-cell__preview"[\s\S]*data-graphic-id=/);
  assert.match(tapHtml, /Tap 3 — QC Tap/);
  assert.match(tapHtml, /Open/);
  assert.doesNotMatch(tapHtml, /class="resource-card tap-list-card"/);
  const tapWarsResponse = await fetch(`${base}/admin/tap-wars`, { headers: getHeaders });
  assert.equal(tapWarsResponse.status, 200);
  const tapWarsHtml = await tapWarsResponse.text();
  assert.match(tapWarsHtml, /Start a Tap War/);
  // Fewer than two eligible Taps: the setup note replaces the pair and Start forms, so no
  // control shows that can't be used (#253).
  assert.match(tapWarsHtml, /Two eligible Tap assignments are needed/);
  assert.doesNotMatch(tapWarsHtml, /data-tap-wars-start|data-tap-wars-selector/);
  assert.match(tapWarsHtml, /href="\/admin\/keg-room"/);
  assert.match(tapWarsHtml, /href="\/admin\/taps"/);
  assert.doesNotMatch(tapHtml, /name="gasType"/);
  assert.doesNotMatch(tapHtml, /href="\/assets\/css\/dashboard\.css"/);
  assert.match(tapDetailHtml, /CO2 &amp; &lt;tag&gt;/);
  assert.match(tapDetailHtml, /Serving pressure \(kPa\)/);
  assert.match(tapDetailHtml, /name="gasType"/);
  assert.match(tapDetailHtml, /name="servingPressureKpa"/);
  assert.match(tapDetailHtml, /name="lineLengthMm"/);
  assert.match(tapDetailHtml, /name="lineDiameterMm"/);
  assert.match(tapDetailHtml, /name="notes"/);
  assert.match(tapDetailHtml, /class="confirm-prompt__value">Tap 3 — QC Tap</);

  async function post(path: string, values: Readonly<Record<string, string>>, csrf = CSRF_TOKEN) {
    return fetch(`${base}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form(values, csrf),
    });
  }

  // The no-JS form sets every role source; only a level or flow change asks for a fresh
  // baseline.
  const splitResponse = await post(`/admin/taps/${TAP_ID}/authority`, {
    updatedAt: tap.updatedAt,
    levelSourceId: "7e1e0000-0000-4000-8000-00000000000a",
    conditionSourceId: "7e1e0000-0000-4000-8000-00000000000c",
    flowSourceId: "",
  });
  assert.equal(splitResponse.status, 303);
  assert.equal(
    new URL(splitResponse.headers.get("location") ?? "", base).searchParams.get("notice"),
    "Telemetry sources updated.",
  );
  assert.deepEqual(telemetryAuthorityCalls.at(-1), {
    id: TAP_ID,
    input: {
      levelSourceId: "7e1e0000-0000-4000-8000-00000000000a",
      conditionSourceId: "7e1e0000-0000-4000-8000-00000000000c",
      flowSourceId: null,
    },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });
  const clearedResponse = await post(`/admin/taps/${TAP_ID}/authority`, {
    updatedAt: tap.updatedAt,
    levelSourceId: "",
    conditionSourceId: "",
    flowSourceId: "",
  });
  assert.equal(
    new URL(clearedResponse.headers.get("location") ?? "", base).searchParams.get("notice"),
    "Telemetry sources updated; a fresh baseline is required.",
  );

  const featuredResponse = await post(`/admin/fills/${onTapFill.id}/featured`, {
    featured: "false",
  });
  assert.equal(featuredResponse.status, 303);
  assert.match(
    featuredResponse.headers.get("location") ?? "",
    new RegExp(`^/admin/keg-room/fills/${onTapFill.id}\\?notice=`),
  );
  assert.deepEqual(fillFeaturedCalls.at(-1), {
    id: onTapFill.id,
    input: { featured: false },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const tapNameResponse = await post(`/admin/taps/${TAP_ID}/update`, {
    updatedAt: tap.updatedAt,
    name: "No-JS Tap Name",
  });
  assert.equal(tapNameResponse.status, 303);
  assert.match(
    tapNameResponse.headers.get("location") ?? "",
    new RegExp(`^/admin/taps/${TAP_ID}/identity\\?notice=`),
  );
  assert.deepEqual(tapAutosaveCalls.at(-1), {
    id: TAP_ID,
    updatedAt: tap.updatedAt,
    input: { name: "No-JS Tap Name" },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });
  assert.equal(tapUpdateCalls.length, 0);

  const missingFillConfirmation = await post(`/admin/fills/${FILL_ID}/delete`, {
    reason: "QC delete",
  });
  assert.equal(missingFillConfirmation.status, 303);
  assert.match(missingFillConfirmation.headers.get("location") ?? "", /error=/);
  assert.equal(fillDeleteCalls.length, 0);

  const mismatchedFillConfirmation = await post(`/admin/fills/${FILL_ID}/delete`, {
    confirmation: "Wrong visible label",
    reason: "QC delete",
  });
  assert.equal(mismatchedFillConfirmation.status, 303);
  assert.match(mismatchedFillConfirmation.headers.get("location") ?? "", /error=/);
  assert.equal(fillDeleteCalls.length, 1);

  const acceptedFillConfirmation = await post(`/admin/fills/${FILL_ID}/delete`, {
    confirmation: "Historical Lager — Keg 7 — QC Keg",
    reason: "QC delete",
  });
  assert.equal(acceptedFillConfirmation.status, 303);
  assert.match(acceptedFillConfirmation.headers.get("location") ?? "", /notice=/);

  const missingKegConfirmation = await post(`/admin/kegs/${KEG_ID}/delete`, {
    reason: "QC delete",
  });
  assert.equal(missingKegConfirmation.status, 303);
  assert.match(missingKegConfirmation.headers.get("location") ?? "", /error=/);
  assert.equal(kegDeleteCalls.length, 0);

  const mismatchedKegConfirmation = await post(`/admin/kegs/${KEG_ID}/delete`, {
    confirmation: "Wrong visible label",
    reason: "QC delete",
  });
  assert.equal(mismatchedKegConfirmation.status, 303);
  assert.match(mismatchedKegConfirmation.headers.get("location") ?? "", /error=/);
  assert.equal(kegDeleteCalls.length, 1);

  const acceptedKegConfirmation = await post(`/admin/kegs/${KEG_ID}/delete`, {
    confirmation: "Keg 7 — QC Keg",
    reason: "QC delete",
  });
  assert.equal(acceptedKegConfirmation.status, 303);
  assert.match(acceptedKegConfirmation.headers.get("location") ?? "", /notice=/);

  const presentationResponse = await post(`/admin/beverages/${LINKED_BEVERAGE_ID}/presentation`, {
    updatedAt: "2026-08-03T00:00:00.000Z",
    nameMode: "value",
    name: "Local Name",
    beverageTypeMode: "inherit",
    beverageType: "beer",
    styleMode: "clear",
    style: "ignored",
    abvMode: "value",
    abv: "6.4",
    displayColorMode: "inherit",
    displayColor: "#123456",
    descriptionMode: "value",
    description: "Local description",
  });
  assert.equal(presentationResponse.status, 303);
  assert.match(
    presentationResponse.headers.get("location") ?? "",
    new RegExp(`^/admin/beverages/${LINKED_BEVERAGE_ID}/presentation\\?notice=`),
  );
  // A form without the Fill Glass leaves its override alone.
  assert.deepEqual(presentationCalls.at(-1), {
    input: {
      name: { value: "Local Name" },
      beverageType: { inherit: true, value: null },
      style: { clear: true, value: null },
      abv: { value: 6.4 },
      displayColor: { inherit: true, value: null },
      description: { value: "Local description" },
    },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const recipeResponse = await post(`/admin/beverages/${CUSTOM_BEVERAGE_ID}/recipe`, {
    updatedAt: "2026-08-03T00:00:00.000Z",
    recipeJson: JSON.stringify(customRecipeForQc),
  });
  assert.equal(recipeResponse.status, 303);
  assert.match(
    recipeResponse.headers.get("location") ?? "",
    new RegExp(`^/admin/beverages/${CUSTOM_BEVERAGE_ID}/recipe\\?notice=`),
  );
  assert.deepEqual(recipeCalls.at(-1), {
    id: CUSTOM_BEVERAGE_ID,
    input: { recipe: customRecipeForQc },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const deleteRecipeResponse = await post(`/admin/beverages/${CUSTOM_BEVERAGE_ID}/recipe`, {
    updatedAt: "2026-08-03T00:00:00.000Z",
    recipeJson: "null",
  });
  assert.equal(deleteRecipeResponse.status, 303);
  assert.deepEqual(recipeCalls.at(-1)?.input, { recipe: null });

  const fillResponse = await post(`/admin/beverages/${LINKED_BEVERAGE_ID}/create-fill`, {
    kegId: KEG_ID,
    fillDate: "2026-08-10",
  });
  assert.equal(fillResponse.status, 303);
  assert.deepEqual(fillCalls.at(-1), {
    input: { beverageId: LINKED_BEVERAGE_ID, kegId: KEG_ID, fillDate: "2026-08-10" },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const tapUpdateResponse = await post(`/admin/taps/${TAP_ID}/update`, {
    tapNumber: "3",
    name: "QC Tap Updated",
    enabled: "true",
    gasType: "Nitrogen",
    servingPressureKpa: "83.5",
    lineLengthMm: "2000",
    lineDiameterMm: "5",
    notes: "Updated notes",
  });
  assert.equal(tapUpdateResponse.status, 303);
  assert.match(
    tapUpdateResponse.headers.get("location") ?? "",
    new RegExp(`^/admin/taps/${TAP_ID}/identity\\?notice=`),
  );
  assert.deepEqual(tapUpdateCalls.at(-1), {
    id: TAP_ID,
    input: {
      tapNumber: 3,
      name: "QC Tap Updated",
      enabled: true,
      gasType: "Nitrogen",
      servingPressureKpa: 83.5,
      lineLengthMm: 2000,
      lineDiameterMm: 5,
      notes: "Updated notes",
      acknowledgeTelemetryEndpointImpact: false,
    },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const tapAssignResponse = await post(`/admin/taps/${TAP_ID}/assign`, { fillId: FILL_ID });
  assert.equal(tapAssignResponse.status, 303);
  assert.match(
    tapAssignResponse.headers.get("location") ?? "",
    new RegExp(`^/admin/taps/${TAP_ID}/identity\\?notice=`),
  );
  assert.deepEqual(tapAssignCalls.at(-1), {
    id: TAP_ID,
    input: { fillId: FILL_ID, mystery: false },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const tapCreateResponse = await post("/admin/taps/create", {
    tapNumber: "4",
    name: "Created Tap",
    enabled: "true",
    gasType: "CO2",
    servingPressureKpa: "80",
    lineLengthMm: "1600",
    lineDiameterMm: "4",
    notes: "Created notes",
  });
  assert.equal(tapCreateResponse.status, 303);
  assert.deepEqual(tapCreateCalls.at(-1), {
    input: {
      tapNumber: 4,
      name: "Created Tap",
      enabled: true,
      gasType: "CO2",
      servingPressureKpa: 80,
      lineLengthMm: 1600,
      lineDiameterMm: 4,
      notes: "Created notes",
    },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const missingTapConfirmation = await post(`/admin/taps/${TAP_ID}/delete`, {
    reason: "QC delete",
  });
  assert.equal(missingTapConfirmation.status, 303);
  assert.match(missingTapConfirmation.headers.get("location") ?? "", /error=/);
  assert.equal(tapDeleteCalls.length, 0);

  const mismatchedTapConfirmation = await post(`/admin/taps/${TAP_ID}/delete`, {
    confirmation: "Wrong visible label",
    reason: "QC delete",
  });
  assert.equal(mismatchedTapConfirmation.status, 303);
  assert.match(mismatchedTapConfirmation.headers.get("location") ?? "", /error=/);
  assert.equal(tapDeleteCalls.length, 1);

  const acceptedTapConfirmation = await post(`/admin/taps/${TAP_ID}/delete`, {
    confirmation: "Tap 3 — QC Tap",
    reason: "QC delete",
  });
  assert.equal(acceptedTapConfirmation.status, 303);
  assert.match(acceptedTapConfirmation.headers.get("location") ?? "", /notice=/);
  assert.deepEqual(tapDeleteCalls.at(-1), {
    id: TAP_ID,
    confirmation: "Tap 3 — QC Tap",
    input: { reason: "QC delete" },
    actor: { actorType: "admin", sessionId: SESSION_ID },
  });

  const callCounts = [
    presentationCalls.length,
    fillCalls.length,
    tapAssignCalls.length,
    tapUpdateCalls.length,
    tapCreateCalls.length,
  ];
  for (const csrf of ["wrong-csrf", ""] as const) {
    for (const [path, values] of [
      [`/admin/beverages/${LINKED_BEVERAGE_ID}/presentation`, { nameMode: "inherit" }],
      [`/admin/beverages/${LINKED_BEVERAGE_ID}/create-fill`, { kegId: KEG_ID }],
      [`/admin/taps/${TAP_ID}/update`, { tapNumber: "3" }],
    ] as const) {
      const response = await post(path, values, csrf);
      assert.equal(response.status, 303, `${path} (${csrf === "" ? "missing" : "invalid"} CSRF)`);
    }
  }
  assert.deepEqual(
    [
      presentationCalls.length,
      fillCalls.length,
      tapAssignCalls.length,
      tapUpdateCalls.length,
      tapCreateCalls.length,
    ],
    callCounts,
  );
});
