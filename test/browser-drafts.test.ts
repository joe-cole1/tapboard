import assert from "node:assert/strict";
import test from "node:test";

import { isStored, read, remove, write } from "../client/shared/drafts.ts";

/** A browser's storage that can refuse, as a private window or a full one does. */
function storage(isBlocked: () => boolean) {
  const items = new Map<string, string>();
  const use = <T>(run: () => T): T => {
    if (isBlocked()) throw new DOMException("Storage is blocked.", "SecurityError");
    return run();
  };
  return {
    items,
    getItem: (key: string) => use(() => items.get(key) ?? null),
    setItem: (key: string, value: string) => use(() => void items.set(key, value)),
    removeItem: (key: string) => use(() => void items.delete(key)),
  };
}

void test("a draft is promised only where the browser stores it", (context) => {
  let isBlocked = true;
  const local = storage(() => isBlocked);
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true });
  context.after(() => {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });

  assert.equal(isStored(), false, "before anything was typed");
  assert.equal(write("draft", { name: "Ada" }), false);
  assert.equal(isStored(), false);
  assert.deepEqual(read("draft"), { name: "Ada" });
  remove("draft");
  assert.equal(isStored(), false, "after the draft was removed");

  isBlocked = false;
  assert.equal(isStored(), true);
  assert.equal(write("draft", { name: "Ada" }), true);
  assert.equal(isStored(), true);
  // Asking leaves nothing behind.
  assert.deepEqual([...local.items.keys()], ["tapboard-judging:draft"]);
});
