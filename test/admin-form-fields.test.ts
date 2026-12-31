import assert from "node:assert/strict";
import test from "node:test";
import { mergeField } from "../client/admin/form-fields.ts";

void test("a field follows the server until it is edited, and then only the operator decides", () => {
  // Untouched: another device's value shows.
  assert.deepEqual(mergeField("old", "theirs", "old"), { value: "theirs", conflict: false });
  // Edited here only: the edit stays, and nothing needs a decision.
  assert.deepEqual(mergeField("old", "old", "mine"), { value: "mine", conflict: false });
  // Both changed it: the edit stays, and the operator is asked.
  assert.deepEqual(mergeField("old", "theirs", "mine"), { value: "mine", conflict: true });
  // Both made the same change.
  assert.deepEqual(mergeField("old", "same", "same"), { value: "same", conflict: false });
  // A cleared field is an edit too.
  assert.deepEqual(mergeField("old", "theirs", ""), { value: "", conflict: true });
});
