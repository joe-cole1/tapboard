import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import type {
  Equipment,
  EquipmentInput,
  EquipmentLimits,
  EquipmentMetric,
  EquipmentReading,
} from "./types.ts";

const COLUMNS = "id, name, kind, created_at AS createdAt, updated_at AS updatedAt";

export function listEquipment(database: DatabaseExecutor): readonly Equipment[] {
  return database.prepare<[], Equipment>(`SELECT ${COLUMNS} FROM equipment ORDER BY name`).all();
}

export function readEquipment(database: DatabaseExecutor, id: string): Equipment | undefined {
  return database
    .prepare<[string], Equipment>(`SELECT ${COLUMNS} FROM equipment WHERE id = ?`)
    .get(id);
}

/** Names are unique, whatever their case. */
export function findEquipmentByName(
  database: DatabaseExecutor,
  name: string,
): Equipment | undefined {
  return database
    .prepare<[string], Equipment>(`SELECT ${COLUMNS} FROM equipment WHERE name = ?`)
    .get(name);
}

export function insertEquipment(database: DatabaseExecutor, equipment: Equipment): void {
  database
    .prepare<[string, string, string, string, string]>(
      "INSERT INTO equipment (id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(equipment.id, equipment.name, equipment.kind, equipment.createdAt, equipment.updatedAt);
}

export function updateEquipment(database: DatabaseExecutor, equipment: Equipment): void {
  database
    .prepare<[string, string, string, string]>(
      "UPDATE equipment SET name = ?, kind = ?, updated_at = ? WHERE id = ?",
    )
    .run(equipment.name, equipment.kind, equipment.updatedAt, equipment.id);
}

export function deleteEquipment(database: DatabaseExecutor, id: string): void {
  database.prepare<[string]>("DELETE FROM equipment WHERE id = ?").run(id);
}

export function listLimits(
  database: DatabaseExecutor,
  equipmentId: string,
): ReadonlyMap<EquipmentMetric, EquipmentLimits> {
  return new Map(
    database
      .prepare<[string], EquipmentLimits & { readonly metric: EquipmentMetric }>(
        `SELECT metric, low, high, duration_ms AS durationMs
         FROM equipment_alerts WHERE equipment_id = ?`,
      )
      .all(equipmentId)
      .map(({ metric, ...limits }) => [metric, limits]),
  );
}

/** Null removes the limits. */
export function writeLimits(
  database: DatabaseExecutor,
  equipmentId: string,
  metric: EquipmentMetric,
  limits: EquipmentLimits | null,
): void {
  database
    .prepare<[string, string]>("DELETE FROM equipment_alerts WHERE equipment_id = ? AND metric = ?")
    .run(equipmentId, metric);
  if (limits === null) return;
  database
    .prepare<[string, string, number | null, number | null, number]>(
      `INSERT INTO equipment_alerts (equipment_id, metric, low, high, duration_ms)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(equipmentId, metric, limits.low, limits.high, limits.durationMs);
}

export function listReadings(
  database: DatabaseExecutor,
  equipmentId: string,
): readonly EquipmentReading[] {
  return database
    .prepare<[string], EquipmentReading>(
      `SELECT metric, value, source_id AS sourceId, measured_at_epoch_ms AS measuredAtMs,
              received_at AS receivedAt, outside_since_epoch_ms AS outsideSinceMs
       FROM equipment_readings WHERE equipment_id = ? ORDER BY metric`,
    )
    .all(equipmentId);
}

export function writeReading(
  database: DatabaseExecutor,
  equipmentId: string,
  reading: EquipmentReading,
): void {
  database
    .prepare<[string, string, number, string, number, string, number | null]>(
      `INSERT OR REPLACE INTO equipment_readings
         (equipment_id, metric, value, source_id, measured_at_epoch_ms, received_at,
          outside_since_epoch_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      equipmentId,
      reading.metric,
      reading.value,
      reading.sourceId,
      reading.measuredAtMs,
      reading.receivedAt,
      reading.outsideSinceMs,
    );
}

export function deleteReading(
  database: DatabaseExecutor,
  equipmentId: string,
  metric: EquipmentMetric,
): void {
  database
    .prepare<[string, string]>(
      "DELETE FROM equipment_readings WHERE equipment_id = ? AND metric = ?",
    )
    .run(equipmentId, metric);
}

/** Which connection gives each reading: one each, because Equipment has no second choice. */
export function listInputs(
  database: DatabaseExecutor,
  equipmentId: string,
): ReadonlyMap<EquipmentMetric, EquipmentInput> {
  return new Map(
    database
      .prepare<[string], EquipmentInput & { readonly metric: EquipmentMetric }>(
        `SELECT m.metric, m.connection_id AS connectionId, s.name AS connectionName
         FROM signal_mappings m JOIN telemetry_sources s ON s.id = m.connection_id
         WHERE m.equipment_id = ? ORDER BY m.metric`,
      )
      .all(equipmentId)
      .map(({ metric, ...input }) => [metric, input]),
  );
}

export interface ConnectionEquipmentReading {
  readonly equipmentId: string;
  readonly equipmentName: string;
  readonly metric: EquipmentMetric;
  /** Null until its first reading. */
  readonly value: number | null;
  readonly receivedAt: string | null;
}

/** The Equipment a connection is mapped to, with what it last gave. */
export function listEquipmentOfConnection(
  database: DatabaseExecutor,
  connectionId: string,
): readonly ConnectionEquipmentReading[] {
  return database
    .prepare<[string], ConnectionEquipmentReading>(
      `SELECT e.id AS equipmentId, e.name AS equipmentName, m.metric,
              r.value, r.received_at AS receivedAt
       FROM signal_mappings m
       JOIN equipment e ON e.id = m.equipment_id
       LEFT JOIN equipment_readings r
         ON r.equipment_id = m.equipment_id AND r.metric = m.metric AND r.source_id = m.connection_id
       WHERE m.connection_id = ? ORDER BY e.name, m.position`,
    )
    .all(connectionId);
}
