import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import type { Renderer } from "../../infrastructure/rendering/renderer.ts";
import type { Logger } from "../../infrastructure/logging.ts";
import type { AuthService } from "../auth/service.ts";
import type { ConnectionService } from "../connectors/service.ts";
import type { DashboardService } from "../dashboard/service.ts";
import type { PublicStoryService } from "../story/service.ts";
import type { DisplaySettingsService } from "../display/service.ts";
import type { BrewingService } from "../beverages/brewing-service.ts";
import type { RecipeLibraryService } from "../beverages/recipe-files/library.ts";
import type { BeverageService } from "../beverages/service.ts";
import type { EquipmentService } from "../equipment/service.ts";
import type { KegService } from "../kegs/service.ts";
import type { FillService } from "../fills/service.ts";
import type { ForecastService } from "../forecasting/service.ts";
import type { TapService } from "../taps/service.ts";
import type { HomeAssistantSensors } from "../signals/home-assistant.ts";
import type { MqttSensors } from "../signals/mqtt.ts";
import type { MaintenanceService } from "../maintenance/service.ts";
import type { ClientKeyService } from "../read-api/service.ts";
import type { PollingService } from "../signals/polling.ts";
import type { RatingsService } from "../ratings/service.ts";
import type { ScaleService } from "../scales/service.ts";
import type { SignalService } from "../signals/service.ts";
import type { TelemetryService } from "../telemetry/service.ts";
import type { DetectorService } from "../telemetry/detector-service.ts";
import type { HealthService } from "../health/service.ts";
import type { LiveUpdateService } from "../live/service.ts";
import type { TapWarService } from "../tap-wars/service.ts";
import type { PublicTapWarsService } from "../tap-wars/public.ts";
import type { OutboundService } from "../outbound/service.ts";
import type { SystemService } from "../system/index.ts";

export interface WebRouteDependencies {
  readonly idempotency?: import("../admin-api/idempotency.ts").AdminIdempotency;
  readonly publicShell?: import("./shell.ts").PublicShell;
  readonly partyJudgingService: import("../judging/party-service.ts").PartyJudgingService;
  readonly judgingService: import("../judging/service.ts").JudgingService;
  readonly tastingService: import("../tasting/service.ts").TastingService;
  readonly tastingPartyService: import("../tasting-parties/service.ts").TastingPartyService;
  readonly readCalibration: ReturnType<
    typeof import("../tasting/calibration.ts").createCalibrationReader
  >;
  readonly logger?: Logger;
  readonly router: Router;
  readonly renderer: Renderer;
  readonly canonicalOrigin?: string;
  /** Proxies whose `X-Forwarded-For` names the visitor. */
  readonly trustedProxies?: readonly string[];
  /** For what several features change together. */
  readonly database: DatabaseConnection;
  readonly authService: AuthService;
  readonly dashboardService: DashboardService;
  readonly storyService: PublicStoryService;
  readonly displayService: DisplaySettingsService;
  readonly beverageService: BeverageService;
  readonly brewingService: BrewingService;
  readonly recipeLibraryService: RecipeLibraryService;
  readonly kegService: KegService;
  readonly fillService: FillService;
  readonly forecastService: ForecastService;
  readonly ratingsService: RatingsService;
  readonly tapService: TapService;
  readonly telemetryService: TelemetryService;
  readonly equipmentService: EquipmentService;
  readonly scaleService: ScaleService;
  readonly signalService: SignalService;
  readonly pollingService: PollingService;
  readonly homeAssistantSensors: HomeAssistantSensors;
  readonly mqttSensors: MqttSensors;
  readonly readKeyService: ClientKeyService;
  readonly maintenanceKeyService: ClientKeyService;
  readonly maintenanceService: MaintenanceService;
  readonly detectorService: DetectorService;
  readonly healthService: HealthService;
  readonly liveUpdates: LiveUpdateService;
  readonly tapWarsService: TapWarService;
  readonly publicTapWarsService: PublicTapWarsService;
  /** Optional until the application composition wires Issue 79 outbound UI. */
  readonly outboundService?: OutboundService;
  readonly connectionService: ConnectionService;
  readonly systemService?: SystemService;
  readonly isReady?: () => boolean;
}

export type RegisterPublicRoutesDependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "authService"
  | "canonicalOrigin"
  | "dashboardService"
  | "displayService"
  | "liveUpdates"
  | "logger"
  | "publicTapWarsService"
  | "renderer"
  | "router"
  | "storyService"
  | "tapWarsService"
  | "ratingsService"
>;
export type RegisterAuthenticationRoutesDependencies = Pick<
  WebRouteDependencies,
  | "liveUpdates"
  | "publicShell"
  | "authService"
  | "canonicalOrigin"
  | "displayService"
  | "logger"
  | "renderer"
  | "router"
  | "trustedProxies"
>;
export type AdminOverviewDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "connectionService"
  | "dashboardService"
  | "equipmentService"
  | "fillService"
  | "healthService"
  | "kegService"
  | "logger"
  | "publicShell"
  | "router"
  | "tapService"
>;
export type RegisterConnectionPagesDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "beverageService"
  | "canonicalOrigin"
  | "connectionService"
  | "displayService"
  | "equipmentService"
  | "homeAssistantSensors"
  | "logger"
  | "mqttSensors"
  | "outboundService"
  | "maintenanceKeyService"
  | "pollingService"
  | "readKeyService"
  | "renderer"
  | "router"
  | "signalService"
  | "tapService"
  | "telemetryService"
>;
export type RegisterEquipmentPagesDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "canonicalOrigin"
  | "displayService"
  | "equipmentService"
  | "healthService"
  | "logger"
  | "renderer"
  | "router"
>;
export type RegisterBeveragePagesDependencies = Pick<
  WebRouteDependencies,
  | "tastingService"
  | "readCalibration"
  | "authService"
  | "beverageService"
  | "brewingService"
  | "recipeLibraryService"
  | "displayService"
  | "fillService"
  | "kegService"
  | "logger"
  | "renderer"
  | "router"
  | "storyService"
  | "ratingsService"
  | "publicShell"
  | "idempotency"
  | "canonicalOrigin"
> &
  Partial<Pick<WebRouteDependencies, "liveUpdates">>;
export type RegisterKegRoomPagesDependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "idempotency"
  | "authService"
  | "beverageService"
  | "canonicalOrigin"
  | "dashboardService"
  | "displayService"
  | "fillService"
  | "forecastService"
  | "kegService"
  | "logger"
  | "router"
  | "tapService"
  | "ratingsService"
> &
  Partial<Pick<WebRouteDependencies, "liveUpdates">>;
export type RegisterKegPagesDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "publicShell"
  | "idempotency"
  | "dashboardService"
  | "displayService"
  | "fillService"
  | "canonicalOrigin"
  | "kegService"
  | "logger"
  | "maintenanceService"
  | "router"
>;
export type RegisterTapPagesDependencies = Pick<
  WebRouteDependencies,
  | "tastingService"
  | "publicShell"
  | "idempotency"
  | "authService"
  | "canonicalOrigin"
  | "dashboardService"
  | "detectorService"
  | "displayService"
  | "fillService"
  | "healthService"
  | "logger"
  | "renderer"
  | "router"
  | "signalService"
  | "systemService"
  | "tapService"
  | "telemetryService"
> &
  Partial<Pick<WebRouteDependencies, "liveUpdates">>;
export type RegisterScalePagesDependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "idempotency"
  | "liveUpdates"
  | "authService"
  | "canonicalOrigin"
  | "displayService"
  | "fillService"
  | "kegService"
  | "logger"
  | "router"
  | "scaleService"
  | "tapService"
>;
export type RegisterTagPagesDependencies = Pick<
  WebRouteDependencies,
  | "tastingService"
  | "authService"
  | "publicShell"
  | "idempotency"
  | "liveUpdates"
  | "canonicalOrigin"
  | "database"
  | "displayService"
  | "fillService"
  | "healthService"
  | "kegService"
  | "logger"
  | "maintenanceService"
  | "renderer"
  | "router"
  | "storyService"
  | "tapService"
>;
export type RegisterTapWarsPagesDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "canonicalOrigin"
  | "displayService"
  | "idempotency"
  | "liveUpdates"
  | "logger"
  | "publicShell"
  | "publicTapWarsService"
  | "renderer"
  | "router"
  | "tapService"
  | "tapWarsService"
>;
export type RegisterDisplayPagesDependencies = Pick<
  WebRouteDependencies,
  "authService" | "displayService" | "logger" | "renderer" | "router"
>;
export type RegisterSystemPagesDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "connectionService"
  | "dashboardService"
  | "displayService"
  | "isReady"
  | "liveUpdates"
  | "logger"
  | "renderer"
  | "router"
  | "systemService"
  | "partyJudgingService"
  | "tastingService"
  | "trustedProxies"
>;
export type RegisterAdminEventRoutesDependencies = Pick<
  WebRouteDependencies,
  "authService" | "liveUpdates" | "router" | "publicShell"
>;
export type RegisterAdminTapWarsApiDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "displayService"
  | "publicTapWarsService"
  | "router"
  | "tapService"
  | "tapWarsService"
>;
export type RegisterSystemMutationsDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "canonicalOrigin"
  | "logger"
  | "router"
  | "systemService"
  | "tastingService"
  | "partyJudgingService"
>;
export type RegisterDisplayMutationsDependencies = Pick<
  WebRouteDependencies,
  "authService" | "canonicalOrigin" | "displayService" | "logger" | "router"
>;
export type RegisterBeverageMutationsDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "beverageService"
  | "brewingService"
  | "recipeLibraryService"
  | "canonicalOrigin"
  | "fillService"
  | "logger"
  | "router"
  | "publicShell"
  | "idempotency"
>;
export type RegisterKegRoomMutationsDependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "idempotency"
  | "authService"
  | "canonicalOrigin"
  | "fillService"
  | "logger"
  | "ratingsService"
  | "router"
  | "tapService"
>;
export type RegisterKegMutationsDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "publicShell"
  | "idempotency"
  | "canonicalOrigin"
  | "displayService"
  | "kegService"
  | "logger"
  | "maintenanceService"
  | "router"
>;
export type RegisterTapMutationsDependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "idempotency"
  | "authService"
  | "canonicalOrigin"
  | "detectorService"
  | "displayService"
  | "logger"
  | "maintenanceService"
  | "healthService"
  | "router"
  | "tapService"
  | "telemetryService"
  | "renderer"
>;
export type RegisterConnectionMutationsDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "beverageService"
  | "canonicalOrigin"
  | "connectionService"
  | "displayService"
  | "equipmentService"
  | "logger"
  | "outboundService"
  | "maintenanceKeyService"
  | "pollingService"
  | "readKeyService"
  | "renderer"
  | "router"
  | "signalService"
  | "tapService"
  | "telemetryService"
>;
export type RegisterTapWarsMutationsDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "canonicalOrigin"
  | "idempotency"
  | "logger"
  | "publicShell"
  | "router"
  | "tapService"
  | "tapWarsService"
>;
export type TapWarMysteryDependencies = Pick<WebRouteDependencies, "tapService" | "tapWarsService">;
export type RenderTapDetailDependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "canonicalOrigin"
  | "dashboardService"
  | "detectorService"
  | "displayService"
  | "fillService"
  | "healthService"
  | "logger"
  | "renderer"
  | "signalService"
  | "systemService"
  | "tapService"
  | "telemetryService"
> &
  Partial<Pick<WebRouteDependencies, "liveUpdates">>;
export type RequireSystemServiceDependencies = Pick<WebRouteDependencies, "systemService">;
export type BrewfatherPathDependencies = Pick<WebRouteDependencies, "beverageService">;
export type ConnectionStateDependencies = Pick<WebRouteDependencies, "displayService">;
export type RequireOutboundServiceDependencies = Pick<WebRouteDependencies, "outboundService">;
export type RenderAdminDependencies = Pick<WebRouteDependencies, "displayService" | "renderer">;
export type RegisterConnectionMappingDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "canonicalOrigin"
  | "connectionService"
  | "displayService"
  | "equipmentService"
  | "homeAssistantSensors"
  | "logger"
  | "mqttSensors"
  | "renderer"
  | "router"
  | "signalService"
  | "tapService"
>;
export type TargetDependencies = Pick<WebRouteDependencies, "equipmentService" | "tapService">;
export type MaintenanceKeyDetailDependencies = Pick<
  WebRouteDependencies,
  "canonicalOrigin" | "maintenanceKeyService"
>;
export type ReadKeyDetailDependencies = TargetDependencies &
  Pick<WebRouteDependencies, "readKeyService">;
export type ConnectionOutputsDependencies = Pick<
  WebRouteDependencies,
  "displayService" | "equipmentService" | "tapService"
>;
export type RegisterConnectionOutputsDependencies = ConnectionOutputsDependencies &
  Pick<
    WebRouteDependencies,
    | "authService"
    | "canonicalOrigin"
    | "connectionService"
    | "logger"
    | "outboundService"
    | "renderer"
    | "router"
  >;
export type RegisterAdminFormPageDependencies = Pick<
  WebRouteDependencies,
  "authService" | "canonicalOrigin" | "logger" | "router"
>;
export type RegisterAdminGetDependencies = Pick<
  WebRouteDependencies,
  "authService" | "displayService" | "logger" | "router" | "publicShell"
> &
  Partial<Pick<WebRouteDependencies, "liveUpdates">>;
export type RunAdminAutosaveDependencies = Pick<
  WebRouteDependencies,
  "authService" | "canonicalOrigin" | "logger"
>;
export type RegisterAdminActionDependencies = Pick<
  WebRouteDependencies,
  "authService" | "canonicalOrigin" | "logger" | "router"
>;
export type RegisterAdminNotFoundDependencies = Pick<
  WebRouteDependencies,
  | "authService"
  | "dashboardService"
  | "displayService"
  | "renderer"
  | "router"
  | "publicShell"
  | "liveUpdates"
>;
export type SendTapWarsVoteErrorDependencies = Pick<WebRouteDependencies, "publicTapWarsService">;
export type AdminTapWarsPageDataDependencies = Pick<
  WebRouteDependencies,
  "displayService" | "publicTapWarsService" | "tapService" | "tapWarsService"
>;
export type MachineKeyPageDataDependencies = Pick<
  WebRouteDependencies,
  "canonicalOrigin" | "displayService"
>;
