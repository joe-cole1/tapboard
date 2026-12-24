import { randomUUID } from "node:crypto";

import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { appendActivity } from "../activity/operations.ts";
import { recordConnectionResult } from "../connectors/repository.ts";
import { isReadingGap, outsideSince, readingFreshnessMs } from "../health/engine.ts";
import type { HealthIncidentRecord } from "../health/repository.ts";
import type { HealthService, IncidentEvaluation } from "../health/service.ts";
import type { TelemetryActorOptions, TelemetryService } from "../telemetry/service.ts";
import { validateEquipment, validateLimits } from "./equipment-validation.ts";
import {
  deleteEquipment,
  deleteReading,
  findEquipmentByName,
  insertEquipment,
  listEquipment,
  listEquipmentOfConnection,
  listInputs,
  listLimits,
  listReadings,
  readEquipment,
  updateEquipment,
  writeLimits,
  writeReading,
  type ConnectionEquipmentReading,
} from "./repository.ts";
import {
  EQUIPMENT_CHECKS,
  EQUIPMENT_METRICS,
  type Equipment,
  type EquipmentDetail,
  type EquipmentLimits,
  type EquipmentMetric,
} from "./types.ts";

export interface EquipmentServiceDependencies {
  readonly database: DatabaseConnection;
  readonly healthService: Pick<
    HealthService,
    | "getGlobalConfig"
    | "syncEquipmentIncident"
    | "listEquipmentIncidents"
    | "listOpenEquipmentChecks"
  >;
  readonly telemetryService: Pick<TelemetryService, "getSettings">;
  readonly clock?: () => Date;
}

export interface EquipmentSample {
  readonly equipmentId: string;
  readonly measuredAtMs: number;
  readonly readings: readonly { readonly metric: EquipmentMetric; readonly value: number }[];
}

export interface EquipmentIngestResult {
  readonly outcome: "accepted" | "rejected";
  readonly code: string;
}

function conflict(code: string, clientMessage: string): ApplicationError {
  return new ApplicationError({ category: "conflict", code, clientMessage });
}

const isOutside = (value: number, { low, high }: EquipmentLimits): boolean =>
  (low !== null && value < low) || (high !== null && value > high);

/**
 * Things that belong to no Tap. A mapping sends them readings; they keep the latest value, warn
 * through the same incidents and events as a Tap, and never reach the pour detectors or a public
 * page.
 */
export class EquipmentService {
  readonly #database: DatabaseConnection;
  readonly #health: EquipmentServiceDependencies["healthService"];
  readonly #telemetry: EquipmentServiceDependencies["telemetryService"];
  readonly #clock: () => Date;

  constructor(dependencies: EquipmentServiceDependencies) {
    this.#database = dependencies.database;
    this.#health = dependencies.healthService;
    this.#telemetry = dependencies.telemetryService;
    this.#clock = dependencies.clock ?? (() => new Date());
  }

  // --- Records ---

  list(): readonly EquipmentDetail[] {
    const problems = this.#health.listOpenEquipmentChecks();
    return listEquipment(this.#database).map((equipment) => ({
      ...equipment,
      limits: listLimits(this.#database, equipment.id),
      readings: listReadings(this.#database, equipment.id),
      inputs: listInputs(this.#database, equipment.id),
      problems: problems.get(equipment.id) ?? [],
    }));
  }

  get(id: string): EquipmentDetail {
    const found = this.list().find((equipment) => equipment.id === id);
    if (found === undefined) throw notFound();
    return found;
  }

  incidents(id: string): readonly HealthIncidentRecord[] {
    return this.#health.listEquipmentIncidents(id);
  }

  /** How old a reading may get before it is shown as old, and before it is a warning. */
  readingAges(): { readonly oldAfterMs: number; readonly missingAfterMs: number | null } {
    const { config } = this.#health.getGlobalConfig();
    const { enabled, activeAfterMs } = config.scale_availability;
    return {
      oldAfterMs: readingFreshnessMs(config),
      missingAfterMs: enabled ? activeAfterMs : null,
    };
  }

  create(
    input: { readonly name: unknown; readonly kind: unknown },
    options: TelemetryActorOptions = {},
  ): Equipment {
    const values = validateEquipment(input);
    return this.#database.withTransaction(() => {
      this.#requireFreeName(values.name);
      const now = this.#clock().toISOString();
      const equipment = { id: randomUUID(), ...values, createdAt: now, updatedAt: now };
      insertEquipment(this.#database, equipment);
      this.#log(equipment, "created", options);
      return equipment;
    });
  }

  update(
    id: string,
    input: { readonly name: unknown; readonly kind: unknown },
    revision: string,
    options: TelemetryActorOptions = {},
  ): void {
    const values = validateEquipment(input);
    this.#database.withTransaction(() => {
      const current = this.#requireCurrent(id, revision);
      this.#requireFreeName(values.name, id);
      this.#touch({ ...current, ...values });
      this.#log({ ...current, ...values }, "updated", options);
    });
  }

  /** Sets one reading's limits, or removes them with null, and checks the latest value again. */
  setLimits(
    id: string,
    metric: EquipmentMetric,
    input: EquipmentLimits | null,
    revision: string,
    options: TelemetryActorOptions = {},
  ): void {
    const limits = input === null ? null : validateLimits(metric, input);
    this.#database.withTransaction(() => {
      const current = this.#requireCurrent(id, revision);
      writeLimits(this.#database, id, metric, limits);
      this.#touch(current);
      this.#log(current, "limits_changed", options);
      this.#checkLimits(id, metric, this.#clock().getTime());
    });
  }

  /** Only once no mapping names it; leaving the last one has ended its warnings already. */
  remove(id: string, options: TelemetryActorOptions = {}): void {
    this.#database.withTransaction(() => {
      const equipment = readEquipment(this.#database, id);
      if (equipment === undefined) throw notFound();
      if (listInputs(this.#database, id).size > 0)
        throw conflict(
          "equipment.in_use",
          `A connection still gives ${equipment.name} readings. Take it out of that mapping first.`,
        );
      this.#log(equipment, "deleted", options);
      deleteEquipment(this.#database, id);
    });
  }

  // --- Readings ---

  /** The Equipment a connection is mapped to, with what it last gave. */
  listForConnection(connectionId: string): readonly ConnectionEquipmentReading[] {
    return listEquipmentOfConnection(this.#database, connectionId);
  }

  /** Call in the transaction that changes a mapping: what it no longer gives is forgotten. */
  forgetReading(equipmentId: string, metric: EquipmentMetric): void {
    const now = this.#clock().getTime();
    deleteReading(this.#database, equipmentId, metric);
    this.#checkLimits(equipmentId, metric, now);
    this.#checkAvailability(equipmentId, now);
  }

  /** One message's readings, under the same time rules as a Tap's. */
  ingest(sourceId: string, sample: EquipmentSample): EquipmentIngestResult {
    const receivedAt = this.#clock();
    const now = receivedAt.getTime();
    const { equipmentId, measuredAtMs } = sample;
    return this.#database.withTransaction(() => {
      const entry = {
        connectionId: sourceId,
        kind: "reading",
        equipmentId,
        at: receivedAt.toISOString(),
      } as const;
      const settings = this.#telemetry.getSettings();
      const previous = listReadings(this.#database, equipmentId).filter(({ metric }) =>
        sample.readings.some((reading) => reading.metric === metric),
      );
      // The same reading again, as when an address is read more often than its device measures.
      if (
        sample.readings.every(({ metric, value }) =>
          previous.some(
            (reading) =>
              reading.metric === metric &&
              reading.value === value &&
              reading.measuredAtMs === measuredAtMs,
          ),
        )
      )
        return { outcome: "accepted", code: "telemetry.accepted" };
      const code =
        measuredAtMs > now + settings.maxFutureSkewSeconds * 1_000
          ? "telemetry.future_timestamp"
          : measuredAtMs < now - settings.reconnectHorizonSeconds * 1_000
            ? "telemetry.stale_timestamp"
            : previous.some((reading) => reading.measuredAtMs >= measuredAtMs)
              ? "telemetry.out_of_order"
              : null;
      if (code !== null) {
        recordConnectionResult(this.#database, { ...entry, outcome: "problem", code });
        return { outcome: "rejected", code };
      }
      const { oldAfterMs } = this.readingAges();
      const lastAt = previous
        .map((reading) => reading.receivedAt)
        .sort()
        .at(-1);
      if (lastAt === undefined || now - Date.parse(lastAt) >= oldAfterMs)
        recordConnectionResult(this.#database, {
          ...entry,
          outcome: "ok",
          code: lastAt === undefined ? "readings_started" : "readings_resumed",
        });
      for (const { metric, value } of sample.readings) {
        const before = previous.find((reading) => reading.metric === metric);
        writeReading(this.#database, equipmentId, {
          metric,
          value,
          sourceId,
          measuredAtMs,
          receivedAt: entry.at,
          // What happened during a long silence is unknown, so the wait starts again.
          outsideSinceMs: isReadingGap(before?.measuredAtMs ?? null, measuredAtMs, this.#gapMs())
            ? null
            : (before?.outsideSinceMs ?? null),
        });
        this.#checkLimits(equipmentId, metric, now);
      }
      this.#checkAvailability(equipmentId, now);
      return { outcome: "accepted", code: "telemetry.accepted" };
    });
  }

  /** The regular check: a reading that went missing, or that has now been outside long enough. */
  check(nowMs: number): void {
    for (const { id } of listEquipment(this.#database)) {
      for (const metric of EQUIPMENT_METRICS) this.#checkLimits(id, metric, nowMs);
      this.#checkAvailability(id, nowMs);
    }
  }

  // --- Checks ---

  /** Longer than this between two readings is a gap; many devices send only every few minutes. */
  #gapMs(): number {
    return this.#health.getGlobalConfig().config.scale_availability.activeAfterMs;
  }

  /**
   * A warning starts after the value was outside for the whole wait, and ends only when it is back
   * inside, or when nothing says any more what inside is.
   */
  #checkLimits(equipmentId: string, metric: EquipmentMetric, nowMs: number): void {
    const limits = listLimits(this.#database, equipmentId).get(metric);
    const reading = listReadings(this.#database, equipmentId).find(
      (candidate) => candidate.metric === metric,
    );
    if (reading === undefined || limits === undefined || !isOutside(reading.value, limits)) {
      if (reading !== undefined && reading.outsideSinceMs !== null)
        writeReading(this.#database, equipmentId, { ...reading, outsideSinceMs: null });
      this.#sync(equipmentId, EQUIPMENT_CHECKS[metric], null, nowMs);
      return;
    }
    const since = outsideSince(reading.outsideSinceMs, nowMs);
    if (since !== reading.outsideSinceMs)
      writeReading(this.#database, equipmentId, { ...reading, outsideSinceMs: since });
    if (this.#isOpen(equipmentId, EQUIPMENT_CHECKS[metric])) return;
    // A value nobody has confirmed for so long starts no new warning; going missing is its own.
    if (nowMs - since < limits.durationMs || nowMs - reading.measuredAtMs > this.#gapMs()) return;
    this.#sync(
      equipmentId,
      EQUIPMENT_CHECKS[metric],
      {
        reason: "threshold_out_of_range",
        evidence: {
          metric,
          value: reading.value,
          ...(limits.low === null ? {} : { normalMin: limits.low }),
          ...(limits.high === null ? {} : { normalMax: limits.high }),
          durationMs: limits.durationMs,
        },
      },
      nowMs,
    );
  }

  #checkAvailability(equipmentId: string, nowMs: number): void {
    const { missingAfterMs } = this.readingAges();
    const oldest = listReadings(this.#database, equipmentId)
      .map((reading) => nowMs - reading.measuredAtMs)
      .sort((left, right) => right - left)[0];
    this.#sync(
      equipmentId,
      "equipment_availability",
      missingAfterMs !== null && oldest !== undefined && oldest >= missingAfterMs
        ? { reason: "scale_unavailable", evidence: { measurementAgeMs: oldest } }
        : null,
      nowMs,
    );
  }

  #isOpen(equipmentId: string, checkId: IncidentEvaluation["checkId"]): boolean {
    return (
      this.#health
        .listOpenEquipmentChecks()
        .get(equipmentId)
        ?.some((open) => open === checkId) ?? false
    );
  }

  #sync(
    equipmentId: string,
    checkId: IncidentEvaluation["checkId"],
    problem: Pick<IncidentEvaluation, "reason" | "evidence"> | null,
    nowMs: number,
  ): void {
    this.#health.syncEquipmentIncident(
      this.#database,
      equipmentId,
      problem === null
        ? {
            checkId,
            state: "healthy",
            severity: "none",
            reason: checkId === "equipment_availability" ? "scale_fresh" : "threshold_normal",
            evidence: {},
          }
        : { checkId, state: "active", severity: "warning", ...problem },
      nowMs,
    );
  }

  // --- Helpers ---

  #requireCurrent(id: string, revision: string): Equipment {
    const equipment = readEquipment(this.#database, id);
    if (equipment === undefined) throw notFound();
    if (equipment.updatedAt !== revision)
      throw conflict(
        "equipment.changed",
        "This Equipment changed since you opened the page. Check it and save again.",
      );
    return equipment;
  }

  #requireFreeName(name: string, id?: string): void {
    const other = findEquipmentByName(this.#database, name);
    if (other !== undefined && other.id !== id)
      throw conflict("equipment.name_taken", "Other Equipment already has this name.");
  }

  #touch(equipment: Equipment): void {
    const after = Date.parse(equipment.updatedAt) + 1;
    const updatedAt = new Date(Math.max(this.#clock().getTime(), after)).toISOString();
    updateEquipment(this.#database, { ...equipment, updatedAt });
  }

  #log(
    equipment: Pick<Equipment, "id" | "name">,
    change: string,
    options: TelemetryActorOptions,
  ): void {
    appendActivity(
      this.#database,
      {
        category: "domain",
        action: change === "deleted" ? "deletion" : "entity_changed",
        actorType: options.actorType ?? "operator",
        ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
        ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
        entityType: "equipment",
        entityId: equipment.id,
        details: { change, name: equipment.name },
      },
      { now: this.#clock },
    );
  }
}

function notFound(): ApplicationError {
  return new ApplicationError({
    category: "not_found",
    code: "equipment.not_found",
    clientMessage: "Equipment not found.",
  });
}
