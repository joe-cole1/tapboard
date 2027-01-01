import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";

import { createBeverageService } from "../../src/features/beverages/service.ts";
import { PartyRepository } from "../../src/features/tasting-parties/repository.ts";
import { openDatabase } from "../../src/infrastructure/database/connection.ts";
import type { GuestRefusal, GuestReply } from "../../src/shared/web/party.ts";
import { adminApp } from "./admin-app.ts";
import { judgingSession } from "./events-views.ts";

const ORIGIN = "http://127.0.0.1:3000";

export function sheet(judge: number, flavor: string): Record<string, string> {
  return {
    displayName: `Judge ${judge}`,
    email: `judge-${judge}@example.test`,
    bjcpId: `BJCP-${judge}`,
    "score.aroma": "9",
    "score.appearance": "3",
    "score.flavor": flavor,
    "score.mouthfeel": "4",
    "score.overall": "8",
    "observation.overall": "Balanced finish.",
  };
}

/** A judging session with an Admin who reads it as JSON, and guests who judge it. */
export async function session(context: TestContext, options: Record<string, string> = {}) {
  const database = openDatabase(":memory:");
  const { beverage } = createBeverageService(database).createCustomBeverage({
    name: "Secret Stout",
    beverageType: "beer",
  });
  const admin = await adminApp(context, database);
  const act = async (
    path: string,
    body: Record<string, string>,
    key: string = randomUUID(),
  ): Promise<{ status: number; body: string }> =>
    admin.api("POST", `/api/admin/tasting-parties${path}`, body, { "idempotency-key": key });
  const started = await act("/actions/start", {
    id: randomUUID(),
    beverage: beverage.id,
    fill: "",
    structured: "1",
    format: "beer",
    styleId: "20B",
    entryNumber: "042",
    serving: "Draft",
    ...options,
  });
  assert.equal(started.status, 200, started.body);
  const { path: page } = JSON.parse(started.body) as { path: string };
  assert.match(page, /\/judging$/u);
  const party = page.replace(/\/judging$/u, "");
  const id = party.split("/").at(-1)!;
  const { code } = new PartyRepository(database).get(id)!;
  const guest = async () => {
    const opened = await admin.request("GET", `/party/${code}`);
    const cookies = [opened.headers["set-cookie"]].flat() as string[];
    return cookies.map((item) => item.split(";")[0]).join("; ");
  };
  /** A form of a page from before the update. PR 5 removes these. */
  const post = async (cookie: string, path: string, fields: Record<string, string>) =>
    admin.request("POST", `/party/${code}/${path}`, {
      headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  /** A form as the guest's page sends it. */
  const send = async (cookie: string, path: string, fields: Record<string, string>) => {
    const sent = await admin.request("POST", `/party/${code}/${path}`, {
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(fields),
    });
    return { ...sent, json: JSON.parse(sent.body) as GuestReply & Partial<GuestRefusal> };
  };
  const judge = async (number: number, flavor = "16") => {
    const sent = await send(await guest(), "scoring", {
      submissionId: randomUUID(),
      expectedRevision: "0",
      ...sheet(number, flavor),
    });
    assert.equal(sent.status, 200, sent.body.slice(0, 300));
  };
  const view = (query = "") => judgingSession(admin, party, query);
  /** Decides on the session as the host sees it now. */
  const control = async (
    fields: Record<string, string>,
    { version, key }: { version?: number; key?: string } = {},
  ) =>
    act(
      `/${id}/judging/actions/control`,
      { expectedVersion: String(version ?? (await view()).status.version), ...fields },
      key,
    );
  const done = async (fields: Record<string, string>) => {
    const reply = await control(fields);
    assert.equal(reply.status, 200, reply.body);
  };
  return {
    database,
    admin,
    act,
    id,
    party,
    page,
    code,
    guest,
    post,
    send,
    judge,
    view,
    control,
    done,
  };
}
