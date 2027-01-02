import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test, { type TestContext } from "node:test";

import { createApplication } from "../src/application.ts";
import { createAuthService } from "../src/features/auth/service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import type { MessageNamesResolver } from "../src/features/outbound/messages.ts";
import { NO_TEMPLATES } from "../src/features/outbound/template.ts";
import {
  formatEvent,
  formatHomeAssistantEvent,
} from "../src/features/outbound/transports/formatters.ts";
import { createOutboundService } from "../src/features/outbound/service.ts";
import { createSecretsService } from "../src/features/secrets/service.ts";
import { TapWarService } from "../src/features/tap-wars/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { ADMIN_CSRF_COOKIE } from "../src/infrastructure/http/security/cookie.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { filledKeg } from "./fixtures/keg-room-views.ts";
import { tapTab } from "./fixtures/tap-views.ts";

const SECRET = "Zanzibar Secret Stout";
const SECRET_STYLE = "Clandestine Imperial Stout";
const ORIGIN = "http://tapboard.test";
const ROOT_KEY = Buffer.alloc(32, 9).toString("base64url");

function databasePath(context: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "tapboard-mystery-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "tapboard.sqlite3");
}

function services(database: DatabaseConnection) {
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const taps = createTapService(database);
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  let kegNumber = 100;
  const fill = (name: string, style?: string) => {
    const { beverage } = beverages.createCustomBeverage({
      name,
      beverageType: "beer",
      ...(style === undefined ? {} : { style }),
    });
    const keg = kegs.createKeg({ kegNumber: ++kegNumber, capacityMl: 19_000 });
    return fills.createFill({ beverageId: beverage.id, kegId: keg.id });
  };
  return { taps, fills, fill };
}

void test("Keep it a mystery is set on a Filled Keg before, during and after an assignment", async () => {
  const database = openDatabase(":memory:");
  const { taps, fills, fill } = services(database);
  const tap = taps.createTap({ tapNumber: 1 });
  try {
    const waiting = fill(SECRET, SECRET_STYLE);
    assert.equal(taps.getFillMystery(waiting.id).enabled, false);
    assert.equal(taps.setFillMystery(waiting.id, { mystery: true }).changed, true);
    assert.equal(taps.setFillMystery(waiting.id, { mystery: true }).changed, false);
    fills.markOnDeck(waiting.id);
    assert.deepEqual(fills.getPublicOnDeck(), [
      { fillId: waiting.id, order: 1, name: "Mystery beer", style: null },
    ]);

    // An unchecked box on the assign form never reveals a keg that is already a mystery.
    for (const mystery of [undefined, false]) {
      taps.assignFill(tap.id, {
        fillId: waiting.id,
        ...(mystery === undefined ? {} : { mystery }),
      });
      assert.equal(taps.getAssignmentMystery(tap.id).enabled, true);
      taps.unassign(tap.id);
    }

    // Turning it on again keeps what guests may already see.
    taps.assignFill(tap.id, { fillId: waiting.id });
    taps.updateAssignmentMystery(tap.id, {
      ...taps.getAssignmentMystery(tap.id),
      revealAbv: true,
    });
    taps.setFillMystery(waiting.id, { mystery: true });
    assert.equal(taps.getAssignmentMystery(tap.id).revealAbv, true);
    assert.equal(taps.setFillMystery(waiting.id, { mystery: false }).changed, true);
    assert.equal(taps.getAssignmentMystery(tap.id).enabled, false);

    const other = fill("Other Beer");
    taps.unassign(tap.id);
    assert.throws(() => taps.assignFill(tap.id, { fillId: other.id, mystery: "yes" }), {
      name: "ApplicationError",
    });
    assert.throws(() => taps.setFillMystery(other.id, { mystery: "yes" }), {
      name: "ApplicationError",
    });
    await fills.kickFill(other.id, { reason: null });
    assert.throws(
      () => taps.setFillMystery(other.id, { mystery: true }),
      (error: { code?: string }) => error.code === "fill.already_ended",
    );
  } finally {
    database.close();
  }
});

void test("a paused Tap War hides a beer that becomes a mystery after leaving its Tap", async (context) => {
  const database = openDatabase(":memory:");
  const seed = services(database);
  const secret = seed.fill(SECRET, SECRET_STYLE);
  const tap = seed.taps.createTap({ tapNumber: 1 });
  const competitors = [
    seed.taps.assignFill(tap.id, { fillId: secret.id }).assignment.id,
    seed.taps.assignFill(seed.taps.createTap({ tapNumber: 2 }).id, {
      fillId: seed.fill("Open Pale Ale").id,
    }).assignment.id,
  ];
  const admin = await adminApp(context, database);
  await admin.post("/admin/tap-wars/start", {
    competitor1AssignmentId: competitors[0]!,
    competitor2AssignmentId: competitors[1]!,
  });
  assert.equal(new TapWarService(database).getCurrentUnfinished()?.status, "active");
  await admin.post(`/admin/taps/${tap.id}/unassign`, {});
  assert.match(await admin.get("/api/public/tap-wars"), new RegExp(SECRET, "u"));
  await admin.post(`/admin/fills/${secret.id}/mystery`, { mystery: "true" });
  assert.doesNotMatch(await admin.get("/api/public/tap-wars"), new RegExp(SECRET, "u"));
});

void test("Admin offers Keep it a mystery on the assign form and on the Filled Keg", async (context) => {
  const database = openDatabase(":memory:");
  const { taps, fills, fill } = services(database);
  const tap = taps.createTap({ tapNumber: 1 });
  const beer = fill(SECRET);
  const admin = await adminApp(context, database);
  const action = `/admin/fills/${beer.id}/mystery`;

  const waiting = async () =>
    (await tapTab(admin, tap.id, "identity")).tap.assignableFills.map(({ label }) => label);
  // The page offers the switch with the kegs it can put on; admin-tap-pages.spec.ts reads it.
  assert.equal((await waiting()).length, 1);
  assert.doesNotMatch((await waiting())[0]!, /mystery/u);
  // admin-keg-room.spec.ts checks that the switch comes before the assign buttons.
  const { inUse } = await filledKeg(admin, beer.id);
  assert.equal(inUse?.mystery, false);
  assert.deepEqual(
    inUse?.emptyTaps.map(({ id }) => id),
    [tap.id],
  );
  const saved = await admin.act(action, {
    updatedAt: fills.getFill(beer.id).updatedAt,
    mystery: "true",
  });
  assert.equal(saved.status, 200);
  assert.equal((await filledKeg(admin, beer.id)).inUse?.mystery, true);
  assert.equal(taps.getFillMystery(beer.id).enabled, true);
  assert.match((await waiting())[0]!, new RegExp(`${SECRET}.*\\(mystery\\)$`, "u"));
  assert.equal((await admin.refused(action, { mystery: "maybe" })).status, 400);
  await admin.post(action, { mystery: "false" });
  assert.equal(taps.getFillMystery(beer.id).enabled, false);
  // The assign form turns it on with the assignment.
  await admin.post(`/admin/taps/${tap.id}/assign`, { fillId: beer.id, mystery: "true" });
  assert.equal(taps.getAssignmentMystery(tap.id).enabled, true);
});

/** The real application on a database file, with everything it publishes collected. */
async function runApplication(path: string, database: DatabaseConnection) {
  let resolver: MessageNamesResolver | undefined;
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath: path,
      shutdownGraceMs: 100,
      canonicalExternalOrigin: ORIGIN,
      secretKey: ROOT_KEY,
      trustedProxies: [],
      sessionInactivityMs: 86_400_000,
      sessionAbsoluteMs: 86_400_000,
    },
    logger: createLogger({ sink: () => undefined }),
    createOutboundRuntime: (options) => {
      resolver = options.messageNamesResolver;
      return { worker: { start: () => undefined, stop: () => undefined } };
    },
  });
  const { port } = await application.start();
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/admin/login`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pin: "1234" }),
  });
  const cookies = login.headers
    .getSetCookie()
    .filter((value) => !value.includes("Max-Age=0"))
    .map((value) => value.split(";", 1)[0]!);
  const cookie = cookies.join("; ");
  const csrf = cookies
    .find((pair) => pair.startsWith(`${ADMIN_CSRF_COOKIE}=`))!
    .slice(ADMIN_CSRF_COOKIE.length + 1);

  // What an open guest page receives, refetching after every live update as the page does.
  const seen: string[] = [];
  const stream = new AbortController();
  const events = await fetch(`${base}/api/public/events`, { signal: stream.signal });
  const collected = (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of events.body!) seen.push(decoder.decode(chunk));
    } catch {
      /* aborted */
    }
  })();
  return {
    seen,
    post: async (target: string, values: Record<string, string>) => {
      // What the page was read from: the revision of its Tap or Filled Keg.
      const [, table, id] = /^\/admin\/(taps|fills)\/([^/]+)\//u.exec(target)!;
      const { updatedAt } = database
        .prepare<[string], { updatedAt: string }>(
          `SELECT updated_at AS updatedAt FROM ${table} WHERE id = ?`,
        )
        .get(id!)!;
      const response = await fetch(`${base}/api${target.replace(/\/([^/]+)$/u, "/actions/$1")}`, {
        method: "POST",
        headers: {
          cookie,
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": csrf,
          "x-tapboard-workspace": "live",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ updatedAt, ...values }),
      });
      assert.equal(response.status, 200, `${target} ${await response.text()}`);
    },
    /** Every public page and JSON answer, by path. */
    publicSurface: async (tapIds: readonly string[]) => {
      const surface = new Map<string, string>();
      for (const target of [
        "/",
        "/api/public/dashboard",
        "/api/public/dashboard/on-deck",
        "/api/public/taps",
        "/api/public/tap-wars",
        ...tapIds.flatMap((id) => [
          `/taps/${id}/story`,
          `/api/public/taps/${id}/story`,
          `/api/public/dashboard/taps/${id}`,
        ]),
      ])
        surface.set(target, await (await fetch(`${base}${target}`)).text());
      return surface;
    },
    messageNames: () => resolver!,
    stop: async () => {
      stream.abort();
      await collected;
      await application.stop();
    },
  };
}

void test("a keg assigned as a mystery never shows its name: live, moved, restarted or outbound", async (context) => {
  const path = databasePath(context);
  const database = openDatabase(path);
  context.after(() => database.close());
  await createAuthService(database, { canonicalOrigin: ORIGIN }).setPin("1234");
  const { taps, fills, fill } = services(database);
  const tap1 = taps.createTap({ tapNumber: 1 });
  const tap2 = taps.createTap({ tapNumber: 2 });
  const secret = fill(SECRET, SECRET_STYLE);
  createOutboundService(database, {
    secrets: createSecretsService(database, { rootKey: ROOT_KEY }),
  }).create({
    label: "Hook",
    transport: "webhook",
    webhookUrl: "https://hook.example.test/",
    subscriptions: ["fill.assigned", "fill.ended", "pour.completed", "health.transitioned"],
  });

  const hidden = new RegExp([SECRET, SECRET_STYLE].join("|"), "u");
  const assertHidden = async (
    app: Awaited<ReturnType<typeof runApplication>>,
    moment: string,
    shows: string,
  ) => {
    const surface = await app.publicSurface([tap1.id, tap2.id]);
    for (const [target, body] of surface) assert.doesNotMatch(body, hidden, `${moment}: ${target}`);
    assert.match(surface.get("/")!, new RegExp(shows, "u"), moment);
    assert.doesNotMatch(app.seen.join(""), hidden, `${moment}: live updates`);
    const format = {
      showMystery: false,
      namesResolver: app.messageNames(),
      sentence: { eventTypes: [], timeZone: "UTC", now: new Date() },
    };
    const sent = database
      .prepare<[], { readonly envelope_json: string }>("SELECT envelope_json FROM outbound_events")
      .all()
      .flatMap(({ envelope_json }) => [
        envelope_json,
        ...(["discord", "names"] as const).map((payloadFormat) =>
          formatEvent(envelope_json, { ...format, payloadFormat, templates: NO_TEMPLATES }),
        ),
        formatHomeAssistantEvent(envelope_json, format),
      ]);
    for (const body of sent) assert.doesNotMatch(body, hidden, `${moment}: outbound`);
    return sent;
  };

  let app = await runApplication(path, database);
  try {
    // On Deck first, as a mystery: guests may know that something is coming, not what.
    await app.post(`/admin/fills/${secret.id}/mystery`, { mystery: "true" });
    fills.markOnDeck(secret.id);
    await assertHidden(app, "On Deck", "Mystery beer");
    await app.post(`/admin/fills/${secret.id}/mystery`, { mystery: "false" });
    fills.removeFromOnDeck(secret.id);

    // From here the choice is made only on the assign form.
    app.seen.length = 0;
    await app.post(`/admin/taps/${tap1.id}/assign`, { fillId: secret.id, mystery: "true" });
    const sent = await assertHidden(app, "assigned", "Mystery Tap");
    assert.match(sent.join(""), /fill\.assigned/u);
    assert.match(sent.join(""), /Tap 1: Mystery Tap is now on tap\./u);
    for (let attempt = 0; attempt < 50 && !app.seen.join("").includes("tap.updated"); attempt += 1)
      await sleep(20);
    assert.match(app.seen.join(""), /tap\.updated/u);

    await app.post(`/admin/taps/${tap1.id}/move`, { targetTapId: tap2.id });
    await assertHidden(app, "moved", "Mystery Tap");
  } finally {
    await app.stop();
  }

  app = await runApplication(path, database);
  try {
    await assertHidden(app, "restarted", "Mystery Tap");
    // Off Tap and on again, without choosing anything.
    await app.post(`/admin/taps/${tap2.id}/unassign`, {});
    fills.markOnDeck(secret.id);
    await assertHidden(app, "back On Deck", "Mystery beer");
    await app.post(`/admin/taps/${tap1.id}/assign`, { fillId: secret.id });
    await assertHidden(app, "assigned again", "Mystery Tap");
  } finally {
    await app.stop();
  }
});
