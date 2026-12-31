import assert from "node:assert/strict";
import test from "node:test";

import { ApplicationError } from "../src/shared/errors.ts";
import { createLogger, type Logger } from "../src/infrastructure/logging.ts";
import { PublicStoryService } from "../src/features/story/service.ts";
import type { PublicStoryServiceDependencies } from "../src/features/story/service.ts";
import type { AdminTapView, TapAssignmentMysteryConfig } from "../src/features/taps/types.ts";

import { sanitizeRecipeSnapshot } from "../src/features/beverages/brewfather/sanitizer.ts";
import type { BeverageType } from "../src/shared/beverages/types.ts";
import type {
  BrewfatherPresentationOverrides,
  EffectiveBeveragePresentation,
} from "../src/features/beverages/types.ts";
import { batchFixture } from "./fixtures/flavor/corpus.ts";
import { createRenderer } from "../src/infrastructure/rendering/renderer.ts";
import { displayThemeColors } from "../src/features/display/palette.ts";
import { storyLabels } from "../src/features/web/public-routes.ts";
import { TASTING_AXES } from "../src/shared/story/flavor/recipe-flavor.ts";
import { hasFlavorProfileContent } from "../src/shared/story/profile.ts";
import type { BeverageDetailResult } from "../src/features/beverages/service.ts";
import type { PublicStoryView } from "../src/shared/story/types.ts";
import { temperature, volume } from "../src/features/web/admin/presentation.ts";
import { recipeAmount, recipeMass, recipeNumber } from "../src/shared/web/recipe-presentation.ts";

const TAP_ID = "00000000-0000-4000-8000-000000000077";
const BEVERAGE_ID = "00000000-0000-4000-8000-000000000078";
const FILL_ID = "00000000-0000-4000-8000-000000000079";
const ASSIGNMENT_ID = "secret-assignment-id";
const REPLACEMENT_ASSIGNMENT_ID = "replacement-assignment-id";
const REPLACEMENT_BEVERAGE_ID = "replacement-beverage-id";
const REPLACEMENT_SENTINEL = "REPLACEMENT_SENTINEL";
const SOURCE_ID = "secret-source-recipe-id";
const FINGERPRINT = "secret-recipe-fingerprint";

const defaultMystery: TapAssignmentMysteryConfig = {
  enabled: false,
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

function mystery(overrides: Partial<TapAssignmentMysteryConfig>): TapAssignmentMysteryConfig {
  return { ...defaultMystery, ...overrides };
}

interface TapCardMetricSettings {
  readonly showAbv: boolean;
  readonly showIbu: boolean;
  readonly showOg: boolean;
  readonly showFg: boolean;
  readonly showSrm: boolean;
}

function fixture(
  options: {
    readonly tapCardMetricSettings?: TapCardMetricSettings;
    readonly displaySettingsFailure?: boolean;
    readonly detectorFailure?: Error;
    readonly healthFailure?: Error;
    readonly logger?: Logger;
    readonly now?: Date;
    readonly flavorBatch?: Record<string, unknown>;
    readonly recipeKind?: "detached" | "scalar";
    readonly presentationPatch?: Partial<EffectiveBeveragePresentation>;
    readonly overrideFlags?: Partial<BrewfatherPresentationOverrides>;
  } = {},
) {
  let healthOverviewReads = 0;
  let currentNow = options.now;
  let tap: AdminTapView = {
    id: TAP_ID,
    tapNumber: 7,
    name: "Secret Tap Name",
    enabled: true,
    isRetired: false,
    isOccupied: true,
    firstUsedAt: "2026-08-01T00:00:00.000Z",
    levelPausedAt: null,
    retiredAt: null,
    gasType: null,
    servingPressureKpa: null,
    lineLengthMm: null,
    lineDiameterMm: null,
    notes: null,
    activeAssignment: {
      id: ASSIGNMENT_ID,
      fillId: FILL_ID,
      beverageId: BEVERAGE_ID,
      beverageName: "Secret Beverage Name",
      beverageType: "beer",
      beverageStyle: "Secret Style",
      beverageAbv: 6.4,
      kegId: "secret-keg-id",
      kegNumber: 7,
      kegLabel: "Secret Keg",
      assignedAt: "2026-08-02T00:00:00.000Z",
    },
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
  };
  let assignmentMystery = defaultMystery;
  const fillDate = "2026-08-02";
  let forecast: { readonly daysRemaining: number | null; readonly isNew: boolean } = {
    daysRemaining: 4,
    isNew: false,
  };
  let featured = false;
  let lowKeg: { readonly state: string; readonly severity: string } | null = null;
  let reading: {
    readonly waiting: boolean;
    readonly volumeMl: number | null;
    readonly staleMs: number | null;
    readonly pouring?: boolean;
  } = { waiting: false, volumeMl: 12000, staleMs: null };
  let getAssignmentMysteryCalls = 0;
  let getBeverageCalls = 0;
  let getRecipeSnapshotsCalls = 0;

  const customRecipe = {
    id: "secret-custom-recipe-id",
    beverageId: BEVERAGE_ID,
    notes: "Secret recipe notes",
    ingredients: [
      {
        id: "secret-custom-ingredient-id",
        recipeId: "secret-custom-recipe-id",
        sortOrder: 0,
        name: "Pale Malt",
        amount: 5,
        unit: "kg",
        note: null,
      },
    ],
    steps: [
      {
        id: "secret-custom-step-id",
        recipeId: "secret-custom-recipe-id",
        sortOrder: 0,
        name: "Mash",
        temperatureC: 67,
        timeMinutes: 60,
        note: null,
      },
    ],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
  };
  const sourceSnapshots = Array.from({ length: 6 }, (_, index) => ({
    id: `secret-snapshot-${index}`,
    beverageId: BEVERAGE_ID,
    accountId: "secret-account-id",
    sourceBatchId: "secret-source-batch-id",
    sourceRecipeId: SOURCE_ID,
    state: index === 0 ? "linked_current" : index === 1 ? "detached" : "superseded",
    version: 6 - index,
    recipeJson: JSON.stringify({
      id: SOURCE_ID,
      name: `Source recipe ${index}`,
      ingredients: [{ name: "Cascade", amount: 30, unit: "g" }],
      ibu: 42,
    }),
    recipeFingerprint: FINGERPRINT,
    createdAt: `2026-08-0${index + 1}T00:00:00.000Z`,
  }));
  if (options.flavorBatch) {
    const snapshot = sanitizeRecipeSnapshot(options.flavorBatch.recipe, options.flavorBatch, {
      format: "brewfather-export-v3",
    });
    assert.ok(snapshot);
    sourceSnapshots[0]!.recipeJson = snapshot.recipeJson;
  }
  if (options.recipeKind === "detached") {
    sourceSnapshots[0]!.state = "detached";
  }
  if (options.recipeKind === "scalar") sourceSnapshots.length = 0;
  const beverageDetail = {
    beverage: {
      id: BEVERAGE_ID,
      ownershipType: options.flavorBatch ? "brewfather" : "custom",
      createdAt: "2026-08-01",
      updatedAt: "2026-08-02",
    },
    effectivePresentation: {
      name: "Secret Beverage Name",
      beverageType: "beer",
      style: "Secret Style",
      abv: 6.4,
      ibu: 42,
      og: 1.064,
      fg: 1.012,
      srm: 18,
      displayColor: null,
      description: "Secret Description",
      fillGlass: null,
      manualDensityOverride: null,
      ...options.presentationPatch,
    },
    density: { source: "fg_derived", value: 1.01 },
    customRecipe: options.flavorBatch || options.recipeKind ? undefined : customRecipe,
    recipeSnapshot: sourceSnapshots[0],
    presentationOverrides: options.overrideFlags,
    sensoryOverrides: {
      beverageId: BEVERAGE_ID,
      bitterness: 1.25,
      sweetness: null,
      body: null,
      roast: null,
      tartness: null,
      alcohol: null,
      updatedAt: "2026-08-02T00:00:00.000Z",
    },
  };

  const dependencies = {
    tapService: {
      listTaps: () => [tap],
      getDisplayOrder: () => ({ tapIds: [tap.id], isCustom: false }),
      getTap: (id: unknown) => {
        if (id === TAP_ID) return tap;
        throw new ApplicationError({
          category: "validation",
          code: "tap.invalid_id",
          clientMessage: "Tap id is invalid.",
        });
      },
      getAssignmentMystery: () => {
        getAssignmentMysteryCalls += 1;
        return assignmentMystery;
      },
    },
    beverageService: {
      getBeverage: (beverageId: string) => {
        getBeverageCalls += 1;
        if (beverageId === REPLACEMENT_BEVERAGE_ID) {
          return {
            ...beverageDetail,
            beverage: { ...beverageDetail.beverage, id: REPLACEMENT_BEVERAGE_ID },
            effectivePresentation: {
              ...beverageDetail.effectivePresentation,
              name: REPLACEMENT_SENTINEL,
            },
          };
        }
        return beverageDetail;
      },
      getRecipeSnapshots: () => {
        getRecipeSnapshotsCalls += 1;
        return sourceSnapshots;
      },
    },
    fillService: {
      getFill: () => ({
        id: FILL_ID,
        beverageId: BEVERAGE_ID,
        kegId: "secret-keg-id",
        beverageName: "Secret Beverage Name",
        beverageType: "beer",
        beverageStyle: "Secret Style",
        beverageAbv: 6.4,
        kegNumber: 7,
        kegLabel: "Secret Keg",
        fillDate,
        state: "on_tap",
        onDeckOrder: null,
        endedAt: null,
        endReason: null,
        createdAt: "2026-08-02T00:00:00.000Z",
        updatedAt: "2026-08-02T00:00:00.000Z",
        featured,
      }),
    },
    detectorService: {
      diagnostics: () => {
        if (options.detectorFailure !== undefined) throw options.detectorFailure;
        return {
          tapId: TAP_ID,
          pouring: reading.pouring === true,
          epoch: {
            id: "secret-epoch-id",
            sourceId: "secret-detector-source-id",
            fillId: FILL_ID,
            assignmentId: ASSIGNMENT_ID,
            kegId: "secret-keg-id",
            startedAt: "2026-08-02T00:00:00.000Z",
            configVersion: "secret-config-version",
            arbitrationGroupId: null,
            snapshots: {
              capacityMl: 19000,
              tareG: 4000,
              densityGPerMl: 1,
              densitySource: "fallback",
              normalizationVersion: 1,
              detectorConfig: { secret: "private config" },
            },
          },
          detector: { phase: "waiting_for_measurement", waitingForMeasurement: reading.waiting },
          measurement: {
            id: "secret-measurement-id",
            measuredAt: "2026-08-03T00:00:00.000Z",
            canonical: { kind: "mass", value: 12000, temperatureC: 4.5 },
            interpretedVolumeMl: 12000,
            stabilizedVolumeMl: 12000,
            publicVolumeMl: reading.volumeMl,
            diagnosticCode: null,
          },
        };
      },
    },
    forecastService: {
      getPublicForecastSummary: () => ({
        status: "available",
        reason: "sufficient_fill_history",
        ...forecast,
        servingsRemaining: 33,
        servingSizeMl: 354.88,
      }),
      getPourHistory: () => ({
        pours: [
          ...Array.from({ length: 55 }, (_, index) => ({
            pourId: `secret-pour-${index}`,
            fillId: FILL_ID,
            tapId: TAP_ID,
            assignmentId: ASSIGNMENT_ID,
            epochId: "secret-epoch-id",
            canonicalVolumeMl: 300 + index,
            startedAt: "2026-08-03T00:00:00.000Z",
            completedAt: "2026-08-03T00:01:00.000Z",
          })),
          {
            pourId: "foreign-pour",
            fillId: "foreign-fill-id",
            tapId: "foreign-tap-id",
            assignmentId: "foreign-assignment-id",
            epochId: "foreign-epoch-id",
            canonicalVolumeMl: 9999,
            startedAt: "2026-08-03T00:00:00.000Z",
            completedAt: "2026-08-03T00:01:00.000Z",
          },
        ],
        nextCursor: "secret-cursor",
      }),
    },
    healthService: {
      servingTemperatureC: () => 4.5,
      readingFreshnessMs: () => 300_000,
      getLineCleaning: () => ({ cleanedAt: null, dueAt: null }),
      staleReadingAgeMs: () => reading.staleMs,
      getAdminOverview: () => {
        healthOverviewReads += 1;
        if (options.healthFailure !== undefined) throw options.healthFailure;
        return {
          aggregate: { state: "healthy", severity: "none" },
          checks:
            lowKeg === null
              ? []
              : [{ checkId: "low_keg", state: lowKeg.state, severity: lowKeg.severity }],
        };
      },
    },
    now: currentNow === undefined ? undefined : () => currentNow!,
    logger: options.logger,
    ...(options.tapCardMetricSettings === undefined && options.displaySettingsFailure !== true
      ? {}
      : {
          displayService: {
            getEffectiveTapCardSettings: () => {
              if (options.displaySettingsFailure === true) throw new Error("display unavailable");
              return {
                tapId: TAP_ID,
                settings: {
                  ...options.tapCardMetricSettings!,
                  remainingMode: "percent",
                },
                override: null,
              };
            },
          },
        }),
  } as unknown as PublicStoryServiceDependencies;

  const service = new PublicStoryService(dependencies);
  return {
    service,
    beverageDetail: beverageDetail as unknown as BeverageDetailResult,
    setMystery: (value: TapAssignmentMysteryConfig) => {
      assignmentMystery = value;
    },
    setTap: (value: Partial<AdminTapView>) => {
      tap = { ...tap, ...value };
    },
    setForecast: (value: typeof forecast) => {
      forecast = value;
    },
    setFeatured: (value: boolean) => {
      featured = value;
    },
    healthOverviewReads: () => healthOverviewReads,
    setLowKeg: (state: string, severity: string) => {
      lowKeg = { state, severity };
    },
    setReading: (value: Partial<typeof reading>) => {
      reading = { waiting: false, volumeMl: 12000, staleMs: null, ...value };
    },
    setNow: (value: Date) => {
      currentNow = value;
    },
    getRecipeSnapshotsCalls: () => getRecipeSnapshotsCalls,
    getAssignmentMysteryCalls: () => getAssignmentMysteryCalls,
    getBeverageCalls: () => getBeverageCalls,
  };
}

void test("public Story projection keeps normal fields and redacts internal IDs", () => {
  const { service, getRecipeSnapshotsCalls } = fixture();
  const card = service.getCard(TAP_ID);
  assert.ok(card);
  assert.equal(card.title, "Secret Beverage Name");
  assert.equal(card.tapName, "Secret Tap Name");
  assert.equal(card.beverageName, "Secret Beverage Name");
  assert.equal(card.abv, 6.4);
  assert.equal(card.storyPath, `/taps/${encodeURIComponent(TAP_ID)}/story`);
  assert.equal(card.graphicId, "pint_glass");
  assert.equal(card.graphic?.token, "vessel/pint-glass");
  assert.deepEqual(
    card.metrics.map((metric) => metric.key),
    ["abv", "ibu", "og", "fg"],
  );

  const story = service.getStory(TAP_ID);
  assert.ok(story);
  assert.equal(story.presentation.beverageName, "Secret Beverage Name");
  assert.equal(story.presentation.style, "Secret Style");
  assert.equal(story.currentFill.fillDate, "2026-08-02");
  assert.equal(story.currentFill.assignedAt, "2026-08-02T00:00:00.000Z");
  assert.equal(story.recipes?.custom?.kind, "custom");
  assert.equal(story.recipes?.sources.length, 5);
  assert.equal(story.history?.length, 50);
  assert.equal(getRecipeSnapshotsCalls(), 1);

  const serialized = JSON.stringify({ card, story });
  for (const forbidden of [
    ASSIGNMENT_ID,
    SOURCE_ID,
    FINGERPRINT,
    "secret-custom-recipe-id",
    "secret-detector-source-id",
    "secret-cursor",
    "foreign-fill-id",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

void test("public card badges derive actionable low, new, and featured in canonical order", () => {
  const { service, setForecast, setFeatured, setLowKeg } = fixture();

  setLowKeg("degraded", "none");
  setForecast({ daysRemaining: null, isNew: true });
  assert.deepEqual(service.getCard(TAP_ID)?.badges, ["new"]);

  setLowKeg("active", "none");
  setFeatured(true);
  assert.deepEqual(service.getCard(TAP_ID)?.badges, ["low", "new", "featured"]);

  setLowKeg("healthy", "warning");
  assert.deepEqual(service.getCard(TAP_ID)?.badges, ["low", "new", "featured"]);

  setLowKeg("degraded", "none");
  setForecast({ daysRemaining: null, isNew: false });
  assert.deepEqual(service.getCard(TAP_ID)?.badges, ["featured"]);
});

void test("a card and its Story say how long the keg lasts, or that it is new", () => {
  const { service, setForecast, setTap } = fixture();
  const estimate = () => {
    const words = service.getCard(TAP_ID)?.estimate;
    assert.equal(service.getStory(TAP_ID)?.currentFill.estimate, words);
    return words;
  };
  assert.equal(estimate(), "About 4 days");
  setForecast({ daysRemaining: 20.8, isNew: false });
  assert.equal(estimate(), "About 3 weeks");
  setForecast({ daysRemaining: null, isNew: true });
  assert.equal(estimate(), "New!");
  setForecast({ daysRemaining: null, isNew: false });
  assert.equal(estimate(), null);
  setTap({ activeAssignment: null });
  assert.equal(service.getCard(TAP_ID)?.estimate, null);
});

/** Which of these numbers the public JSON has, wherever it puts them. */
function numbersShown(service: PublicStoryService) {
  const card = service.getCard(TAP_ID)!;
  const story = service.getStory(TAP_ID)!;
  const onCard = card.metrics.map(({ key }) => key).filter((key) => key !== "abv");
  const { presentation, recipes } = story;
  for (const values of [
    presentation,
    ...(recipes
      ? [recipes.sources[0]!.sheet!.summary, recipes.sources[0]!.sheet!.measurements]
      : []),
  ])
    for (const key of ["ibu", "og", "fg"] as const)
      if (key in values)
        assert.equal(
          (values as unknown as Record<string, number | null>)[key] !== null,
          (onCard as readonly string[]).includes(key),
          key,
        );
  return onCard;
}

void test("guests see only the numbers that say something about the kind of drink", () => {
  const expected = {
    beer: ["ibu", "og", "fg"],
    other: ["ibu", "og", "fg"],
    cider: ["og", "fg"],
    mead: ["og", "fg"],
    seltzer: ["og", "fg"],
    kombucha: ["og", "fg"],
    soda: [],
    water: [],
    cocktail: [],
    coffee: [],
  } satisfies Record<BeverageType, readonly string[]>;
  for (const [beverageType, numbers] of Object.entries(expected)) {
    const { service, setMystery } = fixture({
      flavorBatch: batchFixture("B011"),
      presentationPatch: { beverageType: beverageType as BeverageType },
    });
    assert.deepEqual(numbersShown(service), numbers, beverageType);
    assert.equal(service.getCard(TAP_ID)?.abv, 6.4);
    // Mystery can hide more, but not bring a number back.
    setMystery(
      mystery({
        enabled: true,
        revealIbu: true,
        revealOg: true,
        revealFg: true,
        revealRecipe: true,
      }),
    );
    assert.deepEqual(numbersShown(service), numbers, `Mystery ${beverageType}`);
  }
});

void test("a card has one status message, and only when guests need one", () => {
  const { service, setReading, setTap } = fixture();
  const status = () => {
    const card = service.getCard(TAP_ID)?.statusMessage;
    if (card !== "Nothing on this Tap")
      assert.equal(service.getStory(TAP_ID)?.currentFill.statusMessage, card);
    return card;
  };
  assert.equal(status(), null);

  setReading({ waiting: true });
  assert.equal(status(), "Waiting for measurement");
  setReading({ volumeMl: null });
  assert.equal(status(), "Measurement unavailable");

  const minute = 60_000;
  for (const [staleMs, label] of [
    [10_000, "Last reading under a minute ago"],
    [minute, "Last reading 1 minute ago"],
    [59 * minute, "Last reading 59 minutes ago"],
    [60 * minute, "Last reading 1 hour ago"],
    [5 * 60 * minute + 59 * minute, "Last reading 5 hours ago"],
    [24 * 60 * minute, "Last reading 1 day ago"],
    [75 * 60 * minute, "Last reading 3 days ago"],
  ] as const) {
    setReading({ staleMs });
    assert.equal(status(), label);
  }
  // The level and the numbers in the public JSON stay; the page leaves out the forecast.
  const old = service.getCard(TAP_ID);
  assert.equal(old?.fillPercent, 63.2);
  assert.equal(old?.servingsRemaining, 33);
  assert.equal(old?.daysRemaining, 4);

  setReading({});
  assert.equal(status(), null);

  setTap({ activeAssignment: null });
  const empty = service.getCard(TAP_ID);
  assert.equal(empty?.statusMessage, "Nothing on this Tap");
  assert.equal(empty?.title, "Empty Tap");
});

void test("a pour shows on the public card, and a Mystery Tap's says nothing else", () => {
  const { service, setReading, setMystery, setTap } = fixture();
  assert.equal(service.getCard(TAP_ID)?.pouring, false);
  setMystery(mystery({ enabled: true }));
  const { pouring, ...before } = service.getCard(TAP_ID)!;
  assert.equal(pouring, false);
  setReading({ pouring: true });
  assert.deepEqual(service.getCard(TAP_ID), { ...before, pouring: true });
  setTap({ activeAssignment: null });
  assert.equal(service.getCard(TAP_ID)?.pouring, false);
});

void test("each Tap card and Story reads health once (#228)", () => {
  const { service, healthOverviewReads, setLowKeg } = fixture();
  setLowKeg("active", "warning");
  const card = service.getCard(TAP_ID);
  assert.equal(card?.health, "healthy");
  assert.deepEqual(card?.badges, ["low"]);
  assert.equal(healthOverviewReads(), 1);
  assert.equal(service.listCards().length, 1);
  assert.equal(healthOverviewReads(), 2);
  assert.ok(service.getStory(TAP_ID));
  assert.equal(healthOverviewReads(), 3);
});

void test("a failed health read degrades a card once and keeps it (#228)", () => {
  const { records, logger } = capturedLogger();
  const { service, setLowKeg } = fixture({
    healthFailure: new Error("health unavailable"),
    logger,
    now: new Date("2026-08-03T12:00:00.000Z"),
  });
  setLowKeg("active", "warning");
  const card = service.getCard(TAP_ID);
  assert.equal(card?.title, "Secret Beverage Name");
  assert.equal(card?.health, "unknown");
  assert.ok(!card?.badges.includes("low"));
  assert.deepEqual(
    records().map((record) => record.context.operation),
    ["story.health"],
  );
});

void test("Mystery suppresses New until history is revealed while Featured remains visible", () => {
  const { service, setForecast, setFeatured, setMystery } = fixture();
  setForecast({ daysRemaining: null, isNew: true });
  setFeatured(true);
  setMystery(mystery({ enabled: true }));
  assert.deepEqual(service.getCard(TAP_ID)?.badges, ["featured"]);
  assert.equal(service.getCard(TAP_ID)?.estimate, null);

  setMystery(mystery({ enabled: true, revealHistory: true }));
  assert.deepEqual(service.getCard(TAP_ID)?.badges, ["new", "featured"]);
  assert.equal(service.getCard(TAP_ID)?.estimate, "New!");

  // How long it lasts was never hidden.
  setMystery(mystery({ enabled: true }));
  setForecast({ daysRemaining: 4, isNew: false });
  assert.equal(service.getCard(TAP_ID)?.estimate, "About 4 days");
});

void test("unassigned public cards always have no badges", () => {
  const { service, setForecast, setFeatured, setTap } = fixture();
  setForecast({ daysRemaining: null, isNew: true });
  setFeatured(true);
  setTap({ activeAssignment: null, isOccupied: false });
  assert.deepEqual(service.getCard(TAP_ID)?.badges, []);
});

void test("Mystery defaults are safe across card, legacy, Story, and accessibility", () => {
  const { service, setMystery } = fixture();
  setMystery(mystery({ enabled: true }));

  const card = service.getCard(TAP_ID);
  assert.ok(card);
  assert.equal(card.title, "Mystery Tap");
  assert.equal(card.tapName, null);
  assert.equal(card.abv, null);
  assert.equal(card.beverageName, null);
  assert.deepEqual(card.metrics, []);
  assert.equal(card.fillId, null);
  assert.equal(card.accessibleLabel, "Tap 7, Mystery Tap");
  assert.equal(card.storyPath, `/taps/${encodeURIComponent(TAP_ID)}/story`);
  assert.equal(card.remainingVolumeMl, 12000);
  assert.equal(card.fillPercent, 63.2);

  const legacy = service.listLegacyTaps()[0];
  assert.ok(legacy);
  assert.equal(legacy.name, null);
  assert.deepEqual(legacy.activeFill, {
    fillId: null,
    beverageName: null,
    beverageType: null,
    beverageStyle: null,
    beverageAbv: null,
  });

  const story = service.getStory(TAP_ID);
  assert.ok(story);
  assert.equal(story.title, "Mystery Tap");
  assert.equal(story.accessibleLabel, "Tap 7, Mystery Tap");
  assert.equal(story.presentation.beverageName, null);
  assert.equal(story.presentation.beverageType, null);
  assert.equal(story.presentation.style, null);
  assert.equal(story.presentation.description, null);
  assert.equal(story.sensory, null);
  assert.equal(story.flavor, null);
  assert.equal(story.recipes, null);
  assert.equal(story.history, null);
  assert.equal(story.currentFill.fillDate, null);
  assert.equal(story.currentFill.assignedAt, null);
  const serialized = JSON.stringify({ card, legacy, story });
  for (const forbidden of [
    "Secret Tap Name",
    "Secret Beverage Name",
    "Secret Style",
    "Secret Description",
    ASSIGNMENT_ID,
    SOURCE_ID,
    FINGERPRINT,
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

void test("Tap metric preferences intersect with Mystery redaction and fail closed", () => {
  const configured = fixture({
    tapCardMetricSettings: {
      showAbv: false,
      showIbu: true,
      showOg: false,
      showFg: false,
      showSrm: false,
    },
  });
  assert.deepEqual(configured.service.getCard(TAP_ID)?.metrics, [
    { key: "ibu", label: "IBU", value: "42" },
  ]);

  configured.setMystery(mystery({ enabled: true }));
  assert.equal(configured.service.getCard(TAP_ID)?.abv, null);
  assert.deepEqual(configured.service.getCard(TAP_ID)?.metrics, []);
  configured.setMystery(mystery({ enabled: true, revealAbv: true }));
  assert.equal(configured.service.getCard(TAP_ID)?.abv, 6.4);
  configured.setMystery(mystery({ enabled: true, revealIbu: true }));
  assert.deepEqual(configured.service.getCard(TAP_ID)?.metrics, [
    { key: "ibu", label: "IBU", value: "42" },
  ]);

  const failed = fixture({ displaySettingsFailure: true });
  assert.deepEqual(failed.service.getCard(TAP_ID)?.metrics, []);
});

function capturedLogger() {
  const lines: string[] = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const records = () =>
    lines.map(
      (line) =>
        JSON.parse(line) as { level: string; message: string; context: Record<string, unknown> },
    );
  return { lines, logger, records };
}

void test("degraded public projections warn once per operation and tap per interval", () => {
  const SENSITIVE = "secret-exception-text /data/tapboard.sqlite3";
  const { lines, logger, records } = capturedLogger();
  const start = new Date("2026-08-03T12:00:00.000Z");
  const { service, setNow } = fixture({
    detectorFailure: new Error(SENSITIVE),
    logger,
    now: start,
  });

  const card = service.getCard(TAP_ID);
  assert.ok(card);
  assert.equal(card.title, "Secret Beverage Name");
  assert.equal(card.waitingForMeasurement, true);
  assert.equal(card.remainingVolumeMl, null);
  assert.ok(service.getStory(TAP_ID));
  assert.equal(service.listCards().length, 1);

  assert.deepEqual(
    records().map(({ level, message, context }) => ({ level, message, context })),
    [
      {
        level: "warn",
        message: "Public story projection degraded",
        context: {
          operation: "story.detector_diagnostics",
          tapId: TAP_ID,
          code: "internal.unexpected",
          category: "internal",
        },
      },
    ],
  );
  for (const line of lines) assert.ok(!line.includes("secret-exception-text"));

  setNow(new Date(start.getTime() + 15 * 60_000 - 1));
  service.getCard(TAP_ID);
  assert.equal(lines.length, 1);

  setNow(new Date(start.getTime() + 15 * 60_000));
  service.getCard(TAP_ID);
  assert.equal(lines.length, 2);
});

void test("degraded projection warnings carry application error codes per operation", () => {
  const { records, logger } = capturedLogger();
  const { service } = fixture({
    detectorFailure: new ApplicationError({
      category: "unavailable",
      code: "detector.unavailable",
      clientMessage: "secret-client-message",
    }),
    displaySettingsFailure: true,
    logger,
    now: new Date("2026-08-03T12:00:00.000Z"),
  });

  assert.deepEqual(service.getCard(TAP_ID)?.metrics, []);
  assert.deepEqual(
    records().map((record) => [record.level, record.context]),
    [
      [
        "warn",
        {
          operation: "story.detector_diagnostics",
          tapId: TAP_ID,
          code: "detector.unavailable",
          category: "unavailable",
        },
      ],
      [
        "warn",
        {
          operation: "story.display_settings",
          tapId: TAP_ID,
          code: "internal.unexpected",
          category: "internal",
        },
      ],
    ],
  );
  assert.ok(!JSON.stringify(records()).includes("secret-client-message"));
});

void test("a throwing logger never changes the degraded public projection", () => {
  const fail = () => {
    throw new Error("logger down");
  };
  const { service } = fixture({
    detectorFailure: new Error("detector down"),
    logger: { debug: fail, info: fail, warn: fail, error: fail },
  });
  const card = service.getCard(TAP_ID);
  assert.ok(card);
  assert.equal(card.waitingForMeasurement, true);
});

void test("exact disabled assignment titles stay safe while cards remain unavailable", () => {
  const { service, setMystery, setTap, getBeverageCalls } = fixture();
  setTap({ enabled: false });
  assert.equal(service.getCard(TAP_ID), undefined);

  setMystery(mystery({ enabled: true }));
  assert.equal(service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID), "Mystery Tap");
  assert.equal(getBeverageCalls(), 0);
  setMystery(defaultMystery);
  assert.equal(service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID), "Secret Beverage Name");
  assert.equal(getBeverageCalls(), 1);
});

void test("title resolution rejects assignment mismatches before reading Mystery or Beverage", () => {
  const { service, setTap, getAssignmentMysteryCalls, getBeverageCalls } = fixture();
  setTap({
    activeAssignment: {
      id: REPLACEMENT_ASSIGNMENT_ID,
      fillId: "replacement-fill-id",
      beverageId: REPLACEMENT_BEVERAGE_ID,
      beverageName: REPLACEMENT_SENTINEL,
      beverageType: "beer",
      beverageStyle: null,
      beverageAbv: null,
      kegId: "replacement-keg-id",
      kegNumber: 8,
      kegLabel: null,
      assignedAt: "2026-08-03T00:00:00.000Z",
    },
  });

  const title = service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID);
  assert.equal(title, undefined);
  assert.notEqual(title, REPLACEMENT_SENTINEL);
  assert.equal(getAssignmentMysteryCalls(), 0);
  assert.equal(getBeverageCalls(), 0);
});

void test("a Mystery setting that can't be read hides everything", () => {
  const { service, setMystery } = fixture();
  setMystery(mystery({ enabled: true }));
  const hidden = {
    card: service.getCard(TAP_ID),
    story: service.getStory(TAP_ID),
    title: service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID),
    sent: service.getTapState(TAP_ID),
  };
  for (const unreadable of [
    undefined,
    null,
    {},
    "yes",
    { enabled: 0 },
    { enabled: "false" },
    { enabled: null, revealStyle: "true", revealAbv: 1 },
    { mystery: false, style: true, reveal: { style: true }, config: { enabled: false } },
  ]) {
    setMystery(unreadable as unknown as TapAssignmentMysteryConfig);
    assert.deepEqual(
      {
        card: service.getCard(TAP_ID),
        story: service.getStory(TAP_ID),
        title: service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID),
        sent: service.getTapState(TAP_ID),
      },
      hidden,
      JSON.stringify(unreadable),
    );
  }
});

void test("each Mystery reveal controls only its allowlisted surface", () => {
  const { service, setMystery } = fixture();
  const cases: readonly [
    keyof Omit<TapAssignmentMysteryConfig, "enabled">,
    (story: NonNullable<ReturnType<PublicStoryService["getStory"]>>) => unknown,
  ][] = [
    ["revealBeverageType", (story) => story.presentation.beverageType],
    ["revealStyle", (story) => story.presentation.style],
    ["revealAbv", (story) => story.presentation.abv],
    ["revealIbu", (story) => story.presentation.ibu],
    ["revealOg", (story) => story.presentation.og],
    ["revealFg", (story) => story.presentation.fg],
    ["revealSrm", (story) => story.presentation.srm],
    ["revealDescription", (story) => story.presentation.description],
    ["revealRecipe", (story) => story.recipes],
    ["revealSensory", (story) => story.sensory],
    ["revealHistory", (story) => story.history],
  ];

  for (const [flag, read] of cases) {
    setMystery(mystery({ enabled: true, [flag]: true }));
    const story = service.getStory(TAP_ID);
    assert.ok(story);
    assert.notEqual(read(story), null, flag);
    for (const [otherFlag, otherRead] of cases) {
      if (otherFlag === flag) continue;
      assert.equal(otherRead(story), null, `${flag} leaked ${otherFlag}`);
    }
    assert.equal(story.presentation.beverageName, null);
    assert.equal(story.title, "Mystery Tap");
  }
});

void test("public recipe sheets redact Mystery metrics before serialization without changing saved guidance", () => {
  const { service, setMystery } = fixture({ flavorBatch: batchFixture("B064") });
  const guidance = service.getBeverageGuidance(BEVERAGE_ID);
  const source = guidance.sourceRecipes[0]!.sheet!;
  assert.equal(source.summary.abv, 6.3);
  assert.equal(source.measurements.og, 1.05);
  const original = JSON.stringify(guidance.sourceRecipes);
  setMystery(mystery({ enabled: true, revealRecipe: true }));
  const story = service.getStory(TAP_ID)!;
  assert.equal(story.title, "Mystery Tap");
  assert.equal(story.presentation.style, null);
  assert.equal(story.presentation.beverageType, null);
  assert.ok(story.recipes);
  for (const recipe of [story.recipes.custom, ...story.recipes.sources]) {
    if (!recipe?.sheet) continue;
    for (const key of ["og", "fg", "abv", "ibu", "colorSrm", "method"] as const)
      assert.equal(recipe.sheet.summary[key], null, key);
    assert.equal(recipe.sheet.measurements.og, null);
    assert.equal(recipe.sheet.measurements.fg, null);
  }
  assert.equal(story.recipes.sources[0]!.sheet!.ingredients.fermentables.length, 4);
  const serialized = JSON.stringify(story);
  for (const forbidden of [
    SOURCE_ID,
    FINGERPRINT,
    "Source recipe 0",
    "Secret Beverage Name",
    "Secret Style",
  ])
    assert.equal(serialized.includes(forbidden), false, forbidden);
  assert.equal(JSON.stringify(service.getBeverageGuidance(BEVERAGE_ID).sourceRecipes), original);
});

void test("each Mystery metric reveal applies independently to recipe targets and measured values", () => {
  const { service, setMystery } = fixture({ flavorBatch: batchFixture("B064") });
  const original = service.getBeverageGuidance(BEVERAGE_ID).sourceRecipes[0]!.sheet!;
  const cases = [
    ["revealOg", "og"],
    ["revealFg", "fg"],
    ["revealAbv", "abv"],
    ["revealIbu", "ibu"],
    ["revealSrm", "colorSrm"],
    ["revealBeverageType", "method"],
  ] as const;
  for (const [flag, field] of cases) {
    setMystery(mystery({ enabled: true, revealRecipe: true, [flag]: true }));
    const story = service.getStory(TAP_ID)!;
    const sheet = story.recipes!.sources[0]!.sheet!;
    assert.equal(sheet.summary[field], original.summary[field], flag);
    assert.notEqual(sheet.summary[field], null, flag);
    for (const [otherFlag, otherField] of cases)
      if (otherFlag !== flag)
        assert.equal(sheet.summary[otherField], null, `${flag} leaked ${otherField}`);
    for (const measured of ["og", "fg"] as const)
      assert.equal(
        sheet.measurements[measured],
        field === measured ? original.measurements[measured] : null,
      );
    assert.equal(story.title, "Mystery Tap");
    assert.equal(story.presentation.style, null);
  }
  setMystery(
    mystery({
      enabled: true,
      revealOg: true,
      revealFg: true,
      revealAbv: true,
      revealIbu: true,
      revealSrm: true,
      revealBeverageType: true,
    }),
  );
  assert.equal(service.getStory(TAP_ID)!.recipes, null);
});

void test("invalid, disabled, retired, and unassigned taps are safe", () => {
  const { service, setMystery, setTap } = fixture();
  assert.equal(service.getCard("not-a-uuid"), undefined);
  assert.equal(service.getStory("not-a-uuid"), undefined);
  assert.equal(service.getTitleForAssignment("not-a-uuid", ASSIGNMENT_ID), undefined);

  setTap({ activeAssignment: null, isOccupied: false });
  setMystery(defaultMystery);
  const unassigned = service.getCard(TAP_ID);
  assert.ok(unassigned);
  assert.equal(unassigned.storyPath, null);
  assert.equal(unassigned.tapName, "Secret Tap Name");
  assert.equal(unassigned.abv, null);
  assert.equal(service.getStory(TAP_ID), undefined);
  assert.equal(service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID), undefined);

  setTap({ enabled: false });
  assert.equal(service.getCard(TAP_ID), undefined);
  setTap({ enabled: true, isRetired: true });
  assert.equal(service.getCard(TAP_ID), undefined);
  assert.equal(service.getTitleForAssignment(TAP_ID, ASSIGNMENT_ID), undefined);
});

void test("normalized batch guidance preserves selected source and excludes density fallback", () => {
  const { service } = fixture({ flavorBatch: batchFixture("B058") });
  const admin = service.getAdminBeverageGuidance(BEVERAGE_ID);
  assert.equal(admin.flavorDetails?.scalars.fg?.value, 0.995);
  assert.equal(admin.flavorDetails?.scalars.fg?.sourcePath, "batch.measuredFg");
  assert.equal(admin.sensory.sweetness.value, 0);
  assert.ok((admin.sensory.body.value ?? 0) > 0);
  const publicJson = JSON.stringify(service.getStory(TAP_ID));
  assert.ok(!publicJson.includes("simple_apparent_attenuation"));
  assert.ok(!publicJson.includes("batch.measuredFg"));
  assert.ok(!publicJson.includes("evidenceReferences"));
});

void test("Admin guidance names catalog gaps that public story JSON never carries", () => {
  const { service } = fixture({ flavorBatch: batchFixture("B044") });
  const gaps = service.getAdminBeverageGuidance(BEVERAGE_ID).flavorDetails?.catalogGaps ?? [];
  assert.ok(gaps.some((gap) => gap.startsWith("Yeast · Dry English Ale (DrYeast Y36):")));
  const publicJson = JSON.stringify(service.getStory(TAP_ID));
  assert.ok(!publicJson.includes("catalogGaps"));
  assert.ok(!publicJson.includes("outside the reviewed catalog"));
});

void test("explicit scalar overrides including null replace source inputs independently", () => {
  const raw = batchFixture("B058");
  const changed = fixture({
    flavorBatch: raw,
    presentationPatch: { fg: 1.02 },
    overrideFlags: { overrideFgPresent: true },
  }).service.getAdminBeverageGuidance(BEVERAGE_ID);
  assert.equal(changed.flavorDetails?.scalars.fg?.value, 1.02);
  assert.equal(changed.flavorDetails?.scalars.fg?.provenance, "operator_override");
  assert.ok((changed.sensory.sweetness.value ?? 0) > 0);
  const cleared = fixture({
    flavorBatch: raw,
    presentationPatch: { fg: null },
    overrideFlags: { overrideFgPresent: true },
  }).service.getAdminBeverageGuidance(BEVERAGE_ID);
  assert.equal(cleared.flavorDetails?.scalars.fg?.value, null);
  assert.equal(cleared.flavorDetails?.scalars.fg?.provenance, "operator_override");
  assert.equal(cleared.flavorDetails?.scalars.apparentAttenuation?.value, null);
  const reason = cleared.flavorDetails?.recipe.axes.finish.reason;
  assert.ok(reason?.kind === "finish" && reason.basis.kind === "attenuation");
  assert.equal(cleared.flavorDetails?.recipe.axes.finish.stop, 0);
  assert.equal(
    cleared.flavorDetails?.scalars.abv?.value,
    changed.flavorDetails?.scalars.abv?.value,
  );
});

void test("Mystery flavor redaction gates process history separately from abstract sensory output", () => {
  const { service, setMystery } = fixture({ flavorBatch: batchFixture("B026") });
  assert.ok(service.getStory(TAP_ID)?.flavor?.processTags.includes("Bourbon barrel-aged"));
  setMystery(mystery({ enabled: true }));
  assert.equal(service.getStory(TAP_ID)?.flavor, null);
  setMystery(mystery({ enabled: true, revealSensory: true }));
  const abstract = service.getStory(TAP_ID)!;
  assert.ok(abstract.sensory);
  assert.ok(abstract.flavor);
  assert.deepEqual(abstract.flavor.processTags, []);
  assert.deepEqual(abstract.flavorProfile?.processTags, []);
  for (const forbidden of [
    "Bourbon barrel",
    "OYL-",
    "batch.",
    "sourcePath",
    "evidenceReferences",
    "http",
    "Secret Beverage Name",
    "Secret recipe",
    SOURCE_ID,
    FINGERPRINT,
  ])
    assert.equal(JSON.stringify(abstract).includes(forbidden), false, forbidden);
  for (const extra of ["revealRecipe", "revealDescription"] as const) {
    setMystery(mystery({ enabled: true, revealSensory: true, [extra]: true }));
    assert.ok(service.getStory(TAP_ID)?.flavor?.processTags.includes("Bourbon barrel-aged"));
    setMystery(mystery({ enabled: true, [extra]: true }));
    assert.equal(service.getStory(TAP_ID)?.flavor, null);
    assert.equal(service.getStory(TAP_ID)?.flavorProfile, null);
  }
});

void test("flavor summary follows the sensory reveal and renders only without a brewer description", () => {
  const renderer = createRenderer();
  const html = (story: PublicStoryView) =>
    renderer.render("/public/story", {
      sharedDisplay: { theme: "modern_dark", unitSystem: "us" },
      themeColors: displayThemeColors("modern_dark"),
      header: { tapboardName: "Tapboard", connectivity: "connected", connectivityLabel: "Online" },
      ssePath: "/api/public/events",
      tapId: TAP_ID,
      isAdmin: false,
      ratingButtons: [],
      registry: TASTING_AXES,
      temperature,
      volume,
      recipeAmount,
      recipeMass,
      recipeNumber,
      story,
      showFlavorProfile: hasFlavorProfileContent(story.flavorProfile),
      labels: storyLabels(story, "UTC"),
    });
  const described = fixture({ flavorBatch: batchFixture("B011") });
  const withDescription = described.service.getStory(TAP_ID)!;
  const summary = withDescription.flavor?.summary;
  assert.ok(summary?.startsWith("Coffee, malty and roast character"));
  assert.equal(html(withDescription).includes(summary!), false);
  const bare = fixture({
    flavorBatch: batchFixture("B011"),
    presentationPatch: { description: null },
  });
  assert.ok(html(bare.service.getStory(TAP_ID)!).includes(summary!));
  // Sensory reveal alone shows the sentence; it carries no hidden style or metric text.
  described.setMystery(mystery({ enabled: true, revealSensory: true }));
  const mysteryStory = described.service.getStory(TAP_ID)!;
  assert.equal(mysteryStory.presentation.description, null);
  assert.equal(mysteryStory.flavor?.summary, summary);
  const mysteryHtml = html(mysteryStory);
  assert.ok(mysteryHtml.includes(summary!));
  for (const secret of ["Secret Style", "Secret Description", "Secret Beverage Name"])
    assert.equal(mysteryHtml.includes(secret), false, secret);
  described.setMystery(mystery({ enabled: true, revealDescription: true }));
  const hidden = described.service.getStory(TAP_ID)!;
  assert.equal(hidden.flavor, null);
  assert.equal(html(hidden).includes(summary!), false);
  assert.equal(JSON.stringify(hidden).includes(summary!), false);
});

void test("calibration uses the Story recipe estimate and the timestamp of its selected recipe", () => {
  const flavorBatch = batchFixture("B011");
  const cases = [
    { options: { flavorBatch }, savedAt: "2026-08-01T00:00:00.000Z" },
    {
      options: { flavorBatch, recipeKind: "detached" as const },
      savedAt: "2026-08-01T00:00:00.000Z",
    },
    { options: {}, savedAt: "2026-08-02T00:00:00.000Z" },
    { options: { recipeKind: "scalar" as const }, savedAt: null },
    {
      options: {
        flavorBatch,
        overrideFlags: { overrideIbuPresent: true },
        presentationPatch: { ibu: null },
      },
      savedAt: "2026-08-01T00:00:00.000Z",
    },
  ];
  for (const { options, savedAt } of cases) {
    const { service, beverageDetail } = fixture(options);
    const read = service.getRecipeFlavor(beverageDetail);
    assert.deepEqual(
      read.flavor,
      service.getAdminBeverageGuidance(BEVERAGE_ID).flavorDetails?.recipe,
    );
    assert.equal(read.recipeSavedAt, savedAt);
  }
});
