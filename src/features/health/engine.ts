import {
  DEFAULT_HEALTH_CONFIG,
  THRESHOLD_HEALTH_CHECKS,
  calculateLineCleaningDue,
  mergeHealthConfig,
} from "./config.ts";
import { isLeakingSlowly } from "./slow-leak.ts";
import { validateHealthConfigOverride, validateHealthEvidence } from "./health-validation.ts";
import {
  HEALTH_CHECK_IDS,
  type HealthAuthoritativeMeasurement,
  type HealthCheckId,
  type HealthConfig,
  type HealthConfigOverride,
  type HealthCurrentEpochEvidence,
  type HealthDiagnosticCode,
  type HealthEpochPhase,
  type HealthEvaluation,
  type HealthEvaluationInput,
  type HealthEvaluationSet,
  type HealthEvaluationTimers,
  type HealthEvidence,
  type HealthLeakSample,
  type HealthReason,
  type HealthSeverity,
  type HealthState,
  type ThresholdHealthCheckId,
  type ThresholdHealthConfig,
} from "./types.ts";

const EMPTY_TIMERS: HealthEvaluationTimers = {
  lowKegBelowSinceMs: null,
  scaleUnavailableSinceMs: null,
  temperatureOutsideSinceMs: null,
  temperatureLastMeasuredAtMs: null,
  thresholdOutsideSinceMs: null,
  thresholdLastMeasuredAtMs: null,
  leakSuppressedUntilMs: null,
};

const SCALE_DEGRADED_FALLBACK_MS = 5 * 60_000;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timersFor(input: HealthEvaluationInput): HealthEvaluationTimers {
  const previous = input.previous?.timers;
  return Object.fromEntries(
    Object.keys(EMPTY_TIMERS).map((timer) => [
      timer,
      finite(previous?.[timer as keyof HealthEvaluationTimers]),
    ]),
  ) as unknown as HealthEvaluationTimers;
}

function samplesFor(input: HealthEvaluationInput): readonly HealthLeakSample[] {
  const samples: unknown = input.previous?.leakSamples ?? [];
  if (!Array.isArray(samples)) return [];
  const typedSamples: readonly unknown[] = samples;
  return typedSamples.filter(isHealthLeakSample);
}

function isHealthLeakSample(value: unknown): value is HealthLeakSample {
  if (typeof value !== "object" || value === null) return false;
  const sample = value as Record<string, unknown>;
  return (
    typeof sample.epochId === "string" &&
    finite(sample.atMs) !== null &&
    finite(sample.volumeMl) !== null
  );
}

/** How old a reading may be before it no longer counts as current. */
export function readingFreshnessMs(config: HealthConfig): number {
  const value = finite(config.scale_availability.degradedAfterMs);
  return value === null ? SCALE_DEGRADED_FALLBACK_MS : value;
}

function hasAuthority(input: HealthEvaluationInput): boolean {
  return finite(input.authorityChangedAtMs) !== null;
}

function hasTemperatureAuthority(input: HealthEvaluationInput): boolean {
  return finite(input.temperatureAuthorityChangedAtMs) !== null;
}

function isRetired(input: HealthEvaluationInput): boolean {
  return input.retired === true;
}

function measurementIsUsable(measurement: HealthAuthoritativeMeasurement | null): boolean {
  return (
    measurement !== null &&
    typeof measurement.measurementId === "string" &&
    measurement.measurementId.length > 0 &&
    finite(measurement.measuredAtMs) !== null &&
    finite(measurement.receivedAtMs) !== null
  );
}

function measurementAgeMs(
  nowMs: number,
  measurement: HealthAuthoritativeMeasurement | null,
): number | null {
  const measuredAtMs = finite(measurement?.measuredAtMs);
  return measuredAtMs === null ? null : nowMs - measuredAtMs;
}

function epochMeasurementAtMs(
  input: HealthEvaluationInput,
  epoch: HealthCurrentEpochEvidence | null,
): number | null {
  return finite(epoch?.lastMeasuredAtMs) ?? finite(input.latestMeasurement?.measuredAtMs);
}

function epochVolumeValid(epoch: HealthCurrentEpochEvidence | null): boolean {
  const capacity = finite(epoch?.capacityMl);
  const volume = finite(epoch?.stabilizedVolumeMl);
  return (
    epoch !== null &&
    typeof epoch.epochId === "string" &&
    epoch.epochId.length > 0 &&
    capacity !== null &&
    capacity > 0 &&
    volume !== null &&
    volume >= 0 &&
    volume <= capacity
  );
}

function epochDiagnosticCode(epoch: HealthCurrentEpochEvidence | null): HealthDiagnosticCode {
  return epoch?.diagnosticCode ?? null;
}

function epochVolume(epoch: HealthCurrentEpochEvidence): number | null {
  return finite(epoch.stabilizedVolumeMl);
}

function phaseIs(phase: unknown, value: HealthEpochPhase): boolean {
  return phase === value;
}

function result(
  id: HealthCheckId,
  state: HealthState,
  severity: HealthSeverity,
  reason: HealthReason,
  evaluatedAtMs: number,
  evidence: HealthEvidence,
  timers: HealthEvaluationTimers,
  leakSamples: readonly HealthLeakSample[],
  active = state === "active",
): HealthEvaluation {
  const boundedEvidence = validateHealthEvidence(evidence);
  const incidentKey = active ? id : null;
  return {
    checkId: id,
    state,
    severity,
    reason,
    evaluatedAtMs,
    evidence: boundedEvidence,
    incidentKey,
    nextTimers: { ...timers },
    nextLeakSamples: leakSamples.map((sample) => ({ ...sample })),
  };
}

function retiredResult(id: HealthCheckId, input: HealthEvaluationInput): HealthEvaluation {
  return result(
    id,
    "not_configured",
    "none",
    "tap_retired",
    input.nowMs,
    { reason: "tap_retired" },
    EMPTY_TIMERS,
    [],
  );
}

function disabledResult(id: HealthCheckId, input: HealthEvaluationInput): HealthEvaluation {
  return result(
    id,
    "not_configured",
    "none",
    "check_disabled",
    input.nowMs,
    { reason: "check_disabled" },
    timersFor(input),
    samplesFor(input),
  );
}

function validConfig(config: HealthConfig | HealthConfigOverride | null | undefined): HealthConfig {
  if (config === null || config === undefined) return DEFAULT_HEALTH_CONFIG;
  const override = validateHealthConfigOverride(config);
  return mergeHealthConfig(DEFAULT_HEALTH_CONFIG, override);
}

/** Evaluate the low-keg check without mutating caller state. */
export function evaluateLowKeg(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  const id = "low_keg" as const;
  if (isRetired(input)) return retiredResult(id, input);
  const config = validConfig(suppliedConfig);
  if (!config.low_keg.enabled) return disabledResult(id, input);
  const timers = timersFor(input);
  const epoch = input.currentEpoch ?? null;
  if (epoch === null || typeof epoch.epochId !== "string" || epoch.epochId.length === 0) {
    return result(
      id,
      "not_configured",
      "none",
      "no_active_epoch",
      input.nowMs,
      { reason: "no_active_epoch" },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  if (
    phaseIs(epoch.phase, "waiting_for_measurement") ||
    phaseIs(epoch.phase, "closed") ||
    epochVolume(epoch) === null ||
    epoch.lastMeasuredAtMs === null
  ) {
    return result(
      id,
      "not_configured",
      "none",
      "detector_waiting",
      input.nowMs,
      { phase: epoch.phase ?? null, reason: "detector_waiting" },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  // Beer that flows, a scale that is silent or a keg that is moved doesn't fill a keg up again.
  const held = holdLowKeg(input, epoch, config, timers);
  if (phaseIs(epoch.phase, "warning") || epochDiagnosticCode(epoch) !== "ok") {
    if (held !== null) return held;
    return result(
      id,
      "degraded",
      "info",
      "detector_warning",
      input.nowMs,
      {
        phase: epoch.phase ?? null,
        diagnosticCode: epochDiagnosticCode(epoch),
        reason: "detector_warning",
      },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  if (
    phaseIs(epoch.phase, "candidate") ||
    phaseIs(epoch.phase, "pouring") ||
    phaseIs(epoch.phase, "cooldown")
  ) {
    if (held !== null) return held;
    if (input.previous?.state === "healthy") {
      return result(
        id,
        "healthy",
        "none",
        "detector_activity",
        input.nowMs,
        { phase: epoch.phase, reason: "detector_activity" },
        { ...timers, lowKegBelowSinceMs: null },
        samplesFor(input),
        false,
      );
    }
    return result(
      id,
      "degraded",
      "info",
      "detector_activity",
      input.nowMs,
      { phase: epoch.phase ?? null, reason: "detector_activity" },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  if (!epochVolumeValid(epoch)) {
    return result(
      id,
      "degraded",
      "info",
      "capacity_inconsistent",
      input.nowMs,
      { reason: "capacity_inconsistent" },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  const atMs = epochMeasurementAtMs(input, epoch);
  if (atMs === null) {
    return result(
      id,
      "not_configured",
      "none",
      "missing_measurement",
      input.nowMs,
      { reason: "missing_measurement" },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  const ageMs = input.nowMs - atMs;
  if (ageMs < 0 || ageMs >= readingFreshnessMs(config)) {
    if (held !== null) return held;
    return result(
      id,
      "degraded",
      "info",
      "stale_measurement",
      input.nowMs,
      { measurementAgeMs: ageMs, reason: "stale_measurement" },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  const volume = epochVolume(epoch)!;
  const capacity = epoch.capacityMl!;
  const thresholdMl = lowKegThresholdMl(capacity, config);
  const currentPercent = (volume / capacity) * 100;
  if (volume >= thresholdMl) {
    return result(
      id,
      "healthy",
      "none",
      "above_threshold",
      input.nowMs,
      {
        currentVolumeMl: volume,
        capacityMl: capacity,
        currentPercent,
        thresholdMl,
        thresholdPercent: config.low_keg.thresholdPercent,
      },
      { ...timers, lowKegBelowSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  const since =
    timers.lowKegBelowSinceMs !== null && timers.lowKegBelowSinceMs <= input.nowMs
      ? timers.lowKegBelowSinceMs
      : input.nowMs;
  const elapsed = input.nowMs - since;
  const evidence = lowKegEvidence(volume, capacity, config, elapsed);
  if (elapsed < config.low_keg.settlingMs) {
    return result(
      id,
      "degraded",
      "info",
      "threshold_settling",
      input.nowMs,
      { ...evidence, reason: "threshold_settling" },
      { ...timers, lowKegBelowSinceMs: since },
      samplesFor(input),
      false,
    );
  }
  const severity: HealthSeverity =
    currentPercent <= config.low_keg.criticalPercent ? "critical" : "warning";
  return result(
    id,
    "active",
    severity,
    "below_threshold",
    input.nowMs,
    evidence,
    { ...timers, lowKegBelowSinceMs: since },
    samplesFor(input),
  );
}

function lowKegThresholdMl(capacityMl: number, { low_keg: low }: HealthConfig): number {
  return Math.max(low.fixedThresholdMl, (capacityMl * low.thresholdPercent) / 100);
}

function lowKegEvidence(
  volumeMl: number,
  capacityMl: number,
  config: HealthConfig,
  durationMs: number,
): HealthEvidence {
  return {
    currentVolumeMl: volumeMl,
    capacityMl,
    currentPercent: (volumeMl / capacityMl) * 100,
    thresholdMl: lowKegThresholdMl(capacityMl, config),
    thresholdPercent: config.low_keg.thresholdPercent,
    criticalPercent: config.low_keg.criticalPercent,
    durationMs,
  };
}

/** The low keg warning as it was, from the last steady level, or null when there was none. */
function holdLowKeg(
  input: HealthEvaluationInput,
  epoch: HealthCurrentEpochEvidence,
  config: HealthConfig,
  timers: HealthEvaluationTimers,
): HealthEvaluation | null {
  const since = timers.lowKegBelowSinceMs;
  const volume = epochVolume(epoch);
  const { capacityMl: capacity } = epoch;
  if (input.previous?.state !== "active" || since === null) return null;
  if (volume === null || capacity === null || !(capacity > 0)) return null;
  return result(
    "low_keg",
    "active",
    input.previous.severity === "critical" ? "critical" : "warning",
    "below_threshold",
    input.nowMs,
    lowKegEvidence(volume, capacity, config, Math.max(0, input.nowMs - since)),
    timers,
    samplesFor(input),
  );
}

/**
 * Whether a check that was healthy still waits for the first reading of an input chosen just now.
 * When one working sensor takes over from another, nothing is wrong yet.
 */
function awaitsFirstReading(
  input: HealthEvaluationInput,
  config: HealthConfig,
  measurement: unknown,
  chosenAtMs: number,
): boolean {
  return (
    measurement === null &&
    input.previous?.state === "healthy" &&
    input.nowMs - chosenAtMs < readingFreshnessMs(config)
  );
}

/** Evaluate scale freshness using authoritative measurement time, never receipt time. */
export function evaluateScaleAvailability(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  const id = "scale_availability" as const;
  if (isRetired(input)) return retiredResult(id, input);
  const config = validConfig(suppliedConfig);
  if (!config.scale_availability.enabled) return disabledResult(id, input);
  const timers = timersFor(input);
  if (!hasAuthority(input)) {
    return result(
      id,
      "not_configured",
      "none",
      "no_authority",
      input.nowMs,
      { reason: "no_authority" },
      { ...timers, scaleUnavailableSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  const authorityAtMs = input.authorityChangedAtMs!;
  // Null says the scale has no reading, whatever the other checks use.
  const measurement =
    input.latestScaleMeasurement === undefined
      ? (input.latestMeasurement ?? null)
      : input.latestScaleMeasurement;
  const usable = measurementIsUsable(measurement);
  const ageMs = measurementAgeMs(input.nowMs, measurement);
  if (!usable || ageMs === null || ageMs < 0) {
    const authorityAgeMs = Math.max(0, input.nowMs - authorityAtMs);
    if (awaitsFirstReading(input, config, measurement, authorityAtMs)) {
      return result(
        id,
        "healthy",
        "none",
        "scale_fresh",
        input.nowMs,
        { authorityAgeMs, reason: "scale_fresh" },
        { ...timers, scaleUnavailableSinceMs: null },
        samplesFor(input),
        false,
      );
    }
    const nextTimer = timers.scaleUnavailableSinceMs ?? authorityAtMs;
    if (authorityAgeMs >= config.scale_availability.activeAfterMs) {
      return result(
        id,
        "active",
        "critical",
        "scale_unavailable",
        input.nowMs,
        { authorityAgeMs, unavailableAgeMs: authorityAgeMs, reason: "scale_unavailable" },
        { ...timers, scaleUnavailableSinceMs: nextTimer },
        samplesFor(input),
      );
    }
    return result(
      id,
      "degraded",
      "info",
      "scale_unavailable",
      input.nowMs,
      { authorityAgeMs, unavailableAgeMs: authorityAgeMs, reason: "scale_unavailable" },
      { ...timers, scaleUnavailableSinceMs: nextTimer },
      samplesFor(input),
      false,
    );
  }
  const age = ageMs;
  if (age < config.scale_availability.degradedAfterMs) {
    return result(
      id,
      "healthy",
      "none",
      "scale_fresh",
      input.nowMs,
      { measurementAgeMs: age, reason: "scale_fresh" },
      { ...timers, scaleUnavailableSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  if (age < config.scale_availability.activeAfterMs) {
    return result(
      id,
      "degraded",
      "info",
      "scale_degraded",
      input.nowMs,
      { measurementAgeMs: age, reason: "scale_degraded" },
      { ...timers, scaleUnavailableSinceMs: null },
      samplesFor(input),
      false,
    );
  }
  return result(
    id,
    "active",
    "critical",
    "scale_degraded",
    input.nowMs,
    { measurementAgeMs: age, reason: "scale_degraded" },
    { ...timers, scaleUnavailableSinceMs: null },
    samplesFor(input),
  );
}

function temperatureValue(measurement: HealthAuthoritativeMeasurement | null): number | null {
  return finite(measurement?.tempC);
}

/**
 * A temperature reading is current until it is as old as the scale-freshness window. Health
 * and the public display share this rule, so a probe that stops reporting stops being shown.
 */
export function temperatureIsFresh(
  measuredAtMs: number,
  nowMs: number,
  config: HealthConfig,
): boolean {
  const ageMs = nowMs - measuredAtMs;
  return ageMs >= 0 && ageMs < readingFreshnessMs(config);
}

/**
 * How one threshold check names its reasons, evidence and timers. Serving temperature keeps the
 * names it had before other condition metrics were checked; other checks use generic ones.
 */
interface ThresholdNaming {
  readonly reasons: {
    readonly normal: HealthReason;
    readonly invalid: HealthReason;
    readonly stale: HealthReason;
    readonly outOfRange: HealthReason;
    readonly critical: HealthReason;
    readonly continuityReset: HealthReason;
  };
  readonly evidence: (
    value: number,
    range: ThresholdHealthConfig,
    includeCritical: boolean,
  ) => HealthEvidence;
  readonly sinceTimer: "temperatureOutsideSinceMs" | "thresholdOutsideSinceMs";
  readonly lastTimer: "temperatureLastMeasuredAtMs" | "thresholdLastMeasuredAtMs";
}

const TEMPERATURE_NAMING: ThresholdNaming = {
  reasons: {
    normal: "temperature_normal",
    invalid: "temperature_invalid",
    stale: "temperature_stale",
    outOfRange: "temperature_out_of_range",
    critical: "temperature_critical",
    continuityReset: "temperature_continuity_reset",
  },
  evidence: (value, range, includeCritical) => ({
    temperatureC: value,
    normalMinC: range.normalMin,
    normalMaxC: range.normalMax,
    ...(includeCritical
      ? { criticalMinC: range.criticalMin, criticalMaxC: range.criticalMax }
      : {}),
  }),
  sinceTimer: "temperatureOutsideSinceMs",
  lastTimer: "temperatureLastMeasuredAtMs",
};

function genericThresholdNaming(metric: string): ThresholdNaming {
  return {
    reasons: {
      normal: "threshold_normal",
      invalid: "threshold_invalid",
      stale: "threshold_stale",
      outOfRange: "threshold_out_of_range",
      critical: "threshold_critical",
      continuityReset: "threshold_continuity_reset",
    },
    evidence: (value, range, includeCritical) => ({
      metric,
      value,
      normalMin: range.normalMin,
      normalMax: range.normalMax,
      ...(includeCritical
        ? { criticalMin: range.criticalMin, criticalMax: range.criticalMax }
        : {}),
    }),
    sinceTimer: "thresholdOutsideSinceMs",
    lastTimer: "thresholdLastMeasuredAtMs",
  };
}

/** Whether so much time passed between two readings that nobody knows what happened in between. */
export function isReadingGap(
  previousAtMs: number | null,
  measuredAtMs: number,
  freshnessMs: number,
): boolean {
  return previousAtMs !== null && measuredAtMs - previousAtMs > freshnessMs;
}

/** Since when a value has been outside its range, for one that is outside it now. */
export function outsideSince(existingMs: number | null, nowMs: number): number {
  return existingMs !== null && existingMs <= nowMs ? existingMs : nowMs;
}

/**
 * Evaluate one condition reading against a normal and a critical range. The reading must stay
 * outside the normal range for `durationMs` of continuous readings before the check is active;
 * a gap longer than the scale-freshness window restarts that timer.
 */
function evaluateRange(
  id: HealthCheckId,
  input: HealthEvaluationInput,
  config: HealthConfig,
  range: ThresholdHealthConfig,
  reading: { readonly measurement: unknown; readonly value: number | null },
  naming: ThresholdNaming,
): HealthEvaluation {
  const timers = timersFor(input);
  const withTimers = (since: number | null, last: number | null): HealthEvaluationTimers => ({
    ...timers,
    [naming.sinceTimer]: since,
    [naming.lastTimer]: last,
  });
  if (!hasTemperatureAuthority(input)) {
    return result(
      id,
      "not_configured",
      "none",
      "no_authority",
      input.nowMs,
      { reason: "no_authority" },
      withTimers(null, null),
      samplesFor(input),
      false,
    );
  }
  // A condition reading has its own input: it may arrive in samples without a keg-level reading.
  const measurement = reading.measurement as HealthAuthoritativeMeasurement | null;
  if (awaitsFirstReading(input, config, measurement, input.temperatureAuthorityChangedAtMs!)) {
    return result(
      id,
      "healthy",
      "none",
      naming.reasons.normal,
      input.nowMs,
      { reason: naming.reasons.normal },
      withTimers(null, null),
      samplesFor(input),
      false,
    );
  }
  // A silent sensor ends no warning: only a value that is back inside does.
  const { state: before, severity } = input.previous ?? {};
  const held = (last: number | null, reason: HealthReason): HealthEvaluation | null =>
    before !== "active"
      ? null
      : result(
          id,
          "active",
          severity === "critical" ? "critical" : "warning",
          reason,
          input.nowMs,
          { reason },
          withTimers(timers[naming.sinceTimer], last ?? timers[naming.lastTimer]),
          samplesFor(input),
        );
  if (!measurementIsUsable(measurement) || reading.value === null) {
    // Without any reading it is another sensor, which has yet to say something.
    const warning = measurement === null ? null : held(null, naming.reasons.invalid);
    if (warning !== null) return warning;
    return result(
      id,
      "degraded",
      "info",
      naming.reasons.invalid,
      input.nowMs,
      { reason: naming.reasons.invalid },
      withTimers(null, null),
      samplesFor(input),
      false,
    );
  }
  const measuredAtMs = measurement!.measuredAtMs;
  const ageMs = input.nowMs - measuredAtMs;
  if (!temperatureIsFresh(measuredAtMs, input.nowMs, config)) {
    const warning = held(measuredAtMs, naming.reasons.stale);
    if (warning !== null) return warning;
    return result(
      id,
      "degraded",
      "info",
      naming.reasons.stale,
      input.nowMs,
      { measurementAgeMs: ageMs, reason: naming.reasons.stale },
      withTimers(null, measuredAtMs),
      samplesFor(input),
      false,
    );
  }
  const value = reading.value;
  const normal = value >= range.normalMin && value <= range.normalMax;
  if (normal) {
    return result(
      id,
      "healthy",
      "none",
      naming.reasons.normal,
      input.nowMs,
      { ...naming.evidence(value, range, false), reason: naming.reasons.normal },
      withTimers(null, measuredAtMs),
      samplesFor(input),
      false,
    );
  }
  const previousMeasuredAt = timers[naming.lastTimer];
  const gap = isReadingGap(previousMeasuredAt, measuredAtMs, readingFreshnessMs(config));
  const since = outsideSince(gap ? null : timers[naming.sinceTimer], input.nowMs);
  const outOfRangeDurationMs = input.nowMs - since;
  const critical = value < range.criticalMin || value > range.criticalMax;
  const evidence = {
    ...naming.evidence(value, range, true),
    outOfRangeDurationMs,
    durationMs: range.durationMs,
  };
  if (outOfRangeDurationMs < range.durationMs && before !== "active") {
    const reason = gap ? naming.reasons.continuityReset : naming.reasons.outOfRange;
    return result(
      id,
      "degraded",
      "info",
      reason,
      input.nowMs,
      { ...evidence, reason },
      withTimers(since, measuredAtMs),
      samplesFor(input),
      false,
    );
  }
  return result(
    id,
    "active",
    critical ? "critical" : "warning",
    critical ? naming.reasons.critical : naming.reasons.outOfRange,
    input.nowMs,
    evidence,
    withTimers(since, measuredAtMs),
    samplesFor(input),
  );
}

/** Evaluate canonical Celsius temperature with continuous-valid evidence timing. */
export function evaluateServingTemperature(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  const id = "serving_temperature" as const;
  if (isRetired(input)) return retiredResult(id, input);
  const config = validConfig(suppliedConfig);
  const temperature = config.serving_temperature;
  if (!temperature.enabled) return disabledResult(id, input);
  const measurement = input.latestTemperatureMeasurement ?? null;
  return evaluateRange(
    id,
    input,
    config,
    {
      enabled: temperature.enabled,
      normalMin: temperature.normalMinC,
      normalMax: temperature.normalMaxC,
      criticalMin: temperature.criticalMinC,
      criticalMax: temperature.criticalMaxC,
      durationMs: temperature.durationMs,
    },
    { measurement, value: temperatureValue(measurement) },
    TEMPERATURE_NAMING,
  );
}

/** Evaluate a threshold check's condition metric, in its canonical unit. */
export function evaluateThresholdCheck(
  id: ThresholdHealthCheckId,
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  if (isRetired(input)) return retiredResult(id, input);
  const config = validConfig(suppliedConfig);
  if (!config[id].enabled) return disabledResult(id, input);
  const { metric } = THRESHOLD_HEALTH_CHECKS[id];
  const measurement = input.latestConditionMeasurements?.[metric] ?? null;
  return evaluateRange(
    id,
    input,
    config,
    config[id],
    { measurement, value: finite(measurement?.value) },
    genericThresholdNaming(metric),
  );
}

function leakEpochUsable(
  input: HealthEvaluationInput,
  config: HealthConfig,
): {
  readonly epoch: HealthCurrentEpochEvidence;
  readonly atMs: number;
  readonly ageMs: number;
} | null {
  const epoch = input.currentEpoch ?? null;
  if (epoch === null || !epochVolumeValid(epoch) || epochDiagnosticCode(epoch) !== "ok")
    return null;
  if (
    !phaseIs(epoch.phase, "ready") &&
    !phaseIs(epoch.phase, "candidate") &&
    !phaseIs(epoch.phase, "pouring") &&
    !phaseIs(epoch.phase, "cooldown")
  )
    return null;
  const atMs = epochMeasurementAtMs(input, epoch);
  if (atMs === null) return null;
  const ageMs = input.nowMs - atMs;
  if (ageMs < 0 || ageMs >= readingFreshnessMs(config)) return null;
  return { epoch, atMs, ageMs };
}

function normalizedSamples(
  samples: readonly HealthLeakSample[],
  epochId: string,
  currentAtMs: number,
): HealthLeakSample[] {
  const normalized = samples
    .filter(
      (sample) =>
        sample.epochId === epochId &&
        finite(sample.atMs) !== null &&
        finite(sample.volumeMl) !== null &&
        sample.atMs <= currentAtMs,
    )
    .map((sample) => ({ epochId, atMs: sample.atMs, volumeMl: sample.volumeMl }))
    .sort(
      (left, right) =>
        left.atMs - right.atMs ||
        left.volumeMl - right.volumeMl ||
        left.epochId.localeCompare(right.epochId),
    );
  // A repeated sweep can feed the same observation back into continuation;
  // exact deduplication keeps that replay from growing the persisted state.
  return normalized.filter(
    (sample, index) =>
      index === 0 ||
      sample.atMs !== normalized[index - 1]!.atMs ||
      sample.volumeMl !== normalized[index - 1]!.volumeMl ||
      sample.epochId !== normalized[index - 1]!.epochId,
  );
}

function sameLeakSample(left: HealthLeakSample, right: HealthLeakSample): boolean {
  return (
    left.epochId === right.epochId && left.atMs === right.atMs && left.volumeMl === right.volumeMl
  );
}

function compactLeakSamples(
  prior: readonly HealthLeakSample[],
  current: HealthLeakSample,
  windowMs: number,
  maxSamples: number,
): HealthLeakSample[] {
  const combined = normalizedSamples([...prior, current], current.epochId, current.atMs);
  if (maxSamples === 1) {
    // With one slot, retain a historical anchor/baseline so the next current
    // input can still be compared; use current only when no baseline exists.
    if (prior.length === 0) return [current];
    const cutoff = current.atMs - windowMs;
    const anchor =
      [...prior].reverse().find((sample) => sample.atMs <= cutoff) ?? prior[0] ?? current;
    return [{ ...anchor }];
  }

  const cutoff = current.atMs - windowMs;
  const anchor = [...combined].reverse().find((sample) => sample.atMs <= cutoff);
  const afterCutoff = combined.filter((sample) => sample.atMs > cutoff);
  const slots = maxSamples - (anchor === undefined ? 0 : 1);
  if (afterCutoff.length <= slots) {
    return [...(anchor === undefined ? [] : [anchor]), ...afterCutoff];
  }

  const currentIndex = Math.max(
    0,
    afterCutoff.findIndex((sample) => sameLeakSample(sample, current)),
  );
  const selected = new Set<number>();
  const add = (index: number) => {
    if (selected.size < slots && index >= 0 && index < afterCutoff.length) selected.add(index);
  };
  // Always retain the current observation, and use the remaining slots for
  // temporal coverage from the earliest/latest post-cutoff observations.
  add(currentIndex);
  if (slots >= 2) add(0);
  if (slots >= 3) add(afterCutoff.length - 1);
  for (let slot = 0; selected.size < slots && slot < slots; slot += 1) {
    const firstAtMs = afterCutoff[0]!.atMs;
    const lastAtMs = afterCutoff.at(-1)!.atMs;
    const targetAtMs =
      slots === 1
        ? afterCutoff[currentIndex]!.atMs
        : firstAtMs + ((lastAtMs - firstAtMs) * slot) / Math.max(1, slots - 1);
    let nearest: number | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < afterCutoff.length; index += 1) {
      if (selected.has(index)) continue;
      const distance = Math.abs(afterCutoff[index]!.atMs - targetAtMs);
      if (
        distance < nearestDistance ||
        (distance === nearestDistance && (nearest === null || index < nearest))
      ) {
        nearest = index;
        nearestDistance = distance;
      }
    }
    if (nearest === null) break;
    selected.add(nearest);
  }
  const retained = [...selected]
    .sort((left, right) => left - right)
    .map((index) => afterCutoff[index]!);
  return [...(anchor === undefined ? [] : [anchor]), ...retained].sort(
    (left, right) =>
      left.atMs - right.atMs ||
      left.volumeMl - right.volumeMl ||
      left.epochId.localeCompare(right.epochId),
  );
}

/**
 * Conservative leak detector.  It only consumes canonical settled epoch
 * volumes; detector activity and recent pours seed a fresh baseline and keep
 * those observations from accumulating into a leak window.
 */
export function evaluateSuspectedLeak(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  const id = "suspected_leak" as const;
  if (isRetired(input)) return retiredResult(id, input);
  const config = validConfig(suppliedConfig);
  if (!config.suspected_leak.enabled) return disabledResult(id, input);
  const timers = timersFor(input);
  const epoch = input.currentEpoch ?? null;
  if (epoch === null || typeof epoch.epochId !== "string" || epoch.epochId.length === 0) {
    return result(
      id,
      "not_configured",
      "none",
      "no_active_epoch",
      input.nowMs,
      { reason: "no_active_epoch" },
      { ...timers, leakSuppressedUntilMs: null },
      [],
      false,
    );
  }
  const usable = leakEpochUsable(input, config);
  if (usable === null) {
    const reason: HealthReason =
      epochDiagnosticCode(epoch) !== "ok" ? "invalid_measurement" : "stale_measurement";
    return result(
      id,
      "degraded",
      "info",
      reason,
      input.nowMs,
      { phase: epoch.phase ?? null, diagnosticCode: epochDiagnosticCode(epoch), reason },
      { ...timers, leakSuppressedUntilMs: null },
      [],
      false,
    );
  }
  const { epoch: current, atMs } = usable;
  const volume = epochVolume(current)!;
  const capacity = current.capacityMl!;
  const previousSamples = normalizedSamples(samplesFor(input), current.epochId, atMs);
  const hasOtherEpoch = samplesFor(input).some((sample) => sample.epochId !== current.epochId);
  if (hasOtherEpoch) {
    const seeded = [{ epochId: current.epochId, atMs, volumeMl: volume }];
    return result(
      id,
      "degraded",
      "info",
      "leak_epoch_reset",
      input.nowMs,
      { reason: "leak_epoch_reset", currentVolumeMl: volume, capacityMl: capacity },
      { ...timers, leakSuppressedUntilMs: null },
      seeded,
      false,
    );
  }
  const previous = previousSamples.at(-1);
  const recentPourAt = finite(input.latestCompletedPourAtMs);
  const recentPour =
    recentPourAt !== null &&
    recentPourAt <= atMs &&
    atMs - recentPourAt <= config.suspected_leak.pourGraceMs;
  const detectorActive =
    phaseIs(current.phase, "candidate") ||
    phaseIs(current.phase, "pouring") ||
    phaseIs(current.phase, "cooldown");
  const currentSuppression =
    timers.leakSuppressedUntilMs !== null && atMs < timers.leakSuppressedUntilMs;
  const suppression = detectorActive || recentPour || currentSuppression;
  if (suppression) {
    const until =
      detectorActive || recentPour
        ? atMs + config.suspected_leak.settlingMs
        : timers.leakSuppressedUntilMs;
    const seeded = [{ epochId: current.epochId, atMs, volumeMl: volume }];
    return result(
      id,
      "healthy",
      "none",
      recentPour || detectorActive ? "leak_suppressed" : "leak_window_settling",
      input.nowMs,
      {
        reason: recentPour || detectorActive ? "leak_suppressed" : "leak_window_settling",
        currentVolumeMl: volume,
        capacityMl: capacity,
      },
      { ...timers, leakSuppressedUntilMs: until ?? null },
      seeded,
      false,
    );
  }
  const movementReset =
    previous !== undefined && volume - previous.volumeMl >= config.suspected_leak.resetMovementMl;
  if (movementReset) {
    const seeded = [{ epochId: current.epochId, atMs, volumeMl: volume }];
    return result(
      id,
      "healthy",
      "none",
      "leak_movement_reset",
      input.nowMs,
      {
        reason: "leak_movement_reset",
        currentVolumeMl: volume,
        capacityMl: capacity,
        resetMovementMl: config.suspected_leak.resetMovementMl,
      },
      { ...timers, leakSuppressedUntilMs: null },
      seeded,
      false,
    );
  }
  const samples = compactLeakSamples(
    previousSamples,
    { epochId: current.epochId, atMs, volumeMl: volume },
    config.suspected_leak.windowMs,
    config.suspected_leak.maxSamples,
  );
  if (previousSamples.length === 0) {
    return result(
      id,
      "healthy",
      "none",
      "leak_baseline",
      input.nowMs,
      {
        reason: "leak_baseline",
        sampleCount: samples.length,
        maxSamples: config.suspected_leak.maxSamples,
      },
      { ...timers, leakSuppressedUntilMs: null },
      samples,
      false,
    );
  }
  const oldest = samples[0]!;
  const elapsedMs = atMs - oldest.atMs;
  const lossMl = oldest.volumeMl - volume;
  const evidence = {
    reason: "leak_threshold" as const,
    lossMl,
    windowMs: config.suspected_leak.windowMs,
    sampleCount: samples.length,
    maxSamples: config.suspected_leak.maxSamples,
    currentVolumeMl: volume,
    capacityMl: capacity,
  };
  if (
    elapsedMs >= config.suspected_leak.windowMs &&
    lossMl >= config.suspected_leak.lossThresholdMl
  ) {
    return result(
      id,
      "active",
      "warning",
      "leak_threshold",
      input.nowMs,
      evidence,
      { ...timers, leakSuppressedUntilMs: null },
      samples,
    );
  }
  return result(
    id,
    "healthy",
    "none",
    "leak_window_settling",
    input.nowMs,
    { ...evidence, reason: "leak_window_settling" },
    { ...timers, leakSuppressedUntilMs: null },
    samples,
    false,
  );
}

function cleaningBaselineAndDue(
  input: HealthEvaluationInput,
  config: HealthConfig,
): { cleanedAtMs: number; dueAtMs: number; criticalAtMs: number } | null {
  const cleanedAtMs = finite(input.lineCleanedAtMs);
  if (cleanedAtMs === null) return null;
  const dueInput = finite(input.lineCleaningDueAtMs);
  const derived =
    dueInput === null
      ? calculateLineCleaningDue(cleanedAtMs, config.line_cleaning_due)
      : {
          cleanedAtMs,
          dueAtMs: dueInput,
          criticalAtMs: dueInput + config.line_cleaning_due.criticalGraceDays * 86_400_000,
        };
  return derived;
}

/**
 * Evaluate due/critical maintenance; persisted due dates are historical, while
 * service may supply a current-policy due.
 */
export function evaluateLineCleaningDue(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  const id = "line_cleaning_due" as const;
  if (isRetired(input)) return retiredResult(id, input);
  const config = validConfig(suppliedConfig);
  if (!config.line_cleaning_due.enabled) return disabledResult(id, input);
  const maintenance = cleaningBaselineAndDue(input, config);
  if (maintenance === null) {
    return result(
      id,
      "not_configured",
      "none",
      "line_cleaned_missing",
      input.nowMs,
      { reason: "line_cleaned_missing" },
      timersFor(input),
      samplesFor(input),
      false,
    );
  }
  if (
    !Number.isFinite(maintenance.cleanedAtMs) ||
    !Number.isFinite(maintenance.dueAtMs) ||
    !Number.isFinite(maintenance.criticalAtMs) ||
    maintenance.dueAtMs < maintenance.cleanedAtMs ||
    maintenance.criticalAtMs < maintenance.dueAtMs
  ) {
    return result(
      id,
      "degraded",
      "info",
      "line_cleaning_current",
      input.nowMs,
      { reason: "line_cleaning_current" },
      timersFor(input),
      samplesFor(input),
      false,
    );
  }
  if (maintenance.cleanedAtMs > input.nowMs) {
    return result(
      id,
      "degraded",
      "info",
      "line_cleaning_current",
      input.nowMs,
      { reason: "line_cleaning_current" },
      timersFor(input),
      samplesFor(input),
      false,
    );
  }
  const evidence = {
    dueAtMs: maintenance.dueAtMs,
    criticalAtMs: maintenance.criticalAtMs,
    intervalDays: config.line_cleaning_due.intervalDays,
    criticalAfterDays: config.line_cleaning_due.criticalGraceDays,
  };
  if (input.nowMs < maintenance.dueAtMs) {
    return result(
      id,
      "healthy",
      "none",
      "line_cleaning_current",
      input.nowMs,
      { ...evidence, reason: "line_cleaning_current" },
      timersFor(input),
      samplesFor(input),
      false,
    );
  }
  if (input.nowMs < maintenance.criticalAtMs) {
    return result(
      id,
      "active",
      "warning",
      "line_cleaning_due",
      input.nowMs,
      { ...evidence, reason: "line_cleaning_due" },
      timersFor(input),
      samplesFor(input),
    );
  }
  return result(
    id,
    "active",
    "critical",
    "line_cleaning_critical",
    input.nowMs,
    { ...evidence, reason: "line_cleaning_critical" },
    timersFor(input),
    samplesFor(input),
  );
}

/** Beer that disappears at night, too slowly for `evaluateSuspectedLeak`. */
export function evaluateSlowLeak(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  const id = "slow_leak" as const;
  if (isRetired(input)) return retiredResult(id, input);
  if (!validConfig(suppliedConfig).slow_leak.enabled) return disabledResult(id, input);
  const answer = (
    state: HealthState,
    severity: HealthSeverity,
    reason: HealthReason,
    evidence: HealthEvidence = {},
  ) =>
    result(
      id,
      state,
      severity,
      reason,
      input.nowMs,
      { reason, ...evidence },
      timersFor(input),
      samplesFor(input),
      state === "active",
    );
  const nights = input.nightLosses ?? null;
  if (nights === null) return answer("not_configured", "none", "no_authority");
  if ((input.currentEpoch ?? null) === null)
    return answer("not_configured", "none", "no_active_epoch");
  const leaking = isLeakingSlowly(nights, input.previous?.state === "active");
  const [last] = nights;
  const evidence = last === undefined ? {} : { lossMl: Math.max(0, last.lossMl) };
  if (leaking) return answer("active", "warning", "overnight_loss", evidence);
  return answer(
    "healthy",
    "none",
    last === undefined ? "overnight_waiting" : "overnight_steady",
    evidence,
  );
}

export function evaluateHealthCheck(
  id: HealthCheckId,
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluation {
  switch (id) {
    case "low_keg":
      return evaluateLowKeg(input, suppliedConfig);
    case "scale_availability":
      return evaluateScaleAvailability(input, suppliedConfig);
    case "suspected_leak":
      return evaluateSuspectedLeak(input, suppliedConfig);
    case "serving_temperature":
      return evaluateServingTemperature(input, suppliedConfig);
    case "line_cleaning_due":
      return evaluateLineCleaningDue(input, suppliedConfig);
    case "slow_leak":
      return evaluateSlowLeak(input, suppliedConfig);
    default:
      return evaluateThresholdCheck(id, input, suppliedConfig);
  }
}

export function evaluateAllHealthChecks(
  input: HealthEvaluationInput,
  suppliedConfig: HealthConfig | HealthConfigOverride = DEFAULT_HEALTH_CONFIG,
): HealthEvaluationSet {
  const config = validConfig(suppliedConfig);
  const checks = HEALTH_CHECK_IDS.map((id) => evaluateHealthCheck(id, input, config));
  return { evaluatedAtMs: input.nowMs, checks };
}
