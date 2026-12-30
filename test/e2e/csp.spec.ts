import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { CLIENT_ENTRIES, readClientManifest } from "../../src/infrastructure/http/vite-manifest.ts";

test("production CSP permits compiled Preact entries on the public and Admin surfaces", async ({
  page,
  request,
}) => {
  const manifest = readClientManifest(
    fileURLToPath(new URL("../../dist/client/", import.meta.url)),
  );
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'none'",
    "form-action 'self'",
  ].join("; ");
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.addInitScript(() => {
    const violations: string[] = [];
    addEventListener("securitypolicyviolation", (event) => {
      violations.push(`${event.effectiveDirective}: ${event.blockedURI}`);
    });
    Reflect.set(window, "tapboardTestCspViolations", violations);
  });

  for (const [area, path, title] of [
    ["public", "/", "Tapboard"],
    ["public", "/admin/login", "Admin sign in"],
  ] as const) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    expect(response?.headers()["content-security-policy"]).toBe(csp);
    const chunk = manifest.get(CLIENT_ENTRIES[area])!;
    const assetUrl = `/assets/app/${chunk.file}`;
    const asset = await request.get(assetUrl);
    expect(asset.status()).toBe(200);
    expect(asset.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");

    await expect(page.locator('script[data-public-entry][src="' + assetUrl + '"]')).toHaveCount(1);
    await expect(page.locator("#tapboard-root h1")).toHaveText(title);
    expect(response?.headers()["cache-control"]).toBe("no-store");
    const violations = await page.evaluate((): unknown =>
      Reflect.get(window, "tapboardTestCspViolations"),
    );
    expect(violations).toEqual([]);
  }

  const admin = await request.get("/assets/app/" + manifest.get(CLIENT_ENTRIES.admin)!.file);
  expect(admin.status()).toBe(200);
  expect(admin.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(pageErrors).toEqual([]);
  expect((await request.get("/assets/app/manifest.json")).status()).toBe(404);
  expect((await request.get("/assets/app/not-an-entry-aaaaaaaa.js")).status()).toBe(404);
});
