import { fileURLToPath } from "node:url";

import preact from "@preact/preset-vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  // The development entry URLs are served directly on the same origin as the proxied HTML.
  base: command === "build" ? "/assets/app/" : "/",
  publicDir: false,
  appType: "custom",
  plugins: [preact({ reactAliasesEnabled: false, devToolsEnabled: false })],
  build: {
    outDir: "dist/client",
    assetsDir: "",
    assetsInlineLimit: 0,
    manifest: true,
    // Entries are loaded by Node's HTML shell, and Vite's polyfill expects Vite HTML inputs.
    modulePreload: { polyfill: false },
    rolldownOptions: {
      input: { public: "client/public/main.tsx", admin: "client/admin/main.tsx" },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    cors: false,
    fs: {
      allow: ["client", "src/shared", "node_modules"].map((path) =>
        fileURLToPath(new URL(path, import.meta.url)),
      ),
    },
    proxy: {
      "^/(?!@vite/|@id/|@fs/|client/|src/shared/|node_modules/)": {
        target: "http://127.0.0.1:3000",
        changeOrigin: false,
      },
    },
  },
}));
