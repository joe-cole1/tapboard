export type ReadingQuantity =
  | "mass"
  | "remaining_volume"
  | "fill_ratio"
  | "dispensed_volume"
  | "flow_rate"
  | "temperature"
  | "pressure";

export type ReadingQuality = "ok" | "suspect" | "stale" | "interpolated";

export type ReadingTarget =
  | { readonly kind: "unbound" }
  | { readonly kind: "tap"; readonly tapId: string }
  | { readonly kind: "keg"; readonly kegId: string }
  | { readonly kind: "line"; readonly tapId: string }
  | { readonly kind: "equipment"; readonly equipmentId: string };

export interface CanonicalReading {
  readonly sourceId: string;
  /** Stable logical channel key within this source. */
  readonly channel: string;
  readonly quantity: ReadingQuantity;
  readonly unit: "g" | "ml" | "ratio" | "ml_s" | "c" | "kpa";
  readonly value: number;
  readonly measuredAtMs: number;
  readonly receivedAtMs: number;
  readonly quality: ReadingQuality;
  readonly target: ReadingTarget;
}
