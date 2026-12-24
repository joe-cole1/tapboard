import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { createConnectorRegistry, type ConnectorDependencies } from "./registry.ts";
import { listConnectionLog } from "./repository.ts";
import type {
  ConnectionLogEntry,
  ConnectionSummary,
  ConnectionTestResult,
  Connector,
} from "./types.ts";

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Every connection in one list, whatever its kind, with its status, Test and history. */
export class ConnectionService {
  readonly #database: DatabaseExecutor;
  readonly #connectors: readonly Connector[];

  constructor(dependencies: ConnectorDependencies) {
    this.#database = dependencies.database;
    this.#connectors = createConnectorRegistry(dependencies);
  }

  /** Sorted by name as people count: Scale 2 before Scale 10. */
  list(): readonly ConnectionSummary[] {
    return this.#connectors
      .flatMap((connector) => connector.list())
      .sort(
        (left, right) => byName.compare(left.name, right.name) || byName.compare(left.id, right.id),
      );
  }

  get(id: string): ConnectionSummary {
    const connection = this.list().find((candidate) => candidate.id === id);
    if (connection === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "connections.not_found",
        clientMessage: "Connection not found.",
      });
    return connection;
  }

  canTest(connection: ConnectionSummary): boolean {
    return !connection.removed && this.#connector(connection).test !== undefined;
  }

  async test(id: string): Promise<ConnectionTestResult> {
    const connection = this.get(id);
    const connector = this.#connector(connection);
    if (connection.removed || connector.test === undefined)
      throw new ApplicationError({
        category: "conflict",
        code: "connections.not_testable",
        clientMessage: "This connection can't be tested.",
      });
    return connector.test(id);
  }

  /** The last 200 results, newest first. */
  history(id: string): readonly ConnectionLogEntry[] {
    return listConnectionLog(this.#database, id);
  }

  #connector(connection: ConnectionSummary): Connector {
    return this.#connectors.find((connector) => connector.id === connection.connectorId)!;
  }
}
