export interface SimulationView {
  readonly enabled: boolean;
  readonly revision: number;
  readonly changing: boolean;
  /** The pours that the workspace's units offer. `field` names the unit its number is in. */
  readonly pour: {
    readonly field: "ounces" | "milliliters";
    readonly unit: string;
    readonly presets: readonly number[];
    readonly custom: number;
    readonly minimum: number;
    readonly maximum: number;
  };
  readonly sensors: readonly {
    readonly tapId: string;
    readonly tapNumber: number;
    readonly label: string;
    readonly remainingMl: number;
    readonly remainingLabel: string;
    readonly temperatureLabel: string;
    readonly online: boolean;
    readonly noiseEnabled: boolean;
    readonly pouring: boolean;
    readonly status: string;
    readonly statusLabel: string;
    readonly pourBlocked: boolean;
    readonly error: string | null;
    readonly loads: readonly {
      readonly value: string;
      readonly label: string;
      readonly current: boolean;
    }[];
  }[];
  /** The last live state about each sample Tap and the sample tank. */
  readonly messages: readonly {
    readonly key: string;
    readonly label: string;
    readonly topic: string;
    readonly json: string;
  }[];
  readonly readAnswer: string | null;
}
