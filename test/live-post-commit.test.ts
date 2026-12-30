import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { createAuthService } from "../src/features/auth/service.ts";
import { observeCommittedCalls } from "../src/features/live/post-commit.ts";
import { LiveUpdateService } from "../src/features/live/service.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";

class Response {
  ended = false;
  setHeader(): void {}
  write(): boolean {
    return true;
  }
  end(): void {
    this.ended = true;
  }
  destroy(): void {}
  on(): void {}
  off(): void {}
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 250;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for SSE revalidation");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

void test("local live observers run only after successful synchronous and asynchronous calls", async () => {
  const observed: string[] = [];
  const service = {
    sync(value: string): string {
      if (value === "fail") throw new Error("rollback");
      return `committed:${value}`;
    },
    asyncCall(value: string): Promise<string> {
      return value === "fail"
        ? Promise.reject(new Error("rollback"))
        : Promise.resolve(`committed:${value}`);
    },
  };
  const wrapped = observeCommittedCalls(service, {
    sync: (result) => observed.push(String(result)),
    asyncCall: (result) => observed.push(String(result)),
  });
  assert.equal(wrapped.sync("one"), "committed:one");
  assert.deepEqual(observed, ["committed:one"]);
  assert.throws(() => wrapped.sync("fail"));
  assert.deepEqual(observed, ["committed:one"]);
  assert.equal(await wrapped.asyncCall("two"), "committed:two");
  await assert.rejects(wrapped.asyncCall("fail"));
  assert.deepEqual(observed, ["committed:one", "committed:two"]);
});

void test("projection observers emit only changed, targeted post-commit events", () => {
  const events: string[] = [];
  const assigned = new Map([
    ["beverage-1", ["tap-1", "tap-2"]],
    ["beverage-2", ["tap-3"]],
  ]);
  const service = {
    updateAssignmentMystery(tapId: string, changed: boolean): { changed: boolean } {
      if (tapId === "fail") throw new Error("rollback");
      return { changed };
    },
    updateSensoryOverrides(beverageId: string, changed: boolean): { changed: boolean } {
      if (beverageId === "fail") throw new Error("rollback");
      return { changed };
    },
  };
  const wrapped = observeCommittedCalls(service, {
    updateAssignmentMystery: (result, args) => {
      if (
        typeof result === "object" &&
        result !== null &&
        "changed" in result &&
        result.changed === true &&
        typeof args[0] === "string"
      ) {
        events.push(`tap.updated:${args[0]}`);
      }
    },
    updateSensoryOverrides: (result, args) => {
      if (
        typeof result !== "object" ||
        result === null ||
        !("changed" in result) ||
        result.changed !== true ||
        typeof args[0] !== "string"
      )
        return;
      for (const tapId of assigned.get(args[0]) ?? []) events.push(`fill.updated:${tapId}`);
    },
  });

  wrapped.updateAssignmentMystery("tap-1", false);
  wrapped.updateAssignmentMystery("tap-1", true);
  wrapped.updateSensoryOverrides("beverage-1", false);
  wrapped.updateSensoryOverrides("beverage-1", true);
  assert.throws(() => wrapped.updateAssignmentMystery("fail", true));
  assert.throws(() => wrapped.updateSensoryOverrides("fail", true));
  assert.deepEqual(events, ["tap.updated:tap-1", "fill.updated:tap-1", "fill.updated:tap-2"]);
});

void test("public live events contain only the named dirty-target contract", () => {
  const writes: string[] = [];
  const response = {
    setHeader: () => undefined,
    write: (chunk: string) => {
      writes.push(chunk);
      return true;
    },
    end: () => undefined,
    destroy: () => undefined,
    on: () => undefined,
    off: () => undefined,
  };
  const live = new LiveUpdateService(
    { authenticateSession: () => undefined, onSessionInvalidated: () => () => {} } as never,
    {
      heartbeatMs: 0,
      adminRevalidateMs: 0,
    },
  );
  assert.equal(live.connectPublic(response as never), true);
  live.publish({
    name: "telemetry.updated",
    tapId: "00000000-0000-4000-8000-000000000001",
  });
  assert.equal(
    writes.at(-1),
    `id: ${live.position()}\nevent: telemetry.updated\ndata: {"tapId":"00000000-0000-4000-8000-000000000001"}\n\n`,
  );
  live.publish({ name: "tap_wars.updated", target: "tap-wars" });
  assert.equal(
    writes.at(-1),
    `id: ${live.position()}\nevent: tap_wars.updated\ndata: {"target":"tap-wars"}\n\n`,
  );
  const serialized = writes.join("");
  for (const forbidden of [
    "sourceId",
    "measurementId",
    "secret",
    "session",
    "rawPayload",
    "voteCount",
    "title",
  ])
    assert.equal(serialized.includes(forbidden), false, forbidden);
  live.stop();
});

void test("admin SSE revalidation is read-only and disconnects sessions after idle expiry", async () => {
  const directory = mkdtempSync("/tmp/tapboard-live-auth-");
  try {
    const database = openDatabase(join(directory, "auth.sqlite3"));
    let now = new Date("2026-08-13T12:00:00.000Z");
    const auth = createAuthService(database, {
      now: () => now,
      session: { inactivityMs: 10 * 60_000, absoluteMs: 20 * 60_000 },
    });
    await auth.setPin("1234");
    const login = await auth.authenticate("1234");
    const before = database
      .prepare<[string], { readonly last_used_at: string; readonly expires_at: string }>(
        "SELECT last_used_at, expires_at FROM admin_sessions WHERE id = ?",
      )
      .get(login.sessionId!);
    let revalidationCount = 0;
    const live = new LiveUpdateService(
      {
        onSessionInvalidated: auth.onSessionInvalidated.bind(auth),
        validateSession: (token: unknown) => {
          revalidationCount += 1;
          return auth.validateSession(token);
        },
      } as never,
      { heartbeatMs: 0, adminRevalidateMs: 5 },
    );
    const response = new Response();
    assert.equal(live.connectAdmin(response as never, login.session!), true);

    now = new Date("2026-08-13T12:06:00.000Z");
    await waitFor(() => revalidationCount > 1);
    assert.equal(response.ended, false);
    assert.deepEqual(
      database
        .prepare<[string], { readonly last_used_at: string; readonly expires_at: string }>(
          "SELECT last_used_at, expires_at FROM admin_sessions WHERE id = ?",
        )
        .get(login.sessionId!),
      before,
    );

    const revalidationsBeforeActivity = revalidationCount;
    assert.ok(auth.authenticateSession(login.session!));
    const afterActivity = database
      .prepare<[string], { readonly last_used_at: string; readonly expires_at: string }>(
        "SELECT last_used_at, expires_at FROM admin_sessions WHERE id = ?",
      )
      .get(login.sessionId!);
    assert.equal(afterActivity?.last_used_at, "2026-08-13T12:06:00.000Z");
    assert.equal(afterActivity?.expires_at, "2026-08-13T12:16:00.000Z");
    await waitFor(() => revalidationCount > revalidationsBeforeActivity);

    now = new Date("2026-08-13T12:10:00.000Z");
    const revalidationsBeforeActiveCheck = revalidationCount;
    await waitFor(() => revalidationCount > revalidationsBeforeActiveCheck);
    assert.equal(response.ended, false);

    now = new Date("2026-08-13T12:16:00.000Z");
    await waitFor(() => response.ended);
    assert.equal(live.stats().admin.clients, 0);
    live.stop();
    database.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("tap live-event coalescing retains distinct header-affecting semantics", () => {
  const writes: string[] = [];
  const listeners = new Map<string, (() => void)[]>();
  let writable = false;
  const response = {
    setHeader: () => undefined,
    write: (chunk: string) => {
      writes.push(chunk);
      return writable;
    },
    end: () => undefined,
    destroy: () => undefined,
    on: (event: string, listener: () => void) =>
      listeners.set(event, [...(listeners.get(event) ?? []), listener]),
    off: () => undefined,
  };
  const live = new LiveUpdateService(
    { validateSession: () => undefined, onSessionInvalidated: () => () => {} } as never,
    {
      heartbeatMs: 0,
      adminRevalidateMs: 0,
    },
  );
  const tapId = "00000000-0000-4000-8000-000000000001";
  assert.equal(live.connectPublic(response as never), true);
  live.publish({ name: "health.updated", tapId });
  const healthPosition = live.position();
  live.publish({ name: "fill.updated", tapId });
  writable = true;
  for (const listener of listeners.get("drain") ?? []) listener();
  assert.ok(
    writes.includes(`id: ${healthPosition}\nevent: health.updated\ndata: {"tapId":"${tapId}"}\n\n`),
  );
  assert.ok(
    writes.includes(`id: ${live.position()}\nevent: fill.updated\ndata: {"tapId":"${tapId}"}\n\n`),
  );
  live.stop();
});

/** What a page gets that connects saying it was rendered at `since`. */
function missed(live: LiveUpdateService, since: string | null | undefined): readonly string[] {
  const writes: string[] = [];
  const response = {
    setHeader: () => undefined,
    write: (chunk: string) => writes.push(chunk) > 0,
    end: () => undefined,
    on: () => undefined,
  };
  assert.equal(live.connectPublic(response as never, since), true);
  return writes.slice(1);
}

void test("a page that connects late gets only what changed since it was rendered", () => {
  const options = { heartbeatMs: 0, adminRevalidateMs: 0 };
  const live = new LiveUpdateService(
    { validateSession: () => undefined, onSessionInvalidated: () => () => {} } as never,
    options,
  );
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";
  const start = live.position();
  assert.deepEqual(missed(live, start), [], "nothing has changed");

  live.publish({ name: "tap.updated", tapId: first });
  const rendered = live.position();
  assert.notEqual(rendered, start);
  assert.deepEqual(missed(live, rendered), [], "it was rendered after the change");

  // Many changes of one kind are one event, in the order of the latest.
  live.publish({ name: "ondeck.updated", target: "ondeck" });
  live.publish({ name: "tap.updated", tapId: second });
  const secondTapPosition = live.position();
  live.publish({ name: "ondeck.updated", target: "ondeck" });
  const events = [
    `id: ${secondTapPosition}\nevent: tap.updated\ndata: {"tapId":"${second}"}\n\n`,
    `id: ${live.position()}\nevent: ondeck.updated\ndata: {"target":"ondeck"}\n\n`,
  ];
  assert.deepEqual(missed(live, rendered), events);
  assert.deepEqual(missed(live, start), [
    `id: ${rendered}\nevent: tap.updated\ndata: {"tapId":"${first}"}\n\n`,
    ...events,
  ]);

  // A client that says nothing gets nothing extra, as before.
  assert.deepEqual(missed(live, null), []);
  assert.deepEqual(missed(live, undefined), []);
  live.stop();
});

void test("a page from another run, or with an unreadable position, is told to refresh", () => {
  const options = { heartbeatMs: 0, adminRevalidateMs: 0 };
  const auth = { validateSession: () => undefined, onSessionInvalidated: () => () => {} } as never;
  const before = new LiveUpdateService(auth, options);
  before.publish({ name: "tap_wars.updated", target: "tap-wars" });
  const live = new LiveUpdateService(auth, options);
  live.publish({ name: "tap_wars.updated", target: "tap-wars" });
  const [run] = live.position().split(".");
  for (const since of [
    before.position(),
    "",
    "x",
    `${run}.`,
    `${run}.-1`,
    `${run}.1e3`,
    `${run}.99`,
    "x".repeat(10_000),
  ])
    assert.deepEqual(
      missed(live, since),
      [`id: ${live.position()}\nevent: resync\ndata: {}\n\n`],
      since.slice(0, 60),
    );
  before.stop();
  live.stop();
});

void test("a nested write notifies observers only after its idempotency transaction commits", () => {
  const database = openDatabase(":memory:");
  try {
    const observed: string[] = [];
    const service = observeCommittedCalls(
      {
        change(value: string): string {
          return database.withTransaction(() => value);
        },
      },
      { change: (value) => observed.push(String(value)) },
      database.afterCommit.bind(database),
    );
    assert.throws(() =>
      database.withTransaction(() => {
        service.change("rolled back");
        assert.deepEqual(observed, []);
        throw new Error("reply could not be recorded");
      }),
    );
    database.withTransaction(() => {
      service.change("committed");
      assert.deepEqual(observed, []);
    });
    assert.deepEqual(observed, ["committed"]);
  } finally {
    database.close();
  }
});

void test("logout closes only the revoked session's streams and changing the PIN closes every Admin stream", async () => {
  const database = openDatabase(":memory:");
  const auth = createAuthService(database);
  const live = new LiveUpdateService(auth, { heartbeatMs: 0, adminRevalidateMs: 0 });
  try {
    await auth.setPin("1234");
    const first = await auth.authenticate("1234");
    const second = await auth.authenticate("1234");
    const firstTab = new Response();
    const anotherTab = new Response();
    const otherSession = new Response();
    const publicPage = new Response();
    assert.equal(live.connectAdmin(firstTab as never, first.session!), true);
    assert.equal(live.connectAdmin(anotherTab as never, first.session!), true);
    assert.equal(live.connectAdmin(otherSession as never, second.session!), true);
    assert.equal(live.connectPublic(publicPage as never), true);

    assert.equal(auth.revoke(first.session!), true);
    assert.equal(firstTab.ended, true);
    assert.equal(anotherTab.ended, true);
    assert.equal(otherSession.ended, false);
    await auth.changePin("1234", "8765");
    assert.equal(otherSession.ended, true);
    assert.equal(publicPage.ended, false);
  } finally {
    live.stop();
    database.close();
  }
});
