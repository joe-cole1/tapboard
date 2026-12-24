import assert from "node:assert/strict";
import test from "node:test";

import { openDatabase } from "../src/infrastructure/database/connection.ts";
import {
  createMachineKeyService,
  parseMachineKeyToken,
} from "../src/features/machine-keys/index.ts";
import { listActivity } from "../src/features/activity/repository.ts";

void test("machine keys are canonical, shown once, and stored as digests", () => {
  const database = openDatabase(":memory:");
  const service = createMachineKeyService(database, {
    now: () => new Date("2026-08-13T12:00:00.000Z"),
  });
  const created = service.create("Telemetry client");
  assert.match(created.token, /^tbk_[A-Za-z0-9_-]{16}_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(parseMachineKeyToken(created.token)?.publicId, created.descriptor.publicId);
  assert.equal(service.verifyToken(created.token), true);
  assert.equal(service.verifyToken(`${created.token}x`), false);
  assert.equal(JSON.stringify(service.list()).includes(created.token), false);
  const raw = database.prepare<[], Record<string, unknown>>("SELECT * FROM machine_api_keys").get();
  assert.ok(raw);
  assert.equal(JSON.stringify(raw).includes(created.token), false);
  assert.throws(() => service.create(" label"));
  assert.throws(() => service.create("label\n"));
});

void test("rotation revokes old key and verification touches at most every five minutes", () => {
  const database = openDatabase(":memory:");
  let now = new Date("2026-08-13T12:00:00.000Z");
  const service = createMachineKeyService(database, { now: () => now });
  const first = service.create("client");
  assert.equal(service.verifyToken(first.token), true);
  const used = service.get(first.descriptor.id)?.lastUsedAt;
  assert.equal(used, now.toISOString());
  now = new Date("2026-08-13T12:02:00.000Z");
  assert.equal(service.verifyToken(first.token), true);
  assert.equal(service.get(first.descriptor.id)?.lastUsedAt, used);
  now = new Date("2026-08-13T12:06:00.000Z");
  assert.equal(service.verifyToken(first.token), true);
  assert.equal(service.get(first.descriptor.id)?.lastUsedAt, now.toISOString());
  const replacement = service.rotate(first.descriptor.id, "client rotated");
  assert.equal(service.verifyToken(first.token), false);
  assert.equal(service.verifyToken(replacement.token), true);
  assert.equal(service.get(replacement.descriptor.id)?.replacementForId, first.descriptor.id);
  assert.equal(service.revoke(replacement.descriptor.id), true);
  assert.equal(service.revoke(replacement.descriptor.id), false);
  assert.equal(service.verifyToken(replacement.token), false);
});

void test("generic machine-key mutations retain one machine_api_key Activity each", () => {
  const database = openDatabase(":memory:");
  const service = createMachineKeyService(database, {
    now: () => new Date("2026-08-13T12:00:00.000Z"),
  });
  try {
    const created = service.create("generic activity");
    const rotated = service.rotate(created.descriptor.id, "generic rotated");
    assert.equal(service.revoke(rotated.descriptor.id), true);
    const activities = listActivity(database);
    assert.equal(activities.length, 3);
    assert.deepEqual(
      activities
        .map((activity) => ({
          action: activity.action,
          actorType: activity.actorType,
          entityType: activity.entityType,
          entityId: activity.entityId,
        }))
        .sort((left, right) => left.action.localeCompare(right.action)),
      [
        {
          action: "api_key_created",
          actorType: "system",
          entityType: "machine_api_key",
          entityId: created.descriptor.id,
        },
        {
          action: "api_key_revoked",
          actorType: "system",
          entityType: "machine_api_key",
          entityId: rotated.descriptor.id,
        },
        {
          action: "api_key_rotated",
          actorType: "system",
          entityType: "machine_api_key",
          entityId: rotated.descriptor.id,
        },
      ],
    );
  } finally {
    database.close();
  }
});

void test("a key works for its own permission only, also after it is replaced", () => {
  const database = openDatabase(":memory:");
  const service = createMachineKeyService(database);
  const write = service.create("Scale");
  const read = service.create("Display", { permission: "read" });
  assert.equal(service.verify(write.token, { permission: "read" }), undefined);
  assert.equal(service.verify(read.token), undefined);
  for (const { descriptor } of [write, read])
    assert.equal(service.get(descriptor.id)?.lastUsedAt, null, "a refused key wasn't used");
  assert.equal(service.verify(read.token, { permission: "read" })?.label, "Display");
  const replaced = service.rotate(read.descriptor.id);
  assert.equal(service.verify(replaced.token), undefined);
  assert.equal(service.verify(replaced.token, { permission: "read" })?.label, "Display");
  database.close();
});
