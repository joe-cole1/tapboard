import { PartyJudgingService } from "./features/judging/party-service.ts";
import { JudgingService } from "./features/judging/service.ts";
import { TastingService } from "./features/tasting/service.ts";
import { PartyRepository } from "./features/tasting-parties/repository.ts";
import { TastingPartyService } from "./features/tasting-parties/service.ts";
import { createCalibrationReader } from "./features/tasting/calibration.ts";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig, type ApplicationConfig, type LoadConfigOptions } from "./config.ts";
import {
  openDatabase,
  type DatabaseConnection,
  type DatabaseExecutor,
} from "./infrastructure/database/connection.ts";
import { CURRENT_SCHEMA_VERSION } from "./infrastructure/database/migrations.ts";
import { sendJson } from "./infrastructure/http/error-mapper.ts";
import {
  HttpServer,
  type HttpServerAddress,
  type HttpServerOptions,
} from "./infrastructure/http/server.ts";
import { Router } from "./infrastructure/http/router.ts";
import { registerStaticAssets, registerViteAssets } from "./infrastructure/http/static-assets.ts";
import {
  createRenderer,
  type CreateRendererOptions,
  type Renderer,
} from "./infrastructure/rendering/renderer.ts";
import { createAuthService } from "./features/auth/service.ts";
import { createActivityService } from "./features/activity/index.ts";
import { SystemService } from "./features/system/index.ts";
import { createSecretsService } from "./features/secrets/service.ts";
import { createKegService } from "./features/kegs/service.ts";
import { AdminIdempotency } from "./features/admin-api/idempotency.ts";
import { registerKegRoutes } from "./features/kegs/routes.ts";
import { createBeverageService, type BeverageService } from "./features/beverages/service.ts";
import { BrewingService } from "./features/beverages/brewing-service.ts";
import { RecipeLibraryService } from "./features/beverages/recipe-files/library.ts";
import { registerBeverageRoutes } from "./features/beverages/routes.ts";
import { EquipmentService } from "./features/equipment/service.ts";
import { createFillService } from "./features/fills/service.ts";
import type { FillEndedContext } from "./features/fills/types.ts";
import { registerFillRoutes } from "./features/fills/routes.ts";
import { createTapService } from "./features/taps/service.ts";
import type {
  AssignmentClosedContext,
  AssignmentMysteryChangedContext,
  AssignmentOpenedContext,
  TapAssignmentExtensionPort,
} from "./features/taps/types.ts";
import { registerTapRoutes } from "./features/taps/routes.ts";
import { createMachineKeyService } from "./features/machine-keys/service.ts";
import { TelemetryService, registerTelemetryRoutes } from "./features/telemetry/index.ts";
import { STANDBY_CODE } from "./features/telemetry/service.ts";
import type { BatchIngestResult, SingleIngestResult } from "./features/telemetry/types.ts";
import { DetectorService } from "./features/telemetry/detector-service.ts";
import { RatingsService } from "./features/ratings/service.ts";
import type { FetchJson } from "./features/signals/fetch-json.ts";
import { HomeAssistantSensors, type HomeAssistantLink } from "./features/signals/home-assistant.ts";
import { LinkedReadings } from "./features/signals/linked-readings.ts";
import { MqttSensors } from "./features/signals/mqtt.ts";
import { PollingService } from "./features/signals/polling.ts";
import { registerReadApiRoutes } from "./features/read-api/routes.ts";
import { ClientKeyService } from "./features/read-api/service.ts";
import { registerSignalRoutes } from "./features/signals/routes.ts";
import { registerMaintenanceRoutes } from "./features/maintenance/routes.ts";
import { MaintenanceService } from "./features/maintenance/service.ts";
import { ScaleService } from "./features/scales/service.ts";
import { SignalService } from "./features/signals/service.ts";
import {
  createHealthService,
  registerHealthRoutes,
  type HealthService,
} from "./features/health/index.ts";
import { createForecastService, registerForecastRoutes } from "./features/forecasting/index.ts";
import { createDisplaySettingsService } from "./features/display/index.ts";
import {
  DISPLAY_STYLESHEET_VERSION,
  generateDisplayStylesheet,
  validateStylesheetParams,
} from "./features/display/palette.ts";
import { createDashboardService } from "./features/dashboard/index.ts";
import { createPublicStoryService } from "./features/story/index.ts";
import {
  createPublicTapWarsService,
  TapWarService,
  type PublicTapWarsService,
} from "./features/tap-wars/index.ts";
import { LiveUpdateService, observeCommittedCalls } from "./features/live/index.ts";
import { ConnectionService } from "./features/connectors/service.ts";
import { startConnectivityMonitor } from "./features/dashboard/connectivity-monitor.ts";
import { createPublicShell } from "./features/web/shell.ts";
import { registerWebRoutes } from "./features/web/index.ts";
import { createLogger, type Logger } from "./infrastructure/logging.ts";
import { reportFailure } from "./infrastructure/diagnostics.ts";
import { ApplicationError } from "./shared/errors.ts";
import { createEventEnvelope } from "./features/events/envelope.ts";
import type { EventEnvelope, EventIdentifiers } from "./features/events/types.ts";
import {
  OutboundService,
  OutboundWorker,
  type OutboundTransportRouter,
  type OutboundTransportSendInput,
  type OutboundWorkerClock,
  type OutboundWorkerOptions,
} from "./features/outbound/index.ts";
import {
  HomeAssistantConnectionManager,
  type HomeAssistantDestination,
} from "./features/outbound/transports/home-assistant.ts";
import {
  WebhookTransport,
  type WebhookDestination,
  type WebhookTransportOptions,
} from "./features/outbound/transports/webhook.ts";
import {
  MqttConnections,
  type MqttBroker,
  type MqttConnectionsOptions,
  type MqttNext,
} from "./features/outbound/transports/mqtt.ts";
import { liveStateTargets } from "./features/outbound/mqtt-topics.ts";
import { shownMetrics } from "./features/outbound/state-sensors.ts";
import type { MqttConfig } from "./features/outbound/types.ts";
import { LiveStateReader } from "./features/outbound/live-state.ts";
import { checkEmptySoon } from "./features/outbound/empty-soon.ts";
import { NO_NAMES, type MessageNamesResolver } from "./features/outbound/messages.ts";
import type { SentenceSettings } from "./features/outbound/sentences.ts";
import type { SecretsService } from "./features/secrets/service.ts";
import { BrewfatherSyncCoordinator } from "./features/beverages/brewfather/sync.ts";
import { WorkspaceApplication } from "./features/simulation/workspace.ts";
import type { WorkspaceRuntimeHooks } from "./features/simulation/runtime-types.ts";

type ApplicationState = "new" | "starting" | "ready" | "stopping" | "stopped" | "failed";
type DatabaseOpener = (path: string) => DatabaseConnection;
type RendererFactory = (options?: CreateRendererOptions) => Renderer;

export interface OutboundRuntimeFactoryOptions {
  readonly database: DatabaseExecutor;
  readonly secrets: SecretsService;
  readonly outboundService: OutboundService;
  /** The household's time zone, for quiet hours and the time in a late message. */
  readonly timeZone: () => string;
  readonly messageNamesResolver: MessageNamesResolver;
  readonly liveState: LiveStateReader;
  readonly transportRouter?: OutboundTransportRouter;
  /** The Home Assistant entities a connection's mapping needs. */
  readonly watchedEntities?: (connectionId: string) => readonly string[];
  /** What is read from and sent to each broker. */
  readonly mqtt?: Pick<
    MqttConnectionsOptions,
    "topics" | "targets" | "equipmentMetrics" | "onMessage" | "onTooLarge"
  >;
  readonly onError?: (error: unknown) => void;
}

export interface OutboundRuntime {
  /** The open connections to Home Assistant, for reading its sensors. */
  readonly homeAssistant?: HomeAssistantLink;
  readonly worker: Pick<OutboundWorker, "start" | "stop"> &
    Partial<
      Pick<
        OutboundWorker,
        | "onDestinationEnabled"
        | "onDestinationDisabled"
        | "onDestinationCredentialsChanged"
        | "onConnectionState"
        | "testDestination"
        | "listen"
        | "onTapChanged"
        | "onEquipmentChanged"
        | "liveStateSentAt"
      >
    >;
  readonly start?: () => void;
  readonly stop?: () => void;
}

type OutboundRuntimeFactory = (options: OutboundRuntimeFactoryOptions) => OutboundRuntime;

/** Whether a sample can change what a Tap shows: not a repeat, nor one of an input on standby. */
const changesTap = ({
  outcome,
  code,
  duplicate,
}: Pick<SingleIngestResult, "outcome" | "code" | "duplicate">): boolean =>
  outcome === "accepted" && !duplicate && code !== STANDBY_CODE;

/** `fakes` lets a test keep everything but the network and the clock. */
export function createDefaultOutboundRuntime(
  options: OutboundRuntimeFactoryOptions,
  fakes: {
    readonly webhook?: WebhookTransportOptions;
    readonly mqtt?: MqttConnectionsOptions;
    readonly clock?: OutboundWorkerClock;
  } = {},
): OutboundRuntime {
  const workerRef: { current?: OutboundWorker } = {};
  const homeAssistant = new HomeAssistantConnectionManager({
    onConnectionStateChanged: (event) => workerRef.current?.onConnectionState(event),
    ...(options.watchedEntities === undefined ? {} : { watchedEntities: options.watchedEntities }),
  });
  const mqtt = new MqttConnections({
    ...options.mqtt,
    ...fakes.mqtt,
    onConnectionStateChanged: (event) => workerRef.current?.onConnectionState(event),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  const mqttSettings = (config: MqttConfig): MqttNext => ({
    url: config.brokerUrl,
    sending:
      config.liveState === null ? null : { word: config.topicWord, discovery: config.discovery },
  });
  const mqttBroker = (
    {
      destination,
      version,
      password,
      bindingGeneration,
    }: Omit<OutboundTransportSendInput, "envelope">,
    config: MqttConfig,
  ): MqttBroker => ({
    ...mqttSettings(config),
    destinationId: destination.id,
    destinationVersionId: version.id,
    bindingGeneration: bindingGeneration ?? "",
    username: config.username,
    ...(password === undefined ? {} : { password }),
    allowPrivateNetwork: config.allowPrivateNetwork,
  });
  const homeAssistantTests = new Set<HomeAssistantConnectionManager>();
  const webhook = new WebhookTransport(fakes.webhook);
  const sentenceSettings = ({
    destination,
  }: Omit<OutboundTransportSendInput, "envelope">): SentenceSettings => ({
    eventTypes: destination.subscriptions,
    timeZone: options.timeZone(),
    now: fakes.clock?.now() ?? new Date(),
  });
  const homeAssistantDestination = (
    input: Omit<OutboundTransportSendInput, "envelope">,
  ): HomeAssistantDestination => {
    const { config } = input.version;
    return {
      destinationId: input.destination.id,
      destinationVersionId: input.version.id,
      ...(input.bindingGeneration === undefined
        ? {}
        : { bindingGeneration: input.bindingGeneration }),
      baseUrl: input.endpoint ?? (config.transport === "home_assistant" ? config.baseUrl : ""),
      token: input.token ?? "",
      headers: input.headers,
      showMysteryNames: input.showMysteryNames === true,
      namesResolver: options.messageNamesResolver,
      sentence: sentenceSettings(input),
    };
  };
  const webhookDestination = (
    input: Omit<OutboundTransportSendInput, "envelope">,
  ): WebhookDestination => ({
    endpoint: input.endpoint ?? "",
    ...(input.version.config.transport === "webhook"
      ? {
          method: input.version.config.webhookMethod,
          pathTemplate: input.version.config.pathTemplate,
        }
      : {}),
    headers: input.headers,
    payloadFormat: input.payloadFormat ?? "standard",
    allowPrivateNetwork: input.allowPrivateNetwork === true,
    ...(input.templates === undefined ? {} : { templates: input.templates }),
    showMysteryNames: input.showMysteryNames === true,
    namesResolver: options.messageNamesResolver,
    sentence: sentenceSettings(input),
  });
  const router: OutboundTransportRouter = options.transportRouter ?? {
    send(input) {
      return input.destination.transport === "home_assistant"
        ? homeAssistant.sendEvent(homeAssistantDestination(input), input.envelope)
        : webhook.sendEvent(webhookDestination(input), input.envelope);
    },
    sendState(input, state) {
      const { config } = input.version;
      if (config.transport === "mqtt") return mqtt.sendState(mqttBroker(input, config), state);
      return input.destination.transport === "home_assistant"
        ? homeAssistant.sendState(homeAssistantDestination(input), state)
        : webhook.sendState(webhookDestination(input), state);
    },
    listen(input, filter, forMs, onMessage) {
      const { config } = input.version;
      if (config.transport !== "mqtt") throw new Error("Only a broker has topics");
      return mqtt.listen(mqttBroker(input, config), filter, forMs, onMessage);
    },
    ensureHealthy(input) {
      const { config } = input.version;
      if (config.transport === "mqtt") return mqtt.connect(mqttBroker(input, config));
      return homeAssistant.ensureAuthenticated(homeAssistantDestination(input));
    },
    async test(input) {
      const { config } = input.version;
      if (config.transport === "mqtt") return mqtt.test(mqttBroker(input, config));
      if (input.destination.transport !== "home_assistant")
        return webhook.sendTest(webhookDestination(input), randomUUID(), new Date().toISOString());
      // Its own connection: the lasting one may be open from before, or have given up.
      const attempt = new HomeAssistantConnectionManager();
      homeAssistantTests.add(attempt);
      try {
        return await attempt.ensureAuthenticated(homeAssistantDestination(input));
      } finally {
        attempt.stop();
        homeAssistantTests.delete(attempt);
      }
    },
    closeDestination(destinationId, destination) {
      homeAssistant.closeDestination(destinationId);
      // Still on, so it only has other settings: its next connection takes over from this one.
      if (destination?.enabled && destination.retiredAt === null) return;
      const config = destination?.currentVersion?.config;
      mqtt.close(
        destinationId,
        destination?.retiredAt != null
          ? null
          : config?.transport === "mqtt"
            ? mqttSettings(config)
            : undefined,
      );
    },
    stop() {
      for (const attempt of homeAssistantTests) attempt.stop();
      homeAssistant.stop();
      mqtt.stop();
      webhook.stop();
    },
  };
  const workerOptions: OutboundWorkerOptions = {
    database: options.database,
    transports: router,
    secrets: options.secrets,
    liveState: options.liveState,
    timeZone: options.timeZone,
    onStatusChanged: (database, context) =>
      options.outboundService.integrationStatusChanged(database, context),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
    ...(fakes.clock === undefined ? {} : { clock: fakes.clock }),
  };
  const worker = new OutboundWorker(workerOptions);
  workerRef.current = worker;
  return {
    worker,
    homeAssistant,
    start: () => worker.start(),
    stop: () => worker.stop(),
  };
}

export interface HttpServerLifecycle {
  start(host: string, port: number): Promise<HttpServerAddress>;
  stop(): Promise<void>;
}

type HttpServerFactory = (options: HttpServerOptions) => HttpServerLifecycle;

export interface CreateApplicationOptions {
  readonly config?: ApplicationConfig;
  readonly configOptions?: LoadConfigOptions;
  readonly logger?: Logger;
  readonly openDatabase?: DatabaseOpener;
  readonly createRenderer?: RendererFactory;
  readonly createHttpServer?: HttpServerFactory;
  readonly legacyTapPages?: boolean;
  /** Inject a fake outbound runtime for deterministic tests/E2E. */
  readonly createOutboundRuntime?: OutboundRuntimeFactory;
  /** Inject only the transport router while retaining the real worker. */
  readonly outboundTransportRouter?: OutboundTransportRouter;
  /** Inject a fake device behind every JSON address. */
  readonly fetchJson?: FetchJson;
  /** How long Find topics listens to a broker. */
  readonly mqttListenMs?: number;
}

export interface Application {
  start(): Promise<HttpServerAddress>;
  stop(): Promise<void>;
  address(): HttpServerAddress | undefined;
  isReady(): boolean;
  renderer(): Renderer | undefined;
}

class FoundationApplication implements Application {
  readonly #workspaceHooks: WorkspaceRuntimeHooks;
  readonly #config: ApplicationConfig;
  readonly #logger: Logger;
  readonly #openDatabase: DatabaseOpener;
  readonly #createRenderer: RendererFactory;
  readonly #createHttpServer: HttpServerFactory;
  readonly #legacyTapPages: boolean;
  readonly #createOutboundRuntime: OutboundRuntimeFactory;
  readonly #outboundTransportRouter: OutboundTransportRouter | undefined;
  readonly #fetchJson: FetchJson | undefined;
  readonly #mqttListenMs: number | undefined;
  #state: ApplicationState = "new";
  #database: DatabaseConnection | undefined;
  #renderer: Renderer | undefined;
  #httpServer: HttpServerLifecycle | undefined;
  #beverageService: BeverageService | undefined;
  #detectorService: DetectorService | undefined;
  #healthService: HealthService | undefined;
  #systemService: SystemService | undefined;
  #outboundRuntime: OutboundRuntime | undefined;
  #pollingService: PollingService | undefined;
  #homeAssistantSensors: HomeAssistantSensors | undefined;
  #liveUpdates: LiveUpdateService | undefined;
  #stopConnectivityMonitor: (() => void) | undefined;
  #address: HttpServerAddress | undefined;
  #starting: Promise<HttpServerAddress> | undefined;
  #stopping: Promise<void> | undefined;
  #stopRequested = false;

  constructor(options: CreateApplicationOptions, workspaceHooks: WorkspaceRuntimeHooks) {
    this.#workspaceHooks = workspaceHooks;
    this.#config = options.config ?? loadConfig(options.configOptions);
    this.#logger = options.logger ?? createLogger();
    this.#openDatabase = options.openDatabase ?? openDatabase;
    this.#createRenderer = options.createRenderer ?? createRenderer;
    this.#legacyTapPages = options.legacyTapPages ?? false;
    this.#createHttpServer =
      options.createHttpServer ?? ((serverOptions) => new HttpServer(serverOptions));
    this.#createOutboundRuntime = options.createOutboundRuntime ?? createDefaultOutboundRuntime;
    this.#outboundTransportRouter = options.outboundTransportRouter;
    this.#fetchJson = options.fetchJson;
    this.#mqttListenMs = options.mqttListenMs;
  }

  start(): Promise<HttpServerAddress> {
    if (this.#starting !== undefined) return this.#starting;
    if (this.#state === "ready" && this.#address !== undefined) {
      return Promise.resolve(this.#address);
    }
    if (this.#state !== "new") {
      return Promise.reject(new Error(`Application cannot start from state: ${this.#state}`));
    }

    this.#state = "starting";
    this.#starting = this.#start();
    return this.#starting;
  }

  async #start(): Promise<HttpServerAddress> {
    try {
      await mkdir(dirname(this.#config.databasePath), { recursive: true });
      this.#database = this.#openDatabase(this.#config.databasePath);
      this.#renderer = this.#createRenderer();

      const authService =
        this.#workspaceHooks.authService ??
        createAuthService(this.#database, {
          ...(this.#config.canonicalExternalOrigin !== undefined
            ? { canonicalOrigin: this.#config.canonicalExternalOrigin }
            : {}),
          ...(this.#config.sessionInactivityMs !== undefined ||
          this.#config.sessionAbsoluteMs !== undefined
            ? {
                session: {
                  ...(this.#config.sessionInactivityMs !== undefined
                    ? { inactivityMs: this.#config.sessionInactivityMs }
                    : {}),
                  ...(this.#config.sessionAbsoluteMs !== undefined
                    ? { absoluteMs: this.#config.sessionAbsoluteMs }
                    : {}),
                },
              }
            : {}),
        });
      let secretsService: SecretsService;
      try {
        secretsService = createSecretsService(this.#database, {
          ...(this.#config.secretKey ? { rootKey: this.#config.secretKey } : {}),
        });
      } catch (error) {
        reportFailure(error, { operation: "application.credential_storage", logger: this.#logger });
        throw error;
      }
      if (!this.#workspaceHooks.simulation) {
        const storage = secretsService.status();
        if (!storage.configured || !storage.available) {
          const code = !storage.configured
            ? this.#config.secretKeyState === "invalid"
              ? "secrets.key_invalid"
              : "secrets.key_missing"
            : "secrets.key_unusable";
          reportFailure(
            new ApplicationError({
              category: "unavailable",
              code,
              clientMessage: "Encrypted integration credential storage is unavailable.",
            }),
            { operation: "application.credential_storage", logger: this.#logger },
          );
        }
      }
      const storyServiceRef: { current?: ReturnType<typeof createPublicStoryService> } = {};
      const equipmentRef: { current?: EquipmentService } = {};
      const emptySoonRef: { current?: (nowMs: number) => void } = {};
      const messageNamesResolver: MessageNamesResolver = (identifiers, showMystery) => {
        const story = storyServiceRef.current;
        if (story === undefined) return NO_NAMES;
        const { tap_id: tapId = null, fill_id: fillId = null } = identifiers;
        const names = showMystery
          ? story.getRevealedMessageNames(tapId, fillId)
          : story.getMessageNames(tapId, fillId);
        const equipment = equipmentRef.current
          ?.list()
          .find(({ id }) => id === identifiers.equipment_id);
        return {
          ...names,
          equipment: equipment ? { name: equipment.name, kind: equipment.kind } : null,
        };
      };
      const linkedReadingsRef: { current?: LinkedReadings } = {};
      const mqttSensorsRef: { current?: MqttSensors } = {};
      const householdTimeZone = () => rawDisplayService.getSettings().timeZone;
      const outboundService = new OutboundService(this.#database, {
        timeZone: householdTimeZone,
        secrets: secretsService,
        readings: {
          renamed: (id, label) => linkedReadingsRef.current?.renamed(id, label),
          removed: (id) => linkedReadingsRef.current?.removed(id),
          topics: (id) => mqttSensorsRef.current?.topics(id) ?? [],
        },
        lifecycle: {
          onDisabled: (destinationId) =>
            this.#outboundRuntime?.worker.onDestinationDisabled?.(destinationId),
          onEnabled: (destinationId) =>
            this.#outboundRuntime?.worker.onDestinationEnabled?.(destinationId),
          onCredentialsChanged: (destinationId) =>
            this.#outboundRuntime?.worker.onDestinationCredentialsChanged?.(destinationId),
          onRetired: (destinationId) =>
            this.#outboundRuntime?.worker.onDestinationDisabled?.(destinationId),
        },
      });
      const liveUpdates = new LiveUpdateService(authService, {
        onPublished: (event) => {
          if (!("tapId" in event)) return;
          this.#outboundRuntime?.worker.onTapChanged?.(event.tapId);
          this.#workspaceHooks.onTapChanged?.(event.tapId);
        },
      });
      this.#liveUpdates = liveUpdates;
      const rawDetectorService = new DetectorService(this.#database, {
        onPourCompleted: (database, pour) => outboundService.pourCompleted(database, pour),
        // A pour closed by maintenance has no ingest behind it, so refresh its Tap's health
        // and display here. Health goes first, so the display's refresh for
        // telemetry.updated already carries the new badges; a health failure still refreshes
        // the display. Runs only after maintenance or the Simulation starts, once
        // healthService exists.
        onPoursEnded: (tapIds, at) => {
          for (const tapId of tapIds) {
            try {
              healthService.evaluateTap(tapId, at);
            } catch {
              this.#logger.error("Evaluating health after a pour failed");
            }
            try {
              liveUpdates.publish({ name: "telemetry.updated", tapId });
            } catch {
              this.#logger.error("Refreshing a Tap after a pour failed");
            }
          }
        },
      });
      this.#detectorService = rawDetectorService;
      const healthService = createHealthService(this.#database, {
        onError: () => this.#logger.error("Health maintenance failed"),
        onHealthTransition: (database, context) =>
          outboundService.healthTransitioned(database, {
            ...context,
            current: {
              state: context.current.state,
              severity: context.current.severity,
              evidence: context.current.evidence,
              ...(context.current.reason === null ? {} : { reason: context.current.reason }),
            },
          }),
        timeZone: householdTimeZone,
        onSweep: (nowMs) => {
          equipmentRef.current?.check(nowMs);
          emptySoonRef.current?.(nowMs);
        },
        onTargetedUpdate: (update) => {
          liveUpdates.publish({ name: "health.updated", tapId: update.tapId });
        },
      });
      this.#healthService = healthService;
      const rawTapWarsService = new TapWarService(this.#database, {
        // Deliberately lazy: the lifecycle port is composed before both the
        // tap and public-story services exist, while completion is later.
        publicTitleResolver: (tapId, assignmentId) => {
          try {
            return storyServiceRef.current?.getTitleForAssignment(tapId, assignmentId) ?? null;
          } catch {
            return null;
          }
        },
      });
      const publishTapWars = (): void => {
        liveUpdates.publish({ name: "tap_wars.updated", target: "tap-wars" });
      };

      const publishAllTaps = (name: "tap.updated" | "fill.updated"): void => {
        for (const tap of rawTapService.listTaps()) {
          liveUpdates.publish({ name, tapId: tap.id });
        }
      };
      const publishTapByNumber = (tapNumber: unknown): void => {
        if (typeof tapNumber !== "number") return;
        const tap = rawTapService.listTaps().find((candidate) => candidate.tapNumber === tapNumber);
        if (tap !== undefined) {
          liveUpdates.publish({ name: "telemetry.updated", tapId: tap.id });
        }
      };

      const partyRepository = new PartyRepository(this.#database);
      const tapExtensionPort: TapAssignmentExtensionPort = {
        onAssignmentOpened: (
          database: DatabaseExecutor,
          context: AssignmentOpenedContext,
        ): void => {
          rawDetectorService.onAssignmentOpened(database, context);
          healthService.onAssignmentOpened(database, context);
          outboundService.assignmentOpened(database, context);
        },
        onAssignmentClosed: (
          database: DatabaseExecutor,
          context: AssignmentClosedContext,
        ): void => {
          rawDetectorService.onAssignmentClosed(database, context);
          healthService.onAssignmentClosed(database, context);
          if (context.reason !== "moved")
            partyRepository.endForFill(context.fillId, context.occurredAt);
          rawTapWarsService.pauseForAssignmentClose(
            database,
            context.assignmentId,
            context.occurredAt,
          );
        },
        onAssignmentMysteryChanged: (
          database: DatabaseExecutor,
          context: AssignmentMysteryChangedContext,
        ): void => {
          partyRepository.endForMystery(context.assignmentId, context.occurredAt);
          rawTapWarsService.refreshPublicTitleFallback(
            database,
            context.tapId,
            context.assignmentId,
          );
        },
        onFillBecameMystery: (database: DatabaseExecutor, fillId: string): void => {
          rawTapWarsService.hideFillTitle(database, fillId);
        },
        onTapCreated: (database: DatabaseExecutor, tapId: string, occurredAt: string): void => {
          healthService.onTapCreated(database, tapId, occurredAt);
        },
        onTapRetired: (database: DatabaseExecutor, tapId: string, occurredAt: string): void => {
          healthService.onTapRetired(database, tapId, occurredAt);
        },
        onTapBecameUnavailable: (
          database: DatabaseExecutor,
          tapId: string,
          occurredAt: string,
        ): void => {
          rawTapWarsService.pauseForTapUnavailable(database, tapId, occurredAt);
        },
      };
      const rawTapService = createTapService(this.#database, { extensionPort: tapExtensionPort });
      const publishFillUpdatesForBeverage = (beverageId: unknown): void => {
        if (typeof beverageId !== "string") return;
        for (const tap of rawTapService.listTaps()) {
          if (tap.activeAssignment?.beverageId !== beverageId) continue;
          liveUpdates.publish({ name: "fill.updated", tapId: tap.id });
        }
      };
      const afterCommit = this.#database.afterCommit.bind(this.#database);
      const observeDatabaseWrites = <T extends object>(
        service: T,
        observers: Parameters<typeof observeCommittedCalls<T>>[1],
      ): T => observeCommittedCalls(service, observers, afterCommit);
      const rawKegService = createKegService(this.#database, {
        onKegCorrection: (database, event) => {
          rawDetectorService.onKegCorrection(database, event);
          healthService.onKegCorrection(database, event);
        },
      });
      const kegService = observeDatabaseWrites(rawKegService, {
        createKeg: () => publishAllTaps("fill.updated"),
        updateKeg: () => publishAllTaps("fill.updated"),
        deleteKeg: () => {
          publishAllTaps("fill.updated");
          rawTapWarsService.reconcileEligibility();
          publishTapWars();
        },
      });
      const rawBeverageService = createBeverageService(this.#database, {
        secretsService,
        logger: this.#logger,
        ...(this.#workspaceHooks.simulation
          ? {
              syncCoordinator: new BrewfatherSyncCoordinator({
                fetchFn: () =>
                  Promise.reject(new Error("External integrations are disabled in simulation.")),
              }),
            }
          : {}),
        densityExtensionPort: {
          onEffectiveDensityChanged: (database, event) => {
            rawDetectorService.onEffectiveDensityChanged(database, event);
            healthService.onEffectiveDensityChanged(database, event);
          },
        },
        onSyncCompleted: () => {
          // Also without news: the days on the bottom line change by themselves.
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
          publishAllTaps("fill.updated");
          publishTapWars();
        },
      });
      this.#beverageService = rawBeverageService;
      const beverageService = observeDatabaseWrites(rawBeverageService, {
        createCustomBeverage: () => publishAllTaps("fill.updated"),
        linkBrewfatherCandidate: () => {
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishAllTaps("fill.updated");
          publishTapWars();
        },
        linkBrewfatherCandidates: () => {
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishAllTaps("fill.updated");
          publishTapWars();
        },
        updateCustomBeverage: (result, args) => {
          if (typeof args[1] !== "string") return;
          const beverage =
            typeof result === "object" &&
            result !== null &&
            "beverage" in result &&
            typeof result.beverage === "object" &&
            result.beverage !== null
              ? result.beverage
              : undefined;
          if (
            beverage === undefined ||
            !("updatedAt" in beverage) ||
            beverage.updatedAt === args[1]
          )
            return;
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishAllTaps("fill.updated");
          publishTapWars();
        },
        importRecipeFile: (_result, args) => publishFillUpdatesForBeverage(args[0]),
        updateSensoryOverrides: (result, args) => {
          const changed =
            typeof result === "object" &&
            result !== null &&
            "changed" in result &&
            result.changed === true;
          if (!changed || typeof args[0] !== "string") return;
          publishFillUpdatesForBeverage(args[0]);
        },
        updatePresentation: (result, args) => {
          if (typeof args[1] !== "string") return;
          const beverage =
            typeof result === "object" &&
            result !== null &&
            "beverage" in result &&
            typeof result.beverage === "object" &&
            result.beverage !== null
              ? result.beverage
              : undefined;
          if (
            beverage === undefined ||
            !("updatedAt" in beverage) ||
            beverage.updatedAt === args[1]
          )
            return;
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishAllTaps("fill.updated");
          publishTapWars();
        },
        unlinkBeverage: () => {
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
          publishAllTaps("fill.updated");
          publishTapWars();
        },
        deleteBeverage: () => {
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
          publishAllTaps("fill.updated");
          rawTapWarsService.reconcileEligibility();
          publishTapWars();
        },
        setBrewfatherAccount: () => {
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
        },
        setBrewfatherSyncEnabled: () => {
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
        },
        setBrewfatherDiscoveryStatuses: () => {
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
        },
        removeBrewfatherApiKey: () => {
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
        },
      });
      const tapService = observeDatabaseWrites(rawTapService, {
        createTap: () => publishAllTaps("tap.updated"),
        updateTap: () => {
          publishAllTaps("tap.updated");
          publishTapWars();
        },
        updateAssignmentMystery: (result, args) => {
          const changed =
            typeof result === "object" &&
            result !== null &&
            "changed" in result &&
            result.changed === true;
          if (changed && typeof args[0] === "string") {
            liveUpdates.publish({ name: "tap.updated", tapId: args[0] });
            publishTapWars();
          }
        },
        setFillMystery: (result, args) => {
          const { changed } = result as { readonly changed: boolean };
          if (!changed) return;
          const tap = rawTapService
            .listTaps()
            .find((candidate) => candidate.activeAssignment?.fillId === args[0]);
          if (tap !== undefined) liveUpdates.publish({ name: "tap.updated", tapId: tap.id });
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishTapWars();
        },
        autosaveName: (result, args) => {
          if (
            typeof args[0] !== "string" ||
            typeof args[1] !== "string" ||
            typeof result !== "object" ||
            result === null ||
            !("updatedAt" in result) ||
            result.updatedAt === args[1]
          )
            return;
          liveUpdates.publish({ name: "tap.updated", tapId: args[0] });
        },
        assignFill: () => {
          publishAllTaps("tap.updated");
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishTapWars();
        },
        unassign: () => {
          publishAllTaps("tap.updated");
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishTapWars();
        },
        moveFill: () => {
          publishAllTaps("tap.updated");
          publishTapWars();
        },
        retireTap: () => {
          publishAllTaps("tap.updated");
          publishTapWars();
        },
        deleteTap: () => {
          publishAllTaps("tap.updated");
          publishTapWars();
        },
      });
      // Built before the Fill service, which dates an undated Fill in the display time zone.
      const rawDisplayService = createDisplaySettingsService(this.#database);
      const brewingService = observeCommittedCalls(
        new BrewingService(this.#database, {
          beverageService: rawBeverageService,
          timeZone: () => rawDisplayService.getSettings().timeZone,
        }),
        { save: () => liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" }) },
      );
      const rawFillService = createFillService(this.#database, {
        beverageService,
        assignmentPort: rawTapService.asFillAssignmentPort(),
        timeZone: () => rawDisplayService.getSettings().timeZone,
        onFillEnded: (database, context: FillEndedContext) => {
          if (context.assignmentId !== null && context.tapId !== null) {
            outboundService.assignmentClosed(
              database,
              {
                assignmentId: context.assignmentId,
                tapId: context.tapId,
                fillId: context.fillId,
                occurredAt: context.occurredAt,
                reason: "fill_ended",
              },
              context.reason,
            );
            return;
          }
          const identifiers: EventIdentifiers = {
            fill_id: context.fillId,
            keg_id: context.kegId,
            beverage_id: context.beverageId,
          };
          const event: EventEnvelope = createEventEnvelope(
            {
              event_type: "fill.ended",
              identifiers,
              data: { reason: context.reason },
              occurred_at: context.occurredAt,
            },
            { now: () => new Date(context.occurredAt) },
          );
          outboundService.admit(database, event);
        },
      });
      const fillService = observeDatabaseWrites(rawFillService, {
        setFeatured: (_result, args) => {
          const fillId = args[0];
          if (typeof fillId !== "string") return;
          for (const tap of rawTapService.listTaps()) {
            if (tap.activeAssignment?.fillId === fillId) {
              liveUpdates.publish({ name: "fill.updated", tapId: tap.id });
            }
          }
        },
        createFill: () => {
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
        },
        markOnDeck: () => liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" }),
        removeFromOnDeck: () => liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" }),
        reorderOnDeck: () => liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" }),
        kickFill: () => {
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishAllTaps("fill.updated");
          rawTapWarsService.reconcileEligibility();
          publishTapWars();
        },
        deleteFill: () => {
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" });
          publishAllTaps("fill.updated");
          rawTapWarsService.reconcileEligibility();
          publishTapWars();
        },
      });
      const machineKeyService = createMachineKeyService(this.#database);
      const rawTelemetryService = new TelemetryService({
        database: this.#database,
        machineKeyService,
        authorityExtensionPort: {
          onAuthorityChanged: (database, event) => {
            rawDetectorService.onAuthorityChanged(database, event);
            healthService.onAuthorityChanged(database, event);
          },
        },
        pourPort: rawDetectorService,
        readingFreshnessMs: (tapId) => healthService.readingFreshnessMs(tapId),
        acceptedExtensionPort: {
          onAcceptedSample: (database, event) => {
            rawDetectorService.onAcceptedSample(database, event);
            healthService.onAcceptedSample(database, event);
          },
        },
      });
      const telemetryService = observeCommittedCalls(rawTelemetryService, {
        ingestSingle: (result, args) => {
          const outcome = result as SingleIngestResult;
          if (changesTap(outcome)) publishTapByNumber(args[1]);
        },
        ingestBatch: (result) => {
          const batch = result as BatchIngestResult;
          const dirty = new Set(batch.results.filter(changesTap).map((item) => item.tapNumber));
          for (const tapNumber of dirty) publishTapByNumber(tapNumber);
        },
        setTapInputs: (_result, args) => {
          if (typeof args[0] === "string") {
            liveUpdates.publish({ name: "telemetry.updated", tapId: args[0] });
          }
          liveUpdates.publish({ name: "integration_status.updated", target: "header" });
        },
        createSource: () =>
          liveUpdates.publish({ name: "integration_status.updated", target: "header" }),
        rotateSourceKey: () =>
          liveUpdates.publish({ name: "integration_status.updated", target: "header" }),
        disableSource: () =>
          liveUpdates.publish({ name: "integration_status.updated", target: "header" }),
      });
      const detectorService = observeCommittedCalls(rawDetectorService, {
        manualRebaseline: (_result, args) => {
          if (typeof args[0] === "string")
            liveUpdates.publish({ name: "telemetry.updated", tapId: args[0] });
        },
        pauseLevel: (_result, args) =>
          liveUpdates.publish({ name: "telemetry.updated", tapId: args[0] as string }),
        resumeLevel: (_result, args) =>
          liveUpdates.publish({ name: "telemetry.updated", tapId: args[0] as string }),
        setTapOverride: (_result, args) => {
          if (typeof args[0] === "string")
            liveUpdates.publish({ name: "telemetry.updated", tapId: args[0] });
        },
        clearTapOverride: (_result, args) => {
          if (typeof args[0] === "string")
            liveUpdates.publish({ name: "telemetry.updated", tapId: args[0] });
        },
      });
      const equipmentChanged = (): void => this.#outboundRuntime?.worker.onEquipmentChanged?.();
      const equipmentService = observeCommittedCalls(
        new EquipmentService({
          database: this.#database,
          healthService,
          telemetryService: rawTelemetryService,
        }),
        { update: equipmentChanged, remove: equipmentChanged },
      );
      equipmentRef.current = equipmentService;
      const signalService = new SignalService({
        database: this.#database,
        // The simulator announces its own samples once they are committed.
        telemetryService: this.#workspaceHooks.simulation ? rawTelemetryService : telemetryService,
        detectorService,
        equipmentService,
      });
      const scaleService = new ScaleService({
        tapService,
        telemetryService,
        signalService,
        detectorService,
      });
      const pollingService = new PollingService({
        database: this.#database,
        telemetryService,
        signalService,
        secretsService,
        ...(this.#fetchJson === undefined ? {} : { fetch: this.#fetchJson }),
        onError: () => this.#logger.error("Reading a JSON address failed"),
      });
      this.#pollingService = pollingService;
      const readings = { database: this.#database, telemetryService, signalService };
      linkedReadingsRef.current = new LinkedReadings(readings);
      const homeAssistantSensors = new HomeAssistantSensors({
        ...readings,
        link: {
          entityStates: (id) => this.#outboundRuntime?.homeAssistant?.entityStates(id),
          listEntities: (id) =>
            this.#outboundRuntime?.homeAssistant?.listEntities(id) ?? Promise.resolve(undefined),
          watchedEntitiesChanged: (id) =>
            this.#outboundRuntime?.homeAssistant?.watchedEntitiesChanged(id),
          isFromTapboard: (id, entityId) =>
            this.#outboundRuntime?.homeAssistant?.isFromTapboard(id, entityId) ?? false,
        },
        onError: () => this.#logger.error("Reading Home Assistant sensors failed"),
      });
      this.#homeAssistantSensors = homeAssistantSensors;
      const mqttSensors = new MqttSensors({
        ...readings,
        link: {
          topicsChanged: (id) => this.#outboundRuntime?.worker.onDestinationEnabled?.(id),
          topicWord: (id) => {
            const config = outboundService.get(id)?.currentVersion?.config;
            return config?.transport === "mqtt" ? config.topicWord : undefined;
          },
          listen: (id, ...listening) => {
            const { worker } = this.#outboundRuntime ?? {};
            return (
              worker?.listen?.(id, ...listening) ??
              Promise.resolve({ outcome: "problem", code: "transport_exception" })
            );
          },
        },
        ...(this.#mqttListenMs === undefined ? {} : { listenMs: this.#mqttListenMs }),
      });
      mqttSensorsRef.current = mqttSensors;
      const readKeyService = new ClientKeyService({
        database: this.#database,
        machineKeyService,
        kind: "read-key",
      });
      const maintenanceKeyService = new ClientKeyService({
        database: this.#database,
        machineKeyService,
        kind: "maintenance-key",
      });
      const forecastService = createForecastService(this.#database);
      const database = this.#database;
      emptySoonRef.current = (nowMs) =>
        checkEmptySoon(
          database,
          {
            taps: rawTapService,
            health: healthService,
            forecasts: forecastService,
            outbound: outboundService,
          },
          nowMs,
        );
      const rawSystemService = new SystemService({
        database: this.#database,
        activityService: createActivityService(this.#database),
        telemetryService,
        beverageService: rawBeverageService,
        forecastService,
        authService,
        onError: () => this.#logger.error("System retention maintenance failed"),
      });
      const systemService = observeCommittedCalls(rawSystemService, {
        updateCalculationSettings: () => publishAllTaps("fill.updated"),
      });
      this.#systemService = rawSystemService;
      const displayService = observeCommittedCalls(rawDisplayService, {
        updateSettings: () => liveUpdates.publish({ name: "display.updated", target: "display" }),
        updateTapCardSettings: () =>
          liveUpdates.publish({ name: "display.updated", target: "cards" }),
        updateBottomLineSettings: () =>
          liveUpdates.publish({ name: "ondeck.updated", target: "ondeck" }),
        setTapCardOverride: (_result, args) => {
          if (typeof args[0] === "string")
            liveUpdates.publish({ name: "tap.updated", tapId: args[0] });
        },
        clearTapCardOverride: (result, args) => {
          if (result === true && typeof args[0] === "string")
            liveUpdates.publish({ name: "tap.updated", tapId: args[0] });
        },
      });
      const tastingService = new TastingService(this.#database, publishFillUpdatesForBeverage);
      const storyService = createPublicStoryService({
        publishedJudging: (id) => partyJudgingService.publication(id),
        latestTasting: (id) => tastingService.latestPublic(id),
        latestAdminTasting: (id) => tastingService.latest(id),
        tapService,
        beverageService,
        fillService,
        detectorService,
        forecastService,
        healthService,
        displayService,
        logger: this.#logger,
      });
      storyServiceRef.current = storyService;
      const tastingPartyService = new TastingPartyService(this.#database, partyRepository, {
        latestTasting: (id) => tastingService.latestPublic(id),
        readDrink: (id) => {
          const detail = beverageService.getBeverage(id);
          const beer = detail.effectivePresentation.beverageType === "beer";
          return {
            beer,
            flavor: beer ? storyService.getRecipeFlavor(detail).flavor : null,
            style: detail.effectivePresentation.style,
          };
        },
        writeTasting: (tasting) => tastingService.writePartyResult(tasting),
        publishTasting: publishFillUpdatesForBeverage,
      });
      const partyJudgingService = new PartyJudgingService(this.#database, tastingPartyService);
      const ratingsService = new RatingsService({ database: this.#database, tapService });
      const publicTapWarsService: PublicTapWarsService = createPublicTapWarsService({
        tapWarsService: rawTapWarsService,
        tapService,
        storyService,
      });
      const tapWarsService = observeCommittedCalls(rawTapWarsService, {
        start: publishTapWars,
        vote: publishTapWars,
        resume: publishTapWars,
        stop: publishTapWars,
        dismissPublicResult: publishTapWars,
      });
      const dashboardService = createDashboardService({
        displayService,
        tapService,
        beverageService,
        brewingService,
        fillService,
        detectorService,
        forecastService,
        healthService,
        telemetryService,
        storyService,
        tapWarsService: publicTapWarsService,
        outboundService,
      });
      const maintenanceService = new MaintenanceService({
        database: this.#database,
        displayService,
        fillService,
        healthService,
        kegService,
        tapService,
      });
      const liveState = new LiveStateReader({
        tapIds: () =>
          rawTapService
            .listTaps()
            .filter((tap) => tap.enabled && !tap.isRetired)
            .map(({ id }) => id),
        tap: (id, showMystery) =>
          showMystery ? storyService.getRevealedTapState(id) : storyService.getTapState(id),
        equipment: (id) => equipmentService.list().find((equipment) => equipment.id === id),
        equipmentOldAfterMs: () => equipmentService.readingAges().oldAfterMs,
      });
      this.#outboundRuntime = this.#workspaceHooks.simulation
        ? undefined
        : this.#createOutboundRuntime({
            database: this.#database,
            secrets: secretsService,
            outboundService,
            timeZone: householdTimeZone,
            messageNamesResolver,
            liveState,
            watchedEntities: (id) => homeAssistantSensors.watchedEntities(id),
            mqtt: {
              topics: (id) => mqttSensors.topics(id),
              onMessage: (id, message) => mqttSensors.receive(id, message),
              onTooLarge: (id) => mqttSensors.tooLarge(id),
              targets: (id) =>
                liveStateTargets(
                  outboundService.get(id)?.currentVersion?.config,
                  rawTapService.listTaps(),
                  equipmentService.list(),
                ),
              equipmentMetrics: (id) => {
                const equipment = equipmentService.list().find((item) => item.id === id);
                return equipment === undefined ? [] : shownMetrics(equipment);
              },
            },
            ...(this.#outboundTransportRouter === undefined
              ? {}
              : { transportRouter: this.#outboundTransportRouter }),
            onError: () => this.#logger.error("Outbound worker failed"),
          });

      const outboundWorker = this.#outboundRuntime?.worker;
      const connectionService = new ConnectionService({
        database: this.#database,
        telemetryService,
        signalService,
        equipmentService,
        tapService,
        healthService,
        beverageService,
        outboundService,
        readKeyService,
        maintenanceKeyService,
        ...(outboundWorker?.testDestination === undefined
          ? {}
          : { testDestination: (id: string) => outboundWorker.testDestination!(id) }),
        liveStateSentAt: (id) => outboundWorker?.liveStateSentAt?.(id),
        ...(this.#workspaceHooks.simulation
          ? {}
          : { testPolling: (id: string) => pollingService.test(id) }),
      });

      const router = new Router(this.#logger);
      const readinessHandler = (_request: IncomingMessage, response: ServerResponse): void => {
        if (!this.isReady()) {
          sendJson(response, 503, { status: "unavailable" });
          return;
        }
        sendJson(response, 200, {
          status: "ok",
          schemaVersion: CURRENT_SCHEMA_VERSION,
        });
      };
      router.get("/healthz", readinessHandler);
      router.register("HEAD", "/healthz", readinessHandler);

      const idempotency = new AdminIdempotency(
        this.#database,
        this.#workspaceHooks.simulation ? "simulation" : "live",
      );
      registerKegRoutes({ router, kegService, authService, idempotency });
      registerBeverageRoutes({
        router,
        beverageService,
        authService,
        idempotency,
        logger: this.#logger,
      });
      registerFillRoutes({
        router,
        fillService,
        authService,
        idempotency,
        showOnDeck: () => displayService.getBottomLineSettings().showOnDeck,
      });
      registerTapRoutes({ router, tapService, authService, storyService, idempotency });
      registerHealthRoutes({ router, healthService, authService });
      registerTelemetryRoutes({ router, telemetryService, detectorService, authService });
      registerSignalRoutes({ router, signalService });
      registerReadApiRoutes({ router, readKeyService, liveState });
      registerMaintenanceRoutes({
        router,
        maintenanceKeyService,
        maintenanceService,
        tapService,
        kegService,
      });
      registerForecastRoutes({ router, forecastService, authService });
      const clientBuild = registerViteAssets(
        router,
        fileURLToPath(new URL("../dist/client/", import.meta.url)),
        this.#config.requireClientBuild === true,
      );
      const publicShell = createPublicShell(
        clientBuild,
        this.#config.viteDev === true,
        this.#workspaceHooks.simulation === true,
      );
      registerWebRoutes({
        publicShell,
        legacyTapPages: this.#legacyTapPages,
        idempotency,
        judgingService: new JudgingService(this.#database),
        partyJudgingService,
        tastingService,
        tastingPartyService,
        readCalibration: createCalibrationReader(this.#database, (id) => {
          const detail = beverageService.getBeverage(id);
          if (detail.effectivePresentation.beverageType !== "beer") return undefined;
          return {
            name: detail.effectivePresentation.name,
            ...storyService.getRecipeFlavor(detail),
          };
        }),
        router,
        renderer: this.#renderer,
        logger: this.#logger,
        ...(this.#config.canonicalExternalOrigin === undefined
          ? {}
          : { canonicalOrigin: this.#config.canonicalExternalOrigin }),
        ...(this.#config.trustedProxies === undefined
          ? {}
          : { trustedProxies: this.#config.trustedProxies }),
        database: this.#database,
        authService,
        dashboardService,
        storyService,
        displayService,
        beverageService,
        brewingService,
        recipeLibraryService: new RecipeLibraryService(this.#database, { beverageService }),
        kegService,
        fillService,
        forecastService,
        ratingsService,
        tapService,
        telemetryService,
        equipmentService,
        scaleService,
        signalService,
        pollingService,
        homeAssistantSensors,
        mqttSensors,
        readKeyService,
        maintenanceKeyService,
        maintenanceService,
        detectorService,
        healthService,
        liveUpdates,
        tapWarsService,
        publicTapWarsService,
        outboundService,
        connectionService,
        systemService,
        isReady: () => this.isReady(),
      });
      this.#workspaceHooks.onComposed({
        database: this.#database,
        tastingPartyService,
        partyJudgingService,
        authService,
        beverageService,
        kegService,
        fillService,
        tapService,
        telemetryService: this.#workspaceHooks.simulation ? rawTelemetryService : telemetryService,
        equipmentService,
        signalService,
        pollingService,
        detectorService,
        displayService,
        liveUpdates,
        liveState,
      });
      // This route intentionally precedes the generic static-asset route. It
      // emits only validated, same-origin CSS so custom accents and selected
      // fonts never require inline style or a CDN request.
      router.get("/assets/css/display.css", (request, response) => {
        const url = new URL(request.url ?? "/assets/css/display.css", "http://tapboard.local");
        const queryNames = [...url.searchParams.keys()];
        if (
          queryNames.length !== 4 ||
          new Set(queryNames).size !== 4 ||
          !queryNames.every(
            (name) => name === "v" || name === "theme" || name === "accent" || name === "font",
          ) ||
          url.searchParams.get("v") !== DISPLAY_STYLESHEET_VERSION
        ) {
          response.writeHead(400, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const params = validateStylesheetParams(
          url.searchParams.get("theme"),
          url.searchParams.get("accent"),
          url.searchParams.get("font"),
        );
        if (params === undefined) {
          response.writeHead(400, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const generated = generateDisplayStylesheet(params.theme, params.accent, params.font);
        const headers = {
          "content-type": "text/css; charset=utf-8",
          "cache-control": "public, max-age=300, must-revalidate",
          "x-content-type-options": "nosniff",
          etag: generated.etag,
        };
        if (request.headers["if-none-match"] === generated.etag) {
          response.writeHead(304, headers);
          response.end();
          return;
        }
        response.writeHead(200, headers);
        response.end(generated.css);
      });
      registerStaticAssets(router, {
        root: fileURLToPath(new URL("../public/", import.meta.url)),
        cacheControl: "public, max-age=300",
        assets: [
          { kind: "css", file: "tokens.css", path: "css/tokens.css" },
          { kind: "css", file: "components.css", path: "css/components.css" },
          { kind: "css", file: "judging.css", path: "css/judging.css" },
          { kind: "css", file: "dashboard.css", path: "css/dashboard.css" },
          { kind: "css", file: "admin.css", path: "css/admin.css" },
          { kind: "css", file: "admin-console.css", path: "css/admin-console.css" },
          { kind: "svg", file: "favicon.svg", path: "img/favicon.svg" },
          { kind: "js", file: "preference-bootstrap.js", path: "js/preference-bootstrap.js" },
          { kind: "js", file: "display-preferences.js", path: "js/display-preferences.js" },
          { kind: "js", file: "dirty-targets.js", path: "js/dirty-targets.js" },
          { kind: "js", file: "sse.js", path: "js/sse.js" },
          { kind: "js", file: "dashboard.js", path: "js/dashboard.js" },
          { kind: "js", file: "tap-wars-banner.js", path: "js/tap-wars-banner.js" },
          { kind: "js", file: "vessel-renderer.js", path: "js/vessel-renderer.js" },
          { kind: "js", file: "vessel-fill.js", path: "js/vessel-fill.js" },
          { kind: "js", file: "story.js", path: "js/story.js" },
          { kind: "js", file: "admin-display.js", path: "js/admin-display.js" },
          { kind: "js", file: "admin-preview.js", path: "js/admin-preview.js" },
          { kind: "js", file: "admin-shell.js", path: "js/admin-shell.js" },
          { kind: "js", file: "admin-autosave.js", path: "js/admin-autosave.js" },
          { kind: "js", file: "admin-colour-picker.js", path: "js/admin-colour-picker.js" },
          { kind: "js", file: "tasting.js", path: "js/tasting.js" },
          { kind: "js", file: "tasting-party.js", path: "js/tasting-party.js" },
          { kind: "js", file: "judging.js", path: "js/judging.js" },
          { kind: "js", file: "judging-party.js", path: "js/judging-party.js" },
          { kind: "js", file: "judging-print.js", path: "js/judging-print.js" },
          { kind: "js", file: "admin-tap-wars.js", path: "js/admin-tap-wars.js" },
          { kind: "js", file: "simulator.js", path: "js/simulator.js" },
          { kind: "js", file: "weigh.js", path: "js/weigh.js" },
          { kind: "js", file: "workspace.js", path: "js/workspace.js" },
          { kind: "js", file: "public-reload.js", path: "js/public-reload.js" },
          { kind: "font", file: "outfit-6c18d579.woff2", path: "fonts/outfit-6c18d579.woff2" },
          { kind: "font", file: "inter-3100e775.woff2", path: "fonts/inter-3100e775.woff2" },
          { kind: "font", file: "roboto-1404ca34.woff2", path: "fonts/roboto-1404ca34.woff2" },
          { kind: "font", file: "fredoka-99d6c78e.woff2", path: "fonts/fredoka-99d6c78e.woff2" },
          {
            kind: "font",
            file: "montserrat-06b16db7.woff2",
            path: "fonts/montserrat-06b16db7.woff2",
          },
          {
            kind: "font",
            file: "barlow_condensed-7fff1bb2.woff2",
            path: "fonts/barlow_condensed-7fff1bb2.woff2",
          },
          {
            kind: "font",
            file: "bree_serif-ca092b41.woff2",
            path: "fonts/bree_serif-ca092b41.woff2",
          },
          { kind: "font", file: "bungee-126eec70.woff2", path: "fonts/bungee-126eec70.woff2" },
          { kind: "font", file: "rye-00de26ff.woff2", path: "fonts/rye-00de26ff.woff2" },
          {
            kind: "font",
            file: "special_elite-770493d8.woff2",
            path: "fonts/special_elite-770493d8.woff2",
          },
        ],
      });

      this.#httpServer = this.#createHttpServer({
        router,
        logger: this.#logger,
        shutdownGraceMs: this.#config.shutdownGraceMs,
        viteDev: this.#config.viteDev === true,
      });
      const address = await this.#httpServer.start(this.#config.host, this.#config.port);
      if (this.#stopRequested) {
        throw new Error("Application startup was interrupted by shutdown");
      }
      detectorService.startMaintenance({
        onError: () => this.#logger.error("Detector maintenance failed"),
      });
      healthService.startMaintenance();
      systemService.startMaintenance();
      this.#stopConnectivityMonitor = startConnectivityMonitor({
        readState: () => dashboardService.getHeader().connectivity,
        onChange: () =>
          liveUpdates.publish({ name: "integration_status.updated", target: "header" }),
        onError: () => this.#logger.error("Connectivity status refresh failed"),
      });
      this.#address = address;
      this.#state = "ready";
      if (this.#outboundRuntime !== undefined) {
        if (this.#outboundRuntime.start !== undefined) this.#outboundRuntime.start();
        else this.#outboundRuntime.worker.start();
      }
      if (!this.#workspaceHooks.simulation) {
        beverageService.startPeriodicSync();
        pollingService.start();
        homeAssistantSensors.start();
      }
      return address;
    } catch (error) {
      this.#state = "failed";
      this.#address = undefined;
      await this.#disposeResources();
      throw error;
    } finally {
      this.#starting = undefined;
    }
  }

  stop(): Promise<void> {
    if (this.#stopping !== undefined) return this.#stopping;
    if (this.#state === "stopped") return Promise.resolve();

    this.#stopRequested = true;
    if (this.#state !== "failed") this.#state = "stopping";
    this.#address = undefined;
    this.#stopping = this.#stop();
    return this.#stopping;
  }

  async #stop(): Promise<void> {
    // Startup owns acquisition until it settles. Its failure path uses the same
    // disposer, so a shutdown during an awaited bind cannot miss late resources.
    if (this.#starting !== undefined) await this.#starting.catch(() => undefined);
    const failure = await this.#disposeResources();
    this.#state = "stopped";
    if (failure !== undefined) {
      throw failure.error instanceof Error
        ? failure.error
        : new Error("Application shutdown failed");
    }
  }

  address(): HttpServerAddress | undefined {
    return this.#address;
  }

  isReady(): boolean {
    return this.#state === "ready" && this.#database?.isOpen === true;
  }

  renderer(): Renderer | undefined {
    return this.#renderer;
  }

  async #disposeResources(): Promise<{ readonly error: unknown } | undefined> {
    // Relinquish ownership before calling any disposer, including one that
    // throws. Every acquired resource gets one attempt in dependency order.
    const system = this.#systemService;
    const connectivity = this.#stopConnectivityMonitor;
    const outbound = this.#outboundRuntime;
    const polling = this.#pollingService;
    const sensors = this.#homeAssistantSensors;
    const live = this.#liveUpdates;
    const beverages = this.#beverageService;
    const health = this.#healthService;
    const detector = this.#detectorService;
    const http = this.#httpServer;
    const database = this.#database;
    this.#systemService = undefined;
    this.#stopConnectivityMonitor = undefined;
    this.#outboundRuntime = undefined;
    this.#pollingService = undefined;
    this.#homeAssistantSensors = undefined;
    this.#liveUpdates = undefined;
    this.#beverageService = undefined;
    this.#healthService = undefined;
    this.#detectorService = undefined;
    this.#httpServer = undefined;
    this.#database = undefined;
    this.#renderer = undefined;
    let failure: { readonly error: unknown } | undefined;
    const recordFailure = (resource: string, error: unknown): void => {
      failure ??= { error };
      // Fixed resource labels only: cleanup exceptions may contain secrets,
      // paths, URLs, or arbitrary non-Error values from an injected adapter.
      try {
        this.#logger.error("Application cleanup failed", { resource });
      } catch {
        // A custom logger must not prevent the remaining disposal attempts.
      }
    };
    const stop = (resource: string, dispose: () => void): void => {
      try {
        dispose();
      } catch (error) {
        recordFailure(resource, error);
      }
    };
    stop("system", () => system?.stopMaintenance());
    stop("connectivity", () => connectivity?.());
    stop("outbound", () => {
      if (outbound?.stop !== undefined) outbound.stop();
      else outbound?.worker.stop();
    });
    stop("polling", () => polling?.stop());
    stop("sensors", () => sensors?.stop());
    stop("live", () => live?.stop());
    stop("beverages", () => beverages?.dispose());
    stop("health", () => health?.stopMaintenance());
    stop("detector", () => detector?.stopMaintenance());
    try {
      await http?.stop();
    } catch (error) {
      recordFailure("http", error);
    }
    stop("database", () => database?.close());
    return failure;
  }
}

export function createApplication(options: CreateApplicationOptions = {}): Application {
  return new WorkspaceApplication(
    options,
    (runtimeOptions, hooks) => new FoundationApplication(runtimeOptions, hooks),
  );
}
