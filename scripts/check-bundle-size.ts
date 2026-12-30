import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { CLIENT_ENTRIES, readClientManifest } from "../src/infrastructure/http/vite-manifest.ts";

const root = fileURLToPath(new URL("../dist/client/", import.meta.url));
const manifest = readClientManifest(root);
const hardCaps = { public: 50_000, admin: 100_000 } as const;

for (const area of ["public", "admin"] as const) {
  const pending: string[] = [CLIENT_ENTRIES[area]];
  const visited = new Set<string>();
  const scripts = new Set<string>();

  // The Public budget covers all guest routes. The Admin budget follows static imports.
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (visited.has(key)) continue;
    visited.add(key);
    const chunk = manifest.get(key);
    if (!chunk) throw new Error(`Missing initial Vite chunk: ${key}`);
    if (chunk.file.endsWith(".js")) scripts.add(resolve(root, chunk.file));
    pending.push(...chunk.imports);
    if (area === "public") pending.push(...chunk.dynamicImports);
  }

  if (area === "public") {
    for (const name of [
      "public-reload",
      "preference-bootstrap",
      "judging-party",
      "judging",
      "tasting-party",
    ])
      scripts.add(fileURLToPath(new URL(`../public/js/${name}.js`, import.meta.url)));
  }

  const bytes = [...scripts].reduce(
    (size, file) => size + gzipSync(readFileSync(file)).byteLength,
    0,
  );
  const cap = hardCaps[area];
  const result = `client/${area} ${area === "admin" ? "initial " : ""}JavaScript: ${bytes} / ${cap} bytes gzipped (${scripts.size} files)`;
  if (bytes > cap) {
    process.stderr.write(`${result}. Bundle size limit exceeded.\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`${result}\n`);
  }
}
