import type { AdminOverview } from "../src/shared/web/admin.ts";
import type { NewTapView, TapDetailView, TapListView } from "../src/shared/web/admin-taps.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { DEFAULT_HEALTH_CONFIG } from "../src/features/health/config.ts";
import { HttpServer } from "../src/infrastructure/http/server.ts";
import { Router } from "../src/infrastructure/http/router.ts";
import { createRenderer } from "../src/infrastructure/rendering/renderer.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import { DEFAULT_DETECTOR_CONFIG } from "../src/shared/telemetry/detector-config.ts";
import { ConnectionService } from "../src/features/connectors/service.ts";
import { TastingService } from "../src/features/tasting/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { registerWebRoutes, type WebRouteDependencies } from "../src/features/web/routes.ts";
import { NO_EQUIPMENT } from "./fixtures/equipment.ts";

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
  levelPausedAt: null,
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
    validateSession(token: string) {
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
      getBottomLineSettings: () => ({
        revision: 1,
        showOnDeck: true,
        showConditioning: false,
        showColdCrashing: false,
        showFermenting: false,
      }),
    },
    brewingService: {
      getOverview: () => ({ brewing: [], readyToKeg: [] }),
      get: () => ({
        choices: { hidden: false, mystery: false, stage: null, since: null },
        revision: "shown.named.none.none",
        status: null,
        current: null,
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
      listAddableCandidates: () => [],
      getBrewfatherStatus: () => ({
        configured: true,
        apiKeyConfigured: true,
        account: {
          id: "default",
          enabled: true,
          discoveryStatuses: ["Fermenting", "Conditioning", "Completed"],
        },
        totalLinkedBeverages: 1,
        links: { refreshed: 1, waiting: 0, failed: 0, oldestRefreshAt: "2026-08-03T00:00:00.000Z" },
        totalCandidates: 0,
        lastDataUpdateAt: "2026-08-03T00:00:00.000Z",
      }),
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
    },
    maintenanceService: { uncleanedKegs: () => new Map() },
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
      listTapInputs: () => new Map(),
      listLatestReadings: () => [],
      getTapAuthority: (tapId: string) => ({
        tapId,
        level: {
          sourceId: "7e1e0000-0000-4000-8000-00000000000a",
          changedAt: "2026-08-01T00:00:00.000Z",
        },
        condition: null,
      }),
      getTapInputs: () => ({
        level: [
          {
            sourceId: "7e1e0000-0000-4000-8000-00000000000a",
            inUse: true,
            heardAt: null,
            silent: false,
          },
        ],
        condition: [],
        flow: [],
      }),
      isPourInProgress: () => false,
      getCurrentTapReading: (_tapId: string, metric: string) =>
        metric === "pressure"
          ? {
              value: 82.737088,
              measurementId: "measurement-qc",
              measuredAtMs: Date.parse("2026-08-01T00:05:00.000Z"),
              receivedAtMs: Date.parse("2026-08-01T00:05:01.000Z"),
            }
          : null,
      setTapInputs(id: unknown, input: unknown, actor: unknown) {
        telemetryAuthorityCalls.push({ id, input, actor });
        const values = input as { readonly level: readonly string[] };
        return {
          requiresFreshBaseline: values.level[0] !== "7e1e0000-0000-4000-8000-00000000000a",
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
      getAdminOverview: (id: string) => {
        const severity = id === TAP_ID ? "warning" : id === INFO_TAP_ID ? "info" : "none";
        const state = severity === "none" ? "healthy" : "degraded";
        return {
          aggregate: { state, severity },
          checks: [{ checkId: "low_keg", state, severity, reason: "low_keg_remaining" }],
        };
      },
      getEffectiveConfig: () => ({ effective: DEFAULT_HEALTH_CONFIG, override: null }),
    },
    tapWarsService: {
      getCurrentUnfinished: () => undefined,
      getPublishedResult: () => undefined,
      listCompletedHistory: () => [],
      listEligibleParticipants: () => [],
    },
    ratingsService: { forFill: () => [], forBeverage: () => [] },
    signalService: { status: () => ({}), mappedRoles: () => new Map() },
    equipmentService: NO_EQUIPMENT,
    publicTapWarsService: {
      getVisible: () => null,
    },
    liveUpdates: {
      connectPublic: () => undefined,
      connectAdmin: () => undefined,
      stats: () => ({ connected: 0 }),
      position: () => "run.0",
    },
  } as unknown as WebRouteDependencies;
  const database = openDatabase(":memory:");
  Object.assign(dependencies, {
    tastingService: new TastingService(database, () => undefined),
    connectionService: new ConnectionService({
      ...dependencies,
      readKeyService: { list: () => [] },
      maintenanceKeyService: { list: () => [] },
      database,
      outboundService: { list: () => [] },
    }),
  });

  registerWebRoutes(dependencies);
  const server = new HttpServer({
    router: dependencies.router,
    logger: createLogger({ sink: () => undefined }),
    shutdownGraceMs: 250,
  });
  context.after(async () => {
    await server.stop();
    database.close();
  });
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
    ["/admin/beverages", "Beverages"],
    ["/admin/kegs", "Kegs"],
  ] as const) {
    const response = await fetch(`${base}${path}`, { headers: getHeaders });
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, new RegExp(`<h1>${heading}</h1>`));
  }

  const overviewResponse = await fetch(`${base}/api/admin/overview`, { headers: getHeaders });
  assert.equal(overviewResponse.status, 200);
  const overview = (await overviewResponse.json()) as AdminOverview;
  assert.deepEqual(
    overview.attention.map(({ title, badge, checksLabel }) => [title, badge.label, checksLabel]),
    [
      ["Tap 3 — QC Tap", "Warning", "Low keg level"],
      ["Tap 5 — Informational QC Tap", "Needs attention", "Low keg level"],
    ],
  );
  assert.equal(
    overview.taps.find(({ title }) => title.endsWith("Retired QC Tap"))?.badge.label,
    "Retired",
  );

  const connectionsResponse = await fetch(`${base}/admin/connections`, { headers: getHeaders });
  assert.equal(connectionsResponse.status, 200);
  const connectionsHtml = await connectionsResponse.text();
  assert.match(connectionsHtml, /href="\/admin\/connections\/default">Brewfather</);
  assert.match(connectionsHtml, />QC telemetry source</);
  assert.doesNotMatch(connectionsHtml, /Disabled QC source/);
  assert.doesNotMatch(connectionsHtml, /Quick actions|Save Brewfather configuration/);
  assert.doesNotMatch(connectionsHtml, /tbk_/);

  // Removed connections are kept apart, and searching keeps the chosen filter.
  const removedResponse = await fetch(`${base}/admin/connections?q=QC&status=removed`, {
    headers: getHeaders,
  });
  const removedListHtml = await removedResponse.text();
  assert.match(removedListHtml, />Disabled QC source</);
  assert.doesNotMatch(removedListHtml, />QC telemetry source</);
  assert.match(removedListHtml, /value="removed" selected/);

  const brewfatherResponse = await fetch(`${base}/admin/connections/default`, {
    headers: getHeaders,
  });
  assert.equal(brewfatherResponse.status, 200);
  const brewfatherHtml = await brewfatherResponse.text();
  assert.match(brewfatherHtml, /Last data update</);
  assert.match(
    brewfatherHtml,
    /datetime="2026-08-03T00:00:00\.000Z">Aug 3, 2026, 12:00 AM UTC<\/time>/,
  );

  const sourceResponse = await fetch(
    `${base}/admin/connections/7e1e0000-0000-4000-8000-00000000000a`,
    { headers: getHeaders },
  );
  assert.equal(sourceResponse.status, 200);
  const sourceHtml = await sourceResponse.text();
  assert.match(sourceHtml, /<summary>Replace key<\/summary>/);
  assert.match(sourceHtml, /Remove connection/);
  assert.match(sourceHtml, />Key ID</);
  assert.match(sourceHtml, /The key ID is not the key\./);
  assert.match(
    sourceHtml,
    /POST http:\/\/127\.0\.0\.1:3000\/api\/v1\/telemetry\/taps\/\{tapNumber\}/,
  );
  assert.match(
    sourceHtml,
    /datetime="2026-08-01T00:00:00\.000Z">Aug 1, 2026, 12:00 AM UTC<\/time>/,
  );
  assert.doesNotMatch(sourceHtml, /tbk_/);

  const tokenInAttribute = (html: string, token: string): boolean =>
    new RegExp(`<[^>]*\\s[^=\\s>]+="[^"]*${token}`).test(html);
  const createdKeyResponse = await fetch(`${base}/admin/connections/new/scale`, {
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
    `${base}/admin/connections/7e1e0000-0000-4000-8000-00000000000a/rotate`,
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
    `${base}/admin/connections/7e1e0000-0000-4000-8000-00000000000d`,
    { headers: getHeaders },
  );
  assert.equal(disabledResponse.status, 200);
  const disabledHtml = await disabledResponse.text();
  assert.match(disabledHtml, /Removed\./);
  assert.doesNotMatch(disabledHtml, /Replace key/);
  assert.doesNotMatch(disabledHtml, /Remove connection/);

  const disableResponse = await fetch(
    `${base}/admin/connections/7e1e0000-0000-4000-8000-00000000000a/remove`,
    {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form({}),
    },
  );
  assert.equal(disableResponse.status, 303);
  assert.match(disableResponse.headers.get("location") ?? "", /^\/admin\/connections\?notice=/);
  assert.deepEqual(telemetryDisableCalls, [
    {
      id: "7e1e0000-0000-4000-8000-00000000000a",
      actor: { actorType: "admin", sessionId: SESSION_ID },
    },
  ]);

  const tapView = async <Tab extends TapDetailView["tab"]>(tab: Tab) => {
    const path = tab === "card" ? "" : `/${tab}`;
    const response = await fetch(`${base}/api/admin/taps/${TAP_ID}/view${path}`, {
      headers: getHeaders,
    });
    assert.equal(response.status, 200, tab);
    return (await response.json()) as Extract<TapDetailView, { tab: Tab }>;
  };
  const newTapResponse = await fetch(`${base}/api/admin/taps/views/new`, { headers: getHeaders });
  assert.equal(newTapResponse.status, 200);
  const newTap = (await newTapResponse.json()) as NewTapView;
  assert.deepEqual(Object.keys(newTap).sort(), ["suggestedNumber", "units"]);
  assert.equal(tapGetCalls.includes("new"), false);

  // #253: the Tap page is five tabs, each with only its own data. The order of the sections on
  // each page, and what waits behind a disclosure, is checked in admin-tap-pages.spec.ts.
  const tapTabs = [
    ["card", "", "Public card"],
    ["identity", "/identity", "Identity"],
    ["sensors", "/sensors", "Sensors"],
    ["maintenance", "/maintenance", "Maintenance"],
    ["history", "/history", "History"],
  ] as const;
  for (const [tab, path, label] of tapTabs) {
    const view = await tapView(tab);
    assert.equal(view.tab, tab);
    assert.equal(view.header.title, "Tap 3 — QC Tap", tab);
    assert.equal(view.tabs.items.length, 5, tab);
    assert.deepEqual(
      view.tabs.items.filter(({ current }) => current),
      [{ label, href: `/admin/taps/${TAP_ID}${path}`, current: true }],
    );
    for (const [other, field] of [
      ["card", "cardMetrics"],
      ["identity", "configuration"],
      ["sensors", "detector"],
      ["maintenance", "maintenance"],
      ["history", "history"],
    ] as const)
      assert.equal(field in view.tap, other === tab, `${tab} and ${field}`);
  }
  const { tap: identityTap } = await tapView("identity");
  const sensorsView = await tapView("sensors");
  const { tap: sensorsTap } = sensorsView;
  // Sub-tabs add the Tap to the breadcrumb, linked.
  assert.deepEqual(sensorsView.breadcrumbParents?.at(-1), {
    label: "Tap 3 — QC Tap",
    href: `/admin/taps/${TAP_ID}`,
  });
  assert.equal(identityTap.identity.updatedAt, "2026-08-01T00:00:00.000Z");
  const { telemetry } = sensorsTap;
  assert.equal(telemetry.authoritySummary, "Level: QC telemetry source · Condition and flow: none");
  assert.match(telemetry.pressureLabel, /^82\.7 kPa, measured Aug 1, 2026, 12:05 AM UTC/);
  // Every choice of every job offers the enabled source and none offers the disabled one (#225).
  assert.deepEqual(
    telemetry.jobs.map(({ choices }) => choices.map(({ name }) => name)),
    ["level", "condition", "flow"].map((job) =>
      ["", "2", "3"].map((choice) => `${job}SourceId${choice}`),
    ),
  );
  for (const { options } of telemetry.jobs) {
    assert.ok(options.some(({ id }) => id === "7e1e0000-0000-4000-8000-00000000000a"));
    assert.ok(!options.some(({ id }) => id === "7e1e0000-0000-4000-8000-00000000000d"));
  }
  unitSystem = "us";
  try {
    assert.match(
      (await tapView("sensors")).tap.telemetry.pressureLabel,
      /^12\.0 psi, measured Aug 1, 2026/,
    );
  } finally {
    unitSystem = "metric";
  }
  assert.equal(identityTap.lifecycle.firstUsedAtLabel, "Never");
  assert.equal(identityTap.identity.updatedAtLabel, "Aug 1, 2026, 12:00 AM UTC");
  assert.ok(sensorsTap.detector.groups.some(({ title }) => title === "When a pour starts"));
  const smallestDrop = sensorsTap.detector.groups
    .flatMap(({ fields }) => fields)
    .find(({ label }) => label === "Smallest drop (mL)");
  assert.equal(smallestDrop?.placeholder, "Automatic: 23.66 mL");
  assert.ok(sensorsTap.health.sections.some(({ title }) => title === "Low keg level"));
  const fillLabels = identityTap.assignableFills.map(({ label }) => label).join("\n");
  assert.match(fillLabels, /Available Ale/);
  assert.match(fillLabels, /Queued Pilsner/);

  previewAssignment = activePreviewAssignment("assignment-normal-qc");
  previewMysteryEnabled = false;
  currentPublicPreview = normalMysteryNamedPreview;
  const normalCard = JSON.stringify((await tapView("card")).tap.publicPreview);
  assert.match(normalCard, /Normal-style-only/);
  assert.match(normalCard, /normal beverage identity/);
  // The Filled Keg on tap, and its actions, are on the Identity tab.
  const { assignment } = (await tapView("identity")).tap;
  assert.equal(assignment.active?.assignedAtLabel, "Aug 2, 2026, 12:30 PM UTC");
  const assignmentLinks = assignment.actions.map(({ href }) => href);
  assert.ok(assignmentLinks.includes("/admin/keg-room/fills/fill-on-tap-qc"));
  assert.equal(assignment.active.kegId, "keg-qc");

  previewAssignment = activePreviewAssignment("assignment-mystery-qc");
  previewMysteryEnabled = true;
  currentPublicPreview = redactedMysteryPreview;
  const mysteryCard = JSON.stringify((await tapView("card")).tap);
  assert.match(mysteryCard, /Mystery Tap/);
  assert.doesNotMatch(mysteryCard, /Secret Mystery Beverage/);
  assert.doesNotMatch(mysteryCard, /normal beverage identity/);

  previewMysteryLookupThrows = true;
  currentPublicPreview = redactedMysteryPreview;
  const { tap: mysteryLookupFailure } = await tapView("card");
  assert.equal(mysteryLookupFailure.publicPreview, null);
  assert.doesNotMatch(JSON.stringify(mysteryLookupFailure), /Secret Mystery Beverage/u);
  assert.doesNotMatch(JSON.stringify(mysteryLookupFailure), /normal beverage identity/u);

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
  assert.match(kegRoomHtml, /href="\/admin\/keg-room\/fills\/new"[^>]*>Add Filled Keg<\/a>/);
  assert.match(kegRoomHtml, /href="\/admin\/keg-room\/kegs"[^>]*>Kegs<\/a>/);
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
  assert.match(physicalKegsHtml, /href="\/admin\/keg-room\/kegs\/new"[^>]*>Add Keg<\/a>/);
  assert.match(
    physicalKegsHtml,
    /href="\/admin\/keg-room\/kegs"[^>]*aria-current="page"[^>]*>Kegs<\/a>/,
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
    ["/admin/keg-room/kegs", "Kegs"],
    ["/admin/keg-room/kegs/new", "Add Keg"],
    ["/admin/keg-room/fills/new", "Add Filled Keg"],
    [`/admin/keg-room/kegs/${KEG_ID}`, "Keg 7 — QC Keg"],
    [`/admin/keg-room/fills/${FILL_ID}`, "Historical Lager — Keg 7"],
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
  assert.match(beverageHtml, /All beverages/);
  assert.match(beverageHtml, /QC Custom Beverage/);
  assert.match(beverageHtml, /In use/);
  assert.match(beverageHtml, /href="\/admin\/beverages\/beverage-qc"/);
  assert.match(beverageHtml, /href="\/admin\/beverages\/new"/);
  assert.doesNotMatch(beverageHtml, new RegExp(rawSourceSecret));

  const newBeverageHtml = await (
    await fetch(`${base}/admin/beverages/new`, { headers: getHeaders })
  ).text();
  assert.match(newBeverageHtml, /<h1>Add beverage<\/h1>/);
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
  assert.match(presentationHtml, /From recipe:<\/strong> Source Style/);
  assert.match(presentationHtml, /The recipe.{1,6}s value/);
  assert.match(presentationHtml, /Set BJCP tasting style/);
  assert.match(presentationHtml, /Your value/);
  assert.match(presentationHtml, /From recipe:<\/strong> 5\.4%/);
  // The colour shows its effective value, which follows Brewfather until overridden.
  assert.match(presentationHtml, /type="color" name="displayColor" value="#D97706"/);
  assert.match(presentationHtml, /data-colour-source[^>]*>From Brewfather</);
  assert.match(presentationHtml, /name="updatedAt"/);
  const deleteHtml = await beverageTab("/delete");
  assert.match(deleteHtml, /name="confirmationName"/);
  for (const detailHtml of [infoHtml, presentationHtml, deleteHtml]) {
    assert.match(detailHtml, /&lt;script&gt;/);
    assert.equal(detailHtml.toLowerCase().includes("<script>"), false);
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
  assert.match(kegHtml, /data-label="History"/);
  assert.match(kegHtml, /href="\/admin\/keg-room\/fills\/fill-qc">Filled once<\/a>/);
  assert.match(kegHtml, /class="table table--wide table--library"/);
  assert.match(kegHtml, /href="\/admin\/keg-room\/kegs\/keg-qc"/);
  assert.doesNotMatch(kegHtml, /class="resource-card keg-inventory-card"/);
  const tapsResponse = await fetch(`${base}/api/admin/taps/views/list`, { headers: getHeaders });
  const listedTap = ((await tapsResponse.json()) as TapListView).taps.find(
    ({ id }) => id === TAP_ID,
  );
  assert.deepEqual([listedTap?.tapNumber, listedTap?.name], [3, "QC Tap"]);
  assert.ok(listedTap?.vessel);
  assert.equal("gasType" in listedTap, false);
  const tapWarsResponse = await fetch(`${base}/admin/tap-wars`, { headers: getHeaders });
  assert.equal(tapWarsResponse.status, 200);
  const tapWarsHtml = await tapWarsResponse.text();
  assert.match(tapWarsHtml, /Start a Tap War/);
  // Fewer than two eligible Taps: the setup note replaces the pair and Start forms, so no
  // control shows that can't be used (#253).
  assert.match(tapWarsHtml, /You need two Taps with a Filled Keg/);
  assert.doesNotMatch(tapWarsHtml, /data-tap-wars-start|data-tap-wars-selector/);
  assert.match(tapWarsHtml, /href="\/admin\/keg-room"/);
  assert.match(tapWarsHtml, /href="\/admin\/taps"/);
  // Text stays text in JSON; the browser never reads it as markup.
  assert.equal(identityTap.configuration.gasType, "CO2 & <tag>");
  assert.equal(identityTap.configuration.units.pressure, "kPa");
  assert.equal(identityTap.identity.confirmationLabel, "Tap 3 — QC Tap");

  async function post(path: string, values: Readonly<Record<string, string>>, csrf = CSRF_TOKEN) {
    return fetch(`${base}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form(values, csrf),
    });
  }

  // The no-JS form sets every role source; only a level or flow change asks for a fresh
  // starting level.
  const splitResponse = await post(`/admin/taps/${TAP_ID}/authority`, {
    updatedAt: tap.updatedAt,
    levelSourceId: "7e1e0000-0000-4000-8000-00000000000a",
    conditionSourceId: "7e1e0000-0000-4000-8000-00000000000c",
    flowSourceId: "",
  });
  assert.equal(splitResponse.status, 303);
  assert.equal(
    new URL(splitResponse.headers.get("location") ?? "", base).searchParams.get("notice"),
    "Sources saved.",
  );
  assert.deepEqual(telemetryAuthorityCalls.at(-1), {
    id: TAP_ID,
    input: {
      level: ["7e1e0000-0000-4000-8000-00000000000a"],
      condition: ["7e1e0000-0000-4000-8000-00000000000c"],
      flow: [],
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
    "Sources saved. The next steady reading sets the new level.",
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
    units: "metric",
    tapNumber: "3",
    name: "QC Tap Updated",
    enabled: "true",
    gasType: "Nitrogen",
    servingPressureKpa: "83.5",
    lineLengthMm: "2",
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
    units: "metric",
    tapNumber: "4",
    name: "Created Tap",
    enabled: "true",
    gasType: "CO2",
    servingPressureKpa: "80",
    lineLengthMm: "1.6",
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
