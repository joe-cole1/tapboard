import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createApplication } from "../src/application.ts";
import { createAuthService } from "../src/features/auth/service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../src/features/display/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { ML_PER_US_FL_OZ } from "../src/shared/forecasting/forecast.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { DetectorService } from "../src/features/telemetry/detector-service.ts";
import { insertCompletedPourIdempotently } from "../src/features/telemetry/repositories/detector.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import { ADMIN_SESSION_COOKIE } from "../src/infrastructure/http/security/cookie.ts";
import { createLogger } from "../src/infrastructure/logging.ts";
import type { FilledKegView, PourHistoryView } from "../src/shared/web/admin-keg-room.ts";

const ORIGIN = "http://tapboard.test";
const POUR_COUNT = 30;

async function fixture(context: TestContext) {
  const directory = mkdtempSync("/tmp/tapboard-fill-pours-");
  const databasePath = join(directory, "tapboard.sqlite3");
  const database = openDatabase(databasePath);
  await createAuthService(database, { canonicalOrigin: ORIGIN }).resetOperatorPin("1234");
  const beverages = createBeverageService(database);
  const taps = createTapService(database, { extensionPort: new DetectorService(database) });
  const fills = createFillService(database, {
    beverageService: beverages,
    assignmentPort: taps.asFillAssignmentPort(),
  });
  const beverage = beverages.createCustomBeverage({ name: "Pour Ale", beverageType: "beer" });
  const keg = createKegService(database).createKeg({ kegNumber: 1, capacityMl: 19_000 });
  const fill = fills.createFill({ beverageId: beverage.beverage.id, kegId: keg.id });
  const tap = taps.createTap({ tapNumber: 1, enabled: true });
  taps.assignFill(tap.id, { fillId: fill.id });
  const assignment = taps.getTap(tap.id).activeAssignment!;
  const epoch = database
    .prepare<[string], { id: string }>("SELECT id FROM telemetry_epochs WHERE fill_id = ?")
    .get(fill.id)!;
  const completedAt: string[] = [];
  for (let index = 0; index < POUR_COUNT; index += 1) {
    const at = new Date(Date.UTC(2026, 7, 1, 12, index)).toISOString();
    completedAt.push(at);
    insertCompletedPourIdempotently(database, {
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      effectKey: `pour-${index}`,
      fillId: fill.id,
      tapId: tap.id,
      assignmentId: assignment.id,
      epochId: epoch.id,
      detectorSessionId: `session-${index}`,
      canonicalVolumeMl: 12 * ML_PER_US_FL_OZ,
      startedAt: at,
      completedAt: at,
      createdAt: at,
    });
  }
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath,
      shutdownGraceMs: 100,
      canonicalExternalOrigin: ORIGIN,
      trustedProxies: [],
      sessionInactivityMs: 86_400_000,
      sessionAbsoluteMs: 86_400_000,
    },
    logger: createLogger({ sink: () => undefined }),
  });
  context.after(async () => {
    try {
      await application.stop();
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const address = await application.start();
  const base = `http://127.0.0.1:${address.port}`;
  const login = await fetch(`${base}/admin/login`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pin: "1234" }),
  });
  assert.equal(login.status, 303);
  const session = login.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0]!)
    .find((pair) => pair.startsWith(`${ADMIN_SESSION_COOKIE}=`));
  assert.ok(session);
  return {
    base,
    cookie: session,
    database,
    fillPath: `/admin/keg-room/fills/${fill.id}`,
    viewPath: `/api/admin/fills/${fill.id}/view`,
    newestFirst: completedAt.toReversed(),
  };
}

void test("the Filled Keg page pages through every pour, newest first, in readable form", async (context) => {
  const f = await fixture(context);
  const get = (path: string) =>
    fetch(`${f.base}${path}`, { headers: { cookie: f.cookie }, redirect: "manual" });
  const pours = async (query = ""): Promise<PourHistoryView> => {
    const response = await get(`${f.viewPath}${query}`);
    assert.equal(response.status, 200);
    return ((await response.json()) as FilledKegView).pours;
  };
  const times = ({ entries }: PourHistoryView) => entries.map(({ completedAt }) => completedAt);

  const unauthenticated = await fetch(`${f.base}${f.fillPath}`, { redirect: "manual" });
  assert.equal(unauthenticated.status, 303);
  assert.equal((await fetch(`${f.base}${f.viewPath}`)).status, 401);
  assert.equal((await get(f.fillPath)).status, 200);

  // admin-keg-room.spec.ts reads the section, and the links between its pages, in the browser.
  const first = await pours();
  assert.equal(first.available, true);
  assert.equal(first.isFirstPage, true);
  assert.equal(first.cursorRejected, false);
  assert.equal(first.entries.length, 25);
  assert.equal(first.entries[0]!.volumeLabel, "12.0 fl oz");
  assert.equal(first.entries[0]!.absoluteLabel, "Aug 1, 2026, 12:29 PM UTC");
  // The labels carry no ISO timestamps or gallon volumes; ISO stays in the machine value.
  for (const { completedAt, ...labels } of first.entries) {
    assert.match(completedAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.doesNotMatch(JSON.stringify(labels), /\d{4}-\d{2}-\d{2}T|gal\b/u);
  }

  assert.ok(first.olderHref, "a full first page links to older pours");
  const older = new URL(first.olderHref, ORIGIN);
  assert.deepEqual([older.pathname, older.hash], [f.fillPath, "#pour-history"]);
  const second = await pours(older.search);
  assert.equal(second.olderHref, null);
  assert.equal(second.isFirstPage, false);
  assert.deepEqual([...times(first), ...times(second)], f.newestFirst);

  const invalid = await pours("?pours=not-a-cursor");
  assert.equal(invalid.cursorRejected, true);
  assert.deepEqual(times(invalid), times(first));

  const display = createDisplaySettingsService(f.database);
  const current = display.getSettings();
  display.updateSettings({
    tapboardName: current.tapboardName,
    theme: current.theme,
    font: current.font,
    accent: current.accent,
    unitSystem: "metric",
    showServingTemperature: current.showServingTemperature,
    layoutMode: current.layoutMode,
    timeZone: current.timeZone,
    expectedRevision: current.revision,
  });
  const metric = JSON.stringify(await pours());
  assert.match(metric, /355 mL/u);
  assert.doesNotMatch(metric, /fl oz/u);
});
