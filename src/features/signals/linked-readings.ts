import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type {
  SourceConnectorId,
  TelemetryActorOptions,
  TelemetryService,
} from "../telemetry/service.ts";
import type { SignalMapping } from "./mapping.ts";
import { insertSignalInput, readSignalInput, type SignalInput } from "./repository.ts";
import type { MappingChoices, SignalService } from "./service.ts";

export interface LinkedReadingsDependencies {
  readonly database: DatabaseConnection;
  readonly telemetryService: Pick<
    TelemetryService,
    "createSource" | "disableSource" | "getSourceById" | "listSources" | "renameSource"
  >;
  readonly signalService: Pick<SignalService, "receive" | "saveMapping">;
}

/** Before its first mapping is saved, a connection that works both ways only sends. */
const NO_INPUT: SignalInput = { keyInAddress: false, timeField: null, revision: "", rows: [] };

/**
 * The readings of a connection that is also sent something: Home Assistant or an MQTT broker. The
 * first saved mapping makes it a telemetry source with the same ID.
 */
export class LinkedReadings {
  readonly #database: DatabaseConnection;
  readonly #telemetry: LinkedReadingsDependencies["telemetryService"];
  readonly #signals: LinkedReadingsDependencies["signalService"];

  constructor(dependencies: LinkedReadingsDependencies) {
    this.#database = dependencies.database;
    this.#telemetry = dependencies.telemetryService;
    this.#signals = dependencies.signalService;
  }

  getInput(id: string): SignalInput {
    return readSignalInput(this.#database, id) ?? NO_INPUT;
  }

  /** Whether it gives readings now. */
  isSource(id: string): boolean {
    return this.#telemetry.getSourceById(id)?.disabledAt === null;
  }

  saveMapping(
    { id, name }: { readonly id: string; readonly name: string },
    connectorId: SourceConnectorId,
    mapping: SignalMapping,
    choices: MappingChoices,
    options: TelemetryActorOptions = {},
  ): void {
    this.#database.withTransaction(() => {
      let { revision } = choices;
      if (revision === "" && readSignalInput(this.#database, id) === undefined) {
        this.#requireFreeName(id, name);
        // Every source has a key. This one's is thrown away here, and no address accepts it.
        const { source } = this.#telemetry.createSource({ name }, options, connectorId, id);
        insertSignalInput(this.#database, id, false, source.createdAt);
        revision = source.createdAt;
      }
      this.#signals.saveMapping(id, mapping, { ...choices, revision }, options);
    });
  }

  /** The connection got another name, in the same transaction. */
  renamed(id: string, name: string): void {
    if (!this.isSource(id)) return;
    this.#requireFreeName(id, name);
    this.#telemetry.renameSource(id, { name });
  }

  /** The connection is being removed, in the same transaction; refused while a Tap uses it. */
  removed(id: string): void {
    if (this.isSource(id)) this.#telemetry.disableSource(id);
  }

  #requireFreeName(id: string, name: string): void {
    if (this.#telemetry.listSources().some((source) => source.name === name && source.id !== id))
      throw new ApplicationError({
        category: "conflict",
        code: "signals.name_taken",
        clientMessage: `Another connection that gives readings is called ${name}. Give one of them another name first.`,
      });
  }
}
