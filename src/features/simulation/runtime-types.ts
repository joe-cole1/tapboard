import type { AdminIdempotency } from "../admin-api/idempotency.ts";
import type { PartyJudgingService } from "../judging/party-service.ts";
import type { AuthService } from "../auth/service.ts";
import type { BeverageService } from "../beverages/service.ts";
import type { KegService } from "../kegs/service.ts";
import type { FillService } from "../fills/service.ts";
import type { TapService } from "../taps/service.ts";
import type { TelemetryService } from "../telemetry/service.ts";
import type { PollingService } from "../signals/polling.ts";
import type { SignalService } from "../signals/service.ts";
import type { DetectorService } from "../telemetry/detector-service.ts";
import type { DisplaySettingsService } from "../display/service.ts";
import type { EquipmentService } from "../equipment/service.ts";
import type { LiveStateReader } from "../outbound/live-state.ts";
import type { LiveUpdateService } from "../live/service.ts";
import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import type { TastingPartyService } from "../tasting-parties/service.ts";

/** Composition-only seam; each workspace owns its domain services and connection. */
export interface SimulationRuntimeServices {
  readonly database: DatabaseConnection;
  readonly tastingPartyService: TastingPartyService;
  readonly partyJudgingService: PartyJudgingService;
  readonly authService: AuthService;
  readonly idempotency: AdminIdempotency;
  readonly beverageService: BeverageService;
  readonly kegService: KegService;
  readonly fillService: FillService;
  readonly tapService: TapService;
  readonly telemetryService: TelemetryService;
  readonly equipmentService: EquipmentService;
  readonly signalService: SignalService;
  readonly pollingService: PollingService;
  readonly detectorService: DetectorService;
  readonly displayService: DisplaySettingsService;
  readonly liveUpdates: LiveUpdateService;
  readonly liveState: LiveStateReader;
}

export interface WorkspaceRuntimeHooks {
  readonly authService?: AuthService;
  readonly simulation?: boolean;
  /** A Tap may look different now. */
  readonly onTapChanged?: (tapId: string) => void;
  readonly onComposed: (services: SimulationRuntimeServices) => void;
}
