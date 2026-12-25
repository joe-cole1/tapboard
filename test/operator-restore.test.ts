import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";

import { simulationDatabasePath } from "../src/config.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { openDatabase, snapshotDatabase } from "../src/infrastructure/database/connection.ts";
import { runRestore } from "../src/operator/restore.ts";

function kegs(path: string): number[] {
  const database = openDatabase(path);
  try {
    return createKegService(database)
      .listKegs()
      .map(({ kegNumber }) => kegNumber);
  } finally {
    database.close();
  }
}

/** A live database with Kegs 1 and 2, and a backup from when it had only Keg 1. */
function workspace(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "tapboard-restore-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, "live.sqlite3");
  const copy = join(root, "backup");
  const database = openDatabase(live);
  createKegService(database).createKeg({ kegNumber: 1, capacityMl: 19_500 });
  snapshotDatabase(live, copy);
  createKegService(database).createKeg({ kegNumber: 2, capacityMl: 19_500 });
  database.close();
  return { root, live, backup: readFileSync(copy) };
}

async function restore(databasePath: string, input: Uint8Array, ...args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runRestore({
    argv: ["node", "restore.ts", ...args],
    config: { host: "127.0.0.1", port: 3000, shutdownGraceMs: 5000, databasePath },
    stdin: {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        for (let at = 0; at < input.length; at += 65_536) yield input.subarray(at, at + 65_536);
      },
    },
    stdout: { write: (value) => void (stdout += value) },
    stderr: { write: (value) => void (stderr += value) },
  });
  return { code, stdout, stderr };
}

const failure = (reason: string) => ({
  code: 1,
  stdout: "",
  stderr: `Operator command failed: ${reason}.\n`,
});

void test("restore replaces the database, privately and without its old log", async (context) => {
  const ws = workspace(context);
  // What a crash leaves: SQLite would apply this to the restored file.
  writeFileSync(`${ws.live}-journal`, "left over");
  assert.deepEqual(await restore(ws.live, ws.backup), {
    code: 0,
    stdout: "Database restored.\n",
    stderr: "",
  });
  assert.deepEqual(readdirSync(ws.root).sort(), ["backup", "live.sqlite3"]);
  if (process.platform !== "win32") assert.equal(statSync(ws.live).mode & 0o777, 0o600);
  assert.deepEqual(kegs(ws.live), [1]);
});

void test("restore works on an empty volume and over a damaged database", async (context) => {
  const ws = workspace(context);
  const fresh = join(ws.root, "fresh.sqlite3");
  assert.equal((await restore(fresh, ws.backup)).code, 0);
  assert.deepEqual(kegs(fresh), [1]);
  writeFileSync(ws.live, "no database at all");
  assert.equal((await restore(ws.live, ws.backup)).code, 0);
  assert.deepEqual(kegs(ws.live), [1]);
});

void test("--simulation restores only the Simulation database", async (context) => {
  const ws = workspace(context);
  const result = await restore(ws.live, ws.backup, "--simulation");
  assert.equal(result.stdout, "Simulation restored.\n");
  assert.deepEqual(kegs(simulationDatabasePath(ws.live)), [1]);
  assert.deepEqual(kegs(ws.live), [1, 2]);
});

void test("restore refuses while Tapboard has the database open", async (context) => {
  const ws = workspace(context);
  const running = openDatabase(ws.live);
  context.after(() => running.close());
  for (const args of [[], ["--simulation"]]) {
    assert.deepEqual(
      await restore(ws.live, ws.backup, ...args),
      failure("Tapboard is still running; stop it first"),
    );
  }
  assert.equal(createKegService(running).listKegs().length, 2);
});

void test("a backup that can't be used changes nothing", async (context) => {
  const ws = workspace(context);
  const withSql = (sql: string): Buffer => {
    const path = join(ws.root, "changed");
    writeFileSync(path, ws.backup);
    const database = new DatabaseSync(path);
    database.exec(sql);
    database.close();
    const bytes = readFileSync(path);
    rmSync(path);
    return bytes;
  };
  const emptyPath = join(ws.root, "empty");
  const empty = new DatabaseSync(emptyPath);
  empty.exec("CREATE TABLE gone (id); DROP TABLE gone");
  empty.close();
  const cases: [Uint8Array, string][] = [
    [new Uint8Array(), "the input is not a Tapboard backup"],
    [Buffer.from("not a database"), "the input is not a Tapboard backup"],
    [readFileSync(emptyPath), "the input is not a Tapboard backup"],
    [
      withSql("PRAGMA user_version = 45"),
      "the backup is from a newer Tapboard, or from before version 1.0.0",
    ],
    [
      ws.backup.subarray(0, Math.floor(ws.backup.length / 2)),
      "the backup is damaged or incomplete",
    ],
    [withSql("CREATE TABLE extra (id)"), "this Tapboard can't use the backup"],
  ];
  rmSync(emptyPath);
  for (const [input, reason] of cases) {
    assert.deepEqual(await restore(ws.live, input), failure(reason));
    assert.deepEqual(readdirSync(ws.root).sort(), ["backup", "live.sqlite3"]);
    assert.deepEqual(kegs(ws.live), [1, 2]);
  }
  assert.equal((await restore(ws.live, ws.backup, "extra")).code, 1);
  assert.deepEqual(kegs(ws.live), [1, 2]);
});
