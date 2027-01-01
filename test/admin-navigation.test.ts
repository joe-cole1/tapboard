import assert from "node:assert/strict";
import test from "node:test";

import { adminTabs } from "../src/features/web/admin/layout.ts";

void test("tabs mark exactly the current page", () => {
  const tabs = adminTabs("keg-room", "/admin/keg-room?state=ended");
  assert.equal(tabs.label, "Keg Room");
  assert.deepEqual(
    tabs.items.map((item) => [item.label, item.current]),
    [
      ["Filled Kegs", false],
      ["History", true],
    ],
  );
  for (const section of ["keg-room", "equipment", "logs"] as const) {
    const first = adminTabs(section, adminTabs(section, "").items[0]!.href);
    assert.equal(first.items.filter((item) => item.current).length, 1, section);
  }
});
