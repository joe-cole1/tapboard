import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadConfig, simulationDatabasePath, type ApplicationConfig } from "../config.ts";
import {
  lockDatabaseFile,
  openDatabase,
  verifyDatabaseFile,
} from "../infrastructure/database/connection.ts";
import { CURRENT_SCHEMA_VERSION } from "../infrastructure/database/migrations.ts";
import { safeFailure, type OperatorInputStream, type OperatorOutput } from "./input.ts";

export interface RestoreCommandOptions {
  readonly argv?: readonly string[];
  readonly stdin?: OperatorInputStream;
  readonly stdout?: OperatorOutput;
  readonly stderr?: OperatorOutput;
  readonly config?: ApplicationConfig;
}

const SQLITE_MAGIC = "SQLite format 3\0";
const SIDE_FILES = ["-wal", "-shm", "-journal"];

/** A failure whose reason is fixed text, so it is safe to print. */
class RestoreFailure extends Error {}

function removeWithSideFiles(path: string): void {
  for (const suffix of ["", ...SIDE_FILES]) rmSync(path + suffix, { force: true });
}

function syncDirectory(path: string): void {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

async function receive(input: OperatorInputStream, path: string): Promise<void> {
  const descriptor = openSync(path, "wx", 0o600);
  try {
    for await (const chunk of input) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      for (let offset = 0; offset < bytes.byteLength;) {
        offset += writeSync(descriptor, bytes, offset);
      }
    }
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** The version from the file's own header: an empty database would otherwise start as a new one. */
function backupVersion(path: string): number {
  const header = Buffer.alloc(100);
  const descriptor = openSync(path, "r");
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  return header.toString("latin1", 0, 16) === SQLITE_MAGIC ? header.readUInt32BE(60) : 0;
}

/** Prove that this Tapboard can start with the received file. An older schema upgrades here. */
function prepare(path: string): void {
  const version = backupVersion(path);
  if (version === 0) throw new RestoreFailure("the input is not a Tapboard backup");
  if (version > CURRENT_SCHEMA_VERSION) {
    throw new RestoreFailure("the backup is from a newer Tapboard, or from before version 1.0.0");
  }
  try {
    verifyDatabaseFile(path);
  } catch {
    throw new RestoreFailure("the backup is damaged or incomplete");
  }
  try {
    openDatabase(path).close();
  } catch {
    throw new RestoreFailure("this Tapboard can't use the backup");
  }
}

export async function runRestore(options: RestoreCommandOptions = {}): Promise<number> {
  const argv = options.argv ?? process.argv;
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  let partialPath: string | undefined;
  let lock: { close(): void } | undefined;
  try {
    const simulation = argv[2] === "--simulation";
    if (argv.length > (simulation ? 3 : 2)) {
      throw new RestoreFailure("usage is node src/operator/restore.ts [--simulation] < backup");
    }
    if (stdin.isTTY === true) throw new RestoreFailure("the backup must arrive on stdin");
    // Credentials stay encrypted, so this command never needs or parses the root key.
    const config =
      options.config ?? loadConfig({ env: { ...process.env, TAPBOARD_SECRET_KEY: undefined } });
    const databasePath = resolve(config.databasePath);
    const targetPath = simulation ? simulationDatabasePath(databasePath) : databasePath;

    // A running Tapboard has the main database open, also when only the Simulation is restored.
    if (existsSync(databasePath)) {
      lock = lockDatabaseFile(databasePath);
      if (lock === undefined) {
        throw new RestoreFailure("Tapboard is still running; stop it first");
      }
    }
    const partial = `${targetPath}.restore.partial`;
    // Only a killed restore leaves one behind.
    removeWithSideFiles(partial);
    partialPath = partial;
    await receive(stdin, partial);
    prepare(partial);

    // SQLite would apply the replaced database's log to the restored one.
    for (const suffix of SIDE_FILES) rmSync(targetPath + suffix, { force: true });
    renameSync(partial, targetPath);
    syncDirectory(dirname(targetPath));
    stdout.write(simulation ? "Simulation restored.\n" : "Database restored.\n");
    return 0;
  } catch (error) {
    safeFailure(stderr, error instanceof RestoreFailure ? error.message : undefined);
    return 1;
  } finally {
    if (partialPath !== undefined) removeWithSideFiles(partialPath);
    lock?.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await runRestore();
}
