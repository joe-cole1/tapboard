import type { SessionMaterial } from "../auth/service.ts";
import type { ScaleLoad } from "./types.ts";
import type { UnitSystem } from "../web/admin/units.ts";

/** A simulated sensor, without its credentials. */
export interface SimulationSensorView {
  readonly tapId: string;
  readonly tapNumber: number;
  readonly label: string;
  readonly remainingMl: number;
  readonly temperatureC: number;
  readonly online: boolean;
  readonly noiseEnabled: boolean;
  readonly pouring: boolean;
  readonly status: string;
  readonly error: string | null;
  readonly load: ScaleLoad | null;
}

/** The last live-state message about a sample Tap or the sample tank. */
export interface SimulationMessageView {
  readonly key: string;
  readonly label: string;
  /** Where a broker would get it. */
  readonly topic: string;
  readonly json: string;
}

export interface SimulationStatus {
  readonly enabled: boolean;
  readonly revision: number;
  readonly changing: boolean;
  readonly unitSystem: UnitSystem;
  readonly sensors: readonly SimulationSensorView[];
  readonly messages: readonly SimulationMessageView[];
  /** What a read key would get. */
  readonly readAnswer: string | null;
}

export interface SimulationController {
  status(): SimulationStatus;
  setEnabled(enabled: boolean, sessionToken: string): Promise<SessionMaterial>;
  reset(sessionToken: string): Promise<SessionMaterial>;
  pour(tapId: string, ounces: number): void;
  setOnline(tapId: string, online: boolean): void;
  setNoise(tapId: string, enabled: boolean): void;
  setLoad(tapId: string, load: ScaleLoad): void;
}
