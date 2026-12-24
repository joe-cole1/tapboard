import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { createAuthService } from "../src/features/auth/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

function workspace(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tapboard-wal-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, path: join(directory, "tapboard-v2.sqlite3") };
}

function addKeg(database: DatabaseConnection, kegNumber: number): void {
  createKegService(database).createKeg({ kegNumber, capacityMl: 19_500 });
}

function kegNumbers(database: DatabaseConnection): number[] {
  return createKegService(database)
    .listKegs()
    .map((keg) => keg.kegNumber)
    .sort((left, right) => left - right);
}

function kegsIn(path: string): number[] {
  const database = openDatabase(path);
  try {
    return kegNumbers(database);
  } finally {
    database.close();
  }
}

/** A closed database as every earlier release left it: in rollback-journal mode. */
function rollbackJournalDatabase(path: string, kegNumber: number): void {
  const database = openDatabase(path);
  addKeg(database, kegNumber);
  database.close();
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA journal_mode = DELETE");
  raw.close();
  assert.equal(journalMode(path), "rollback");
}

/** The file header's read version: 1 is the rollback journal, 2 is write-ahead logging. */
function journalMode(path: string): "rollback" | "wal" {
  return readFileSync(path)[18] === 2 ? "wal" : "rollback";
}

function modes(database: DatabaseConnection) {
  return {
    journal: database.pragma<string>("journal_mode", { simple: true }),
    synchronous: database.pragma<number>("synchronous", { simple: true }),
  };
}

const FULL_SYNC = 2;

void test("an existing rollback-journal database switches to WAL on start and keeps its data", (context) => {
  const { directory, path } = workspace(context);
  rollbackJournalDatabase(path, 1);

  const upgraded = openDatabase(path);
  assert.deepEqual(modes(upgraded), { journal: "wal", synchronous: FULL_SYNC });
  assert.deepEqual(kegNumbers(upgraded), [1]);
  addKeg(upgraded, 2);
  upgraded.close();
  assert.deepEqual(
    readdirSync(directory),
    ["tapboard-v2.sqlite3"],
    "a clean close folds the log in",
  );

  // better-sqlite3 opens an existing WAL file with weaker syncing unless told otherwise.
  const reopened = openDatabase(path);
  assert.deepEqual(modes(reopened), { journal: "wal", synchronous: FULL_SYNC });
  assert.deepEqual(kegNumbers(reopened), [1, 2]);
  reopened.close();
});

void test("a database being read during the upgrade still opens, and switches at the next start", async (context) => {
  const { path } = workspace(context);
  rollbackJournalDatabase(path, 1);
  // Its own process, like a backup: two SQLite libraries in one process can't see each other's locks.
  const reader = spawn(
    process.execPath,
    [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const database = new DatabaseSync(process.argv[1]);
       database.exec("BEGIN");
       database.prepare("SELECT count(*) FROM kegs").get();
       process.stdout.write("reading\\n");
       process.stdin.on("end", () => database.close()).resume();`,
      path,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  context.after(() => {
    if (reader.exitCode === null) reader.kill("SIGKILL");
  });
  const exited = new Promise((resolve) => reader.on("exit", resolve));
  const lines = createInterface({ input: reader.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "reading");

  const database = openDatabase(path);
  assert.deepEqual(modes(database), { journal: "delete", synchronous: FULL_SYNC });
  assert.deepEqual(kegNumbers(database), [1]);
  reader.stdin.end();
  assert.equal(await exited, 0);
  addKeg(database, 2);
  database.close();

  const next = openDatabase(path);
  assert.equal(modes(next).journal, "wal");
  assert.deepEqual(kegNumbers(next), [1, 2]);
  next.close();
});

void test("a database Tapboard refuses to open is not switched", (context) => {
  const { directory, path } = workspace(context);
  rollbackJournalDatabase(path, 1);
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA user_version = 9999");
  raw.close();
  const before = readFileSync(path);
  assert.throws(() => openDatabase(path));
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(readdirSync(directory), ["tapboard-v2.sqlite3"]);
});

/** Leaves the files a power cut or a killed container leaves: changes still in the log. */
function crashedDatabase(directory: string, path: string, kegs: readonly number[]): void {
  const live = join(directory, "live.sqlite3");
  const database = openDatabase(live);
  for (const kegNumber of kegs) addKeg(database, kegNumber);
  for (const suffix of ["", "-wal", "-shm"]) copyFileSync(live + suffix, path + suffix);
  database.close();
  rmSync(live);
}

void test("changes still in the log after a crash are recovered on the next start", (context) => {
  const { directory, path } = workspace(context);
  crashedDatabase(directory, path, [1, 2]);
  assert.ok(existsSync(`${path}-wal`));
  assert.deepEqual(kegsIn(path), [1, 2]);
});

void test("the documented restore replaces a crashed database and its leftover log files", (context) => {
  const { directory, path } = workspace(context);
  const backups = join(directory, "copies");
  const original = join(directory, "original.sqlite3");
  const saved = openDatabase(original);
  addKeg(saved, 77);
  const result = operator("backup", original, "", [backups]);
  saved.close();
  assert.equal(result.status, 0, result.stderr);
  const copy = join(backups, readdirSync(backups)[0]!);

  const guide = readFileSync(join(root, "docs/operations.md"), "utf8");
  const command = /sh -c '(cat > \/app\/data\/restore\.partial[^']*)'/u.exec(guide)?.[1];
  assert.ok(command, "the restore command is documented");

  crashedDatabase(directory, path, [1, 2]);
  closeSync(openSync(`${path}-journal`, "w"));
  const restore = spawnSync("sh", ["-c", command.replaceAll("/app/data", directory)], {
    input: readFileSync(copy),
    encoding: "utf8",
  });
  assert.equal(restore.status, 0, restore.stderr);
  for (const suffix of ["-wal", "-shm", "-journal"]) assert.ok(!existsSync(path + suffix), suffix);
  assert.deepEqual(kegsIn(path), [77]);
});

const ROOT_KEY = Buffer.alloc(32, 7).toString("base64url");
const NEW_ROOT_KEY = Buffer.alloc(32, 8).toString("base64url");

/** Runs one operator command as its own process, as `docker compose exec` does. */
function operator(
  name: "backup" | "reset-pin" | "rotate-secret-key",
  databasePath: string,
  input = "",
  args: readonly string[] = [],
) {
  return spawnSync(process.execPath, [join(root, `src/operator/${name}.ts`), ...args], {
    env: { PATH: process.env.PATH, TAPBOARD_DATABASE_PATH: databasePath },
    input,
    encoding: "utf8",
  });
}

void test("each operator command works beside the running application", (context) => {
  const { directory, path } = workspace(context);
  const application = openDatabase(path);
  context.after(() => application.close());
  addKeg(application, 1);
  createSecretsService(application, { rootKey: ROOT_KEY }).upsert(
    "brewfather",
    "default",
    "api_key",
    "fake-key",
  );
  assert.equal(modes(application).journal, "wal");

  const pin = operator("reset-pin", path, "2468\n");
  assert.equal(pin.status, 0, pin.stderr);
  assert.equal(createAuthService(application).getCredentialStatus().configured, true);

  const rotated = operator("rotate-secret-key", path, `${ROOT_KEY}\n${NEW_ROOT_KEY}\n`);
  assert.equal(rotated.status, 0, rotated.stderr);
  assert.equal(
    createSecretsService(application, { rootKey: NEW_ROOT_KEY }).revealPrivileged(
      "brewfather",
      "default",
      "api_key",
    ),
    "fake-key",
  );

  // Everything above is still in the log, and the copy must hold it without any extra files.
  const backup = operator("backup", path);
  assert.equal(backup.status, 0, backup.stderr);
  const copies = readdirSync(join(directory, "backups"));
  assert.equal(copies.length, 1);
  const copyPath = join(directory, "backups", copies[0]!);
  assert.equal(journalMode(copyPath), "rollback");
  const copy = openDatabase(copyPath);
  assert.deepEqual(kegNumbers(copy), [1]);
  assert.equal(createAuthService(copy).getCredentialStatus().configured, true);
  copy.close();

  addKeg(application, 2);
  assert.deepEqual(modes(application), { journal: "wal", synchronous: FULL_SYNC });
});

void test("a backup taken while another process writes restores to one committed state", async (context) => {
  const { directory, path } = workspace(context);
  openDatabase(path).close();
  const writer = spawn(process.execPath, [join(root, "test/fixtures/backup-writer.ts"), path], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  context.after(() => {
    if (writer.exitCode === null) writer.kill("SIGKILL");
  });
  const lines = createInterface({ input: writer.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "ready");
  assert.equal(journalMode(path), "wal");

  const backup = operator("backup", path);
  writer.stdin.end();
  const written = Number((await lines.next()).value);
  assert.equal(backup.status, 0, backup.stderr);

  const restored = join(directory, "restored.sqlite3");
  copyFileSync(join(directory, "backups", readdirSync(join(directory, "backups"))[0]!), restored);
  const kegs = kegsIn(restored);
  assert.ok(kegs.length >= 10 && kegs.length <= written);
  assert.deepEqual(
    kegs,
    Array.from({ length: kegs.length }, (_, index) => 1_000 + index),
  );
});
