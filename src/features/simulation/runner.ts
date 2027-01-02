import { ApplicationError } from "../../shared/errors.ts";
import type { SignalMapping } from "../signals/mapping.ts";
import { readSignalPoll } from "../signals/repository.ts";
import type { AdminTapView } from "../taps/types.ts";
import { validateExternalTelemetryPayload } from "../telemetry/telemetry-validation.ts";
import {
  deleteReplacedSensorKeys,
  listSensors,
  readFillVolume,
  readSensor,
  setFillVolume,
  updateSensor,
} from "./repository.ts";
import type { TelemetrySource } from "../telemetry/types.ts";
import type {
  ScaleLoad,
  SimulationDependencies,
  SimulationRunnerOptions,
  SimulationSensor,
  SimulationSensorStatus,
  SimulationSensorView,
} from "./types.ts";

export const SIMULATION_OUNCE_ML = 29.5735295625;
const SCHEDULER_MS = 100;
const IDLE_SAMPLE_MS = 500;
const FLOW_TAIL_MS = 600;
/**
 * Sample Tap 5's scale reports on a fixed, slow schedule, as many real devices do. It posts its
 * own JSON to a JSON webhook, and while it is offline it stores its readings to send later.
 */
export const SLOW_SCALE_TAP = 5;
/** Sample Tap 4 has only a flow meter: its JSON address is read as slowly. */
export const FLOW_ONLY_TAP = 4;
export const SLOW_SAMPLE_MS = 10_000;
/** A slow meter's pour is closed after 2.5 of its readings without flow. */
const SLOW_FLOW_QUIET_MS = 2.5 * SLOW_SAMPLE_MS;
/** A device's memory is small: it keeps its last ten minutes. */
const MAX_STORED_MESSAGES = 60;
/** An ordinary faucet: 2 US fl oz a second, however large the serving. */
const FLOW_ML_PER_SECOND = 2 * SIMULATION_OUNCE_ML;
/** A growler, which takes 32 seconds to fill. */
export const SIMULATION_MAX_POUR_OUNCES = 64;
/** Grams on a scale without its keg. The empty keg is a little heavier than what is saved for it. */
const LOAD_G: Readonly<Record<Exclude<ScaleLoad, "keg">, number>> = {
  nothing: 0,
  empty_keg: 4_310,
  known_weight: 25 * 453.59237,
};
const JITTER = [0, 1, 0, -1, 0, -0.5, 0, 0.5] as const;

/** Each sample Tap's gauge serving pressure: 11 to 13 psi. */
function servingPressurePsi(tapNumber: number): number {
  return 11 + (tapNumber % 5) * 0.5;
}

/** What Tap 5's scale means by its own field names. */
export const SAMPLE_WEBHOOK_MAPPING: SignalMapping = {
  timeField: "ts",
  rows: [
    { field: "scale.kg", metric: "total_weight", unit: "kg" },
    { field: "beer.temp_f", metric: "temperature", unit: "f" },
    { field: "beer.psi", metric: "pressure", unit: "psi" },
  ].map((row) => ({ ...row, scale: 1, offset: 0, tapNumber: SLOW_SCALE_TAP })),
};

/** What one pulse of Tap 4's flow meter stands for, as its maker would say. */
const ML_PER_PULSE = 0.2;

/** What Tap 4's flow meter means by its own field names. */
export const SAMPLE_POLLING_MAPPING: SignalMapping = {
  timeField: null,
  rows: [
    { field: "flow.pulses", metric: "pulses", unit: "ml", scale: ML_PER_PULSE },
    { field: "line.temp_c", metric: "temperature", unit: "c", scale: 1 },
    { field: "line.psi", metric: "pressure", unit: "psi", scale: 1 },
  ].map((row) => ({
    ...row,
    offset: 0,
    tapNumber: FLOW_ONLY_TAP,
    ...(row.field.startsWith("line.") ? { line: true as const } : {}),
  })),
};

/** Sample Tap 2's second choice: it takes over while Tap 2's own scale is switched off. */
export const BACKUP_SENSOR_NAME = "Simulation backup sensor";
/** Two scales never agree exactly. */
const BACKUP_SCALE_ERROR_ML = 90;

/** The sample CO₂ tank stands on a scale that posts its own JSON, the tank's weight included. */
export const SAMPLE_TANK_NAME = "Sample CO₂ tank";
export const TANK_SCALE_NAME = "Simulation CO₂ tank scale";
const TANK_EMPTY_KG = 3.4;
export const SAMPLE_TANK_MAPPING: SignalMapping = {
  timeField: null,
  rows: [
    {
      field: "gross_kg",
      metric: "total_weight",
      unit: "kg",
      scale: 1,
      offset: -TANK_EMPTY_KG,
      equipment: SAMPLE_TANK_NAME,
    },
  ],
};
/** It starts low enough to warn within the hour, and a full 5 lb tank replaces an empty one. */
const TANK_START_G = 900;
const TANK_FULL_G = 2_270;
const TANK_EMPTY_G = 100;
const TANK_USE_G = 2;

export function sampleTankMessage(gasG: number = TANK_START_G): string {
  return JSON.stringify({
    device: "tank-scale",
    gross_kg: TANK_EMPTY_KG + gasG / 1_000,
    battery_mv: 2980,
  });
}

/** The meter also sends millilitres, which the mapping of an older sample workspace reads. */
function samplePollingAnswer(dispensedMl: number, temperatureC: number, psi: number): string {
  return JSON.stringify({
    device: "flowmeter-4",
    flow: { pulses: Math.round(dispensedMl / ML_PER_PULSE), total_ml: dispensedMl },
    line: { temp_c: temperatureC, psi },
  });
}

function sampleWebhookMessage(
  at: Date,
  weightG: number,
  temperatureC: number,
  psi: number,
): string {
  return JSON.stringify({
    device: "kegscale-5",
    ts: at.toISOString(),
    scale: { kg: weightG / 1000 },
    beer: { temp_f: (temperatureC * 9) / 5 + 32, psi },
  });
}

interface IngestResult {
  readonly plan: PourPlan | undefined;
  readonly dispensedMl: number;
  /** Whether the sensor holds its Tap's flow role and so sent `dispensed_volume`. */
  readonly flowMeter: boolean;
  /** What a JSON webhook's device still has to send. */
  readonly unsent: readonly string[];
}

interface PourPlan {
  readonly assignmentId: string;
  readonly epochId: string;
  readonly remainingToPourMl: number;
  readonly lastFlowAtMs: number;
  readonly flowEndedAtMs: number | null;
}

function conflict(code: string, clientMessage: string): ApplicationError {
  return new ApplicationError({ category: "conflict", code: `simulation.${code}`, clientMessage });
}

/**
 * A source emulator, not a detector: all samples cross the external payload validator,
 * current-key authentication and ordinary ingestion service before physical state advances.
 * Tap 2's backup scale and the CO₂ tank only observe, so they are ingested without their keys.
 */
export class SimulationRunner {
  readonly #dependencies: SimulationDependencies;
  readonly #clock: () => Date;
  readonly #autoSchedule: boolean;
  readonly #onError: ((error: unknown) => void) | undefined;
  readonly #onSampleCommitted: ((tapId: string) => void) | undefined;
  readonly #onTick: ((now: Date) => void) | undefined;
  readonly #tokens = new Map<string, string>();
  readonly #plans = new Map<string, PourPlan>();
  readonly #nextSampleAt = new Map<string, number>();
  readonly #errors = new Map<string, string>();
  /** Messages measured while a JSON webhook's device was offline, oldest first. */
  readonly #unsent = new Map<string, readonly string[]>();
  /**
   * Each flow meter's cumulative counter. It starts at zero when the runner starts, like a meter
   * after a reboot, which Tapboard reads as a reset.
   */
  readonly #dispensedMl = new Map<string, number>();
  /** What was put on a scale in the simulator, until its keg comes back or the runner stops. */
  readonly #loads = new Map<string, Exclude<ScaleLoad, "keg">>();
  /** The backup scale and the tank's scale, by name. The simulator page has no switch for them. */
  readonly #extraSources = new Map<string, string>();
  #nextExtraAt = 0;
  /** What is left in the sample tank. Its stored reading depends on a mapping anyone can change. */
  #tankGasG = TANK_START_G;
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #ticking = false;

  constructor(dependencies: SimulationDependencies, options: SimulationRunnerOptions = {}) {
    this.#dependencies = dependencies;
    this.#clock = options.clock ?? (() => new Date());
    this.#autoSchedule = options.autoSchedule ?? true;
    this.#onError = options.onError;
    this.#onSampleCommitted = options.onSampleCommitted;
    this.#onTick = options.onTick;
  }

  start(): void {
    if (this.#running) return;
    const { database, telemetryService, equipmentService } = this.#dependencies;
    this.#currentTime();
    this.#errors.clear();
    deleteReplacedSensorKeys(database);
    const sources = new Map(telemetryService.listSources().map((source) => [source.id, source]));
    for (const sensor of listSensors(database)) {
      try {
        const source = sources.get(sensor.sourceId);
        if (
          source === undefined ||
          source.disabledAt !== null ||
          source.currentMachineKey.revokedAt !== null
        ) {
          throw conflict(
            "source_unavailable",
            "The simulation telemetry source is disabled or its key is revoked.",
          );
        }
        // Tapboard reads a JSON address itself, so that one has no key.
        if (!this.#tokens.has(source.id) && !this.#isPolled(sensor)) {
          const rotated = telemetryService.rotateSourceKey(source.id, { actorType: "system" });
          this.#tokens.set(source.id, rotated.replacementToken);
        }
        // Watermarks survive restart. Never synthesize a future timestamp to bypass one.
        const previous = telemetryService
          .getTapLatestHardwareStatus(sensor.tapId)
          .find((status) => status.sourceId === sensor.sourceId);
        if (previous !== undefined)
          this.#nextSampleAt.set(sensor.tapId, Date.parse(previous.latestMeasuredAt) + 1);
      } catch (error) {
        this.#failSensor(sensor.tapId, error);
      }
    }
    for (const source of sources.values())
      if (
        (source.name === BACKUP_SENSOR_NAME || source.name === TANK_SCALE_NAME) &&
        source.disabledAt === null &&
        source.currentMachineKey.revokedAt === null
      )
        this.#extraSources.set(source.name, source.id);
    const tank = this.#extraSource(TANK_SCALE_NAME);
    const stored = tank && equipmentService.listForConnection(tank.id)[0]?.value;
    if (stored && stored <= TANK_FULL_G) this.#tankGasG = stored;
    this.#running = true;
    if (this.#autoSchedule) {
      // One timer, no per-tap timers and no unbounded historical catch-up after a stall.
      this.#timer = setInterval(() => this.tick(), SCHEDULER_MS);
      this.#timer.unref();
    }
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#running = false;
    this.#tokens.clear();
    this.#plans.clear();
    this.#nextSampleAt.clear();
    this.#errors.clear();
    this.#dispensedMl.clear();
    this.#unsent.clear();
    this.#loads.clear();
    this.#extraSources.clear();
    this.#nextExtraAt = 0;
  }

  listSensors(): readonly SimulationSensorView[] {
    const { database, tapService, detectorService } = this.#dependencies;
    const taps = new Map(tapService.listTaps().map((tap) => [tap.id, tap]));
    return listSensors(database)
      .flatMap((sensor) => {
        const tap = taps.get(sensor.tapId);
        if (tap === undefined) return [];
        const diagnostics =
          tap.activeAssignment === null ? null : detectorService.diagnostics(tap.id);
        const pendingPlan = this.#plans.get(sensor.tapId);
        const plan =
          pendingPlan?.assignmentId === tap.activeAssignment?.id &&
          pendingPlan?.epochId === diagnostics?.epoch?.id
            ? pendingPlan
            : undefined;
        const remainingMl = this.#physicalVolume(tap, sensor);
        const error = this.#errors.get(sensor.tapId) ?? null;
        let status: SimulationSensorStatus;
        if (!this.#running) status = "stopped";
        else if (!sensor.online) status = "offline";
        else if (tap.isRetired) status = "unavailable";
        else if (error !== null) status = "error";
        else if (tap.activeAssignment === null) status = "unassigned";
        else if (plan !== undefined && plan.remainingToPourMl > 0) status = "pouring";
        else if (plan !== undefined) status = "settling";
        else if (remainingMl < SIMULATION_OUNCE_ML) status = "empty";
        else if (diagnostics?.detector?.phase === "ready") status = "ready";
        else status = "settling";
        return [
          {
            ...sensor,
            remainingMl,
            tapNumber: tap.tapNumber,
            label: tap.name ?? `Tap ${tap.tapNumber}`,
            beverageName: tap.activeAssignment?.beverageName ?? null,
            status,
            error,
            pouring: plan !== undefined && plan.remainingToPourMl > 0,
            load: this.#weighs(sensor) ? this.#loadOf(tap.id) : null,
          },
        ];
      })
      .sort((left, right) => left.tapNumber - right.tapNumber);
  }

  pour(tapId: string, ounces: number): SimulationSensorView {
    if (
      typeof ounces !== "number" ||
      !Number.isFinite(ounces) ||
      ounces < 1 ||
      ounces > SIMULATION_MAX_POUR_OUNCES
    ) {
      throw new ApplicationError({
        category: "validation",
        code: "simulation.pour_size",
        clientMessage: `Choose a pour between 1 and ${SIMULATION_MAX_POUR_OUNCES} US fluid ounces.`,
      });
    }
    this.#requireSensor(tapId);
    if (this.#loads.has(tapId))
      throw conflict("keg_off_scale", "Put the keg back on its scale before pouring.");
    const view = this.listSensors().find((item) => item.tapId === tapId)!;
    if (view.status !== "ready")
      throw conflict(
        "sensor_not_ready",
        view.error ?? "Wait until this online sensor is ready before pouring.",
      );
    const requestedMl = ounces * SIMULATION_OUNCE_ML;
    if (requestedMl > view.remainingMl)
      throw conflict(
        "insufficient_volume",
        "This simulated keg does not have enough beer for that pour.",
      );
    const diagnostics = this.#dependencies.detectorService.diagnostics(tapId);
    if (diagnostics.epoch === null) throw conflict("unassigned", "Assign a fill before pouring.");
    const now = this.#currentTime().getTime();
    this.#plans.set(tapId, {
      assignmentId: diagnostics.epoch.assignmentId,
      epochId: diagnostics.epoch.id,
      remainingToPourMl: requestedMl,
      lastFlowAtMs: now,
      flowEndedAtMs: null,
    });
    // A slow scale keeps its own schedule and only sees the pour at its next readings.
    if (!this.#isSlow(view)) this.#nextSampleAt.set(tapId, now + SCHEDULER_MS);
    return this.listSensors().find((item) => item.tapId === tapId)!;
  }

  setOnline(tapId: string, online: boolean): SimulationSensor {
    if (typeof online !== "boolean") throw new TypeError("Simulation online must be boolean");
    const sensor = this.#requireSensor(tapId);
    updateSensor(this.#dependencies.database, { ...sensor, online });
    // A JSON webhook's device keeps measuring, and beer keeps flowing past it.
    if (!this.#isWebhook(sensor)) this.#plans.delete(tapId);
    this.#nextSampleAt.delete(tapId);
    if (online) this.#errors.delete(tapId);
    return { ...sensor, online };
  }

  setNoise(tapId: string, noiseEnabled: boolean): SimulationSensor {
    if (typeof noiseEnabled !== "boolean") throw new TypeError("Simulation noise must be boolean");
    const sensor = this.#requireSensor(tapId);
    updateSensor(this.#dependencies.database, { ...sensor, noiseEnabled });
    return { ...sensor, noiseEnabled };
  }

  setLoad(tapId: string, load: ScaleLoad): void {
    const sensor = this.#requireSensor(tapId);
    if (!this.#weighs(sensor)) throw conflict("no_scale", "This sample sensor has no scale.");
    if (load === "keg") this.#loads.delete(tapId);
    else this.#loads.set(tapId, load);
    this.#plans.delete(tapId);
    this.#nextSampleAt.delete(tapId);
  }

  setTemperature(tapId: string, temperatureC: number): SimulationSensor {
    if (!Number.isFinite(temperatureC) || temperatureC < -20 || temperatureC > 80) {
      throw new ApplicationError({
        category: "validation",
        code: "simulation.temperature",
        clientMessage: "Choose a temperature between -20 and 80 Celsius.",
      });
    }
    const sensor = this.#requireSensor(tapId);
    updateSensor(this.#dependencies.database, { ...sensor, temperatureC });
    return { ...sensor, temperatureC };
  }

  /** Advance once at the injected current time; returns the number of accepted samples. */
  tick(): number {
    if (!this.#running || this.#ticking) return 0;
    const { database, tapService, detectorService } = this.#dependencies;
    if (!database.isOpen) {
      this.stop();
      return 0;
    }
    this.#ticking = true;
    let accepted = 0;
    try {
      const now = this.#currentTime();
      const at = now.getTime();
      const sensors = listSensors(database);
      const present = new Set(sensors.map((sensor) => sensor.tapId));
      for (const map of [
        this.#plans,
        this.#nextSampleAt,
        this.#errors,
        this.#dispensedMl,
        this.#unsent,
        this.#loads,
      ]) {
        for (const tapId of map.keys()) if (!present.has(tapId)) map.delete(tapId);
      }
      const taps = new Map(tapService.listTaps().map((tap) => [tap.id, tap]));
      for (const sensor of sensors) {
        const tap = taps.get(sensor.tapId);
        const load = this.#loads.get(sensor.tapId);
        if (load !== undefined && tap !== undefined && !tap.isRetired && sensor.online) {
          if (this.#errors.has(tap.id) || at < (this.#nextSampleAt.get(tap.id) ?? 0)) continue;
          this.#nextSampleAt.set(tap.id, at + IDLE_SAMPLE_MS);
          try {
            this.#sendLoad(sensor, tap, LOAD_G[load], now);
            accepted += 1;
            this.#onSampleCommitted?.(tap.id);
          } catch (error) {
            this.#failSensor(tap.id, error);
          }
          continue;
        }
        if (
          tap === undefined ||
          tap.isRetired ||
          tap.activeAssignment === null ||
          !(sensor.online || (this.#running && this.#isWebhook(sensor)))
        ) {
          this.#plans.delete(sensor.tapId);
          this.#nextSampleAt.delete(sensor.tapId);
          this.#unsent.delete(sensor.tapId);
          continue;
        }
        const diagnostics = detectorService.diagnostics(tap.id);
        let plan = this.#plans.get(tap.id);
        if (
          plan !== undefined &&
          (plan.assignmentId !== tap.activeAssignment.id || plan.epochId !== diagnostics.epoch?.id)
        ) {
          this.#plans.delete(tap.id);
          plan = undefined;
        }
        if (this.#errors.has(tap.id) || at < (this.#nextSampleAt.get(tap.id) ?? 0)) continue;
        try {
          const {
            plan: nextPlan,
            dispensedMl,
            flowMeter,
            unsent,
          } = this.#ingest(sensor, tap, plan, now);
          if (sensor.online) accepted += 1;
          this.#dispensedMl.set(tap.id, dispensedMl);
          this.#unsent.set(tap.id, unsent);
          const slow = this.#isSlow({ ...sensor, tapNumber: tap.tapNumber });
          const fast =
            !slow &&
            nextPlan !== undefined &&
            (nextPlan.remainingToPourMl > 0 ||
              (nextPlan.flowEndedAtMs !== null && at - nextPlan.flowEndedAtMs < FLOW_TAIL_MS));
          this.#nextSampleAt.set(
            tap.id,
            at + (slow ? SLOW_SAMPLE_MS : fast ? SCHEDULER_MS : IDLE_SAMPLE_MS),
          );
          if (nextPlan !== undefined) {
            const current = detectorService.diagnostics(tap.id);
            // A flow pour closes after the quiet period without new flow. A flow-only Tap's
            // detector stays ready meanwhile, so the sensor settles until then.
            const flowClosing =
              nextPlan.flowEndedAtMs !== null &&
              flowMeter &&
              at - nextPlan.flowEndedAtMs <
                (slow
                  ? SLOW_FLOW_QUIET_MS
                  : (current.epoch?.snapshots.detectorConfig.quietPeriodMs ?? 0));
            if (
              !fast &&
              !flowClosing &&
              nextPlan.remainingToPourMl === 0 &&
              current.detector?.phase === "ready"
            )
              this.#plans.delete(tap.id);
            else this.#plans.set(tap.id, nextPlan);
          } else this.#plans.delete(tap.id);
          try {
            if (sensor.online) this.#onSampleCommitted?.(tap.id);
          } catch (error) {
            this.#onError?.(error);
          }
        } catch (error) {
          this.#failSensor(tap.id, error);
        }
      }
      if (at >= this.#nextExtraAt) {
        this.#nextExtraAt = at + SLOW_SAMPLE_MS;
        this.#sendBackup(now);
        this.#sendTank();
      }
      detectorService.processDue(now);
      this.#onTick?.(now);
    } catch (error) {
      this.#onError?.(error);
    } finally {
      this.#ticking = false;
    }
    return accepted;
  }

  #ingest(
    sensor: SimulationSensor,
    tap: AdminTapView,
    plan: PourPlan | undefined,
    now: Date,
  ): IngestResult {
    const { database, telemetryService, signalService, tapService, detectorService } =
      this.#dependencies;
    return database.withTransaction(() => {
      // Resolve assignment and its physical volume under the same write lock as ingestion.
      // A moved or replaced Fill cannot inherit the destination sensor's last delivered value.
      const currentTap = tapService.getTap(tap.id);
      const currentSensor = this.#requireSensor(sensor.tapId);
      const assignment = currentTap.activeAssignment;
      const epoch = detectorService.diagnostics(currentTap.id).epoch;
      const webhook = this.#isWebhook(currentSensor);
      if (
        !(currentSensor.online || webhook) ||
        currentTap.isRetired ||
        assignment === null ||
        epoch === null
      )
        throw conflict(
          "unassigned",
          "Assign a fill to an online sensor before submitting simulation samples.",
        );
      const currentPlan =
        plan?.assignmentId === assignment.id && plan?.epochId === epoch.id ? plan : undefined;
      const at = now.getTime();
      let nextPlan = currentPlan;
      let remainingMl = this.#physicalVolume(currentTap, currentSensor);
      let dispensedMl = this.#dispensedMl.get(currentSensor.tapId) ?? 0;
      if (currentPlan !== undefined && currentPlan.remainingToPourMl > 0) {
        const longestGapMs = this.#isSlow({ ...currentSensor, tapNumber: currentTap.tapNumber })
          ? SLOW_SAMPLE_MS
          : IDLE_SAMPLE_MS;
        const elapsedSeconds =
          Math.max(0, Math.min(longestGapMs, at - currentPlan.lastFlowAtMs)) / 1000;
        const loss = Math.min(
          currentPlan.remainingToPourMl,
          remainingMl,
          FLOW_ML_PER_SECOND * elapsedSeconds,
        );
        remainingMl = Math.max(0, remainingMl - loss);
        dispensedMl += loss;
        const remainingToPourMl = Math.max(0, currentPlan.remainingToPourMl - loss);
        const finished = remainingToPourMl < 1e-8;
        nextPlan = {
          ...currentPlan,
          remainingToPourMl: finished ? 0 : remainingToPourMl,
          lastFlowAtMs: at,
          flowEndedAtMs: finished ? at : null,
        };
      }
      const sequence = currentSensor.sequence + 1;
      const jitter = JITTER[sequence % JITTER.length]! * (currentSensor.noiseEnabled ? 2 : 0.2);
      const jitteredVolume = Math.max(0, remainingMl + jitter);
      // Noise must not make an actually full Fill look overfilled. A real physical
      // excess after a capacity edit remains unbounded for ordinary detector diagnostics.
      const measuredVolume =
        remainingMl <= epoch.snapshots.capacityMl
          ? Math.min(epoch.snapshots.capacityMl, jitteredVolume)
          : jitteredVolume;
      const authority = telemetryService.getTapAuthority(currentTap.id);
      const flowMeter = authority.flow?.sourceId === currentSensor.sourceId;
      // A flow-only sensor has no scale; every other sensor weighs the keg.
      const scale = !flowMeter || authority.level?.sourceId === currentSensor.sourceId;
      const weightG = epoch.snapshots.tareG + measuredVolume * epoch.snapshots.densityGPerMl;
      const pressurePsi = servingPressurePsi(currentTap.tapNumber);
      const unavailable = (): ApplicationError =>
        conflict(
          "source_key_unavailable",
          "The simulation sensor key was rotated or revoked. Review its telemetry source.",
        );
      const rejected = (code: string): ApplicationError =>
        conflict("ingest_rejected", `The simulation sensor sample was rejected (${code}).`);
      const token = this.#tokens.get(currentSensor.sourceId) ?? "";
      const commit = (unsent: readonly string[] = []): IngestResult => {
        // A failed detector/health hook or physical-state write rolls back the accepted
        // measurement, receipt, sequence and volume together. Plans change only on return.
        setFillVolume(database, assignment.fillId, remainingMl);
        updateSensor(database, { ...currentSensor, remainingMl, sequence });
        return { plan: nextPlan, dispensedMl, flowMeter, unsent };
      };
      if (webhook) {
        const messages = [
          ...(this.#unsent.get(currentSensor.tapId) ?? []),
          sampleWebhookMessage(now, weightG, currentSensor.temperatureC, pressurePsi),
        ].slice(-MAX_STORED_MESSAGES);
        if (!currentSensor.online) return commit(messages);
        for (const [index, message] of messages.entries()) {
          const source = signalService.authenticate(currentSensor.sourceId, token, "header");
          if (source === undefined) throw unavailable();
          const received = signalService.receive(source, message);
          // A stored reading that is refused, such as one that is too old, is never sent again.
          if (index < messages.length - 1) continue;
          if (received.outcome !== "read") throw rejected(received.outcome);
          const refused = received.taps.find((result) => result.outcome !== "accepted");
          if (refused !== undefined) throw rejected(refused.code);
        }
        return commit();
      }
      if (this.#isPolled(currentSensor)) {
        const source = telemetryService.getSourceById(currentSensor.sourceId);
        if (source === undefined || source.disabledAt !== null) throw unavailable();
        const received = signalService.receive(
          source,
          samplePollingAnswer(dispensedMl, currentSensor.temperatureC, pressurePsi),
        );
        if (received.outcome !== "read") throw rejected(received.outcome);
        const refused = received.taps.find((result) => result.outcome !== "accepted");
        if (refused !== undefined) throw rejected(refused.code);
        return commit();
      }
      const payload = validateExternalTelemetryPayload({
        client_sample_id: `simulation:${currentSensor.tapId}:${sequence}`,
        measured_at: now.toISOString(),
        readings: [
          ...(scale
            ? [
                {
                  metric: "total_weight",
                  value: weightG,
                  unit: "g",
                },
              ]
            : []),
          ...(flowMeter ? [{ metric: "dispensed_volume", value: dispensedMl, unit: "ml" }] : []),
          { metric: "temperature", value: currentSensor.temperatureC, unit: "c" },
          { metric: "pressure", value: pressurePsi, unit: "psi" },
        ],
      });
      const source = telemetryService.authenticateSourceToken(token);
      if (source === undefined || source.id !== currentSensor.sourceId) throw unavailable();
      const result = telemetryService.ingestSingle(source, currentTap.tapNumber, payload);
      if (result.outcome !== "accepted" || result.duplicate) throw rejected(result.code);
      return commit();
    });
  }

  /** Weighs what was put on the scale. It needs no keg on the Tap, and beer can't flow meanwhile. */
  #sendLoad(sensor: SimulationSensor, tap: AdminTapView, loadG: number, now: Date): void {
    const { database, signalService, telemetryService } = this.#dependencies;
    const sequence = sensor.sequence + 1;
    const weightG = Math.max(
      0,
      loadG + JITTER[sequence % JITTER.length]! * (sensor.noiseEnabled ? 10 : 1),
    );
    const source = telemetryService.getSourceById(sensor.sourceId);
    if (source === undefined || source.disabledAt !== null) return;
    if (this.#isWebhook(sensor))
      signalService.receive(
        source,
        sampleWebhookMessage(now, weightG, sensor.temperatureC, servingPressurePsi(tap.tapNumber)),
      );
    else
      telemetryService.ingestSingle(
        source,
        tap.tapNumber,
        validateExternalTelemetryPayload({
          client_sample_id: `simulation:${sensor.tapId}:${sequence}`,
          measured_at: now.toISOString(),
          readings: [{ metric: "total_weight", value: weightG, unit: "g" }],
        }),
      );
    updateSensor(database, { ...sensor, sequence });
  }

  /** The backup scale weighs the keg of every Tap that lists it, whether it is used or waits. */
  #sendBackup(now: Date): void {
    const { database, tapService, telemetryService, detectorService } = this.#dependencies;
    const source = this.#extraSource(BACKUP_SENSOR_NAME);
    if (source === undefined) return;
    for (const sensor of listSensors(database)) {
      if (!telemetryService.getTapInputs(sensor.tapId).level.some((i) => i.sourceId === source.id))
        continue;
      const tap = tapService.getTap(sensor.tapId);
      const epoch = detectorService.diagnostics(tap.id).epoch;
      if (tap.isRetired || tap.activeAssignment === null || epoch === null) continue;
      const { capacityMl, tareG, densityGPerMl } = epoch.snapshots;
      const volumeMl = Math.max(0, this.#physicalVolume(tap, sensor) - BACKUP_SCALE_ERROR_ML);
      telemetryService.ingestSingle(
        source,
        tap.tapNumber,
        validateExternalTelemetryPayload({
          measured_at: now.toISOString(),
          readings: [
            {
              metric: "total_weight",
              value: tareG + Math.min(capacityMl, volumeMl) * densityGPerMl,
              unit: "g",
            },
            { metric: "temperature", value: sensor.temperatureC, unit: "c" },
          ],
        }),
      );
    }
  }

  /** The tank loses a little gas between readings, and a full one replaces it when it is empty. */
  #sendTank(): void {
    const source = this.#extraSource(TANK_SCALE_NAME);
    if (source === undefined) return;
    this.#tankGasG = this.#tankGasG <= TANK_EMPTY_G ? TANK_FULL_G : this.#tankGasG - TANK_USE_G;
    this.#dependencies.signalService.receive(source, sampleTankMessage(this.#tankGasG));
  }

  #extraSource(name: string): TelemetrySource | undefined {
    const id = this.#extraSources.get(name);
    const source =
      id === undefined ? undefined : this.#dependencies.telemetryService.getSourceById(id);
    return source?.disabledAt === null ? source : undefined;
  }

  /** Sample workspaces from before JSON webhooks keep an ordinary scale on Tap 5. */
  #isWebhook(sensor: SimulationSensor): boolean {
    return (
      this.#dependencies.signalService.mappedRoles(sensor.tapId).has(sensor.sourceId) &&
      !this.#isPolled(sensor)
    );
  }

  /** Older sample workspaces keep an ordinary flow meter on Tap 4. */
  #isPolled(sensor: SimulationSensor): boolean {
    return readSignalPoll(this.#dependencies.database, sensor.sourceId) !== undefined;
  }

  #loadOf(tapId: string): ScaleLoad {
    return this.#loads.get(tapId) ?? "keg";
  }

  /** Whether it is its Tap's scale; a flow meter weighs nothing. */
  #weighs(sensor: SimulationSensor): boolean {
    const { level } = this.#dependencies.telemetryService.getTapAuthority(sensor.tapId);
    return level?.sourceId === sensor.sourceId && !this.#isPolled(sensor);
  }

  #isSlow(sensor: SimulationSensor & { readonly tapNumber: number }): boolean {
    return sensor.tapNumber === SLOW_SCALE_TAP || this.#isPolled(sensor);
  }

  #physicalVolume(tap: AdminTapView, sensor: SimulationSensor): number {
    const assignment = tap.activeAssignment;
    if (assignment === null) return sensor.remainingMl;
    return (
      readFillVolume(this.#dependencies.database, assignment.fillId) ??
      this.#dependencies.kegService.getKeg(assignment.kegId).keg.capacityMl
    );
  }

  #requireSensor(tapId: string): SimulationSensor {
    const sensor = readSensor(this.#dependencies.database, tapId);
    if (sensor === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "simulation.sensor_not_found",
        clientMessage: "Simulation sensor was not found.",
      });
    return sensor;
  }

  #currentTime(): Date {
    const now = this.#clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
      throw new TypeError("Simulation clock must return a valid Date");
    return now;
  }

  #failSensor(tapId: string, error: unknown): void {
    this.#plans.delete(tapId);
    this.#errors.set(
      tapId,
      error instanceof ApplicationError
        ? error.clientMessage
        : "The simulation sensor could not submit a sample.",
    );
    this.#onError?.(error);
  }
}
