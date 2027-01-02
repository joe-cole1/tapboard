import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Router } from "./router.ts";
import { resolveContainedPath } from "./security/static.ts";
import { readClientBuild, type ClientBuild } from "./vite-manifest.ts";

export type StaticAssetKind = keyof typeof MIME;
export interface StaticAssetDescriptor {
  readonly kind: StaticAssetKind;
  readonly file: string;
  readonly path: string;
  readonly contentType?: string;
  readonly cacheControl?: string;
}
export interface StaticAssetOptions {
  readonly root: string;
  readonly assets: readonly StaticAssetDescriptor[];
  readonly cacheControl?: string;
}

const compress = promisify(gzip);

const MIME = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  font: "font/woff2",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};
function safeToken(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value) && !value.includes("..");
}
function safeConfiguredPath(value: string): boolean {
  return (
    value.length > 0 &&
    !value.includes("\\") &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.split("/").every(safeToken)
  );
}

function acceptsGzip(request: IncomingMessage): boolean {
  const accepted = String(request.headers["accept-encoding"] ?? "");
  return /(?:^|,)\s*gzip\s*(?:,|$|;\s*q=(?:1|0\.\d*[1-9]))/iu.test(accepted);
}

export function createStaticAssetHandler(
  options: StaticAssetOptions,
): (
  request: IncomingMessage,
  response: ServerResponse,
  params: Readonly<Record<string, string>>,
) => Promise<void> {
  const root = resolve(options.root);
  const assets = new Map<string, StaticAssetDescriptor>();
  for (const asset of options.assets) {
    if (
      !safeToken(asset.kind) ||
      !safeToken(asset.file) ||
      !safeConfiguredPath(asset.path) ||
      (asset.contentType !== undefined && asset.contentType !== MIME[asset.kind])
    )
      throw new TypeError("Invalid static asset descriptor");
    const key = `${asset.kind}/${asset.file}`;
    if (assets.has(key)) throw new TypeError("Duplicate static asset descriptor");
    assets.set(key, asset);
  }
  // One compressed copy of each text file, replaced when the file changes.
  const compressed = new Map<string, { readonly etag: string; readonly body: Buffer }>();
  const compressedCopy = async (path: string, etag: string, data: Buffer): Promise<Buffer> => {
    const known = compressed.get(path);
    if (known?.etag === etag) return known.body;
    const body = await compress(data);
    compressed.set(path, { etag, body });
    return body;
  };
  return async (request, response, params): Promise<void> => {
    const asset = assets.get(`${params.kind ?? ""}/${params.file ?? ""}`);
    if (!asset) {
      response.writeHead(404, { "cache-control": "no-store" });
      response.end();
      return;
    }
    try {
      const file = await resolveContainedPath(root, `/${asset.path}`);
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      const data = await readFile(file);
      const hash = createHash("sha256").update(data).digest("hex");
      // Fonts are compressed already. The two forms of a file need different tags.
      const text = ["js", "css", "svg"].includes(asset.kind);
      const zipped = text && acceptsGzip(request);
      const etag = zipped ? `"${hash}-gzip"` : `"${hash}"`;
      const headers = {
        "content-type": asset.contentType ?? MIME[asset.kind],
        "cache-control": asset.cacheControl ?? options.cacheControl ?? "no-store",
        "x-content-type-options": "nosniff",
        ...(text ? { vary: "accept-encoding" } : {}),
        etag,
      };
      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304, headers);
        response.end();
        return;
      }
      const body = zipped ? await compressedCopy(asset.path, etag, data) : data;
      response.writeHead(200, {
        ...headers,
        ...(zipped ? { "content-encoding": "gzip" } : {}),
        "content-length": body.length,
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "cache-control": "no-store" });
      response.end();
    }
  };
}
export function registerStaticAssets(router: Router, options: StaticAssetOptions): void {
  const handler = createStaticAssetHandler(options);
  router.get("/assets/fonts/:file", (request, response, params) =>
    handler(request, response, { kind: "font", file: params.file ?? "" }),
  );
  router.get("/assets/:kind/:file", handler);
}

/** Register only files named by the client build, including lazy chunks and their assets. */
export function registerViteAssets(
  router: Router,
  root: string,
  required: boolean,
): ClientBuild | undefined {
  let build: ClientBuild;
  try {
    build = readClientBuild(root);
  } catch (error) {
    if (!required && error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  const files = new Set(
    [...build.chunks.values()].flatMap(({ file, css, assets }) => [file, ...css, ...assets]),
  );
  const assets = [...files].map((file): StaticAssetDescriptor => {
    const extension = extname(file).slice(1);
    const kind = extension === "woff2" ? "font" : extension;
    if (!Object.hasOwn(MIME, kind) || extension === "font")
      throw new Error(`Unsupported Vite asset: ${file}`);
    return { kind: kind as StaticAssetKind, file, path: file };
  });
  const kinds = new Map(assets.map(({ file, kind }) => [file, kind]));
  const handler = createStaticAssetHandler({
    root,
    assets,
    cacheControl: "public, max-age=31536000, immutable",
  });
  router.get("/assets/app/:file", (request, response, params) => {
    const file = params.file ?? "";
    return handler(request, response, { kind: kinds.get(file) ?? "", file });
  });
  return build;
}
