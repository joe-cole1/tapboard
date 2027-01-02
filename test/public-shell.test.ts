import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readClientBuild } from "../src/infrastructure/http/vite-manifest.ts";
import { renderPlainPage, renderShell, shellAssets } from "../src/features/web/shell.ts";
import type { Bootstrap, PublicPage } from "../src/shared/web/bootstrap.ts";
import type { PublicDisplayDefaultsView } from "../src/shared/web/dashboard.ts";
import { publicBootstrap } from "./fixtures/public-bootstrap.ts";

void test("the shell uses the manifest graph and safely round-trips projected JSON", (context) => {
  const root = mkdtempSync(join(tmpdir(), "tapboard-shell-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".vite"));
  const manifest = {
    "client/public/main.tsx": {
      file: "public-aaaaaaaa.js",
      isEntry: true,
      imports: ["runtime"],
      css: ["public-aaaaaaaa.css"],
    },
    "client/admin/main.tsx": {
      file: "admin-bbbbbbbb.js",
      isEntry: true,
      css: ["admin-bbbbbbbb.css"],
    },
    "client/admin/preview.tsx": { file: "preview-eeeeeeee.js", isEntry: true },
    runtime: { file: "runtime-cccccccc.js", css: ["runtime-cccccccc.css"] },
  };
  const file = join(root, ".vite/manifest.json");
  writeFileSync(file, JSON.stringify(manifest));
  const build = readClientBuild(root);
  assert.equal(build.buildId, readClientBuild(root).buildId);
  assert.match(build.buildId, /^[a-f0-9]{64}$/u);
  const name = '</script><script src="/unexpected.js"></script>&\u2028\u2029';
  const bootstrap: Bootstrap<PublicPage> = {
    buildId: build.buildId,
    livePosition: "run.1",
    workspace: "live",
    data: { page: "login", siteName: name, next: "/t/1", error: name },
  };
  const html = renderShell(shellAssets(build, false), {
    title: name,
    stylesheet: "/assets/css/display.css?v=1&font=system",
    bootstrap,
  });
  assert.match(html, /src="\/assets\/app\/public-aaaaaaaa\.js"/u);
  assert.doesNotMatch(html, /admin-bbbbbbbb|<script src="\/unexpected/u);
  assert.ok(
    html.indexOf("/assets/css/tokens.css") < html.indexOf("/assets/app/runtime-cccccccc.css"),
  );
  assert.ok(
    html.indexOf("/assets/app/runtime-cccccccc.css") <
      html.indexOf("/assets/app/public-aaaaaaaa.css"),
  );
  assert.match(html, /display\.css\?v=1&amp;font=system/u);
  assert.match(html, /\\u003c\/script\\u003e.*\\u0026\\u2028\\u2029/u);
  assert.deepEqual(publicBootstrap(html), bootstrap);
  writeFileSync(
    file,
    JSON.stringify({ ...manifest, runtime: { ...manifest.runtime, file: "runtime-dddddddd.js" } }),
  );
  assert.notEqual(readClientBuild(root).buildId, build.buildId);
  assert.deepEqual(shellAssets(build, true).scripts, ["/@vite/client", "/client/public/main.tsx"]);
});

void test("no page the server writes holds an inline style or script of its own", () => {
  const assets = { scripts: ["/assets/app/main.js"], styles: ["/assets/app/main.css"] };
  const display = {
    revision: 3,
    theme: "blueprint",
    font: "system",
    accent: "theme",
    unitSystem: "us",
    showServingTemperature: true,
    layoutMode: "auto",
    remainingMode: "percent",
  } as unknown as PublicDisplayDefaultsView;
  const themeColors = [{ color: "#123456", media: "(prefers-color-scheme: dark)" }];
  const stylesheet = "/assets/css/display.css?v=1";
  const shell = (workspace: "live" | "simulation", data: unknown) =>
    renderShell(assets, {
      title: "Test",
      stylesheet,
      themeColors,
      bootstrap: { buildId: "b", livePosition: "1", workspace, data: data as PublicPage },
    });
  const pages = ["login", "admin", "preview", "party", "judging", "recovery", "print"];
  for (const simulation of [false, true]) {
    const workspace = simulation ? "simulation" : "live";
    const documents = [
      renderPlainPage({
        title: "T",
        text: "t",
        siteName: "Test",
        display,
        stylesheet,
        themeColors,
        simulation,
      }),
      shell(workspace, { page: "dashboard", dashboard: { sharedDisplay: display } }),
      shell(workspace, { page: "story", sharedDisplay: display }),
      ...pages.map((page) => shell(workspace, { page })),
    ];
    for (const html of documents) {
      assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/iu);
      for (const [, attributes] of html.matchAll(/<script([^>]*)>/giu))
        assert.match(attributes!, / src="\/assets\/|type="application\/json"/u);
    }
  }
});
