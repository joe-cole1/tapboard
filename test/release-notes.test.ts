import assert from "node:assert/strict";
import test from "node:test";

import { releaseNotes } from "../scripts/release-notes.ts";

const notes = (...titles: string[]) => releaseNotes(titles, "v1.0.0", "v1.1.0");

void test("changes are sorted by their title, and upkeep is folded away at the end", () => {
  assert.equal(
    notes(
      "chore: tidy up (#1)",
      "fix(ui): a button that covers nothing (#2)",
      "feat(kegs): weigh kegs (#3)",
      "chore(deps): bump the npm group with 7 updates (#4)",
      "feat(api)!: read keys are needed (#5)",
      "fix(security): sign out everywhere (#6)",
      "perf: quicker start (#7)",
      "chore(deps-dev): bump typescript from 7.1.2 to 7.2.0 (#8)",
      "A title without a type (#9)",
    ),
    `## ⚠️ Before you update

- **API:** read keys are needed (#5)

## ✨ New

- **Kegs:** weigh kegs (#3)

## 🐛 Fixed

- **UI:** a button that covers nothing (#2)

## ⚡ Faster

- Quicker start (#7)

## 🔒 Security

- Sign out everywhere (#6)

<details>
<summary>🔧 Under the hood</summary>

- Tidy up (#1)
- A title without a type (#9)
- Dependency updates: #4, #8

</details>

[How to update](https://github.com/joe-cole1/tapboard/blob/v1.1.0/docs/operations.md#update) · [All changes](https://github.com/joe-cole1/tapboard/compare/v1.0.0...v1.1.0)`,
  );
});

void test("a release with only upkeep says so", () => {
  assert.match(notes("ci: faster checks (#1)"), /^Maintenance only: [^#]*<details>/u);
  assert.doesNotMatch(notes(), /<details>|##/u);
});

void test("a title can't change the page around it", () => {
  assert.match(notes("fix: </details> shows (#1)"), /- &lt;\/details> shows \(#1\)/u);
  // Not an own property of the type table.
  assert.match(notes("constructor: odd (#2)"), /hood<\/summary>\n\n- Odd \(#2\)/u);
});
