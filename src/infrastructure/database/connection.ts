import BetterSqlite3 from "better-sqlite3";

import { MIGRATIONS, initializeSchema, type MigrationDefinition } from "./migrations.ts";

export interface StatementResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

export interface DatabaseStatement<Bindings extends unknown[] = unknown[], Row = unknown> {
  run(...bindings: Bindings): StatementResult;
  get(...bindings: Bindings): Row | undefined;
  all(...bindings: Bindings): Row[];
}

export interface DatabaseExecutor {
  execute(sql: string): void;
  prepare<Bindings extends unknown[] = unknown[], Row = unknown>(
    sql: string,
  ): DatabaseStatement<Bindings, Row>;
  pragma<Result = unknown>(statement: string, options?: { readonly simple?: boolean }): Result;
  withTransaction<Result>(work: () => Synchronous<Result>): Result;
}

type Synchronous<Result> = Result extends PromiseLike<unknown> ? never : Result;

export interface DatabaseConnection extends DatabaseExecutor {
  readonly isOpen: boolean;
  afterCommit(notify: () => void): void;
  close(): void;
}

export interface OpenDatabaseOptions {
  readonly migrations?: readonly MigrationDefinition[];
}

class ControlledDatabaseConnection implements DatabaseConnection {
  readonly #database: BetterSqlite3.Database;
  readonly #notifications: (() => void)[] = [];

  constructor(database: BetterSqlite3.Database) {
    this.#database = database;
  }

  get isOpen(): boolean {
    return this.#database.open;
  }

  execute(sql: string): void {
    this.#assertOpen();
    this.#database.exec(sql);
  }

  prepare<Bindings extends unknown[] = unknown[], Row = unknown>(
    sql: string,
  ): DatabaseStatement<Bindings, Row> {
    this.#assertOpen();
    const statement = this.#database.prepare<Bindings, Row>(sql);

    return {
      run: (...bindings) => statement.run(...bindings),
      get: (...bindings) => statement.get(...bindings),
      all: (...bindings) => statement.all(...bindings),
    };
  }

  pragma<Result = unknown>(statement: string, options?: { readonly simple?: boolean }): Result {
    this.#assertOpen();
    return this.#database.pragma(statement, options) as Result;
  }

  withTransaction<Result>(work: () => Synchronous<Result>): Result {
    this.#assertOpen();

    const transaction = this.#database.transaction(() => {
      const result: Result = work();

      assertSynchronousCompletion(result, "Database transactions");

      return result;
    });

    const checkpoint = this.#notifications.length;
    let result: Result;
    try {
      result = transaction.immediate();
    } catch (error) {
      this.#notifications.length = checkpoint;
      throw error;
    }
    if (!this.#database.inTransaction) {
      for (const notify of this.#notifications.splice(0)) notify();
    }
    return result;
  }

  afterCommit(notify: () => void): void {
    this.#assertOpen();
    if (this.#database.inTransaction) this.#notifications.push(notify);
    else notify();
  }

  close(): void {
    if (this.#database.open) {
      this.#database.close();
    }
  }

  #assertOpen(): void {
    if (!this.#database.open) {
      throw new Error("Database connection is closed");
    }
  }
}

function isPromiseLike(value: unknown): boolean {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") {
    return false;
  }

  return "then" in value && typeof value.then === "function";
}

/** Reject work that would escape a synchronous better-sqlite3 transaction. */
export function assertSynchronousCompletion(value: unknown, boundary: string): void {
  if (isPromiseLike(value)) {
    throw new TypeError(`${boundary} must complete synchronously`);
  }
}

function configureConnection(database: DatabaseExecutor): void {
  database.pragma("foreign_keys = ON");
  database.pragma("busy_timeout = 5000");
  // Explicit because better-sqlite3 defaults to NORMAL for a database already in WAL mode, where
  // a power cut could undo changes that were already confirmed.
  database.pragma("synchronous = FULL");
  const enabled = database.pragma<number>("foreign_keys", { simple: true });

  if (enabled !== 1) {
    throw new Error("SQLite foreign-key enforcement could not be enabled");
  }
  const busyTimeout = database.pragma<number>("busy_timeout", { simple: true });
  if (busyTimeout !== 5_000) {
    throw new Error("SQLite busy timeout could not be configured");
  }
}

/**
 * Write-ahead logging makes each commit wait for one disk sync instead of several. The mode is
 * stored in the file, so an existing database switches once.
 */
function useWriteAheadLog(database: DatabaseExecutor): void {
  try {
    database.pragma("journal_mode = WAL");
  } catch (error) {
    // Another connection, such as a running backup, holds the file. The rollback journal is just
    // as safe, so keep it and switch at the next start.
    if (!(error instanceof BetterSqlite3.SqliteError && error.code.startsWith("SQLITE_BUSY")))
      throw error;
  }
}

function verifyDatabaseIntegrity(database: DatabaseExecutor): void {
  const quickCheck = database.pragma<Array<{ readonly quick_check: string }>>("quick_check");
  if (
    quickCheck.length !== 1 ||
    quickCheck[0] === undefined ||
    quickCheck[0].quick_check !== "ok"
  ) {
    throw new Error("SQLite integrity check failed");
  }

  const foreignKeyViolations = database.pragma<unknown[]>("foreign_key_check");
  if (foreignKeyViolations.length !== 0) {
    throw new Error("SQLite foreign-key integrity check failed");
  }
}

/**
 * Write one transactionally consistent, compacted copy of a live database. The read-only source
 * is never migrated or modified, and SQLite refuses a target that exists and is not empty.
 */
export function snapshotDatabase(sourcePath: string, targetPath: string): void {
  const source = new BetterSqlite3(sourcePath, {
    readonly: true,
    fileMustExist: true,
    timeout: 5_000,
  });
  try {
    source.prepare("VACUUM INTO ?").run(targetPath);
  } finally {
    source.close();
  }
}

/** Run the startup integrity checks on a database file without migrating or modifying it. */
export function verifyDatabaseFile(path: string): void {
  const connection = new ControlledDatabaseConnection(
    new BetterSqlite3(path, { readonly: true, fileMustExist: true }),
  );
  try {
    verifyDatabaseIntegrity(connection);
  } finally {
    connection.close();
  }
}

/**
 * Lock a database so that nothing can open it until `close`. Undefined when another process, such
 * as a running Tapboard, has it open. A damaged database can't be locked and needs no lock.
 */
export function lockDatabaseFile(path: string): { close(): void } | undefined {
  const database = new BetterSqlite3(path, { fileMustExist: true, timeout: 0 });
  try {
    // Leaving write-ahead logging works only without other connections, even idle ones.
    database.pragma("journal_mode = DELETE");
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    if (error instanceof BetterSqlite3.SqliteError && error.code.startsWith("SQLITE_BUSY")) {
      database.close();
      return undefined;
    }
  }
  return database;
}

export function openDatabase(path: string, options: OpenDatabaseOptions = {}): DatabaseConnection {
  let connection: ControlledDatabaseConnection | undefined;

  try {
    connection = new ControlledDatabaseConnection(new BetterSqlite3(path));
    configureConnection(connection);
    verifyDatabaseIntegrity(connection);
    initializeSchema(
      connection,
      options.migrations ?? MIGRATIONS,
      () => new ControlledDatabaseConnection(new BetterSqlite3(":memory:")),
    );
    verifyDatabaseIntegrity(connection);
    // Last, so a database that is refused above is never changed.
    useWriteAheadLog(connection);
    return connection;
  } catch (error) {
    connection?.close();
    throw error;
  }
}
