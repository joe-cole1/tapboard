import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const CLIENT_ENTRIES = {
  public: "client/public/main.tsx",
  admin: "client/admin/main.tsx",
  /** The frame in which Display Studio shows the dashboard. */
  preview: "client/admin/preview.tsx",
} as const;

export interface ClientChunk {
  readonly file: string;
  readonly isEntry: boolean;
  readonly imports: readonly string[];
  readonly dynamicImports: readonly string[];
  readonly css: readonly string[];
  readonly assets: readonly string[];
}

export interface ClientBuild {
  readonly buildId: string;
  readonly chunks: ReadonlyMap<string, ClientChunk>;
}

export function readClientManifest(root: string): ReadonlyMap<string, ClientChunk> {
  return readClientBuild(root).chunks;
}

export function readClientBuild(root: string): ClientBuild {
  const bytes = readFileSync(resolve(root, ".vite/manifest.json"));
  const json: unknown = JSON.parse(bytes.toString("utf8"));
  if (typeof json !== "object" || json === null || Array.isArray(json))
    throw new Error("Invalid Vite client manifest");

  const chunks = new Map<string, ClientChunk>();
  for (const [key, value] of Object.entries(json as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error(`Invalid Vite manifest entry: ${key}`);
    const chunk = value as Record<string, unknown>;
    const files = (field: string): string[] => {
      const list = chunk[field];
      if (list === undefined) return [];
      if (!Array.isArray(list) || !list.every((item: unknown) => typeof item === "string"))
        throw new Error(`Invalid Vite manifest ${field}: ${key}`);
      return list;
    };
    if (typeof chunk.file !== "string") throw new Error(`Invalid Vite manifest file: ${key}`);
    chunks.set(key, {
      file: chunk.file,
      isEntry: chunk.isEntry === true,
      imports: files("imports"),
      dynamicImports: files("dynamicImports"),
      css: files("css"),
      assets: files("assets"),
    });
  }
  for (const entry of Object.values(CLIENT_ENTRIES)) {
    if (!chunks.get(entry)?.isEntry) throw new Error(`Missing Vite client entry: ${entry}`);
  }
  for (const chunk of chunks.values()) {
    for (const file of [chunk.file, ...chunk.css, ...chunk.assets]) {
      // Flat Vite output. Reject paths, unhashed files and metadata such as the manifest itself.
      if (!/^[\w-]+-[\w-]{8}\.[a-z0-9]+$/u.test(file))
        throw new Error(`Invalid hashed Vite filename: ${file}`);
    }
    for (const key of [...chunk.imports, ...chunk.dynamicImports]) {
      if (!chunks.has(key)) throw new Error(`Missing Vite manifest dependency: ${key}`);
    }
  }
  return { buildId: createHash("sha256").update(bytes).digest("hex"), chunks };
}
