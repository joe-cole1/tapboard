import assert from "node:assert/strict";
import test from "node:test";
import {
  arrangeRows,
  isSecret,
  mergeField,
  type FieldControl,
} from "../client/admin/form-fields.ts";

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

void test("passwords, PINs and marked fields are secrets, so a lock never keeps them", () => {
  const control = (type: string, dataset: Record<string, string> = {}) =>
    ({ type, dataset }) as unknown as FieldControl;
  assert.equal(isSecret(control("password")), true);
  assert.equal(isSecret(control("url", { secret: "" })), true);
  assert.equal(isSecret(control("text")), false);
  assert.equal(isSecret(control("url")), false);
});

void test("a row stays in its place when another device changes the list", () => {
  interface Row {
    slot: string;
    name: string;
  }
  const arrange = (
    before: readonly (Row | undefined)[],
    rows: readonly Row[],
    typed: readonly string[],
  ) =>
    arrangeRows(before, rows, {
      max: 4,
      same: [(row, known) => row.slot === known.slot],
      nameOf: ({ name }) => name,
      typed: (place) => typed[place] ?? "",
    }).map((row) => row?.slot);
  const [a, b, c] = ["a", "b", "c"].map((slot) => ({ slot, name: `X-${slot}` })) as [Row, Row, Row];
  // A first view has no places yet.
  assert.deepEqual(arrange([], [a, b], []), ["a", "b"]);
  // The first one was removed, or the two changed places: an edit of the second stays with it.
  assert.deepEqual(arrange([a, b], [b], ["X-a", "X-b"]), [undefined, "b"]);
  assert.deepEqual(arrange([a, b], [b, a], ["X-a", "X-b"]), ["a", "b"]);
  // A renamed row is still the same one.
  assert.deepEqual(arrange([a, b], [{ ...a, name: "Renamed" }, b], ["X-a", "X-b"]), ["a", "b"]);
  // A new one never lands on a row that was added here, unless it is that row, now saved.
  assert.deepEqual(arrange([a], [a, c], ["X-a", "X-mine"]), ["a", undefined, "c"]);
  assert.deepEqual(arrange([a], [a, b, c], ["X-a", "X-c"]), ["a", "c", "b"]);
  // With no place left, every saved row still shows.
  assert.deepEqual(arrange([a], [a, b], ["X-a", "1", "2", "3"]), ["a", "b"]);
});
