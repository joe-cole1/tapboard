import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";

import { createApplication } from "../src/application.ts";
import { createAuthService } from "../src/features/auth/service.ts";
import { createBeverageService } from "../src/features/beverages/service.ts";
import { createDisplaySettingsService } from "../src/features/display/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import type { TapDetailView } from "../src/shared/web/admin-taps.ts";
import { openDatabase } from "../src/infrastructure/database/connection.ts";
import type { Router } from "../src/infrastructure/http/router.ts";
import { createLogger } from "../src/infrastructure/logging.ts";

class CapturedResponse extends EventEmitter {
  status = 200;
  headers: Record<string, string> = {};
  chunks: string[] = [];
  setHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }
  writeHead(status: number, headers: Record<string, string>): void {
    this.status = status;
    Object.assign(this.headers, headers);
  }
  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
  end(chunk?: string): void {
    if (chunk !== undefined) this.chunks.push(chunk);
  }
  destroy(): void {}
}

void test("Featured publishes only the assigned Tap after commit and Kick requires confirmation", async (context) => {
  const database = openDatabase(":memory:");
  const origin = "http://127.0.0.1:3000";
  const auth = createAuthService(database, { canonicalOrigin: origin });
  await auth.setPin("1234");
  const login = await auth.authenticate("1234");
  assert.ok(login.session);
  assert.ok(login.csrfToken);
  const beverage = createBeverageService(database).createCustomBeverage({ name: "QC Ale" });
  const keg = createKegService(database).createKeg({ kegNumber: 1, capacityMl: 19000 });
  const fills = createFillService(database);
  const fill = fills.createFill({ beverageId: beverage.beverage.id, kegId: keg.id });
  const taps = createTapService(database);
  const tap = taps.createTap({ tapNumber: 1 });
  taps.assignFill(tap.id, { fillId: fill.id });
  taps.createTap({ tapNumber: 2 });
  createDisplaySettingsService(database).autosaveTapCardOverride(
    tap.id,
    taps.getTap(tap.id).updatedAt,
    { showIbu: false },
  );
  let router: Pick<Router, "handle"> | undefined;
  const application = createApplication({
    config: {
      host: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      shutdownGraceMs: 100,
      canonicalExternalOrigin: origin,
    },
    logger: createLogger({ sink: () => undefined }),
    openDatabase: () => database,
    createHttpServer: (options) => {
      router = options.router;
      return {
        start: () => Promise.resolve({ address: "127.0.0.1", family: "IPv4", port: 0 }),
        stop: () => Promise.resolve(),
      };
    },
  });
  context.after(() => application.stop());
  await application.start();
  assert.ok(router);
  const route = router;
  async function request(path: string, values?: Record<string, string>): Promise<CapturedResponse> {
    const body = values === undefined ? "" : JSON.stringify(values);
    const input = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      method: values === undefined ? "GET" : "POST",
      url: path,
      headers: {
        cookie: `tapboard_admin_session=${login.session!}`,
        origin,
        "content-type": "application/json",
        "x-csrf-token": login.csrfToken!,
        "x-tapboard-workspace": "live",
        "idempotency-key": randomUUID(),
      },
    });
    const response = new CapturedResponse();
    await route.handle(input as unknown as IncomingMessage, response as unknown as ServerResponse);
    return response;
  }
  const detail = await request(`/api/admin/taps/${tap.id}/view`);
  assert.equal(detail.status, 200);
  const card = JSON.parse(detail.chunks.join("")) as Extract<TapDetailView, { tab: "card" }>;
  // This Tap hides IBU, so its switch is off, and a reset to the Display default is offered.
  // admin-tap-pages.spec.ts reads the Kick confirmation and the reset on the page.
  assert.deepEqual(
    card.tap.cardMetrics.find(({ field }) => field === "showIbu"),
    { field: "showIbu", label: "IBU", shown: false, overridden: true, displayDefault: true },
  );
  assert.ok(card.tap.publicPreview);
  const events = await request("/api/public/events");
  events.chunks.length = 0;
  const featured = await request(`/api/admin/fills/${fill.id}/actions/featured`, {
    updatedAt: fills.getFill(fill.id).updatedAt,
    featured: "true",
  });
  assert.equal(featured.status, 200, featured.chunks.join(""));
  assert.equal(fills.getFill(fill.id).featured, true);
  assert.equal(events.chunks.length, 1);
  const [frame] = events.chunks;
  assert.match(frame ?? "", /^id: [a-f0-9-]+\.\d+\n/u);
  assert.equal(
    frame?.split("\n").slice(1).join("\n"),
    `event: fill.updated\ndata: {"tapId":"${tap.id}"}\n\n`,
  );

  events.chunks.length = 0;
  const activityCount = database.prepare<[], { count: number }>(
    "SELECT COUNT(*) AS count FROM activity_log",
  );
  const beforeInvalidFeatured = activityCount.get()?.count;
  const malformedFeaturedValues: Record<string, string>[] = [{}, { featured: "garbage" }];
  for (const values of malformedFeaturedValues) {
    const invalidFeatured = await request(`/api/admin/fills/${fill.id}/actions/featured`, {
      updatedAt: fills.getFill(fill.id).updatedAt,
      ...values,
    });
    assert.ok(invalidFeatured.status >= 400 && invalidFeatured.status < 500);
    assert.equal(fills.getFill(fill.id).featured, true);
    assert.equal(activityCount.get()?.count, beforeInvalidFeatured);
    assert.deepEqual(events.chunks, []);
  }
  const unconfirmed = await request(`/api/admin/fills/${fill.id}/actions/kick`, {
    updatedAt: fills.getFill(fill.id).updatedAt,
  });
  assert.ok(unconfirmed.status >= 400 && unconfirmed.status < 500);
  assert.equal(fills.getFill(fill.id).endedAt, null);
  assert.equal(taps.getTap(tap.id).activeAssignment?.fillId, fill.id);
  assert.deepEqual(events.chunks, []);
  const kicked = await request(`/api/admin/fills/${fill.id}/actions/kick`, {
    updatedAt: fills.getFill(fill.id).updatedAt,
    confirmKick: "true",
  });
  assert.equal(kicked.status, 200);
  assert.notEqual(fills.getFill(fill.id).endedAt, null);
  assert.equal(taps.getTap(tap.id).activeAssignment, null);

  events.chunks.length = 0;
  const endedUpdate = await request(`/api/admin/fills/${fill.id}/actions/featured`, {
    updatedAt: fills.getFill(fill.id).updatedAt,
    featured: "false",
  });
  assert.ok(endedUpdate.status >= 400 && endedUpdate.status < 500);
  assert.equal(fills.getFill(fill.id).featured, true);
  assert.deepEqual(events.chunks, []);
});
