import { type HealthCheckId } from "../../health/types.ts";
import type { Measurement } from "./units.ts";

export interface AdminConfigFieldPresentation {
  readonly label: string;
  readonly help: string;
  /** A measured value, shown and typed in the Units setting. */
  readonly measure?: Measurement;
  /** The unit of a value that is the same in both systems. */
  readonly unit?: string;
}

const CHECK_ON: AdminConfigFieldPresentation = {
  label: "Watch this",
  help: "Turn this check on or off for this Tap.",
};

export const HEALTH_SECTION_PRESENTATION: Record<
  HealthCheckId,
  {
    readonly title: string;
    readonly description: string;
    readonly fields: Record<string, AdminConfigFieldPresentation>;
  }
> = {
  low_keg: {
    title: "Low keg level",
    description: "Warns when the keg is running low.",
    fields: {
      enabled: CHECK_ON,
      thresholdPercent: { label: "Warn at", help: "Warn at or below this much beer.", unit: "%" },
      criticalPercent: {
        label: "Critical at",
        help: "Critical at or below this much beer.",
        unit: "%",
      },
      fixedThresholdMl: {
        label: "Warn at a fixed amount",
        help: "Also warn at or below this amount. 0 uses only the percentages.",
        measure: "pourVolume",
      },
      settlingMs: {
        label: "Wait before warning",
        help: "The level must stay low for this long.",
        measure: "minutes",
      },
      emptySoonDays: {
        label: "Tell me before it's empty",
        help: "Send a message this many days before the keg is probably empty. 0 turns it off.",
        unit: "days",
      },
    },
  },
  scale_availability: {
    title: "Scale readings",
    description: "Warns when this Tap's scale stops sending readings.",
    fields: {
      enabled: CHECK_ON,
      degradedAfterMs: {
        label: "Late after",
        help: "The Tap needs attention after this long without a reading.",
        measure: "minutes",
      },
      activeAfterMs: {
        label: "Missing after",
        help: "Warn after this long without a reading.",
        measure: "minutes",
      },
    },
  },
  suspected_leak: {
    title: "Suspected leak",
    description: "Warns when the level falls and nobody is pouring.",
    fields: {
      enabled: CHECK_ON,
      lossThresholdMl: {
        label: "Loss that counts as a leak",
        help: "Warn when at least this much is lost without a pour.",
        measure: "pourVolume",
      },
      windowMs: {
        label: "Time to measure the loss",
        help: "The loss must happen within this time.",
        measure: "minutes",
      },
      pourGraceMs: {
        label: "Ignore after a pour",
        help: "Movement this soon after a pour is not a leak.",
        measure: "minutes",
      },
      settlingMs: {
        label: "Wait for a steady level",
        help: "The level must hold still for this long first.",
        measure: "minutes",
      },
      resetMovementMl: {
        label: "Start over after a movement of",
        help: "A larger change means the keg was moved, so measuring starts again.",
        measure: "pourVolume",
      },
      maxSamples: {
        label: "Readings to compare",
        help: "The most readings to use.",
        unit: "readings",
      },
    },
  },
  serving_temperature: {
    title: "Serving temperature",
    description: "Warns when the beer is too warm or too cold.",
    fields: {
      enabled: CHECK_ON,
      normalMinC: {
        label: "Coldest normal",
        help: "Warn below this temperature.",
        measure: "temperature",
      },
      normalMaxC: {
        label: "Warmest normal",
        help: "Warn above this temperature.",
        measure: "temperature",
      },
      criticalMinC: {
        label: "Coldest allowed",
        help: "Critical at or below this temperature.",
        measure: "temperature",
      },
      criticalMaxC: {
        label: "Warmest allowed",
        help: "Critical at or above this temperature.",
        measure: "temperature",
      },
      durationMs: {
        label: "Wait before warning",
        help: "The temperature must stay out of range for this long.",
        measure: "minutes",
      },
    },
  },
  line_cleaning_due: {
    title: "Line cleaning",
    description: "Reminds you to clean the beer line.",
    fields: {
      enabled: CHECK_ON,
      intervalDays: { label: "Clean every", help: "Days between line cleanings.", unit: "days" },
      criticalGraceDays: {
        label: "Critical when late by",
        help: "Days after the due date before it becomes critical.",
        unit: "days",
      },
    },
  },
  slow_leak: {
    title: "Slow leak",
    description:
      "Warns when the keg loses about a small glass of beer between 2 and 6 AM, two nights in a row, and nobody poured.",
    fields: { enabled: CHECK_ON },
  },
  serving_pressure: {
    title: "Serving pressure",
    description: "Warns when the gauge pressure is too low or too high.",
    fields: {
      enabled: CHECK_ON,
      normalMin: { label: "Lowest normal", help: "Warn below this pressure.", measure: "pressure" },
      normalMax: {
        label: "Highest normal",
        help: "Warn above this pressure.",
        measure: "pressure",
      },
      criticalMin: {
        label: "Lowest allowed",
        help: "Critical below this pressure.",
        measure: "pressure",
      },
      criticalMax: {
        label: "Highest allowed",
        help: "Critical above this pressure.",
        measure: "pressure",
      },
      durationMs: {
        label: "Wait before warning",
        help: "The pressure must stay out of range for this long.",
        measure: "minutes",
      },
    },
  },
};

/** Why a check says what it says, for the reasons worth reading; others add nothing. */
const HEALTH_REASON_LABELS: Readonly<Record<string, string>> = {
  capacity_inconsistent: "the reading does not fit the keg's capacity",
  detector_waiting: "waiting for a steady level",
  detector_warning: "the level is not steady",
  leak_window_settling: "waiting for a steady level",
  line_cleaned_missing: "no cleaning recorded yet",
  line_cleaning_critical: "long overdue",
  line_cleaning_due: "due now",
  missing_measurement: "no reading yet",
  no_active_epoch: "nothing on tap",
  no_authority: "no sensor chosen",
  overnight_waiting: "waiting for a night to compare",
  scale_degraded: "the last reading is old",
  scale_unavailable: "no readings are arriving",
  stale_measurement: "the last reading is old",
  threshold_settling: "checking that it lasts",
};

export function healthReasonLabel(reason: string | null): string | null {
  return reason === null ? null : (HEALTH_REASON_LABELS[reason] ?? null);
}
