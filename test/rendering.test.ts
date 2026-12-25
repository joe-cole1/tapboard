import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { createRenderer, DEFAULT_VIEWS_ROOT } from "../src/infrastructure/rendering/renderer.ts";

function makeRoot(context: TestContext): string {
  const root = mkdtempSync(
    join(process.platform === "win32" ? process.env.TEMP! : "/tmp", "tapboard-view-"),
  );
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

void test("file rendering uses a layout and partial while escaping hostile values", (context) => {
  const root = makeRoot(context);
  for (const [path, view] of [
    ["layouts/plain", "<!doctype html><title><%= it.title %></title><%~ it.body %>"],
    [
      "pages/proof",
      '<% layout("/layouts/plain", { title: it.title }) %><main><%~ include("/partials/proof", { message: it.message }) %></main>',
    ],
    ["partials/proof", "<p><%= it.message %></p>"],
  ] as const) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, `${path}.eta`), view, "utf8");
  }
  const renderer = createRenderer({ viewsRoot: root });
  const hostile = '<script>alert("x")</script>&';
  const html = renderer.render("pages/proof", { title: hostile, message: hostile });

  assert.match(html, /<!doctype html>/);
  assert.match(html, /<title>&lt;script/);
  assert.match(html, /<main><p>&lt;script/);
  assert.equal(html.toLowerCase().includes("<script>"), false);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&amp;/);
  assert.match(html, /&quot;x&quot;/);
});

void test("the default view root is module-relative rather than current-working-directory-relative", () => {
  assert.match(DEFAULT_VIEWS_ROOT, /[/\\]views[/\\]?$/);
  assert.notEqual(DEFAULT_VIEWS_ROOT, join(process.cwd(), "src", "views"));
});

void test("missing templates fail without exposing rendered fallback content", () => {
  const renderer = createRenderer();
  assert.throws(() => renderer.render("pages/does-not-exist", {}), /does-not-exist/);
});

void test("an injectable view root supports isolated file rendering", (context) => {
  const root = makeRoot(context);
  writeFileSync(join(root, "proof.eta"), "Hello <%= it.name %>", "utf8");
  const renderer = createRenderer({ viewsRoot: root });
  assert.equal(renderer.render("proof", { name: "<unsafe>" }), "Hello &lt;unsafe&gt;");
});
