import { canonicalReading, hasCanonicalQuantity } from "./canonical-reading.ts";
import { randomUUID } from "node:crypto";
import {
  assertSynchronousCompletion,
  type DatabaseConnection,
  type DatabaseExecutor,
} from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { validationError } from "../../shared/validation.ts";
import { appendActivity } from "../activity/operations.ts";
import {
  insertConnection,
  readConnectorId,
  recordConnectionResult,
} from "../connectors/repository.ts";
import { worksBothWays, type ConnectorId } from "../connectors/types.ts";
import type { MachineKeyService } from "../machine-keys/service.ts";
import {
  findActiveAssignmentByTapId,
  findTapById,
  findTapByNumber,
  registerTapFirstUse,
  touchTap,
} from "../taps/repository.ts";
import {
  computeSemanticPayloadDigest,
  levelReading,
  readingValue,
  registeredMetric,
} from "./normalization.ts";
import { readCurrentTapReading, type CurrentTapReading } from "./current-reading.ts";
import { InputFreshness } from "./input-freshness.ts";
import { InMemoryTelemetryRateLimiter } from "./rate-limiter.ts";
import {
  MAX_TAP_INPUTS,
  TELEMETRY_AUTHORITY_ROLES,
  TELEMETRY_NORMALIZATION_VERSION,
} from "./types.ts";
import {
  countTapInputsForSource,
  feedsEquipment,
  deleteTapTelemetryAuthority,
  disableTelemetrySource,
  insertTelemetryMeasurement,
  insertTelemetryReadings,
  insertTelemetryReceipt,
  insertTelemetrySource,
  listAllSourceTapStatuses,
  listSourceTapStatusesForTap,
  listTapTelemetryAuthorities,
  listTapInputRows,
  listTapTelemetryAuthoritiesForTap,
  listActiveTelemetrySources,
  listTelemetrySources,
  listTelemetryRollups,
  mergeTelemetryRollup,
  pruneMeasurementsOlderThan,
  pruneReceiptsOlderThan,
  pruneTelemetryRollupsOlderThan,
  readTelemetryRollupSettings,
  readReceiptByClientSampleId,
  readReceiptByFallbackIdentity,
  readSourceTapWatermark,
  readTapTelemetryAuthority,
  readTelemetrySettings,
  readTelemetrySourceByCurrentMachineKeyId,
  readTelemetrySourceById,
  readTelemetrySourceByName,
  replaceTapInputs,
  updateTelemetryRollupSettings,
  updateTelemetrySettings,
  updateTelemetrySourceCurrentMachineKey,
  updateTelemetrySourceName,
  upsertSourceTapReading,
  upsertSourceTapStatus,
  upsertTapTelemetryAuthority,
  listLatestSourceReadings,
  listRecentWeights,
  readLastReceivedAt,
} from "./repository.ts";
import {
  TELEMETRY_ROLLUP_MAX_BUCKETS,
  validateTapId,
  validateTelemetrySourceId,
} from "./telemetry-validation.ts";
import type {
  AcceptedTelemetryExtensionPort,
  AuthorityChangedEvent,
  BatchIngestResult,
  BatchItemIngestResult,
  CreateTelemetrySourceInput,
  NormalizedTelemetrySample,
  RenameTelemetrySourceInput,
  SingleIngestResult,
  TapInputs,
  TapPourPort,
  TapInputStatus,
  TapTelemetryAuthority,
  TapTelemetryAuthorityRow,
  TelemetryAuthorityExtensionPort,
  TelemetryAuthorityRole,
  TelemetryRateLimiter,
  TelemetryRollupSeries,
  TelemetrySettings,
  TelemetrySource,
  TelemetrySourceRow,
  TelemetrySourceTapStatus,
  TelemetrySourceWithKeyDetails,
  TelemetryIngestItem,
  TelemetryRollupQuery,
  UpdateTelemetrySettingsInput,
  TelemetrySourceLatestReading,
} from "./types.ts";

function compareCanonicalStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function mapTapAuthority(
  tapId: string,
  rows: readonly TapTelemetryAuthorityRow[],
): TapTelemetryAuthority {
  const role = (name: TelemetryAuthorityRole) => {
    const row = rows.find((candidate) => candidate.tap_id === tapId && candidate.role === name);
    return row === undefined ? null : { sourceId: row.source_id, changedAt: row.changed_at };
  };
  return { tapId, level: role("level"), condition: role("condition"), flow: role("flow") };
}

function readTapAuthority(database: DatabaseExecutor, tapId: string): TapTelemetryAuthority {
  return mapTapAuthority(tapId, listTapTelemetryAuthoritiesForTap(database, tapId));
}

const byRole = <T>(value: (role: TelemetryAuthorityRole) => T) => ({
  level: value("level"),
  condition: value("condition"),
  flow: value("flow"),
});

function readTapInputs(database: DatabaseExecutor, tapId: string): TapInputs {
  const rows = listTapInputRows(database, tapId);
  return byRole((role) => rows.filter((row) => row.role === role).map((row) => row.source_id));
}

const inputKey = (tapId: string, role: TelemetryAuthorityRole, sourceId: string) =>
  `${tapId}:${role}:${sourceId}`;

/** Accepted, but another input has the job now: Tapboard only remembers that it was heard. */
export const STANDBY_CODE = "telemetry.standby";

function mapTelemetrySource(row: {
  readonly id: string;
  readonly name: string;
  readonly current_machine_key_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly disabled_at: string | null;
}): TelemetrySource {
  return {
    id: row.id,
    name: row.name,
    currentMachineKeyId: row.current_machine_key_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    disabledAt: row.disabled_at,
  };
}

function mapTelemetrySourceWithKey(
  row: {
    readonly id: string;
    readonly name: string;
    readonly current_machine_key_id: string;
    readonly created_at: string;
    readonly updated_at: string;
    readonly disabled_at: string | null;
  },
  key: {
    readonly id: string;
    readonly publicId: string;
    readonly label: string;
    readonly createdAt: string;
    readonly revokedAt: string | null;
  },
): TelemetrySourceWithKeyDetails {
  return {
    ...mapTelemetrySource(row),
    currentMachineKey: {
      id: key.id,
      publicId: key.publicId,
      label: key.label,
      createdAt: key.createdAt,
      revokedAt: key.revokedAt,
    },
  };
}

const TELEMETRY_MAINTENANCE_SAMPLE_INTERVAL = 100;

/** The kinds of connection that send readings, each through its own address. */
export type SourceConnectorId = Extract<
  ConnectorId,
  "tapboard-telemetry" | "json-webhook" | "json-polling" | "home-assistant" | "mqtt"
>;

export interface TelemetryActorOptions {
  readonly actorType?: string | undefined;
  readonly actorId?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface TelemetryServiceDependencies {
  readonly database: DatabaseConnection;
  readonly machineKeyService: MachineKeyService;
  readonly rateLimiter?: TelemetryRateLimiter | undefined;
  readonly authorityExtensionPort?: TelemetryAuthorityExtensionPort | undefined;
  readonly pourPort?: TapPourPort | undefined;
  readonly acceptedExtensionPort?: AcceptedTelemetryExtensionPort | undefined;
  /** How long a Tap may go without a reading before its history says readings came back. */
  readonly readingFreshnessMs?: ((tapId: string) => number) | undefined;
  readonly idGenerator?: (() => string) | undefined;
  readonly clock?: (() => Date) | undefined;
}

export class TelemetryService {
  private readonly database: DatabaseConnection;
  private readonly machineKeyService: MachineKeyService;
  private readonly rateLimiter: TelemetryRateLimiter;
  private readonly authorityExtensionPort: TelemetryAuthorityExtensionPort;
  private readonly pourPort: TapPourPort;
  private readonly acceptedExtensionPort: AcceptedTelemetryExtensionPort;
  private readonly readingFreshnessMs: (tapId: string) => number;
  private readonly rateLimitLoggedAt = new Map<string, number>();
  private readonly freshness: InputFreshness;
  private readonly idGenerator: () => string;
  private readonly clock: () => Date;
  private samplesUntilMaintenance = TELEMETRY_MAINTENANCE_SAMPLE_INTERVAL;

  constructor(dependencies: TelemetryServiceDependencies) {
    this.database = dependencies.database;
    this.machineKeyService = dependencies.machineKeyService;
    this.rateLimiter = dependencies.rateLimiter ?? new InMemoryTelemetryRateLimiter();
    this.authorityExtensionPort = dependencies.authorityExtensionPort ?? {
      onAuthorityChanged: (_database, _event) => {},
    };
    this.pourPort = dependencies.pourPort ?? {
      pourInProgress: () => false,
      endSilentPour: () => {},
    };
    this.acceptedExtensionPort = dependencies.acceptedExtensionPort ?? {
      onAcceptedSample: (_database, _event) => {},
    };
    this.readingFreshnessMs = dependencies.readingFreshnessMs ?? (() => 5 * 60_000);
    this.idGenerator = dependencies.idGenerator ?? randomUUID;
    this.clock = dependencies.clock ?? (() => new Date());
    this.freshness = new InputFreshness(this.clock().getTime());
  }

  // --- Source Management ---

  createSource(
    input: CreateTelemetrySourceInput,
    options: TelemetryActorOptions = {},
    connectorId: SourceConnectorId = "tapboard-telemetry",
    /** The connection that also becomes a source of readings; a new one unless given. */
    connectionId?: string,
  ): { readonly source: TelemetrySource; readonly initialToken: string } {
    return this.database.withTransaction(() => {
      const existing = readTelemetrySourceByName(this.database, input.name);
      if (existing) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_name_conflict",
          clientMessage: `A telemetry source named '${input.name}' already exists.`,
          details: { name: input.name },
        });
      }

      const issued = this.machineKeyService.create(input.name, {
        now: this.clock,
        suppressActivity: true,
      });

      const nowIso = this.clock().toISOString();
      const sourceId = connectionId ?? this.idGenerator();

      insertTelemetrySource(this.database, {
        id: sourceId,
        name: input.name,
        current_machine_key_id: issued.descriptor.id,
        created_at: nowIso,
        updated_at: nowIso,
        disabled_at: null,
      });
      if (connectionId === undefined)
        insertConnection(this.database, sourceId, connectorId, nowIso);

      appendActivity(
        this.database,
        {
          category: "integration",
          action: "api_key_created",
          actorType: options.actorType ?? "operator",
          ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
          ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
          entityType: "telemetry_source",
          entityId: sourceId,
          details: { name: input.name, machineKeyId: issued.descriptor.id },
        },
        { now: () => new Date(nowIso) },
      );

      return {
        source: {
          id: sourceId,
          name: input.name,
          currentMachineKeyId: issued.descriptor.id,
          createdAt: nowIso,
          updatedAt: nowIso,
          disabledAt: null,
        },
        initialToken: issued.token,
      };
    });
  }

  renameSource(
    sourceIdRaw: string,
    input: RenameTelemetrySourceInput,
    options: TelemetryActorOptions = {},
  ): TelemetrySource {
    const sourceId = validateTelemetrySourceId(sourceIdRaw);
    return this.database.withTransaction(() => {
      const source = readTelemetrySourceById(this.database, sourceId);
      if (!source) {
        throw new ApplicationError({
          category: "not_found",
          code: "telemetry.source_not_found",
          clientMessage: "Telemetry source not found.",
          details: { sourceId },
        });
      }

      if (source.disabled_at !== null) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_disabled",
          clientMessage: "Disabled telemetry sources cannot be renamed.",
          details: { sourceId },
        });
      }

      if (source.name === input.name) {
        return mapTelemetrySource(source);
      }

      const existingName = readTelemetrySourceByName(this.database, input.name);
      if (existingName && existingName.id !== sourceId) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_name_conflict",
          clientMessage: `A telemetry source named '${input.name}' already exists.`,
          details: { name: input.name },
        });
      }

      const nowIso = this.clock().toISOString();
      if (!updateTelemetrySourceName(this.database, sourceId, input.name, nowIso)) {
        throw new Error("Telemetry source rename failed");
      }

      appendActivity(
        this.database,
        {
          category: "domain",
          action: "entity_changed",
          actorType: options.actorType ?? "operator",
          ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
          ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
          entityType: "telemetry_source",
          entityId: sourceId,
          details: { previousName: source.name, newName: input.name },
        },
        { now: this.clock },
      );

      return mapTelemetrySource({ ...source, name: input.name, updated_at: nowIso });
    });
  }

  /** Whether Tapboard fetches a source's readings itself, so its key is never used. */
  isReadByTapboard(sourceId: string): boolean {
    const connectorId = readConnectorId(this.database, sourceId);
    return (
      connectorId !== undefined && (connectorId === "json-polling" || worksBothWays(connectorId))
    );
  }

  /** Issues a replacement key, labelled with the source name, and revokes the current one. */
  rotateSourceKey(
    sourceIdRaw: string,
    options: TelemetryActorOptions = {},
  ): { readonly source: TelemetrySource; readonly replacementToken: string } {
    const sourceId = validateTelemetrySourceId(sourceIdRaw);
    return this.database.withTransaction(() => {
      const source = readTelemetrySourceById(this.database, sourceId);
      if (!source) {
        throw new ApplicationError({
          category: "not_found",
          code: "telemetry.source_not_found",
          clientMessage: "Telemetry source not found.",
          details: { sourceId },
        });
      }

      if (source.disabled_at !== null) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_disabled",
          clientMessage: "Disabled telemetry sources cannot rotate keys.",
          details: { sourceId },
        });
      }

      if (this.isReadByTapboard(sourceId))
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_has_no_key",
          clientMessage: "Tapboard reads this connection itself, so it has no key to replace.",
        });

      const issued = this.machineKeyService.rotate(source.current_machine_key_id, source.name, {
        now: this.clock,
        suppressActivity: true,
      });

      const nowIso = this.clock().toISOString();
      if (
        !updateTelemetrySourceCurrentMachineKey(
          this.database,
          sourceId,
          issued.descriptor.id,
          nowIso,
        )
      ) {
        throw new Error("Telemetry source key rotation failed");
      }

      appendActivity(
        this.database,
        {
          category: "integration",
          action: "api_key_rotated",
          actorType: options.actorType ?? "operator",
          ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
          ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
          entityType: "telemetry_source",
          entityId: sourceId,
          details: {
            previousMachineKeyId: source.current_machine_key_id,
            newMachineKeyId: issued.descriptor.id,
          },
        },
        { now: this.clock },
      );

      return {
        source: mapTelemetrySource({
          ...source,
          current_machine_key_id: issued.descriptor.id,
          updated_at: nowIso,
        }),
        replacementToken: issued.token,
      };
    });
  }

  disableSource(sourceIdRaw: string, options: TelemetryActorOptions = {}): TelemetrySource {
    const sourceId = validateTelemetrySourceId(sourceIdRaw);
    return this.database.withTransaction(() => {
      const source = readTelemetrySourceById(this.database, sourceId);
      if (!source) {
        throw new ApplicationError({
          category: "not_found",
          code: "telemetry.source_not_found",
          clientMessage: "Telemetry source not found.",
          details: { sourceId },
        });
      }
      if (source.disabled_at !== null) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_disabled",
          clientMessage: "Telemetry source is already disabled.",
          details: { sourceId },
        });
      }

      // Check the Taps' choices before revoking the key or changing source state. The
      // database trigger repeats this invariant for direct SQL writers.
      if (countTapInputsForSource(this.database, sourceId) > 0) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_has_authority",
          clientMessage: "Telemetry source cannot be disabled while assigned to a Tap.",
          details: { sourceId },
        });
      }

      if (feedsEquipment(this.database, sourceId)) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_feeds_equipment",
          clientMessage:
            "This connection still gives Equipment readings. Change its mapping first.",
          details: { sourceId },
        });
      }

      const currentKey = this.machineKeyService.get(source.current_machine_key_id);
      if (currentKey === undefined) {
        throw new ApplicationError({
          category: "conflict",
          code: "telemetry.source_key_unavailable",
          clientMessage: "Telemetry source key is unavailable.",
          details: { sourceId },
        });
      }

      const nowIso = this.clock().toISOString();
      if (currentKey.revokedAt === null) {
        if (
          !this.machineKeyService.revoke(source.current_machine_key_id, {
            now: () => new Date(nowIso),
            suppressActivity: true,
          })
        ) {
          throw new Error("Telemetry source key revocation failed");
        }
      }
      if (!disableTelemetrySource(this.database, sourceId, nowIso, nowIso)) {
        throw new Error("Telemetry source disable failed");
      }

      appendActivity(
        this.database,
        {
          category: "integration",
          action: "api_key_revoked",
          actorType: options.actorType ?? "operator",
          ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
          ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
          entityType: "telemetry_source",
          entityId: sourceId,
          details: { machineKeyId: source.current_machine_key_id, disabled: true },
        },
        { now: () => new Date(nowIso) },
      );

      return mapTelemetrySource({ ...source, disabled_at: nowIso, updated_at: nowIso });
    });
  }

  getSourceById(sourceIdRaw: string): TelemetrySource | undefined {
    const sourceId = validateTelemetrySourceId(sourceIdRaw);
    const row = readTelemetrySourceById(this.database, sourceId);
    if (!row) {
      return undefined;
    }
    return mapTelemetrySource(row);
  }

  listSources(): readonly TelemetrySourceWithKeyDetails[] {
    return this.listSourceRows(listTelemetrySources(this.database));
  }

  /** The newest value of each metric this source sent for each Tap. */
  listLatestReadings(sourceIdRaw: string): readonly TelemetrySourceLatestReading[] {
    return listLatestSourceReadings(this.database, validateTelemetrySourceId(sourceIdRaw));
  }

  /** The newest total weights a source sent for a Tap, in grams, oldest first. */
  listRecentWeights(sourceIdRaw: string, tapIdRaw: string, limit: number) {
    return listRecentWeights(
      this.database,
      validateTelemetrySourceId(sourceIdRaw),
      validateTapId(tapIdRaw),
      limit,
    );
  }

  /** How old a Tap's readings may get before they say nothing about now. */
  freshForMs(tapIdRaw: string): number {
    return this.readingFreshnessMs(validateTapId(tapIdRaw));
  }

  listActiveSources(): readonly TelemetrySourceWithKeyDetails[] {
    return this.listSourceRows(listActiveTelemetrySources(this.database));
  }

  private listSourceRows(
    rows: readonly TelemetrySourceRow[],
  ): readonly TelemetrySourceWithKeyDetails[] {
    return rows.map((r) => {
      const key = this.machineKeyService.get(r.current_machine_key_id);
      if (!key) {
        throw new Error(`Telemetry source ${r.id} references a missing machine key`);
      }
      return mapTelemetrySourceWithKey(r, key);
    });
  }

  /** A key works only for its own kind: a JSON webhook's key posts no telemetry. */
  authenticateSourceToken(
    token: string,
    connectorId: SourceConnectorId = "tapboard-telemetry",
  ): TelemetrySource | undefined {
    const verified = this.machineKeyService.verify(token, {
      permission: "write",
      now: this.clock,
    });
    if (!verified) {
      return undefined;
    }
    const source = readTelemetrySourceByCurrentMachineKeyId(this.database, verified.id);
    if (!source) {
      return undefined;
    }
    if (source.disabled_at !== null) return undefined;
    if (readConnectorId(this.database, source.id) !== connectorId) return undefined;
    return mapTelemetrySource(source);
  }

  // --- Authority Management ---

  getTapAuthority(tapIdRaw: string): TapTelemetryAuthority {
    return readTapAuthority(this.database, validateTapId(tapIdRaw));
  }

  /** The Tap's latest `metric` reading from the source holding that metric's role, if current. */
  getCurrentTapReading(tapIdRaw: string, metric: string): CurrentTapReading | null {
    return readCurrentTapReading(this.database, validateTapId(tapIdRaw), metric);
  }

  listAuthorities(): readonly TapTelemetryAuthority[] {
    const rows = listTapTelemetryAuthorities(this.database);
    return [...new Set(rows.map((row) => row.tap_id))].map((tapId) => mapTapAuthority(tapId, rows));
  }

  /** Every choice of every Tap that has one, first choices first. */
  listTapInputs(): ReadonlyMap<string, TapInputs> {
    const rows = listTapInputRows(this.database);
    return new Map(
      [...new Set(rows.map((row) => row.tap_id))].map((tapId) => [
        tapId,
        byRole((role) =>
          rows
            .filter((row) => row.tap_id === tapId && row.role === role)
            .map((row) => row.source_id),
        ),
      ]),
    );
  }

  /** A Tap's choices for each role, which is in use, and how each is doing. */
  getTapInputs(tapIdRaw: string): TapInputStatus {
    const tapId = validateTapId(tapIdRaw);
    const inputs = readTapInputs(this.database, tapId);
    const authority = readTapAuthority(this.database, tapId);
    const now = this.clock().getTime();
    const limitMs = this.readingFreshnessMs(tapId);
    return byRole((role) =>
      inputs[role].map((sourceId) => {
        const inUse = authority[role]?.sourceId === sourceId;
        const key = inputKey(tapId, role, sourceId);
        const heardAt = this.freshness.lastAt(key);
        return {
          sourceId,
          inUse,
          heardAt: heardAt === null ? null : new Date(heardAt).toISOString(),
          silent: this.freshness.isSilent(
            key,
            now,
            limitMs,
            inUse ? Date.parse(authority[role]!.changedAt) : undefined,
          ),
        };
      }),
    );
  }

  /** Whether a pour keeps a Tap from switching to another choice now. */
  isPourInProgress(tapIdRaw: string): boolean {
    const tapId = validateTapId(tapIdRaw);
    const scale = this.getTapInputs(tapId).level.find((input) => input.inUse);
    return this.pourPort.pourInProgress(this.database, tapId, scale?.silent ?? true);
  }

  /**
   * Sets the choices for every role of a Tap in one transaction. A new first choice is used at
   * once; otherwise the input in use stays, as long as it is still a choice. Each changed role is
   * written, logged and announced to the extensions; using another `level` or `flow` input needs a
   * fresh baseline.
   */
  setTapInputs(
    tapIdRaw: string,
    inputs: TapInputs,
    options: TelemetryActorOptions = {},
  ): {
    readonly authority: TapTelemetryAuthority;
    readonly requiresFreshBaseline: boolean;
  } {
    const tapId = validateTapId(tapIdRaw);
    return this.database.withTransaction(() => {
      const tap = findTapById(this.database, tapId);
      if (!tap) {
        throw new ApplicationError({
          category: "not_found",
          code: "taps.tap_not_found",
          clientMessage: "Tap not found.",
          details: { tapId },
        });
      }

      for (const role of TELEMETRY_AUTHORITY_ROLES) {
        if (inputs[role].length > MAX_TAP_INPUTS)
          throw validationError(role, `must not have more than ${MAX_TAP_INPUTS} choices`);
        if (new Set(inputs[role]).size !== inputs[role].length)
          throw validationError(role, "must not name the same source twice");
      }
      for (const sourceId of new Set(Object.values(inputs).flat()))
        this.assertAssignableSource(sourceId);

      const nowIso = this.clock().toISOString();
      const before = readTapInputs(this.database, tapId);
      const authority = readTapAuthority(this.database, tapId);
      const used: Partial<Record<TelemetryAuthorityRole, string | null>> = {};
      const reordered: TelemetryAuthorityRole[] = [];
      let inputsChanged = false;
      for (const role of TELEMETRY_AUTHORITY_ROLES) {
        const now = authority[role]?.sourceId ?? null;
        const [first = null] = inputs[role];
        const next =
          first === (before[role][0] ?? null) && inputs[role].includes(now ?? "") ? now : first;
        if (next !== now) used[role] = next;
        if (inputs[role].join() === before[role].join()) continue;
        replaceTapInputs(this.database, tapId, role, inputs[role], nowIso);
        if (next === now) reordered.push(role);
        inputsChanged = true;
      }
      if (inputsChanged) touchTap(this.database, tapId, nowIso);
      const requiresFreshBaseline = this.useInputs(tapId, used, nowIso, options);
      for (const role of reordered)
        this.logTapInputs(tapId, { role, change: "choices_changed" }, options);
      return { authority: readTapAuthority(this.database, tapId), requiresFreshBaseline };
    });
  }

  /** Every role is written before any extension runs, so each sees the final inputs. */
  private useInputs(
    tapId: string,
    used: Readonly<Partial<Record<TelemetryAuthorityRole, string | null>>>,
    changedAt: string,
    options: TelemetryActorOptions,
    change?: "went_silent" | "came_back",
  ): boolean {
    const events: AuthorityChangedEvent[] = [];
    for (const role of TELEMETRY_AUTHORITY_ROLES) {
      const newSourceId = used[role];
      if (newSourceId === undefined) continue;
      const previous = readTapTelemetryAuthority(this.database, tapId, role)?.source_id ?? null;
      if (newSourceId === null) deleteTapTelemetryAuthority(this.database, tapId, role);
      else upsertTapTelemetryAuthority(this.database, tapId, role, newSourceId, changedAt);
      events.push({
        tapId,
        role,
        previousSourceId: previous,
        newSourceId,
        changedAt,
        requiresFreshBaseline: role !== "condition",
      });
    }
    for (const event of events) {
      assertSynchronousCompletion(
        this.authorityExtensionPort.onAuthorityChanged(this.database, event),
        "Telemetry authority extensions",
      );
      const { role, previousSourceId, newSourceId } = event;
      this.logTapInputs(
        tapId,
        { role, previousSourceId, newSourceId, ...(change === undefined ? {} : { change }) },
        options,
      );
    }
    return events.some((event) => event.requiresFreshBaseline);
  }

  private logTapInputs(
    tapId: string,
    details: Readonly<Record<string, string | null>>,
    options: TelemetryActorOptions,
  ): void {
    appendActivity(
      this.database,
      {
        category: "domain",
        action: "entity_changed",
        actorType: options.actorType ?? "operator",
        ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
        ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
        entityType: "tap",
        entityId: tapId,
        details,
      },
      { now: this.clock },
    );
  }

  /**
   * A reading of a choice that isn't in use arrived. It takes over when the one in use went silent
   * and no better choice reports, or when it is the better choice and reported steadily for a
   * while. Never during a pour, except one whose scale went silent: that pour ends here.
   */
  private takeOver(
    tapId: string,
    role: TelemetryAuthorityRole,
    sourceId: string,
    receivedAt: Date,
  ): boolean {
    const now = receivedAt.getTime();
    const limitMs = this.readingFreshnessMs(tapId);
    const choices = this.getTapInputs(tapId)[role];
    const position = choices.findIndex((choice) => choice.sourceId === sourceId);
    const inUse = choices.findIndex((choice) => choice.inUse);
    const isSilent = choices[inUse]?.silent ?? true;
    const mayUse = isSilent
      ? !choices.slice(0, position).some((choice) => choice.heardAt !== null && !choice.silent)
      : position < inUse && this.freshness.isSteady(inputKey(tapId, role, sourceId), now, limitMs);
    if (!mayUse || this.isPourInProgress(tapId)) return false;
    if (role !== "condition") this.pourPort.endSilentPour(this.database, tapId);
    this.useInputs(
      tapId,
      { [role]: sourceId },
      receivedAt.toISOString(),
      { actorType: "system" },
      position < inUse ? "came_back" : "went_silent",
    );
    return true;
  }

  private assertAssignableSource(sourceId: string): void {
    const source = readTelemetrySourceById(this.database, sourceId);
    if (!source) {
      throw new ApplicationError({
        category: "not_found",
        code: "telemetry.source_not_found",
        clientMessage: "Telemetry source not found.",
        details: { sourceId },
      });
    }
    if (source.disabled_at !== null) {
      throw new ApplicationError({
        category: "conflict",
        code: "telemetry.source_disabled",
        clientMessage: "Disabled telemetry sources cannot be assigned to a Tap.",
        details: { sourceId },
      });
    }
  }

  // --- Telemetry Settings ---

  getSettings(): TelemetrySettings {
    const row = readTelemetrySettings(this.database);
    const rollups = readTelemetryRollupSettings(this.database);
    return {
      maxBatchSize: row.max_batch_size,
      maxFutureSkewSeconds: row.max_future_skew_seconds,
      reconnectHorizonSeconds: row.reconnect_horizon_seconds,
      rawRetentionSeconds: row.raw_retention_seconds,
      receiptRetentionSeconds: row.receipt_retention_seconds,
      rateLimitSamplesPerMinute: row.rate_limit_samples_per_minute,
      rateLimitBurstSamples: row.rate_limit_burst_samples,
      hourlyRollupRetentionDays: rollups.hourly_retention_days,
      dailyRollupRetentionDays: rollups.daily_retention_days,
      updatedAt: row.updated_at > rollups.updated_at ? row.updated_at : rollups.updated_at,
    };
  }

  updateSettings(
    input: UpdateTelemetrySettingsInput,
    options: TelemetryActorOptions = {},
  ): TelemetrySettings {
    return this.database.withTransaction(() => {
      const current = readTelemetrySettings(this.database);
      const currentRollups = readTelemetryRollupSettings(this.database);

      const merged = {
        hourlyRollupRetentionDays:
          input.hourlyRollupRetentionDays ?? currentRollups.hourly_retention_days,
        dailyRollupRetentionDays:
          input.dailyRollupRetentionDays ?? currentRollups.daily_retention_days,
        maxBatchSize: input.maxBatchSize ?? current.max_batch_size,
        maxFutureSkewSeconds: input.maxFutureSkewSeconds ?? current.max_future_skew_seconds,
        reconnectHorizonSeconds: input.reconnectHorizonSeconds ?? current.reconnect_horizon_seconds,
        rawRetentionSeconds: input.rawRetentionSeconds ?? current.raw_retention_seconds,
        receiptRetentionSeconds: input.receiptRetentionSeconds ?? current.receipt_retention_seconds,
        rateLimitSamplesPerMinute:
          input.rateLimitSamplesPerMinute ?? current.rate_limit_samples_per_minute,
        rateLimitBurstSamples: input.rateLimitBurstSamples ?? current.rate_limit_burst_samples,
      };

      if (merged.receiptRetentionSeconds < merged.reconnectHorizonSeconds) {
        throw new ApplicationError({
          category: "validation",
          code: "telemetry.invalid_settings_invariant",
          clientMessage:
            "receiptRetentionSeconds must be greater than or equal to reconnectHorizonSeconds.",
        });
      }
      if (merged.receiptRetentionSeconds < merged.rawRetentionSeconds) {
        throw new ApplicationError({
          category: "validation",
          code: "telemetry.invalid_settings_invariant",
          clientMessage:
            "receiptRetentionSeconds must be greater than or equal to rawRetentionSeconds.",
        });
      }
      if (merged.maxBatchSize > merged.rateLimitBurstSamples) {
        throw new ApplicationError({
          category: "validation",
          code: "telemetry.invalid_settings_invariant",
          clientMessage: "maxBatchSize must be less than or equal to rateLimitBurstSamples.",
        });
      }

      const nowIso = this.clock().toISOString();
      const ingest = {
        max_batch_size: merged.maxBatchSize,
        max_future_skew_seconds: merged.maxFutureSkewSeconds,
        reconnect_horizon_seconds: merged.reconnectHorizonSeconds,
        raw_retention_seconds: merged.rawRetentionSeconds,
        receipt_retention_seconds: merged.receiptRetentionSeconds,
        rate_limit_samples_per_minute: merged.rateLimitSamplesPerMinute,
        rate_limit_burst_samples: merged.rateLimitBurstSamples,
      };
      const ingestChanged = Object.entries(ingest).some(
        ([column, value]) => current[column as keyof typeof ingest] !== value,
      );
      const { hourlyRollupRetentionDays, dailyRollupRetentionDays, ...ingestSettings } = merged;
      const rollupsChanged =
        hourlyRollupRetentionDays !== currentRollups.hourly_retention_days ||
        dailyRollupRetentionDays !== currentRollups.daily_retention_days;
      if (ingestChanged) updateTelemetrySettings(this.database, { ...ingest, updated_at: nowIso });
      if (rollupsChanged) {
        updateTelemetryRollupSettings(this.database, {
          hourly_retention_days: hourlyRollupRetentionDays,
          daily_retention_days: dailyRollupRetentionDays,
          updated_at: nowIso,
        });
      }

      // Activity details hold at most eight keys, so ingest settings and rollup retention each
      // get their own entry, and only when they changed.
      const activity = (details: Readonly<Record<string, number>>) =>
        appendActivity(
          this.database,
          {
            category: "admin",
            action: "configuration_changed",
            actorType: options.actorType ?? "operator",
            ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
            ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
            entityType: "telemetry_settings",
            entityId: "1",
            details,
          },
          { now: this.clock },
        );
      if (ingestChanged) activity(ingestSettings);
      if (rollupsChanged) activity({ hourlyRollupRetentionDays, dailyRollupRetentionDays });

      return {
        ...merged,
        // Same rule as getSettings(): the later of the two tables' change times.
        updatedAt:
          ingestChanged || rollupsChanged
            ? nowIso
            : current.updated_at > currentRollups.updated_at
              ? current.updated_at
              : currentRollups.updated_at,
      };
    });
  }

  // --- Ingestion ---

  /** One sample for one Tap: the batch path with a single item, answered as a single result. */
  ingestSingle(
    source: TelemetrySource,
    tapNumber: number,
    sample: NormalizedTelemetrySample,
  ): SingleIngestResult {
    const [item] = this.ingest(source, [{ tapNumber, sample }], "single").results;
    return {
      outcome: item!.outcome,
      code: item!.code,
      duplicate: item!.duplicate,
      ...(item!.acceptedMeasurementId !== undefined
        ? { acceptedMeasurementId: item!.acceptedMeasurementId }
        : {}),
      processedAt: item!.processedAt,
    };
  }

  ingestBatch(source: TelemetrySource, items: readonly TelemetryIngestItem[]): BatchIngestResult {
    return this.ingest(source, items, "batch");
  }

  /**
   * Resolves every item's Tap before writing anything, then processes the samples in one
   * transaction. A single-Tap post reports a missing Tap without the batch item index.
   */
  private ingest(
    source: TelemetrySource,
    items: readonly TelemetryIngestItem[],
    form: "single" | "batch",
  ): BatchIngestResult {
    const { maxBatchSize } = this.getSettings();
    if (items.length > maxBatchSize) {
      throw validationError(
        "body.samples",
        `must not contain more than ${maxBatchSize} samples (received ${items.length})`,
      );
    }

    interface PreflightItem {
      readonly index: number;
      readonly tapId: string;
      readonly tapNumber: number;
      readonly sample: NormalizedTelemetrySample;
      readonly identityKey: string;
      readonly payloadDigest: string;
    }

    const preflightItems: PreflightItem[] = [];

    for (let i = 0; i < items.length; i++) {
      const { tapNumber: requestedTapNumber, sample } = items[i]!;
      const tap = findTapByNumber(this.database, requestedTapNumber);
      if (!tap) {
        recordConnectionResult(this.database, {
          connectionId: source.id,
          kind: "reading",
          outcome: "problem",
          code: "taps.tap_not_found",
          tapNumber: requestedTapNumber,
          at: this.clock().toISOString(),
        });
        throw new ApplicationError({
          category: "not_found",
          code: "taps.tap_not_found",
          clientMessage: `Tap #${requestedTapNumber} not found.`,
          details:
            form === "batch"
              ? { tapNumber: requestedTapNumber, itemIndex: i }
              : { tapNumber: requestedTapNumber },
        });
      }
      const tapId = tap.id;
      const tapNumber = tap.tapNumber;

      const identityKey = sample.clientSampleId
        ? `client:${sample.clientSampleId}`
        : `fallback:${tapId}:${sample.measuredAtEpochMs}`;
      const payloadDigest = computeSemanticPayloadDigest(sample, tapId);

      preflightItems.push({
        index: i,
        tapId,
        tapNumber,
        sample,
        identityKey,
        payloadDigest,
      });
    }

    const receivedAt = this.clock();
    this.runOpportunisticMaintenance(receivedAt, items.length);
    const results: BatchItemIngestResult[] = new Array<BatchItemIngestResult>(
      preflightItems.length,
    );

    // Intra-batch grouping by identityKey
    const identityGroups = new Map<string, PreflightItem[]>();
    for (const item of preflightItems) {
      const group = identityGroups.get(item.identityKey);
      if (!group) {
        identityGroups.set(item.identityKey, [item]);
      } else {
        group.push(item);
      }
    }

    const itemsToProcess: PreflightItem[] = [];

    for (const group of identityGroups.values()) {
      if (group.length === 1) {
        itemsToProcess.push(group[0]!);
      } else {
        // Multiple items in batch with same identity key
        const firstDigest = group[0]!.payloadDigest;
        const allMatch = group.every((g) => g.payloadDigest === firstDigest);

        if (allMatch) {
          // All have same digest: process the first one, mark subsequent ones as intra-batch duplicates
          itemsToProcess.push(group[0]!);
        } else {
          // Intra-batch conflict: all items in group receive idempotency conflict
          const processedAt = receivedAt.toISOString();
          for (const member of group) {
            results[member.index] = {
              index: member.index,
              tapNumber: member.tapNumber,
              ...(member.sample.clientSampleId !== undefined
                ? { clientSampleId: member.sample.clientSampleId }
                : {}),
              outcome: "rejected",
              code: "telemetry.idempotency_conflict",
              duplicate: false,
              processedAt,
            };
          }
        }
      }
    }

    // Sort items to process deterministically: (measuredAtEpochMs ASC, tapId ASC, identityKey ASC, payloadDigest ASC)
    itemsToProcess.sort((a, b) => {
      if (a.sample.measuredAtEpochMs !== b.sample.measuredAtEpochMs) {
        return a.sample.measuredAtEpochMs - b.sample.measuredAtEpochMs;
      }
      if (a.tapId !== b.tapId) {
        return compareCanonicalStrings(a.tapId, b.tapId);
      }
      if (a.identityKey !== b.identityKey) {
        return compareCanonicalStrings(a.identityKey, b.identityKey);
      }
      return compareCanonicalStrings(a.payloadDigest, b.payloadDigest);
    });

    // Execute in transaction
    this.database.withTransaction(() => {
      const transactionSettings = this.getSettings();
      const previousReadings = new Map(
        [...new Set(preflightItems.map((item) => item.tapId))].map((tapId) => [
          tapId,
          readLastReceivedAt(this.database, source.id, tapId),
        ]),
      );
      for (const item of itemsToProcess) {
        const res = this.processSingleSample(
          this.database,
          source,
          item.tapId,
          item.tapNumber,
          item.sample,
          receivedAt,
          transactionSettings,
        );

        results[item.index] = {
          index: item.index,
          tapNumber: item.tapNumber,
          ...(item.sample.clientSampleId !== undefined
            ? { clientSampleId: item.sample.clientSampleId }
            : {}),
          outcome: res.outcome,
          code: res.code,
          duplicate: res.duplicate,
          ...(res.acceptedMeasurementId !== undefined
            ? { acceptedMeasurementId: res.acceptedMeasurementId }
            : {}),
          processedAt: res.processedAt,
        };

        // If this item was part of an intra-batch duplicate group, populate followers with duplicate result
        const group = identityGroups.get(item.identityKey);
        if (group && group.length > 1) {
          for (let k = 1; k < group.length; k++) {
            const follower = group[k]!;
            results[follower.index] = {
              index: follower.index,
              tapNumber: follower.tapNumber,
              ...(follower.sample.clientSampleId !== undefined
                ? { clientSampleId: follower.sample.clientSampleId }
                : {}),
              outcome: res.outcome,
              code: res.code,
              duplicate: true,
              ...(res.acceptedMeasurementId !== undefined
                ? { acceptedMeasurementId: res.acceptedMeasurementId }
                : {}),
              processedAt: res.processedAt,
            };
          }
        }
      }
      this.recordHistory(source.id, receivedAt, previousReadings, preflightItems, results);
    });

    let acceptedCount = 0;
    let rejectedCount = 0;
    let duplicateCount = 0;

    for (const r of results) {
      if (r.outcome === "accepted") {
        acceptedCount++;
      } else {
        rejectedCount++;
      }
      if (r.duplicate) {
        duplicateCount++;
      }
    }

    return {
      processedCount: results.length,
      acceptedCount,
      rejectedCount,
      duplicateCount,
      results,
    };
  }

  /**
   * History keeps what changed: a Tap's first reading, readings that came back, and refusals.
   * Ordinary readings add nothing, or a scale reporting ten times a second would fill it.
   */
  private recordHistory(
    sourceId: string,
    receivedAt: Date,
    previousReadings: ReadonlyMap<string, string | null>,
    items: readonly { readonly tapId: string }[],
    results: readonly BatchItemIngestResult[],
  ): void {
    const at = receivedAt.toISOString();
    const accepted = new Set<string>();
    for (const [index, result] of results.entries()) {
      if (result.duplicate) continue;
      const { tapId } = items[index]!;
      const { tapNumber } = result;
      const entry = { connectionId: sourceId, kind: "reading", tapNumber, at } as const;
      if (result.outcome === "rejected") {
        if (result.code === "telemetry.rate_limited" && !this.rateLimitDue(sourceId, tapId, at))
          continue;
        recordConnectionResult(this.database, { ...entry, outcome: "problem", code: result.code });
        continue;
      }
      if (result.code === STANDBY_CODE || accepted.has(tapId)) continue;
      accepted.add(tapId);
      const previous = previousReadings.get(tapId) ?? null;
      const gapMs = previous === null ? null : receivedAt.getTime() - Date.parse(previous);
      if (gapMs !== null && gapMs < this.readingFreshnessMs(tapId)) continue;
      // A choice that takes over didn't stop reporting; its readings only went unused.
      const authority = readTapAuthority(this.database, tapId);
      const tookOver = TELEMETRY_AUTHORITY_ROLES.some(
        (role) => authority[role]?.sourceId === sourceId && authority[role].changedAt === at,
      );
      const code = tookOver
        ? "readings_took_over"
        : gapMs === null
          ? "readings_started"
          : "readings_resumed";
      recordConnectionResult(this.database, { ...entry, outcome: "ok", code });
    }
  }

  /** A device over its rate limit is noted once a minute, so refusing it stays cheap. */
  private rateLimitDue(sourceId: string, tapId: string, at: string): boolean {
    const key = `${sourceId}:${tapId}`;
    const now = Date.parse(at);
    if (now - (this.rateLimitLoggedAt.get(key) ?? -Infinity) < 60_000) return false;
    this.rateLimitLoggedAt.set(key, now);
    return true;
  }

  private processSingleSample(
    db: DatabaseExecutor,
    source: TelemetrySource,
    tapId: string,
    tapNumber: number,
    sample: NormalizedTelemetrySample,
    receivedAt: Date,
    settings: TelemetrySettings,
  ): SingleIngestResult {
    const receivedAtMs = receivedAt.getTime();
    const receivedAtIso = receivedAt.toISOString();
    const payloadDigest = computeSemanticPayloadDigest(sample, tapId);

    // 1. Idempotency Check BEFORE Rate Limiting
    const existingReceipt = sample.clientSampleId
      ? readReceiptByClientSampleId(db, source.id, sample.clientSampleId)
      : readReceiptByFallbackIdentity(db, source.id, tapId, sample.measuredAtEpochMs);

    if (existingReceipt) {
      if (existingReceipt.payload_digest === payloadDigest) {
        // Exact duplicate
        return {
          outcome: existingReceipt.outcome,
          code: existingReceipt.outcome_code,
          duplicate: true,
          ...(existingReceipt.accepted_measurement_id !== null
            ? { acceptedMeasurementId: existingReceipt.accepted_measurement_id }
            : {}),
          processedAt: existingReceipt.processed_at,
        };
      }
      // Idempotency Conflict (same key, different measurement payload)
      return {
        outcome: "rejected",
        code: "telemetry.idempotency_conflict",
        duplicate: false,
        processedAt: receivedAtIso,
      };
    }

    // 2. Check Rate Limit (consumes 1 token). Each Tap has its own allowance, so one device can
    // serve any number of Taps at a pour-detecting rate.
    const allowed = this.rateLimiter.consume(`${source.id}:${tapId}`, 1, receivedAtMs, {
      rateLimitSamplesPerMinute: settings.rateLimitSamplesPerMinute,
      rateLimitBurstSamples: settings.rateLimitBurstSamples,
    });
    if (!allowed) {
      return {
        outcome: "rejected",
        code: "telemetry.rate_limited",
        duplicate: false,
        processedAt: receivedAtIso,
      };
    }

    // 3. Re-check Tap existence and lifecycle state under the write transaction.
    // A vanished Tap is an API not-found error and must not receive a receipt.
    const tap = findTapById(db, tapId);
    if (!tap) {
      throw new ApplicationError({
        category: "not_found",
        code: "taps.tap_not_found",
        clientMessage: `Tap #${tapNumber} not found.`,
        details: { tapId, tapNumber },
      });
    }
    // 4. Check the Tap's inputs. Keep the readings whose role this source has on the Tap and drop
    // the rest, so a multi-sensor device keeps working after its roles are split. A sample
    // left with nothing is a durable rejection. The digest above covers the whole sample, so
    // a retry stays an exact duplicate.
    const inputs = readTapInputs(db, tapId);
    const listedRoles = new Set(
      TELEMETRY_AUTHORITY_ROLES.filter((role) => inputs[role].includes(source.id)),
    );
    const ofRoles = (roles: ReadonlySet<TelemetryAuthorityRole>) =>
      sample.readings.filter((reading) => {
        const role = registeredMetric(reading.metric).role;
        return role === "recorded" ? roles.size > 0 : roles.has(role);
      });
    if (ofRoles(listedRoles).length === 0) {
      return this.rejectWithReceipt(
        db,
        source.id,
        tapId,
        sample,
        payloadDigest,
        receivedAtIso,
        "telemetry.not_authoritative",
      );
    }

    // An authoritative source still receives a durable lifecycle outcome,
    // but non-authoritative sources do not learn more than the authority check.
    if (tap.retiredAt !== null) {
      return this.rejectWithReceipt(
        db,
        source.id,
        tap.id,
        sample,
        payloadDigest,
        receivedAtIso,
        "telemetry.tap_retired",
      );
    }

    // 5. Check Timestamp Horizon: Future Skew
    const maxFutureMs = receivedAtMs + settings.maxFutureSkewSeconds * 1000;
    if (sample.measuredAtEpochMs > maxFutureMs) {
      return this.rejectWithReceipt(
        db,
        source.id,
        tapId,
        sample,
        payloadDigest,
        receivedAtIso,
        "telemetry.future_timestamp",
      );
    }

    // 6. Check Timestamp Horizon: Stale Horizon
    const minPastMs = receivedAtMs - settings.reconnectHorizonSeconds * 1000;
    if (sample.measuredAtEpochMs < minPastMs) {
      return this.rejectWithReceipt(
        db,
        source.id,
        tapId,
        sample,
        payloadDigest,
        receivedAtIso,
        "telemetry.stale_timestamp",
      );
    }

    // 7. Hear every role the sample has a reading for. A role this source is only a choice for
    // keeps its input, unless this one takes over now; without any role in use, the sample has
    // done its work by being heard, and nothing of it is stored. An old reading, sent late or out
    // of order, says nothing about how the input is doing.
    const limitMs = this.readingFreshnessMs(tapId);
    const watermark = readSourceTapWatermark(db, source.id, tapId);
    const inOrder = watermark === null || sample.measuredAtEpochMs > watermark;
    const heard = inOrder && receivedAtMs - sample.measuredAtEpochMs <= limitMs;
    const usedRoles = new Set(
      [...listedRoles].filter((role) => {
        if (!sample.readings.some((reading) => registeredMetric(reading.metric).role === role))
          return false;
        if (heard) this.freshness.note(inputKey(tapId, role, source.id), receivedAtMs, limitMs);
        return (
          readTapTelemetryAuthority(db, tapId, role)?.source_id === source.id ||
          (heard && this.takeOver(tapId, role, source.id, receivedAt))
        );
      }),
    );
    const readings = ofRoles(usedRoles);
    if (readings.length === 0) {
      return {
        outcome: "accepted",
        code: STANDBY_CODE,
        duplicate: false,
        processedAt: receivedAtIso,
      };
    }

    // 8. Refuse what is out of order. The watermark covers every metric, so a level sample
    // cannot be older than a temperature-only sample the same source already sent.
    if (!inOrder) {
      return this.rejectWithReceipt(
        db,
        source.id,
        tapId,
        sample,
        payloadDigest,
        receivedAtIso,
        "telemetry.out_of_order",
      );
    }

    // 9. Accept the authorized readings
    const accepted = readings.length === sample.readings.length ? sample : { ...sample, readings };
    return this.acceptSample(db, source.id, tap.id, accepted, payloadDigest, receivedAtIso);
  }

  private rejectWithReceipt(
    db: DatabaseExecutor,
    sourceId: string,
    tapId: string,
    sample: NormalizedTelemetrySample,
    payloadDigest: string,
    receivedAtIso: string,
    outcomeCode: string,
  ): SingleIngestResult {
    const receiptId = this.idGenerator();
    const processedAt = receivedAtIso;

    insertTelemetryReceipt(db, {
      id: receiptId,
      source_id: sourceId,
      tap_id: tapId,
      identity_kind: sample.clientSampleId ? "client_sample_id" : "fallback",
      client_sample_id: sample.clientSampleId ?? null,
      measured_at_epoch_ms: sample.measuredAtEpochMs,
      payload_digest: payloadDigest,
      normalization_version: TELEMETRY_NORMALIZATION_VERSION,
      outcome: "rejected",
      outcome_code: outcomeCode,
      accepted_measurement_id: null,
      measured_at: sample.measuredAt,
      received_at: receivedAtIso,
      processed_at: processedAt,
    });

    return {
      outcome: "rejected",
      code: outcomeCode,
      duplicate: false,
      processedAt,
    };
  }

  private acceptSample(
    db: DatabaseExecutor,
    sourceId: string,
    tapId: string,
    sample: NormalizedTelemetrySample,
    payloadDigest: string,
    receivedAtIso: string,
  ): SingleIngestResult {
    const measurementId = this.idGenerator();
    const processedAt = receivedAtIso;

    // Determine active assignment attribution
    const activeAssignment = findActiveAssignmentByTapId(db, tapId);

    let capturedAssignmentId: string | null = null;
    let capturedFillId: string | null = null;

    if (activeAssignment) {
      const assignedAtEpochMs = Date.parse(activeAssignment.assignedAt);
      if (sample.measuredAtEpochMs >= assignedAtEpochMs) {
        capturedAssignmentId = activeAssignment.id;
        capturedFillId = activeAssignment.fillId;
      }
    }

    const level = levelReading(sample);
    // The legacy value columns still hold the metrics that existed before the registry.
    const legacyValues = {
      primary_kind: level?.metric ?? null,
      total_mass_g: readingValue(sample, "total_weight"),
      remaining_volume_ml: readingValue(sample, "remaining_volume"),
      fill_percentage: readingValue(sample, "fill_percentage"),
      temperature_c: readingValue(sample, "temperature"),
    };

    // Persist the immutable raw measurement and its readings first.
    insertTelemetryMeasurement(db, {
      id: measurementId,
      source_id: sourceId,
      tap_id: tapId,
      measured_at: sample.measuredAt,
      measured_at_epoch_ms: sample.measuredAtEpochMs,
      received_at: receivedAtIso,
      normalization_version: TELEMETRY_NORMALIZATION_VERSION,
      ...legacyValues,
      captured_assignment_id: capturedAssignmentId,
      captured_fill_id: capturedFillId,
      created_at: receivedAtIso,
    });
    insertTelemetryReadings(db, measurementId, sample.readings);
    // Rollups keep bounded history after raw pruning. The daily bucket takes the same merge as
    // the hourly one, so it always equals the aggregate of its hours, even once they are pruned.
    for (const reading of sample.readings) {
      const rollup = {
        tapId,
        metric: reading.metric,
        value: reading.value,
        measuredAtEpochMs: sample.measuredAtEpochMs,
      };
      mergeTelemetryRollup(db, "hourly", rollup);
      mergeTelemetryRollup(db, "daily", rollup);
    }

    // Advance the latest readings, and for a level sample the latest status, with
    // database-level monotonic guards. If a concurrent writer won after the pre-check, abort
    // the whole transaction instead of leaving a partially accepted sample behind.
    for (const reading of sample.readings) {
      const readingChanged = upsertSourceTapReading(db, {
        source_id: sourceId,
        tap_id: tapId,
        metric: reading.metric,
        value: reading.value,
        measurement_id: measurementId,
        captured_assignment_id: capturedAssignmentId,
        measured_at: sample.measuredAt,
        measured_at_epoch_ms: sample.measuredAtEpochMs,
        received_at: receivedAtIso,
      });
      if (!readingChanged) {
        throw new Error("Telemetry reading monotonic guard rejected an accepted sample");
      }
    }
    if (level !== undefined) {
      const statusChanged = upsertSourceTapStatus(db, {
        source_id: sourceId,
        tap_id: tapId,
        latest_measurement_id: measurementId,
        latest_measured_at: sample.measuredAt,
        latest_measured_at_epoch_ms: sample.measuredAtEpochMs,
        latest_received_at: receivedAtIso,
        normalization_version: TELEMETRY_NORMALIZATION_VERSION,
        ...legacyValues,
        primary_kind: level.metric,
        captured_assignment_id: capturedAssignmentId,
        captured_fill_id: capturedFillId,
        updated_at: receivedAtIso,
      });
      if (!statusChanged) {
        throw new Error("Telemetry status monotonic guard rejected an accepted sample");
      }
    }

    // first_used_at records the first committed/received operation time, not
    // a delayed measurement timestamp.
    registerTapFirstUse(db, tapId, receivedAtIso);

    // Invoke the accepted extension synchronously after all projections but
    // before the receipt is finalized. Hook failure rolls back every write.
    const acceptedEvent = {
      measurementId,
      sourceId,
      tapId,
      measuredAt: sample.measuredAt,
      receivedAt: receivedAtIso,
      normalizationVersion: TELEMETRY_NORMALIZATION_VERSION,
      // The registry can store new metrics before they need a connector quantity.
      readings: sample.readings.flatMap(({ metric, value, canonical }) => {
        if (canonical !== undefined) return [canonical];
        if (!hasCanonicalQuantity(metric)) return [];
        return [
          canonicalReading(metric, value, {
            sourceId,
            channel: metric,
            target: { kind: "tap", tapId },
            quality: "ok",
            measuredAtMs: sample.measuredAtEpochMs,
            receivedAtMs: Date.parse(receivedAtIso),
          }),
        ];
      }),
      capturedAssignmentId,
      capturedFillId,
    } as const;
    assertSynchronousCompletion(
      this.acceptedExtensionPort.onAcceptedSample(db, acceptedEvent),
      "Accepted telemetry extensions",
    );

    // Finalize the durable accepted receipt last.
    const receiptId = this.idGenerator();
    insertTelemetryReceipt(db, {
      id: receiptId,
      source_id: sourceId,
      tap_id: tapId,
      identity_kind: sample.clientSampleId ? "client_sample_id" : "fallback",
      client_sample_id: sample.clientSampleId ?? null,
      measured_at_epoch_ms: sample.measuredAtEpochMs,
      payload_digest: payloadDigest,
      normalization_version: TELEMETRY_NORMALIZATION_VERSION,
      outcome: "accepted",
      outcome_code: "telemetry.accepted",
      accepted_measurement_id: measurementId,
      measured_at: sample.measuredAt,
      received_at: receivedAtIso,
      processed_at: processedAt,
    });

    return {
      outcome: "accepted",
      code: "telemetry.accepted",
      duplicate: false,
      acceptedMeasurementId: measurementId,
      processedAt,
    };
  }

  // --- Retention & Pruning ---

  private runOpportunisticMaintenance(now: Date, sampleCount: number): void {
    this.samplesUntilMaintenance -= sampleCount;
    if (this.samplesUntilMaintenance <= 0) {
      this.pruneTelemetry(now);
      this.samplesUntilMaintenance += TELEMETRY_MAINTENANCE_SAMPLE_INTERVAL;
    }
  }

  pruneTelemetry(now?: Date): {
    readonly prunedMeasurementsCount: number;
    readonly prunedReceiptsCount: number;
    readonly prunedRollupsCount: number;
  } {
    const referenceDate = now ?? this.clock();

    return this.database.withTransaction(() => {
      const settings = this.getSettings();
      const rawCutoffIso = new Date(
        referenceDate.getTime() - settings.rawRetentionSeconds * 1000,
      ).toISOString();
      const receiptCutoffIso = new Date(
        referenceDate.getTime() - settings.receiptRetentionSeconds * 1000,
      ).toISOString();

      // Each repository delete is deterministic and capped at 500 rows. Raw
      // measurements are removed before receipts so durable identities remain
      // available for the full receipt horizon.
      const prunedMeasurementsCount = pruneMeasurementsOlderThan(this.database, rawCutoffIso);
      const prunedReceiptsCount = pruneReceiptsOlderThan(this.database, receiptCutoffIso);
      const prunedRollupsCount =
        pruneTelemetryRollupsOlderThan(
          this.database,
          "hourly",
          referenceDate.getTime() - settings.hourlyRollupRetentionDays * 86_400_000,
        ) +
        pruneTelemetryRollupsOlderThan(
          this.database,
          "daily",
          referenceDate.getTime() - settings.dailyRollupRetentionDays * 86_400_000,
        );

      return {
        prunedMeasurementsCount,
        prunedReceiptsCount,
        prunedRollupsCount,
      };
    });
  }

  // --- Rollups ---

  /** Admin-only rollup series of one Tap metric, oldest bucket first, in canonical units. */
  getTapRollups(tapIdRaw: string, requested: TelemetryRollupQuery): TelemetryRollupSeries {
    const tapId = validateTapId(tapIdRaw);
    const query = this.rollupWindow(requested);
    if (!findTapById(this.database, tapId)) {
      throw new ApplicationError({
        category: "not_found",
        code: "taps.tap_not_found",
        clientMessage: "Tap not found.",
        details: { tapId },
      });
    }
    const rows = listTelemetryRollups(this.database, query.resolution, {
      tapId,
      metric: query.metric,
      fromEpochMs: query.fromEpochMs,
      toEpochMs: query.toEpochMs,
      // A window of the full width that starts inside a bucket overlaps one bucket more.
      limit: TELEMETRY_ROLLUP_MAX_BUCKETS + 1,
    });
    return {
      tapId,
      metric: query.metric,
      unit: query.unit,
      resolution: query.resolution,
      from: new Date(query.fromEpochMs).toISOString(),
      to: new Date(query.toEpochMs).toISOString(),
      buckets: rows.map((row) => ({
        start: new Date(row.bucket_start_epoch_ms).toISOString(),
        min: row.min_value,
        max: row.max_value,
        mean: row.sum_value / row.sample_count,
        last: row.last_value,
        lastMeasuredAt: new Date(row.last_measured_at_epoch_ms).toISOString(),
        count: row.sample_count,
      })),
    };
  }

  /**
   * Fills a missing `to` with now and a missing `from` with the widest window the bucket cap
   * allows, and rejects a window the cap would truncate rather than silently dropping buckets.
   */
  private rollupWindow(query: TelemetryRollupQuery) {
    const bucketMs = query.resolution === "hourly" ? 3_600_000 : 86_400_000;
    const toEpochMs = query.toEpochMs ?? this.clock().getTime();
    const fromEpochMs = query.fromEpochMs ?? toEpochMs - TELEMETRY_ROLLUP_MAX_BUCKETS * bucketMs;
    if (fromEpochMs >= toEpochMs) throw validationError("from", "must be before to");
    if (toEpochMs - fromEpochMs > TELEMETRY_ROLLUP_MAX_BUCKETS * bucketMs) {
      throw validationError(
        "from",
        `must be at most ${TELEMETRY_ROLLUP_MAX_BUCKETS} buckets before to`,
      );
    }
    return {
      metric: query.metric,
      unit: registeredMetric(query.metric).canonicalUnit,
      resolution: query.resolution,
      fromEpochMs,
      toEpochMs,
    };
  }

  // --- Status Queries ---

  getTapLatestHardwareStatus(tapIdRaw: string): readonly TelemetrySourceTapStatus[] {
    const tapId = validateTapId(tapIdRaw);
    const rows = listSourceTapStatusesForTap(this.database, tapId);
    return rows.map((r) => ({
      sourceId: r.source_id,
      tapId: r.tap_id,
      latestMeasurementId: r.latest_measurement_id,
      latestMeasuredAt: r.latest_measured_at,
      latestMeasuredAtEpochMs: r.latest_measured_at_epoch_ms,
      latestReceivedAt: r.latest_received_at,
      normalizationVersion: r.normalization_version,
      primaryKind: r.primary_kind as "total_weight" | "remaining_volume" | "fill_percentage",
      totalMassG: r.total_mass_g,
      remainingVolumeMl: r.remaining_volume_ml,
      fillPercentage: r.fill_percentage,
      temperatureC: r.temperature_c,
      capturedAssignmentId: r.captured_assignment_id,
      capturedFillId: r.captured_fill_id,
      updatedAt: r.updated_at,
    }));
  }

  getAllHardwareStatus(): readonly TelemetrySourceTapStatus[] {
    const rows = listAllSourceTapStatuses(this.database);
    return rows.map((r) => ({
      sourceId: r.source_id,
      tapId: r.tap_id,
      latestMeasurementId: r.latest_measurement_id,
      latestMeasuredAt: r.latest_measured_at,
      latestMeasuredAtEpochMs: r.latest_measured_at_epoch_ms,
      latestReceivedAt: r.latest_received_at,
      normalizationVersion: r.normalization_version,
      primaryKind: r.primary_kind as "total_weight" | "remaining_volume" | "fill_percentage",
      totalMassG: r.total_mass_g,
      remainingVolumeMl: r.remaining_volume_ml,
      fillPercentage: r.fill_percentage,
      temperatureC: r.temperature_c,
      capturedAssignmentId: r.captured_assignment_id,
      capturedFillId: r.captured_fill_id,
      updatedAt: r.updated_at,
    }));
  }
}
